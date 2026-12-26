#include <jni.h>
#include <android/log.h>
#include <llama.h>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#define LOG_TAG "EthioStudyNative"
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace {
std::mutex inference_mutex;
llama_model * model = nullptr;
llama_context * context = nullptr;
std::atomic<bool> stop_requested{false};
std::once_flag backend_once;

std::string jstring_to_utf8(JNIEnv * env, jstring value) {
    const jsize length = env->GetStringLength(value);
    const jchar * chars = env->GetStringChars(value, nullptr);
    if (chars == nullptr) return {};
    std::string output;
    output.reserve(static_cast<size_t>(length) * 3);
    for (jsize index = 0; index < length; ++index) {
        uint32_t codepoint = chars[index];
        if (codepoint >= 0xD800 && codepoint <= 0xDBFF && index + 1 < length &&
            chars[index + 1] >= 0xDC00 && chars[index + 1] <= 0xDFFF) {
            codepoint = 0x10000 + ((codepoint - 0xD800) << 10) + (chars[++index] - 0xDC00);
        }
        if (codepoint <= 0x7F) output.push_back(static_cast<char>(codepoint));
        else if (codepoint <= 0x7FF) {
            output.push_back(static_cast<char>(0xC0 | (codepoint >> 6)));
            output.push_back(static_cast<char>(0x80 | (codepoint & 0x3F)));
        } else if (codepoint <= 0xFFFF) {
            output.push_back(static_cast<char>(0xE0 | (codepoint >> 12)));
            output.push_back(static_cast<char>(0x80 | ((codepoint >> 6) & 0x3F)));
            output.push_back(static_cast<char>(0x80 | (codepoint & 0x3F)));
        } else {
            output.push_back(static_cast<char>(0xF0 | (codepoint >> 18)));
            output.push_back(static_cast<char>(0x80 | ((codepoint >> 12) & 0x3F)));
            output.push_back(static_cast<char>(0x80 | ((codepoint >> 6) & 0x3F)));
            output.push_back(static_cast<char>(0x80 | (codepoint & 0x3F)));
        }
    }
    env->ReleaseStringChars(value, chars);
    return output;
}

jstring utf8_to_jstring(JNIEnv * env, const std::string & value) {
    std::vector<jchar> utf16;
    utf16.reserve(value.size());
    for (size_t index = 0; index < value.size();) {
        const auto lead = static_cast<unsigned char>(value[index]);
        uint32_t codepoint = lead;
        size_t width = 1;
        if ((lead & 0xE0) == 0xC0) { codepoint = lead & 0x1F; width = 2; }
        else if ((lead & 0xF0) == 0xE0) { codepoint = lead & 0x0F; width = 3; }
        else if ((lead & 0xF8) == 0xF0) { codepoint = lead & 0x07; width = 4; }
        for (size_t offset = 1; offset < width; ++offset)
            codepoint = (codepoint << 6) | (static_cast<unsigned char>(value[index + offset]) & 0x3F);
        index += width;
        if (codepoint <= 0xFFFF) utf16.push_back(static_cast<jchar>(codepoint));
        else {
            codepoint -= 0x10000;
            utf16.push_back(static_cast<jchar>(0xD800 | (codepoint >> 10)));
            utf16.push_back(static_cast<jchar>(0xDC00 | (codepoint & 0x3FF)));
        }
    }
    return env->NewString(utf16.data(), static_cast<jsize>(utf16.size()));
}

void throw_java(JNIEnv * env, const char * message) {
    jclass exception = env->FindClass("java/lang/IllegalStateException");
    if (exception != nullptr) env->ThrowNew(exception, message);
}

jmethodID function_invoke(JNIEnv * env, jobject callback) {
    jclass callback_class = env->GetObjectClass(callback);
    if (callback_class == nullptr) return nullptr;
    jmethodID invoke = env->GetMethodID(callback_class, "invoke", "(Ljava/lang/Object;)Ljava/lang/Object;");
    env->DeleteLocalRef(callback_class);
    return invoke;
}

void emit_status(JNIEnv * env, jobject callback, jmethodID invoke, const char * status) {
    if (callback == nullptr || invoke == nullptr || env->ExceptionCheck()) return;
    jstring text = env->NewStringUTF(status);
    if (text == nullptr) return;
    jobject unused = env->CallObjectMethod(callback, invoke, text);
    if (unused != nullptr) env->DeleteLocalRef(unused);
    env->DeleteLocalRef(text);
}

std::string complete_utf8_prefix(const std::string & bytes, size_t & complete) {
    std::string output;
    size_t index = 0;
    complete = 0;
    while (index < bytes.size()) {
        const auto lead = static_cast<unsigned char>(bytes[index]);
        size_t width = lead < 0x80 ? 1 : (lead >= 0xC2 && lead <= 0xDF ? 2 :
                       (lead >= 0xE0 && lead <= 0xEF ? 3 :
                       (lead >= 0xF0 && lead <= 0xF4 ? 4 : 0)));
        if (width == 0) {
            output.append("\xEF\xBF\xBD");
            ++index;
            complete = index;
            continue;
        }
        if (index + width > bytes.size()) break;
        bool valid = true;
        for (size_t offset = 1; offset < width; ++offset) {
            const auto continuation = static_cast<unsigned char>(bytes[index + offset]);
            if ((continuation & 0xC0) != 0x80) valid = false;
        }
        if (width == 3) {
            const auto second = static_cast<unsigned char>(bytes[index + 1]);
            if ((lead == 0xE0 && second < 0xA0) || (lead == 0xED && second >= 0xA0)) valid = false;
        } else if (width == 4) {
            const auto second = static_cast<unsigned char>(bytes[index + 1]);
            if ((lead == 0xF0 && second < 0x90) || (lead == 0xF4 && second >= 0x90)) valid = false;
        }
        if (!valid) {
            output.append("\xEF\xBF\xBD");
            ++index;
        } else {
            output.append(bytes, index, width);
            index += width;
        }
        complete = index;
    }
    return output;
}

void emit_utf8(JNIEnv * env, jobject callback, jmethodID invoke, const std::string & input, std::string & pending) {
    pending.append(input);
    size_t complete = 0;
    const std::string safe = complete_utf8_prefix(pending, complete);
    pending.erase(0, complete);
    if (safe.empty()) return;
    jstring text = utf8_to_jstring(env, safe);
    if (text == nullptr) return;
    jobject unused = env->CallObjectMethod(callback, invoke, text);
    if (unused != nullptr) env->DeleteLocalRef(unused);
    env->DeleteLocalRef(text);
}

bool add_prompt_tokens(llama_context * ctx, struct llama_batch_ext * batch, const std::vector<llama_token> & tokens) {
    llama_batch_ext_clear(batch);
    for (size_t index = 0; index < tokens.size(); ++index) {
        const int32_t item = llama_batch_ext_add_token(batch, 0, tokens[index]);
        if (item < 0) return false;
        const llama_pos position = static_cast<llama_pos>(index);
        if (!llama_batch_ext_set_pos(batch, item, &position) ||
            !llama_batch_ext_set_output_logits(batch, item, index + 1 == tokens.size())) return false;
    }
    return llama_process(ctx, LLAMA_PROCESS_TYPE_DECODE, batch) == 0;
}

bool add_generated_token(llama_context * ctx, struct llama_batch_ext * batch, llama_token token, llama_pos position) {
    llama_batch_ext_clear(batch);
    const int32_t item = llama_batch_ext_add_token(batch, 0, token);
    if (item < 0 || !llama_batch_ext_set_pos(batch, item, &position) ||
        !llama_batch_ext_set_output_logits(batch, item, true)) return false;
    return llama_process(ctx, LLAMA_PROCESS_TYPE_DECODE, batch) == 0;
}
}

