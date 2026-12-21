#include <jni.h>
#include <android/log.h>
#include <algorithm>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#include "llama.h"

#define LOG_TAG "JustNotesLlama"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace {

std::mutex g_infer_mutex;

void throw_java_error(JNIEnv* env, const char* msg) {
    jclass ex_class = env->FindClass("java/lang/RuntimeException");
    if (ex_class) {
        env->ThrowNew(ex_class, msg);
    }
}

std::string format_prompt(
    const llama_model* model,
    const std::string& system_prompt,
    const std::string& user_prompt
) {
    const char* tmpl = llama_model_chat_template(model, nullptr);
    if (tmpl && tmpl[0] != '\0') {
        std::vector<llama_chat_message> msgs;
        if (!system_prompt.empty()) {
            msgs.push_back({"system", system_prompt.c_str()});
        }
        msgs.push_back({"user", user_prompt.c_str()});

        std::vector<char> buf(system_prompt.size() + user_prompt.size() + 2048);
        int32_t len = llama_chat_apply_template(
            tmpl,
            msgs.data(),
            msgs.size(),
            true,
            buf.data(),
            static_cast<int32_t>(buf.size())
        );
        if (len > static_cast<int32_t>(buf.size())) {
            buf.resize(len + 1);
            len = llama_chat_apply_template(
                tmpl,
                msgs.data(),
                msgs.size(),
                true,
                buf.data(),
                static_cast<int32_t>(buf.size())
            );
        }
        if (len > 0) {
            return std::string(buf.data(), len);
        }
    }

    // Safe plain-text fallback if a model lacks an embedded chat template
    if (system_prompt.empty()) {
        return user_prompt + "\n\nJSON:";
    }
    return system_prompt + "\n\n" + user_prompt + "\n\nJSON:";
}

jstring new_utf8_jstring(JNIEnv* env, const std::string& s) {
    // Strip invalid trailing partial UTF-8 bytes before returning to Java
    return env->NewStringUTF(s.c_str());
}

} // namespace

