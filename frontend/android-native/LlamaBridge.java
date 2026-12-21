package com.justnotes.app;

/**
 * JNI bridge to the bundled native llama.cpp inference library (`libjustnotes_llama.so`).
 * Safely handles unsupported ABIs (e.g. x86 emulators) via `isAvailable()`.
 */
public final class LlamaBridge {
    public interface ProgressListener {
        void onProgress(int tokensGenerated, int maxTokens, String phase);
    }

    private static final boolean LOADED;
    private static final String LOAD_ERROR;
    private static volatile ProgressListener progressListener;

    static {
        boolean ok = false;
        String err = null;
        try {
            System.loadLibrary("justnotes_llama");
            ok = true;
        } catch (Throwable t) {
            err = t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName();
        }
        LOADED = ok;
        LOAD_ERROR = err;
    }

    private LlamaBridge() {}

    public static boolean isAvailable() {
        return LOADED;
    }

    public static String getLoadError() {
        return LOAD_ERROR;
    }

    public static void setProgressListener(ProgressListener listener) {
        progressListener = listener;
    }

    /** Called from C++ (`llama_jni.cpp`) on progress transitions. */
    public static void onNativeProgress(int tokensGenerated, int maxTokens, String phase) {
        ProgressListener listener = progressListener;
        if (listener != null) {
            try {
                listener.onProgress(tokensGenerated, maxTokens, phase != null ? phase : "");
            } catch (Throwable ignored) {
                // Never propagate Java listener errors back across JNI
            }
        }
    }

    public static void cancel() {
        if (!LOADED) return;
        try {
            nativeCancel();
        } catch (Throwable ignored) {
            // Safe no-op
        }
    }

    /**
     * Returns floor(75% of logical CPU cores), clamped to at least 1.
     * Examples: 1 -> 1, 2 -> 1, 3 -> 2, 4 -> 3, 6 -> 4, 8 -> 6.
     */
    public static int getRecommendedThreads() {
        int cores = Math.max(1, Runtime.getRuntime().availableProcessors());
        return Math.max(1, (cores * 3) / 4);
    }

    public static String generate(
        String modelPath,
        String systemPrompt,
        String userPrompt,
        int maxTokens,
        int contextSize
    ) {
        if (!LOADED) {
            throw new IllegalStateException(
                "Native llama.cpp library failed to load: " + (LOAD_ERROR != null ? LOAD_ERROR : "unsupported ABI")
            );
        }
        int threads = getRecommendedThreads();
        return nativeGenerate(modelPath, systemPrompt, userPrompt, maxTokens, contextSize, threads);
    }

    private static native void nativeCancel();

    private static native String nativeGenerate(
        String modelPath,
        String systemPrompt,
        String userPrompt,
        int maxTokens,
        int contextSize,
        int nThreads
    );
}