extern "C" JNIEXPORT jboolean JNICALL
Java_et_tanahike_ethiostudy_NativeInference_nativeLoadModel(JNIEnv * env, jobject, jstring path, jint context_size) {
    std::lock_guard<std::mutex> guard(inference_mutex);
    const char * file_path = env->GetStringUTFChars(path, nullptr);
    if (file_path == nullptr) return JNI_FALSE;
    std::call_once(backend_once, [] { llama_backend_init(); });
    llama_model_params model_params = llama_model_default_params();
    model_params.n_gpu_layers = 0;
    llama_model * next_model = llama_model_load_from_file(file_path, model_params);
    env->ReleaseStringUTFChars(path, file_path);
    if (next_model == nullptr) {
        LOGE("llama.cpp failed to load the selected GGUF model");
        return JNI_FALSE;
    }
    llama_context_params context_params = llama_context_default_params();
    context_params.n_ctx = static_cast<uint32_t>(std::clamp(context_size, 256, 2048));
    context_params.n_threads = std::clamp(static_cast<int32_t>(std::thread::hardware_concurrency()), 2, 4);
    context_params.n_threads_batch = context_params.n_threads;
    llama_context * next_context = llama_init_from_model(next_model, context_params);
    if (next_context == nullptr) {
        llama_model_free(next_model);
        LOGE("llama.cpp failed to allocate a 2048-token context");
        return JNI_FALSE;
    }
    if (context != nullptr) llama_free(context);
    if (model != nullptr) llama_model_free(model);
    model = next_model;
    context = next_context;
    stop_requested.store(false);
    return JNI_TRUE;
}

