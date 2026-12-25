#include <jni.h>
#include <android/log.h>
#include <atomic>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

#include "llama.h"

#define LOG_TAG "EthioLlama"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace {
std::mutex g_mutex;
llama_model* g_model = nullptr;
llama_context* g_ctx = nullptr;
std::atomic<bool> g_stop{false};
std::atomic<bool> g_backend_ready{false};

void ensure_backend() {
    bool expected = false;
    if (g_backend_ready.compare_exchange_strong(expected, true)) {
        llama_backend_init();
    }
}

void free_locked() {
    if (g_ctx != nullptr) {
        llama_free(g_ctx);
        g_ctx = nullptr;
    }
    if (g_model != nullptr) {
        llama_model_free(g_model);
        g_model = nullptr;
    }
}

void emit_bytes(JNIEnv* env, jobject callback, jmethodID method, const char* data, int len) {
    if (len <= 0 || callback == nullptr || method == nullptr) return;
    jbyteArray arr = env->NewByteArray(len);
    if (arr == nullptr) return;
    env->SetByteArrayRegion(arr, 0, len, reinterpret_cast<const jbyte*>(data));
    env->CallVoidMethod(callback, method, arr);
    env->DeleteLocalRef(arr);
}
} // namespace

extern "C" JNIEXPORT jboolean JNICALL
Java_et_tanahike_ethiostudy_ai_LlamaEngine_nativeLoadModel(
    JNIEnv* env,
    jobject /*thiz*/,
    jstring jpath,
    jint n_ctx,
    jint n_threads
) {
    const char* cpath = env->GetStringUTFChars(jpath, nullptr);
    if (cpath == nullptr) return JNI_FALSE;
    std::string model_path(cpath);
    env->ReleaseStringUTFChars(jpath, cpath);

    std::lock_guard<std::mutex> lock(g_mutex);
    ensure_backend();
    free_locked();

    llama_model_params mparams = llama_model_default_params();
    mparams.n_gpu_layers = 0;

    LOGI("Loading GGUF model: %s", model_path.c_str());
    g_model = llama_model_load_from_file(model_path.c_str(), mparams);
    if (g_model == nullptr) {
        LOGE("Failed to load model from %s", model_path.c_str());
        return JNI_FALSE;
    }

    llama_context_params cparams = llama_context_default_params();
    cparams.n_ctx = static_cast<uint32_t>(n_ctx > 512 ? n_ctx : 2048);
    cparams.n_batch = 512;
    cparams.n_threads = n_threads > 0 ? n_threads : 4;
    cparams.n_threads_batch = cparams.n_threads;

    g_ctx = llama_init_from_model(g_model, cparams);
    if (g_ctx == nullptr) {
        LOGE("Failed to create llama_context");
        free_locked();
        return JNI_FALSE;
    }

    LOGI("Model loaded cleanly (n_ctx=%u, threads=%d)", cparams.n_ctx, cparams.n_threads);
    return JNI_TRUE;
}

extern "C" JNIEXPORT void JNICALL
Java_et_tanahike_ethiostudy_ai_LlamaEngine_nativeUnloadModel(
    JNIEnv* /*env*/,
    jobject /*thiz*/
) {
    g_stop.store(true);
    std::lock_guard<std::mutex> lock(g_mutex);
    free_locked();
}

