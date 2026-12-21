#include <jni.h>
#include <android/log.h>
#include <algorithm>
#include <atomic>
#include <cstdint>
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
std::once_flag g_backend_init_flag;
std::atomic<bool> g_cancel_requested{false};

struct ModelGuard {
    llama_model* ptr = nullptr;
    ~ModelGuard() {
        if (ptr) {
            llama_model_free(ptr);
            ptr = nullptr;
        }
    }
};

struct ContextGuard {
    llama_context* ptr = nullptr;
    ~ContextGuard() {
        if (ptr) {
            llama_free(ptr);
            ptr = nullptr;
        }
    }
};

void ensure_backend_initialized() {
    std::call_once(g_backend_init_flag, []() {
        llama_backend_init();
        LOGI("llama backend initialized once");
    });
}

void throw_java_error(JNIEnv* env, const char* msg) {
    if (env->ExceptionCheck()) {
        env->ExceptionClear();
    }
    jclass ex_class = env->FindClass("java/lang/RuntimeException");
    if (ex_class) {
        env->ThrowNew(ex_class, msg);
        env->DeleteLocalRef(ex_class);
    }
}

void report_progress(
    JNIEnv* env,
    jclass bridge_class,
    jmethodID progress_method,
    int32_t tokens_done,
    int32_t max_tokens,
    const char* phase
) {
    if (!progress_method) return;
    jstring j_phase = env->NewStringUTF(phase ? phase : "");
    env->CallStaticVoidMethod(
        bridge_class,
        progress_method,
        static_cast<jint>(tokens_done),
        static_cast<jint>(max_tokens),
        j_phase
    );
    if (j_phase) env->DeleteLocalRef(j_phase);
    if (env->ExceptionCheck()) {
        env->ExceptionClear();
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
            buf.resize(static_cast<size_t>(len) + 1);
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
            return std::string(buf.data(), static_cast<size_t>(len));
        }
    }

    if (system_prompt.empty()) {
        return user_prompt + "\n\nJSON:";
    }
    return system_prompt + "\n\n" + user_prompt + "\n\nJSON:";
}

/**
 * Decodes standard UTF-8 (including 4-byte emoji / supplementary code points)
 * into UTF-16 `jchar` units for `JNIEnv::NewString`.
 *
 * Unlike `NewStringUTF`, which requires Modified UTF-8 and causes a fatal
 * CheckJNI SIGABRT in Android ART on ANY 4-byte emoji or truncated trailing
 * multi-byte sequence, this safely drops invalid sequences and encodes
 * supplementary code points as valid UTF-16 surrogate pairs.
 */
jstring new_safe_jstring(JNIEnv* env, const std::string& s) {
    std::vector<jchar> utf16;
    utf16.reserve(s.size());

    const unsigned char* bytes = reinterpret_cast<const unsigned char*>(s.data());
    const size_t len = s.size();
    size_t i = 0;

    while (i < len) {
        const unsigned char b0 = bytes[i];
        uint32_t cp = 0;

        if (b0 < 0x80) {
            cp = b0;
            i += 1;
        } else if ((b0 & 0xE0) == 0xC0) {
            if (i + 1 >= len || (bytes[i + 1] & 0xC0) != 0x80) {
                i += 1;
                continue;
            }
            cp = ((b0 & 0x1F) << 6) | (bytes[i + 1] & 0x3F);
            if (cp < 0x80) {
                i += 2;
                continue;
            }
            i += 2;
        } else if ((b0 & 0xF0) == 0xE0) {
            if (i + 2 >= len ||
                (bytes[i + 1] & 0xC0) != 0x80 ||
                (bytes[i + 2] & 0xC0) != 0x80) {
                i += 1;
                continue;
            }
            cp = ((b0 & 0x0F) << 12) |
                 ((bytes[i + 1] & 0x3F) << 6) |
                 (bytes[i + 2] & 0x3F);
            if (cp < 0x800 || (cp >= 0xD800 && cp <= 0xDFFF)) {
                i += 3;
                continue;
            }
            i += 3;
        } else if ((b0 & 0xF8) == 0xF0) {
            if (i + 3 >= len ||
                (bytes[i + 1] & 0xC0) != 0x80 ||
                (bytes[i + 2] & 0xC0) != 0x80 ||
                (bytes[i + 3] & 0xC0) != 0x80) {
                i += 1;
                continue;
            }
            cp = ((b0 & 0x07) << 18) |
                 ((bytes[i + 1] & 0x3F) << 12) |
                 ((bytes[i + 2] & 0x3F) << 6) |
                 (bytes[i + 3] & 0x3F);
            if (cp < 0x10000 || cp > 0x10FFFF) {
                i += 4;
                continue;
            }
            i += 4;
        } else {
            // Invalid leading byte
            i += 1;
            continue;
        }

        if (cp <= 0xFFFF) {
            utf16.push_back(static_cast<jchar>(cp));
        } else {
            cp -= 0x10000;
            utf16.push_back(static_cast<jchar>(0xD800 + (cp >> 10)));
            utf16.push_back(static_cast<jchar>(0xDC00 + (cp & 0x3FF)));
        }
    }

    const jchar empty = 0;
    return env->NewString(utf16.empty() ? &empty : utf16.data(), static_cast<jsize>(utf16.size()));
}

} // namespace

