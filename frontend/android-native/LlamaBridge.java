package com.justnotes.app;

/**
 * JNI bridge to the bundled native llama.cpp inference library (`libjustnotes_llama.so`).
 * Safely handles unsupported ABIs (e.g. x86 emulators) via `isAvailable()`.
 */
public final class LlamaBridge {
    private static final boolean LOADED;
    private static final String LOAD_ERROR;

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
        int threads = Math.max(2, Math.min(4, Runtime.getRuntime().availableProcessors() - 1));
        return nativeGenerate(modelPath, systemPrompt, userPrompt, maxTokens, contextSize, threads);
    }

    private static native String nativeGenerate(
        String modelPath,
        String systemPrompt,
        String userPrompt,
        int maxTokens,
        int contextSize,
        int nThreads
    );
}