extern "C" JNIEXPORT void JNICALL
Java_et_tanahike_ethiostudy_NativeInference_nativeInitialize(JNIEnv * env, jobject, jstring native_library_dir) {
    const char * directory = env->GetStringUTFChars(native_library_dir, nullptr);
    if (directory == nullptr) {
        throw_java(env, "Could not locate the app's native libraries.");
        return;
    }
    std::call_once(backend_once, [directory] {
        ggml_backend_load_all_from_path(directory);
        llama_backend_init();
    });
    env->ReleaseStringUTFChars(native_library_dir, directory);
}

extern "C" JNIEXPORT void JNICALL
Java_et_tanahike_ethiostudy_NativeInference_nativeGenerate(
    JNIEnv * env, jobject, jstring prompt, jint max_tokens, jobject callback, jobject progress_callback) {
    std::lock_guard<std::mutex> guard(inference_mutex);
    if (model == nullptr || context == nullptr) {
        throw_java(env, "Load a GGUF model before generating a response.");
        return;
    }
    const jmethodID progress_invoke = function_invoke(env, progress_callback);
    if (progress_invoke == nullptr) {
        throw_java(env, "Could not initialize the inference progress callback.");
        return;
    }
    emit_status(env, progress_callback, progress_invoke, "Preparing prompt");
    if (env->ExceptionCheck()) return;
    const std::string prompt_text = jstring_to_utf8(env, prompt);
    if (env->ExceptionCheck()) return;
    const llama_vocab * vocab = llama_model_get_vocab(model);
    const int32_t prompt_size = static_cast<int32_t>(prompt_text.size());
    std::vector<llama_token> tokens(std::max(64, prompt_size + 16));
    int32_t token_count = llama_tokenize(vocab, prompt_text.c_str(), prompt_size, tokens.data(),
                                        static_cast<int32_t>(tokens.size()), true, true);
    if (token_count < 0) {
        tokens.resize(static_cast<size_t>(-token_count));
        token_count = llama_tokenize(vocab, prompt_text.c_str(), prompt_size, tokens.data(),
                                     static_cast<int32_t>(tokens.size()), true, true);
    }
    if (token_count <= 0 || token_count > 2048) {
        throw_java(env, "The prompt exceeds the model's 2048-token context. Shorten the question or select fewer sources.");
        return;
    }
    tokens.resize(static_cast<size_t>(token_count));
    llama_memory_clear(llama_get_memory(context), true);
    emit_status(env, progress_callback, progress_invoke, "Evaluating prompt");
    if (env->ExceptionCheck()) return;
    struct llama_batch_ext * batch = llama_batch_ext_init(context);
    if (batch == nullptr) {
        throw_java(env, "llama.cpp could not allocate an inference batch.");
        return;
    }
    if (!add_prompt_tokens(context, batch, tokens)) {
        llama_batch_ext_free(batch);
        throw_java(env, "llama.cpp could not evaluate the prompt.");
        return;
    }
    emit_status(env, progress_callback, progress_invoke, "Prompt evaluated; generating answer");
    if (env->ExceptionCheck()) {
        llama_batch_ext_free(batch);
        return;
    }
    llama_sampler_chain_params sampler_params = llama_sampler_chain_default_params();
    llama_sampler * sampler = llama_sampler_chain_init(sampler_params);
    if (sampler == nullptr) {
        llama_batch_ext_free(batch);
        throw_java(env, "llama.cpp could not initialize the token sampler.");
        return;
    }
    llama_sampler_chain_add(sampler, llama_sampler_init_temp(0.7f));
    llama_sampler_chain_add(sampler, llama_sampler_init_dist(LLAMA_DEFAULT_SEED));
    jclass callback_class = env->GetObjectClass(callback);
    jmethodID invoke = callback_class == nullptr ? nullptr : env->GetMethodID(callback_class, "invoke", "(Ljava/lang/Object;)Ljava/lang/Object;");
    if (callback_class != nullptr) env->DeleteLocalRef(callback_class);
    if (invoke == nullptr) {
        llama_sampler_free(sampler);
        llama_batch_ext_free(batch);
        throw_java(env, "Could not initialize the inference stream callback.");
        return;
    }
    std::string pending_utf8;
    const int32_t output_limit = std::clamp(static_cast<int32_t>(max_tokens), 1, 1024);
    llama_pos position = static_cast<llama_pos>(tokens.size());
    for (int32_t generated = 0; generated < output_limit && !stop_requested.load(); ++generated) {
        const llama_token token = llama_sampler_sample(sampler, context, -1);
        if (llama_vocab_is_eog(vocab, token)) break;
        llama_sampler_accept(sampler, token);
        char piece[256];
        int32_t piece_size = llama_token_to_piece(vocab, token, piece, sizeof(piece), 0, false);
        if (piece_size < 0) {
            std::vector<char> expanded(static_cast<size_t>(-piece_size));
            piece_size = llama_token_to_piece(vocab, token, expanded.data(), static_cast<int32_t>(expanded.size()), 0, false);
            if (piece_size > 0) emit_utf8(env, callback, invoke, std::string(expanded.data(), piece_size), pending_utf8);
        } else if (piece_size > 0) {
            emit_utf8(env, callback, invoke, std::string(piece, piece_size), pending_utf8);
        } else {
            emit_utf8(env, callback, invoke, "", pending_utf8);
        }
        if (env->ExceptionCheck()) break;
        ++position;
        if (position >= 2048) break;
        if (!add_generated_token(context, batch, token, position - 1)) {
            llama_sampler_free(sampler);
            llama_batch_ext_free(batch);
            throw_java(env, "llama.cpp stopped while evaluating the response.");
            return;
        }
    }
    if (!pending_utf8.empty() && !env->ExceptionCheck()) {
        pending_utf8.clear();
        const std::string replacement = "\xEF\xBF\xBD";
        emit_utf8(env, callback, invoke, replacement, pending_utf8);
    }
    llama_sampler_free(sampler);
    llama_batch_ext_free(batch);
}

extern "C" JNIEXPORT void JNICALL
Java_et_tanahike_ethiostudy_NativeInference_nativeResetStop(JNIEnv *, jobject) {
    stop_requested.store(false);
}

extern "C" JNIEXPORT void JNICALL
Java_et_tanahike_ethiostudy_NativeInference_nativeStop(JNIEnv *, jobject) {
    stop_requested.store(true);
}

extern "C" JNIEXPORT void JNICALL
Java_et_tanahike_ethiostudy_NativeInference_nativeUnload(JNIEnv *, jobject) {
    std::lock_guard<std::mutex> guard(inference_mutex);
    stop_requested.store(true);
    if (context != nullptr) {
        llama_free(context);
        context = nullptr;
    }
    if (model != nullptr) {
        llama_model_free(model);
        model = nullptr;
    }
}
