package com.justnotes.app;

import android.app.ActivityManager;
import android.content.Context;
import android.os.PowerManager;
import android.os.StatFs;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Cross-platform JustNotes Local AI & dynamic sandbox storage plugin for Android.
 *
 * Uses context.getFilesDir()/justnotes/ (never hardcoded /data/... paths):
 *   - justnotes/models/   -> downloaded .gguf weights
 *   - justnotes/notes/    -> offline exported notes cache
 *   - justnotes/videos/   -> temporary local video workspace
 *   - justnotes/cache/    -> temporary OCR/frame & local generation state cache
 */
@CapacitorPlugin(name = "LocalAi")
public class LocalAiPlugin extends Plugin {
    private static final int MAX_REDIRECTS = 5;
    private static final long MIN_VALID_MODEL_BYTES = 1024L * 1024L; // 1 MB sanity floor
    private static final long MIN_AVAIL_RAM_MB_HARD_FLOOR = 350L;
    private static final long WAKE_LOCK_TIMEOUT_MS = 10L * 60L * 1000L; // 10 min safety cap
    private static final String GEN_STATE_FILE = "local_generation_state.json";

    private final ExecutorService downloadExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService inferenceExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);
    private volatile boolean downloading = false;
    private volatile String activeTierId = "";
    private volatile String activeFileName = "";
    private volatile long activeBytesDownloaded = 0L;
    private volatile long activeTotalBytes = 0L;
    private volatile double activePercent = 0.0;
    private volatile long activeSpeedBps = 0L;

    // Persistent local generation state (survives WebView reload / modal or note switch)
    private volatile boolean generating = false;
    private volatile String genStatus = "idle"; // idle | running | completed | error | cancelled
    private volatile String genPackId = "";
    private volatile String genTierId = "";
    private volatile String genModelName = "";
    private volatile String genPhase = "";
    private volatile int genTokensGenerated = 0;
    private volatile int genMaxTokens = 0;
    private volatile long genStartedAtMs = 0L;
    private volatile long genFinishedAtMs = 0L;
    private volatile String genError = "";
    private volatile String genResultText = "";
    private volatile long lastProgressEmitMs = 0L;

    private File getJustNotesRoot() {
        Context ctx = getContext();
        File root = new File(ctx.getFilesDir(), "justnotes");
        ensureDir(root);
        return root;
    }

    private File getSubDir(String name) {
        File dir = new File(getJustNotesRoot(), name);
        ensureDir(dir);
        return dir;
    }

    private File getGenStateFile() {
        return new File(getSubDir("cache"), GEN_STATE_FILE);
    }

    private static void ensureDir(File dir) {
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
    }

    private static String sanitizeFileName(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().replace("\\", "/");
        int slash = cleaned.lastIndexOf('/');
        if (slash >= 0) cleaned = cleaned.substring(slash + 1);
        if (cleaned.isEmpty() || cleaned.contains("..") || cleaned.equals(".")) {
            return "";
        }
        return cleaned;
    }

    private boolean isNativeLlamaLoaded() {
        try {
            return LlamaBridge.isAvailable();
        } catch (Throwable ignored) {
            return false;
        }
    }

    private JSObject buildGenerationStateJson() {
        JSObject obj = new JSObject();
        obj.put("generating", generating);
        obj.put("status", genStatus);
        obj.put("packId", genPackId);
        obj.put("tierId", genTierId);
        obj.put("modelName", genModelName);
        obj.put("phase", genPhase);
        obj.put("tokensGenerated", genTokensGenerated);
        obj.put("maxTokens", genMaxTokens);
        obj.put("startedAtMs", genStartedAtMs);
        obj.put("finishedAtMs", genFinishedAtMs);
        obj.put("error", genError);
        obj.put("resultText", genResultText);
        return obj;
    }

    private synchronized void persistGenerationState() {
        FileOutputStream fos = null;
        try {
            File target = getGenStateFile();
            File tmp = new File(target.getParentFile(), GEN_STATE_FILE + ".tmp");
            byte[] data = buildGenerationStateJson().toString().getBytes(StandardCharsets.UTF_8);
            fos = new FileOutputStream(tmp, false);
            fos.write(data);
            fos.flush();
            fos.getFD().sync();
            fos.close();
            fos = null;
            if (target.exists()) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
            }
            //noinspection ResultOfMethodCallIgnored
            tmp.renameTo(target);
        } catch (Throwable ignored) {
            // Best-effort persistence
        } finally {
            if (fos != null) {
                try { fos.close(); } catch (Throwable ignored) {}
            }
        }
    }

    private synchronized void restoreGenerationStateIfNeeded() {
        if (generating || !"idle".equals(genStatus)) return;
        File stateFile = getGenStateFile();
        if (!stateFile.exists() || !stateFile.isFile()) return;
        FileInputStream fis = null;
        try {
            fis = new FileInputStream(stateFile);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int read;
            while ((read = fis.read(buf)) != -1) {
                out.write(buf, 0, read);
            }
            JSObject saved = new JSObject(out.toString(StandardCharsets.UTF_8.name()));
            String savedStatus = saved.optString("status", "idle");
            genPackId = saved.optString("packId", "");
            genTierId = saved.optString("tierId", "");
            genModelName = saved.optString("modelName", "");
            genPhase = saved.optString("phase", "");
            genTokensGenerated = saved.optInt("tokensGenerated", 0);
            genMaxTokens = saved.optInt("maxTokens", 0);
            genStartedAtMs = saved.optLong("startedAtMs", 0L);
            genFinishedAtMs = saved.optLong("finishedAtMs", 0L);
            genError = saved.optString("error", "");
            genResultText = saved.optString("resultText", "");
            // If disk says "running" after a fresh process start, the OS killed the previous run.
            if ("running".equals(savedStatus)) {
                genStatus = "error";
                genPhase = "interrupted";
                if (genError == null || genError.isEmpty()) {
                    genError =
                        "Previous local generation stopped unexpectedly (likely low device RAM or Android closed the app). Try the Small tier or close background apps.";
                }
                genFinishedAtMs = System.currentTimeMillis();
                persistGenerationState();
            } else {
                genStatus = savedStatus;
            }
        } catch (Throwable ignored) {
            genStatus = "idle";
        } finally {
            if (fis != null) {
                try { fis.close(); } catch (Throwable ignored) {}
            }
        }
    }

    @PluginMethod
    public void getStorageInfo(PluginCall call) {
        try {
            File modelsDir = getSubDir("models");
            File notesDir = getSubDir("notes");
            File videosDir = getSubDir("videos");
            File cacheDir = getSubDir("cache");

            StatFs stat = new StatFs(modelsDir.getAbsolutePath());
            long freeBytes = stat.getAvailableBytes();
            long totalBytes = stat.getTotalBytes();

            JSObject res = new JSObject();
            res.put("rootDir", getJustNotesRoot().getAbsolutePath());
            res.put("modelsDir", modelsDir.getAbsolutePath());
            res.put("notesDir", notesDir.getAbsolutePath());
            res.put("videosDir", videosDir.getAbsolutePath());
            res.put("cacheDir", cacheDir.getAbsolutePath());
            res.put("freeBytes", freeBytes);
            res.put("totalBytes", totalBytes);
            res.put("downloading", downloading);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Failed to read storage info: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void getEngineStatus(PluginCall call) {
        boolean ready = isNativeLlamaLoaded();
        int cpuCores = Math.max(1, Runtime.getRuntime().availableProcessors());
        int recommendedThreads = Math.max(1, (cpuCores * 3) / 4);
        JSObject res = new JSObject();
        res.put("inferenceAvailable", ready);
        res.put("engineName", ready ? "llama.cpp (Android native)" : "none");
        res.put("cpuCores", cpuCores);
        res.put("recommendedThreads", recommendedThreads);
        res.put(
            "reason",
            ready
                ? "Offline inference ready (up to "
                    + recommendedThreads
                    + " inference threads; hardware reports "
                    + cpuCores
                    + " logical cores)."
                : "Model download & storage work offline. Native llama.cpp JNI runtime is not bundled in this APK build yet — Connect a Cloud API or local Ollama/llama-server to run cleanup."
        );
        call.resolve(res);
    }

    @PluginMethod
    public void listModels(PluginCall call) {
        try {
            File modelsDir = getSubDir("models");
            File[] files = modelsDir.listFiles();
            JSArray items = new JSArray();
            if (files != null) {
                for (File f : files) {
                    if (!f.isFile()) continue;
                    String name = f.getName();
                    if (!name.endsWith(".gguf") && !name.endsWith(".gguf.part")) continue;
                    JSObject obj = new JSObject();
                    obj.put("fileName", name);
                    obj.put("path", f.getAbsolutePath());
                    obj.put("bytes", f.length());
                    obj.put("partial", name.endsWith(".part"));
                    items.put(obj);
                }
            }
            JSObject res = new JSObject();
            res.put("modelsDir", modelsDir.getAbsolutePath());
            res.put("files", items);
            res.put("downloading", downloading);
            if (downloading) {
                res.put("activeTierId", activeTierId);
                res.put("activeFileName", activeFileName);
                res.put("activeBytesDownloaded", activeBytesDownloaded);
                res.put("activeTotalBytes", activeTotalBytes);
                res.put("activePercent", activePercent);
                res.put("activeSpeedBps", activeSpeedBps);
            }
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Failed to list local models: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        cancelRequested.set(true);
        JSObject res = new JSObject();
        res.put("cancelled", true);
        call.resolve(res);
    }

    @PluginMethod
    public void deleteModel(PluginCall call) {
        String fileName = sanitizeFileName(call.getString("fileName", ""));
        if (fileName.isEmpty()) {
            call.reject("Valid fileName is required");
            return;
        }
        File modelsDir = getSubDir("models");
        File target = new File(modelsDir, fileName);
        File partial = new File(modelsDir, fileName + ".part");
        boolean deleted = false;
        if (target.exists()) deleted = target.delete() || deleted;
        if (partial.exists()) deleted = partial.delete() || deleted;

        JSObject res = new JSObject();
        res.put("deleted", deleted);
        res.put("fileName", fileName);
        call.resolve(res);
    }

    @PluginMethod
    public void getGenerationState(PluginCall call) {
        restoreGenerationStateIfNeeded();
        call.resolve(buildGenerationStateJson());
    }

    @PluginMethod
    public void clearGenerationState(PluginCall call) {
        if (!generating) {
            genStatus = "idle";
            genPackId = "";
            genTierId = "";
            genModelName = "";
            genPhase = "";
            genTokensGenerated = 0;
            genMaxTokens = 0;
            genStartedAtMs = 0L;
            genFinishedAtMs = 0L;
            genError = "";
            genResultText = "";
            File stateFile = getGenStateFile();
            if (stateFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                stateFile.delete();
            }
        }
        JSObject res = new JSObject();
        res.put("cleared", !generating);
        call.resolve(res);
    }

    @PluginMethod
    public void cancelGeneration(PluginCall call) {
        LlamaBridge.cancel();
        JSObject res = new JSObject();
        res.put("cancelled", generating);
        call.resolve(res);
    }

    @PluginMethod
    public void downloadModel(PluginCall call) {
        if (downloading) {
            call.reject("Another model download is already in progress.");
            return;
        }

        final String tierId = call.getString("tierId", "");
        final String fileName = sanitizeFileName(call.getString("fileName", ""));
        final String rawUrl = call.getString("url", "");
        final long expectedBytes = call.hasOption("expectedBytes")
            ? Math.round(call.getDouble("expectedBytes", 0.0))
            : 0L;

        if (fileName.isEmpty() || !fileName.endsWith(".gguf")) {
            call.reject("Invalid GGUF fileName.");
            return;
        }
        if (rawUrl == null || !(rawUrl.startsWith("https://") || rawUrl.startsWith("http://"))) {
            call.reject("Valid HTTPS download URL is required.");
            return;
        }

        File modelsDir = getSubDir("models");
        final File finalFile = new File(modelsDir, fileName);
        final File partFile = new File(modelsDir, fileName + ".part");

        if (finalFile.exists() && finalFile.length() > MIN_VALID_MODEL_BYTES) {
            JSObject done = new JSObject();
            done.put("tierId", tierId);
            done.put("fileName", fileName);
            done.put("path", finalFile.getAbsolutePath());
            done.put("bytes", finalFile.length());
            done.put("alreadyExisted", true);
            call.resolve(done);
            return;
        }

        // Check free storage space with a 256 MB safety cushion
        StatFs stat = new StatFs(modelsDir.getAbsolutePath());
        long freeBytes = stat.getAvailableBytes();
        long existingPart = partFile.exists() ? partFile.length() : 0L;
        long needed = expectedBytes > existingPart ? (expectedBytes - existingPart) : 0L;
        if (needed > 0 && freeBytes < needed + (256L * 1024L * 1024L)) {
            call.reject("Not enough free storage space for this model (keep at least 256 MB free).");
            return;
        }

        downloading = true;
        cancelRequested.set(false);
        activeTierId = tierId;
        activeFileName = fileName;
        activeBytesDownloaded = existingPart;
        activeTotalBytes = expectedBytes;
        activePercent = expectedBytes > 0 ? Math.min(100.0, Math.round((existingPart * 1000.0) / expectedBytes) / 10.0) : 0.0;
        activeSpeedBps = 0L;

        downloadExecutor.execute(() -> {
            HttpURLConnection conn = null;
            InputStream in = null;
            FileOutputStream out = null;
            try {
                long resumeFrom = partFile.exists() ? partFile.length() : 0L;
                String currentUrl = rawUrl;
                int status = 0;

                for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
                    URL url = new URL(currentUrl);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(20_000);
                    conn.setReadTimeout(30_000);
                    conn.setRequestProperty("User-Agent", "JustNotes-Android/1.0");
                    if (resumeFrom > 0) {
                        conn.setRequestProperty("Range", "bytes=" + resumeFrom + "-");
                    }
                    status = conn.getResponseCode();
                    if (status == HttpURLConnection.HTTP_MOVED_PERM
                        || status == HttpURLConnection.HTTP_MOVED_TEMP
                        || status == HttpURLConnection.HTTP_SEE_OTHER
                        || status == 307
                        || status == 308) {
                        String location = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (location == null || location.isEmpty()) {
                            throw new IllegalStateException("Redirect missing Location header");
                        }
                        currentUrl = new URL(url, location).toString();
                        continue;
                    }
                    break;
                }

                boolean append = (status == HttpURLConnection.HTTP_PARTIAL && resumeFrom > 0);
                if (status != HttpURLConnection.HTTP_OK && !append) {
                    throw new IllegalStateException("Server returned HTTP " + status);
                }

                if (!append) {
                    resumeFrom = 0L;
                }

                long contentLen = -1L;
                String lenHeader = conn.getHeaderField("Content-Length");
                if (lenHeader != null) {
                    try {
                        contentLen = Long.parseLong(lenHeader.trim());
                    } catch (NumberFormatException ignored) {
                        contentLen = -1L;
                    }
                }
                long totalBytes = contentLen > 0 ? (resumeFrom + contentLen) : expectedBytes;

                in = new BufferedInputStream(conn.getInputStream(), 64 * 1024);
                out = new FileOutputStream(partFile, append);

                byte[] buf = new byte[64 * 1024];
                long downloaded = resumeFrom;
                long startMs = System.currentTimeMillis();
                long lastEmitMs = 0L;
                int read;

                while ((read = in.read(buf)) != -1) {
                    if (cancelRequested.get()) {
                        out.flush();
                        JSObject cancelEvt = new JSObject();
                        cancelEvt.put("tierId", tierId);
                        cancelEvt.put("fileName", fileName);
                        cancelEvt.put("error", "Download cancelled (partial progress saved for resume).");
                        notifyListeners("downloadError", cancelEvt);
                        call.reject("Download cancelled (partial progress saved for resume).");
                        return;
                    }
                    out.write(buf, 0, read);
                    downloaded += read;

                    long now = System.currentTimeMillis();
                    if (now - lastEmitMs >= 250 || (totalBytes > 0 && downloaded >= totalBytes)) {
                        lastEmitMs = now;
                        double elapsedSec = Math.max(0.1, (now - startMs) / 1000.0);
                        long speedBps = Math.round((downloaded - resumeFrom) / elapsedSec);
                        double pct = totalBytes > 0
                            ? Math.min(100.0, (downloaded * 100.0) / totalBytes)
                            : 0.0;
                        double roundedPct = Math.round(pct * 10.0) / 10.0;
                        activeBytesDownloaded = downloaded;
                        activeTotalBytes = totalBytes;
                        activePercent = roundedPct;
                        activeSpeedBps = speedBps;
                        JSObject progress = new JSObject();
                        progress.put("tierId", tierId);
                        progress.put("fileName", fileName);
                        progress.put("bytesDownloaded", downloaded);
                        progress.put("totalBytes", totalBytes);
                        progress.put("percent", roundedPct);
                        progress.put("speedBps", speedBps);
                        notifyListeners("downloadProgress", progress);
                    }
                }

                out.flush();
                out.getFD().sync();
                out.close();
                out = null;

                if (downloaded < MIN_VALID_MODEL_BYTES) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                    throw new IllegalStateException("Downloaded file is unexpectedly small (" + downloaded + " bytes).");
                }
                if (finalFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    finalFile.delete();
                }
                if (!partFile.renameTo(finalFile)) {
                    throw new IllegalStateException("Failed to finalize downloaded model file.");
                }

                JSObject done = new JSObject();
                done.put("tierId", tierId);
                done.put("fileName", fileName);
                done.put("path", finalFile.getAbsolutePath());
                done.put("bytes", finalFile.length());
                done.put("alreadyExisted", false);
                notifyListeners("downloadComplete", done);
                call.resolve(done);
            } catch (Exception e) {
                JSObject errEvt = new JSObject();
                errEvt.put("tierId", tierId);
                errEvt.put("fileName", fileName);
                errEvt.put("error", e.getMessage() != null ? e.getMessage() : "Download failed");
                notifyListeners("downloadError", errEvt);
                call.reject("Model download failed: " + e.getMessage(), e);
            } finally {
                downloading = false;
                activeTierId = "";
                activeFileName = "";
                activeBytesDownloaded = 0L;
                activeTotalBytes = 0L;
                activePercent = 0.0;
                activeSpeedBps = 0L;
                if (in != null) {
                    try { in.close(); } catch (Exception ignored) {}
                }
                if (out != null) {
                    try { out.close(); } catch (Exception ignored) {}
                }
                if (conn != null) {
                    try { conn.disconnect(); } catch (Exception ignored) {}
                }
            }
        });
    }

    @PluginMethod
    public void generateNotes(PluginCall call) {
        if (generating) {
            call.reject("Local AI is already generating notes. Please wait or cancel the active run.");
            return;
        }

        final String modelPath = call.getString("modelPath", "");
        final String systemPrompt = call.getString("systemPrompt", "");
        final String userPrompt = call.getString("userPrompt", "");
        final int maxTokens = call.getInt("maxTokens", 1280);
        final int contextSize = call.getInt("contextSize", 3072);
        final String packId = call.getString("packId", "");
        final String tierId = call.getString("tierId", "");
        final String modelName = call.getString("modelName", "");

        if (modelPath == null || modelPath.isEmpty()) {
            call.reject("modelPath is required");
            return;
        }
        File modelFile = new File(modelPath);
        if (!modelFile.exists() || modelFile.length() < MIN_VALID_MODEL_BYTES) {
            call.reject("Model file not found on device. Please download it first.");
            return;
        }

        if (!isNativeLlamaLoaded()) {
            call.reject(
                "Offline llama.cpp runtime is not bundled in this APK yet. Use Cloud API or a local Ollama/llama-server until native inference is enabled."
            );
            return;
        }

        // Preflight free-RAM check so critically low memory fails cleanly instead of LMK killing the app.
        try {
            ActivityManager am = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
            if (am != null) {
                ActivityManager.MemoryInfo info = new ActivityManager.MemoryInfo();
                am.getMemoryInfo(info);
                long availMb = info.availMem / (1024L * 1024L);
                if (info.lowMemory || availMb < MIN_AVAIL_RAM_MB_HARD_FLOOR) {
                    call.reject(
                        "Not enough free RAM right now ("
                            + availMb
                            + " MB available). Close background apps or switch to the Small model tier, then try again."
                    );
                    return;
                }
            }
        } catch (Throwable ignored) {
            // Continue if ActivityManager cannot be queried
        }

        final boolean trackState = packId != null && !packId.isEmpty();
        generating = true;
        genStatus = "running";
        genPackId = trackState ? packId : "";
        genTierId = tierId != null ? tierId : "";
        genModelName = modelName != null ? modelName : "";
        genPhase = "loading";
        genTokensGenerated = 0;
        genMaxTokens = maxTokens;
        genStartedAtMs = System.currentTimeMillis();
        genFinishedAtMs = 0L;
        genError = "";
        genResultText = "";
        lastProgressEmitMs = 0L;
        if (trackState) {
            persistGenerationState();
        }

        inferenceExecutor.execute(() -> {
            PowerManager.WakeLock wakeLock = null;
            try {
                try {
                    PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
                    if (pm != null) {
                        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "JustNotes:LocalInference");
                        wakeLock.setReferenceCounted(false);
                        wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
                    }
                } catch (Throwable ignored) {
                    wakeLock = null;
                }

                LlamaBridge.setProgressListener((tokensDone, maxTok, phase) -> {
                    genTokensGenerated = tokensDone;
                    if (maxTok > 0) genMaxTokens = maxTok;
                    if (phase != null && !phase.isEmpty()) genPhase = phase;
                    long now = System.currentTimeMillis();
                    if (now - lastProgressEmitMs >= 300 || tokensDone == 0 || tokensDone == maxTok) {
                        lastProgressEmitMs = now;
                        if (trackState) {
                            notifyListeners("generationProgress", buildGenerationStateJson());
                        }
                    }
                });

                String text = LlamaBridge.generate(
                    modelPath,
                    systemPrompt,
                    userPrompt,
                    maxTokens,
                    contextSize
                );
                String safeText = text != null ? text : "";

                generating = false;
                genStatus = "completed";
                genPhase = "done";
                genFinishedAtMs = System.currentTimeMillis();
                genResultText = trackState ? safeText : "";
                genError = "";
                if (trackState) {
                    persistGenerationState();
                    notifyListeners("generationComplete", buildGenerationStateJson());
                }

                JSObject res = new JSObject();
                res.put("text", safeText);
                call.resolve(res);
            } catch (Throwable t) {
                Throwable root = t.getCause() != null ? t.getCause() : t;
                String rawMsg = root.getMessage();
                String msg = (rawMsg != null && !rawMsg.isEmpty())
                    ? rawMsg
                    : root.getClass().getSimpleName();
                boolean wasCancelled = msg.toLowerCase().contains("cancelled");

                generating = false;
                genStatus = wasCancelled ? "cancelled" : "error";
                genPhase = wasCancelled ? "cancelled" : "error";
                genFinishedAtMs = System.currentTimeMillis();
                genError = msg;
                genResultText = "";
                if (trackState) {
                    persistGenerationState();
                    notifyListeners("generationError", buildGenerationStateJson());
                }

                call.reject(
                    wasCancelled ? "Local generation cancelled." : ("Local inference failed: " + msg),
                    t instanceof Exception ? (Exception) t : new RuntimeException(msg, t)
                );
            } finally {
                LlamaBridge.setProgressListener(null);
                if (wakeLock != null && wakeLock.isHeld()) {
                    try { wakeLock.release(); } catch (Throwable ignored) {}
                }
                if (generating) {
                    generating = false;
                }
            }
        });
    }
}
