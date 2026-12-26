#include <jni.h>

#include <algorithm>
#include <atomic>
#include <exception>
#include <limits>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

#include "ctranslate2/translator.h"
#include "sentencepiece_processor.h"

namespace {

struct TranslationEngine {
    std::unique_ptr<ctranslate2::Translator> translator;
    sentencepiece::SentencePieceProcessor sentencepiece;
    std::atomic<bool> cancelled{false};
};

void throw_java(JNIEnv* env, const char* message) {
    if (env->ExceptionCheck()) return;
    jclass exception = env->FindClass("java/lang/IllegalStateException");
    if (exception != nullptr) env->ThrowNew(exception, message);
}

std::string java_string(JNIEnv* env, jstring value) {
    const char* chars = env->GetStringUTFChars(value, nullptr);
    if (chars == nullptr) return {};
    std::string result(chars);
    env->ReleaseStringUTFChars(value, chars);
    return result;
}

std::string java_utf8(JNIEnv* env, jbyteArray value) {
    const jsize size = env->GetArrayLength(value);
    std::string result(static_cast<size_t>(size), '\0');
    if (size > 0) {
        env->GetByteArrayRegion(value, 0, size, reinterpret_cast<jbyte*>(&result[0]));
    }
    return result;
}

jbyteArray to_java_bytes(JNIEnv* env, const std::string& value) {
    if (value.size() > static_cast<size_t>(std::numeric_limits<jsize>::max())) {
        throw_java(env, "The translated text is too large to return to Android.");
        return nullptr;
    }
    jbyteArray result = env->NewByteArray(static_cast<jsize>(value.size()));
    if (result != nullptr && !value.empty()) {
        env->SetByteArrayRegion(result, 0, static_cast<jsize>(value.size()),
                                reinterpret_cast<const jbyte*>(value.data()));
    }
    return result;
}

TranslationEngine* engine_from(jlong handle) {
    return reinterpret_cast<TranslationEngine*>(handle);
}

}  // namespace

extern "C" JNIEXPORT jlong JNICALL
Java_et_tanahike_ethiostudy_NllbNative_nativeLoad(JNIEnv* env, jobject, jstring model_directory, jint threads) {
    try {
        const std::string directory = java_string(env, model_directory);
        auto engine = std::make_unique<TranslationEngine>();
        const auto status = engine->sentencepiece.Load(directory + "/sentencepiece.bpe.model");
        if (!status.ok()) throw std::runtime_error("Could not load the NLLB SentencePiece tokenizer: " + status.ToString());

        ctranslate2::ReplicaPoolConfig config;
        config.num_threads_per_replica = static_cast<size_t>(std::clamp(static_cast<int>(threads), 1, 4));
        engine->translator = std::make_unique<ctranslate2::Translator>(
            directory, ctranslate2::Device::CPU, ctranslate2::ComputeType::INT8,
            std::vector<int>{0}, false, config);
        return reinterpret_cast<jlong>(engine.release());
    } catch (const std::exception& error) {
        throw_java(env, error.what());
    } catch (...) {
        throw_java(env, "The offline translation model could not be loaded.");
    }
    return 0;
}

extern "C" JNIEXPORT void JNICALL
Java_et_tanahike_ethiostudy_NllbNative_nativeFree(JNIEnv*, jobject, jlong handle) {
    delete engine_from(handle);
}

extern "C" JNIEXPORT void JNICALL
Java_et_tanahike_ethiostudy_NllbNative_nativeCancel(JNIEnv*, jobject, jlong handle) {
    if (auto* engine = engine_from(handle)) engine->cancelled.store(true);
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_et_tanahike_ethiostudy_NllbNative_nativeTranslate(
    JNIEnv* env, jobject, jlong handle, jbyteArray input, jstring source_language,
    jstring target_language) {
    try {
        auto* engine = engine_from(handle);
        if (engine == nullptr) throw std::runtime_error("Load the offline translation model first.");
        const std::string source_tag = java_string(env, source_language);
        const std::string target_tag = java_string(env, target_language);
        const std::string text = java_utf8(env, input);
        if (env->ExceptionCheck()) return nullptr;
        if (text.empty()) throw std::invalid_argument("Enter text to translate.");
        if (text.size() > 12000) throw std::invalid_argument("Keep each translation under 12,000 UTF-8 bytes.");

        std::vector<std::string> pieces;
        const auto token_status = engine->sentencepiece.Encode(text, &pieces);
        if (!token_status.ok()) throw std::runtime_error("Could not tokenize the text: " + token_status.ToString());
        if (pieces.empty() || pieces.size() > 512) {
            throw std::invalid_argument("This translator accepts up to 512 SentencePiece tokens per request.");
        }

        std::vector<std::string> source;
        source.reserve(pieces.size() + 2);
        source.push_back(source_tag);
        source.insert(source.end(), pieces.begin(), pieces.end());
        source.emplace_back("</s>");

        ctranslate2::TranslationOptions options;
        options.beam_size = 1;
        options.max_decoding_length = std::min<size_t>(256, std::max<size_t>(64, source.size() * 2 + 16));
        options.callback = [engine](ctranslate2::GenerationStepResult) {
            return engine->cancelled.load();
        };
        engine->cancelled.store(false);
        const auto translations = engine->translator->translate_batch(
            {source}, {{target_tag}}, options, 1);
        if (engine->cancelled.exchange(false)) throw std::runtime_error("Translation stopped.");
        if (translations.empty() || translations.front().hypotheses.empty()) {
            throw std::runtime_error("NLLB did not return a translation. Try a shorter sentence.");
        }

        const auto& output_pieces = translations.front().hypotheses.front();
        std::string translated;
        const auto decode_status = engine->sentencepiece.Decode(output_pieces, &translated);
        if (!decode_status.ok()) throw std::runtime_error("Could not decode the translation: " + decode_status.ToString());
        if (translated.empty()) throw std::runtime_error("NLLB returned an empty translation. Try rephrasing the text.");
        return to_java_bytes(env, translated);
    } catch (const std::exception& error) {
        throw_java(env, error.what());
    } catch (...) {
        throw_java(env, "Offline translation failed.");
    }
    return nullptr;
}