extern "C" JNIEXPORT jstring JNICALL
Java_com_justnotes_app_LlamaBridge_nativeGenerate(
    JNIEnv* env,
    jclass /*clazz*/,
    jstring j_model_path,
    jstring j_system_prompt,
    jstring j_user_prompt,
    jint j_max_tokens,
    jint j_context_size,
    jint j_n_threads
) {
    std::lock_guard<std::mutex> lock(g_infer_mutex);

    const char* model_path_c = env->GetStringUTFChars(j_model_path, nullptr);
    const char* sys_c = j_system_prompt ? env->GetStringUTFChars(j_system_prompt, nullptr) : "";
    const char* usr_c = j_user_prompt ? env->GetStringUTFChars(j_user_prompt, nullptr) : "";

    std::string model_path(model_path_c ? model_path_c : "");
    std::string system_prompt(sys_c ? sys_c : "");
    std::string user_prompt(usr_c ? usr_c : "");

    if (model_path_c) env->ReleaseStringUTFChars(j_model_path, model_path_c);
    if (j_system_prompt && sys_c) env->ReleaseStringUTFChars(j_system_prompt, sys_c);
    if (j_user_prompt && usr_c) env->ReleaseStringUTFChars(j_user_prompt, usr_c);

    if (model_path.empty()) {
        throw_java_error(env, "Model path is empty.");
        return nullptr;
    }

    const int32_t n_ctx = std::max<int32_t>(1024, std::min<int32_t>(8192, j_context_size));
    const int32_t max_new = std::max<int32_t>(64, std::min<int32_t>(2048, j_max_tokens));
    const uint32_t hw_cores = std::max<uint32_t>(1, std::thread::hardware_concurrency());
    const int32_t fallback_threads = std::max<int32_t>(1, static_cast<int32_t>((hw_cores * 3) / 4));
    const int32_t n_threads = j_n_threads > 0 ? j_n_threads : fallback_threads;
    const int32_t n_batch = 512;

    LOGI("Loading model=%s ctx=%d max_tokens=%d threads=%d", model_path.c_str(), n_ctx, max_new, n_threads);
    llama_backend_init();

    llama_model_params mparams = llama_model_default_params();
    mparams.use_mmap = true;
    mparams.n_gpu_layers = 0;

    llama_model* model = llama_model_load_from_file(model_path.c_str(), mparams);
    if (!model) {
        llama_backend_free();
        throw_java_error(env, "Failed to load GGUF model file (corrupt file or insufficient RAM).");
        return nullptr;
    }

    const llama_vocab* vocab = llama_model_get_vocab(model);
    if (!vocab) {
        llama_model_free(model);
        llama_backend_free();
        throw_java_error(env, "Failed to read vocabulary from GGUF model.");
        return nullptr;
    }

    llama_context_params cparams = llama_context_default_params();
    cparams.n_ctx = static_cast<uint32_t>(n_ctx);
    cparams.n_batch = static_cast<uint32_t>(n_batch);
    cparams.n_ubatch = static_cast<uint32_t>(n_batch);
    cparams.n_threads = n_threads;
    cparams.n_threads_batch = n_threads;

    llama_context* ctx = llama_init_from_model(model, cparams);
    if (!ctx) {
        llama_model_free(model);
        llama_backend_free();
        throw_java_error(env, "Failed to allocate inference context (try a smaller model tier).");
        return nullptr;
    }

    std::string prompt = format_prompt(model, system_prompt, user_prompt);

    const int32_t n_prompt_est = -llama_tokenize(
        vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()), nullptr, 0, true, true
    );
    if (n_prompt_est <= 0) {
        llama_free(ctx);
        llama_model_free(model);
        llama_backend_free();
        throw_java_error(env, "Failed to tokenize input prompt.");
        return nullptr;
    }

    std::vector<llama_token> tokens(static_cast<size_t>(n_prompt_est));
    const int32_t n_tokens = llama_tokenize(
        vocab,
        prompt.c_str(),
        static_cast<int32_t>(prompt.size()),
        tokens.data(),
        static_cast<int32_t>(tokens.size()),
        true,
        true
    );
    if (n_tokens < 0) {
        llama_free(ctx);
        llama_model_free(model);
        llama_backend_free();
        throw_java_error(env, "Prompt tokenization failed.");
        return nullptr;
    }
    tokens.resize(static_cast<size_t>(n_tokens));

    // Reserve room for generation so prompt never overflows n_ctx
    const int32_t max_prompt = n_ctx - 256;
    if (static_cast<int32_t>(tokens.size()) > max_prompt) {
        LOGI("Truncating prompt tokens from %zu to %d", tokens.size(), max_prompt);
        tokens.resize(static_cast<size_t>(max_prompt));
    }

    // Chunked prefill (respects n_batch = 512)
    for (size_t offset = 0; offset < tokens.size(); offset += static_cast<size_t>(n_batch)) {
        const int32_t chunk = static_cast<int32_t>(
            std::min<size_t>(static_cast<size_t>(n_batch), tokens.size() - offset)
        );
        llama_batch batch = llama_batch_get_one(tokens.data() + offset, chunk);
        if (llama_decode(ctx, batch) != 0) {
            llama_free(ctx);
            llama_model_free(model);
            llama_backend_free();
            throw_java_error(env, "llama_decode failed during prompt evaluation.");
            return nullptr;
        }
    }

    // Deterministic greedy decoding (best for clean JSON output)
    const int32_t n_vocab = llama_vocab_n_tokens(vocab);
    const int32_t gen_limit = std::min<int32_t>(max_new, n_ctx - static_cast<int32_t>(tokens.size()) - 1);
    std::string output;
    output.reserve(2048);

    char piece_buf[256];
    for (int32_t i = 0; i < gen_limit; ++i) {
        float* logits = llama_get_logits_ith(ctx, -1);
        if (!logits) break;

        llama_token next_tok = 0;
        float best = logits[0];
        for (int32_t v = 1; v < n_vocab; ++v) {
            if (logits[v] > best) {
                best = logits[v];
                next_tok = v;
            }
        }

        if (llama_vocab_is_eog(vocab, next_tok)) {
            break;
        }

        const int32_t n_piece = llama_token_to_piece(
            vocab, next_tok, piece_buf, sizeof(piece_buf), 0, true
        );
        if (n_piece > 0) {
            output.append(piece_buf, static_cast<size_t>(n_piece));
        }

        llama_batch next_batch = llama_batch_get_one(&next_tok, 1);
        if (llama_decode(ctx, next_batch) != 0) {
            LOGE("llama_decode failed at step %d", i);
            break;
        }
    }

    LOGI("Generation complete: %zu bytes", output.size());

    llama_free(ctx);
    llama_model_free(model);
    llama_backend_free();

    return new_utf8_jstring(env, output);
}