extern "C" JNIEXPORT jboolean JNICALL
Java_et_tanahike_ethiostudy_ai_LlamaEngine_nativeIsLoaded(
    JNIEnv* /*env*/,
    jobject /*thiz*/
) {
    std::lock_guard<std::mutex> lock(g_mutex);
    return (g_model != nullptr && g_ctx != nullptr) ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT void JNICALL
Java_et_tanahike_ethiostudy_ai_LlamaEngine_nativeStop(
    JNIEnv* /*env*/,
    jobject /*thiz*/
) {
    g_stop.store(true);
}

extern "C" JNIEXPORT jint JNICALL
Java_et_tanahike_ethiostudy_ai_LlamaEngine_nativeGenerate(
    JNIEnv* env,
    jobject /*thiz*/,
    jstring jprompt,
    jint max_tokens,
    jfloat temperature,
    jobject callback
) {
    const char* cprompt = env->GetStringUTFChars(jprompt, nullptr);
    if (cprompt == nullptr) return -1;
    std::string prompt(cprompt);
    env->ReleaseStringUTFChars(jprompt, cprompt);

    std::lock_guard<std::mutex> lock(g_mutex);
    if (g_model == nullptr || g_ctx == nullptr) {
        LOGE("Generate called with no loaded model");
        return -1;
    }

    g_stop.store(false);

    const llama_vocab* vocab = llama_model_get_vocab(g_model);
    if (vocab == nullptr) return -2;

    llama_memory_clear(llama_get_memory(g_ctx), true);

    int32_t n_prompt = -llama_tokenize(
        vocab,
        prompt.c_str(),
        static_cast<int32_t>(prompt.size()),
        nullptr,
        0,
        true,
        true
    );
    if (n_prompt <= 0) {
        LOGE("Tokenize size check failed: %d", n_prompt);
        return -3;
    }

    std::vector<llama_token> tokens(static_cast<size_t>(n_prompt));
    int32_t tokenized = llama_tokenize(
        vocab,
        prompt.c_str(),
        static_cast<int32_t>(prompt.size()),
        tokens.data(),
        static_cast<int32_t>(tokens.size()),
        true,
        true
    );
    if (tokenized < 0) {
        LOGE("Tokenize failed");
        return -4;
    }

    const int32_t max_prompt = static_cast<int32_t>(llama_n_ctx(g_ctx)) - 64;
    if (static_cast<int32_t>(tokens.size()) > max_prompt && max_prompt > 64) {
        tokens.erase(tokens.begin(), tokens.end() - max_prompt);
    }

    // Prefill in chunks of n_batch (512)
    const int32_t batch_cap = 512;
    for (int32_t offset = 0; offset < static_cast<int32_t>(tokens.size()); offset += batch_cap) {
        if (g_stop.load()) return 0;
        int32_t chunk = std::min(batch_cap, static_cast<int32_t>(tokens.size()) - offset);
        llama_batch batch = llama_batch_get_one(tokens.data() + offset, chunk);
        if (llama_decode(g_ctx, batch) != 0) {
            LOGE("Prefill decode failed at offset %d", offset);
            return -5;
        }
    }

    auto sparams = llama_sampler_chain_default_params();
    llama_sampler* smpl = llama_sampler_chain_init(sparams);
    llama_sampler_chain_add(smpl, llama_sampler_init_top_k(40));
    llama_sampler_chain_add(smpl, llama_sampler_init_top_p(0.90f, 1));
    if (temperature <= 0.01f) {
        llama_sampler_chain_add(smpl, llama_sampler_init_greedy());
    } else {
        llama_sampler_chain_add(smpl, llama_sampler_init_temp(temperature));
        llama_sampler_chain_add(smpl, llama_sampler_init_dist(1337));
    }

    jclass cbClass = env->GetObjectClass(callback);
    jmethodID onBytes = env->GetMethodID(cbClass, "onTokenBytes", "([B)V");
    env->DeleteLocalRef(cbClass);
    if (onBytes == nullptr) {
        llama_sampler_free(smpl);
        return -6;
    }

    int32_t generated = 0;
    const int32_t limit = max_tokens > 0 ? max_tokens : 512;
    const std::string stop_tag = "<|im_end|>";
    std::string tail;
    char piece[256];

    for (int32_t i = 0; i < limit; ++i) {
        if (g_stop.load()) break;

        llama_token next_tok = llama_sampler_sample(smpl, g_ctx, -1);
        if (llama_vocab_is_eog(vocab, next_tok)) break;

        int n = llama_token_to_piece(vocab, next_tok, piece, sizeof(piece), 0, false);
        if (n > 0) {
            tail.append(piece, static_cast<size_t>(n));
            if (tail.find(stop_tag) != std::string::npos) {
                break;
            }
            if (tail.size() > 64) {
                tail.erase(0, tail.size() - 64);
            }
            emit_bytes(env, callback, onBytes, piece, n);
            if (env->ExceptionCheck()) {
                env->ExceptionClear();
                break;
            }
            generated++;
        }

        llama_batch next_batch = llama_batch_get_one(&next_tok, 1);
        if (llama_decode(g_ctx, next_batch) != 0) {
            LOGE("Token decode failed at step %d", i);
            break;
        }
    }

    llama_sampler_free(smpl);
    return generated;
}