extern "C" JNIEXPORT void JNICALL
Java_com_justnotes_app_LlamaBridge_nativeCancel(JNIEnv* /*env*/, jclass /*clazz*/) {
    g_cancel_requested.store(true);
    LOGI("Cancellation requested for native generation");
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_justnotes_app_LlamaBridge_nativeGenerate(
    JNIEnv* env,
    jclass bridge_class,
    jstring j_model_path,
    jstring j_system_prompt,
    jstring j_user_prompt,
    jint j_max_tokens,
    jint j_context_size,
    jint j_n_threads
) {
    std::unique_lock<std::mutex> lock(g_infer_mutex, std::try_to_lock);
    if (!lock.owns_lock()) {
        throw_java_error(env, "Local AI is already generating notes. Please wait for it to finish.");
        return nullptr;
    }

    g_cancel_requested.store(false);

    jmethodID progress_method = env->GetStaticMethodID(
        bridge_class,
        "onNativeProgress",
        "(IILjava/lang/String;)V"
    );
    if (env->ExceptionCheck()) {
        env->ExceptionClear();
        progress_method = nullptr;
    }

    const char* model_path_c = j_model_path ? env->GetStringUTFChars(j_model_path, nullptr) : nullptr;
    const char* sys_c = j_system_prompt ? env->GetStringUTFChars(j_system_prompt, nullptr) : "";
    const char* usr_c = j_user_prompt ? env->GetStringUTFChars(j_user_prompt, nullptr) : "";

    std::string model_path(model_path_c ? model_path_c : "");
    std::string system_prompt(sys_c ? sys_c : "");
    std::string user_prompt(usr_c ? usr_c : "");

    if (j_model_path && model_path_c) env->ReleaseStringUTFChars(j_model_path, model_path_c);
    if (j_system_prompt && sys_c) env->ReleaseStringUTFChars(j_system_prompt, sys_c);
    if (j_user_prompt && usr_c) env->ReleaseStringUTFChars(j_user_prompt, usr_c);

    if (model_path.empty()) {
        throw_java_error(env, "Model path is empty.");
        return nullptr;
    }

    const int32_t n_ctx = std::max<int32_t>(1024, std::min<int32_t>(4096, j_context_size));
    const int32_t max_new = std::max<int32_t>(64, std::min<int32_t>(1536, j_max_tokens));
    const uint32_t hw_cores = std::max<uint32_t>(1, std::thread::hardware_concurrency());
    const int32_t fallback_threads = std::max<int32_t>(1, static_cast<int32_t>((hw_cores * 3) / 4));
    const int32_t n_threads = j_n_threads > 0 ? j_n_threads : fallback_threads;
    // Keep batch sizes mobile-friendly to reduce peak compute-buffer RAM & avoid Android LMK kills.
    const int32_t n_batch = 256;
    const int32_t n_ubatch = 128;

    LOGI(
        "Loading model=%s ctx=%d max_tokens=%d threads=%d batch=%d",
        model_path.c_str(), n_ctx, max_new, n_threads, n_batch
    );

    report_progress(env, bridge_class, progress_method, 0, max_new, "loading");
    ensure_backend_initialized();

    llama_model_params mparams = llama_model_default_params();
    mparams.use_mmap = true;
    mparams.use_mlock = false;
    mparams.n_gpu_layers = 0;

    ModelGuard model;
    model.ptr = llama_model_load_from_file(model_path.c_str(), mparams);
    if (!model.ptr) {
        throw_java_error(env, "Failed to load GGUF model file (corrupt file or insufficient RAM).");
        return nullptr;
    }

    if (g_cancel_requested.load()) {
        throw_java_error(env, "Generation cancelled.");
        return nullptr;
    }

    const llama_vocab* vocab = llama_model_get_vocab(model.ptr);
    if (!vocab) {
        throw_java_error(env, "Failed to read vocabulary from GGUF model.");
        return nullptr;
    }

    llama_context_params cparams = llama_context_default_params();
    cparams.n_ctx = static_cast<uint32_t>(n_ctx);
    cparams.n_batch = static_cast<uint32_t>(n_batch);
    cparams.n_ubatch = static_cast<uint32_t>(n_ubatch);
    cparams.n_threads = n_threads;
    cparams.n_threads_batch = n_threads;

    ContextGuard ctx;
    ctx.ptr = llama_init_from_model(model.ptr, cparams);
    if (!ctx.ptr) {
        throw_java_error(env, "Failed to allocate inference context (try a smaller model tier).");
        return nullptr;
    }

    std::string prompt = format_prompt(model.ptr, system_prompt, user_prompt);

    const int32_t n_prompt_est = -llama_tokenize(
        vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()), nullptr, 0, true, true
    );
    if (n_prompt_est <= 0) {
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
        throw_java_error(env, "Prompt tokenization failed.");
        return nullptr;
    }
    tokens.resize(static_cast<size_t>(n_tokens));

    // Reserve enough context for full JSON generation without starving prompt context.
    const int32_t reserved_output = std::min<int32_t>(max_new, n_ctx / 2);
    const int32_t max_prompt = n_ctx - reserved_output;
    if (static_cast<int32_t>(tokens.size()) > max_prompt) {
        LOGI("Truncating prompt tokens from %zu to %d", tokens.size(), max_prompt);
        tokens.resize(static_cast<size_t>(max_prompt));
    }

    report_progress(env, bridge_class, progress_method, 0, max_new, "prefill");

    // Chunked prefill (respects n_batch = 256)
    for (size_t offset = 0; offset < tokens.size(); offset += static_cast<size_t>(n_batch)) {
        if (g_cancel_requested.load()) {
            throw_java_error(env, "Generation cancelled.");
            return nullptr;
        }
        const int32_t chunk = static_cast<int32_t>(
            std::min<size_t>(static_cast<size_t>(n_batch), tokens.size() - offset)
        );
        llama_batch batch = llama_batch_get_one(tokens.data() + offset, chunk);
        if (llama_decode(ctx.ptr, batch) != 0) {
            throw_java_error(env, "llama_decode failed during prompt evaluation.");
            return nullptr;
        }
    }

    // Deterministic greedy decoding (best for clean JSON output)
    const int32_t n_vocab = llama_vocab_n_tokens(vocab);
    const int32_t gen_limit = std::max<int32_t>(
        0,
        std::min<int32_t>(max_new, n_ctx - static_cast<int32_t>(tokens.size()) - 1)
    );
    std::string output;
    output.reserve(2048);

    report_progress(env, bridge_class, progress_method, 0, gen_limit, "generating");

    char piece_buf[256];
    int32_t tokens_done = 0;
    for (int32_t i = 0; i < gen_limit; ++i) {
        if (g_cancel_requested.load()) {
            LOGI("Generation cancelled after %d tokens (%zu bytes)", tokens_done, output.size());
            throw_java_error(env, "Generation cancelled.");
            return nullptr;
        }

        float* logits = llama_get_logits_ith(ctx.ptr, -1);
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
            vocab, next_tok, piece_buf, sizeof(piece_buf), 0, false
        );
        if (n_piece > 0) {
            output.append(piece_buf, static_cast<size_t>(n_piece));
        }

        tokens_done = i + 1;
        if (tokens_done == 1 || tokens_done % 16 == 0 || tokens_done == gen_limit) {
            report_progress(env, bridge_class, progress_method, tokens_done, gen_limit, "generating");
        }
        if (tokens_done % 64 == 0) {
            LOGI("Generated %d/%d tokens (%zu bytes)", tokens_done, gen_limit, output.size());
        }

        llama_batch next_batch = llama_batch_get_one(&next_tok, 1);
        if (llama_decode(ctx.ptr, next_batch) != 0) {
            LOGE("llama_decode failed at step %d", i);
            break;
        }
    }

    LOGI("Generation complete: %d tokens, %zu bytes", tokens_done, output.size());

    // RAII guards release ctx and model before returning to Java; keep backend initialized once.
    return new_safe_jstring(env, output);
}
