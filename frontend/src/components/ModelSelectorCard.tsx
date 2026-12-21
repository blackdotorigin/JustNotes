import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Cpu,
  Download,
  HardDrive,
  Info,
  Loader2,
  Lock,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  X,
  Zap
} from "lucide-react";
import { detectDeviceRam, type DeviceRamInfo } from "../lib/deviceRam";
import {
  cancelLocalModelDownload,
  deleteLocalModel,
  downloadLocalModel,
  getLocalEngineStatus,
  getLocalModelsState,
  getLocalStorageInfo,
  subscribeDownloadProgress,
  type LocalEngineStatus,
  type LocalModelFileInfo,
  type LocalStorageInfo,
  type ModelDownloadProgress
} from "../lib/localAi";
import {
  formatBytes,
  getLockReason,
  getModelTierById,
  getRecommendedTierId,
  isModelTierLocked,
  MODEL_TIERS,
  OCR_ENGINE_SPEC,
  OS_OVERHEAD_GB,
  readPreferLocalAi,
  readSavedModelTier,
  resolveSafeModelTier,
  saveModelTier,
  savePreferLocalAi,
  type ModelTierId,
  type ModelTierSpec
} from "../lib/modelTiers";

interface Props {
  selectedTier?: ModelTierId;
  onSelectTier?: (tier: ModelTierId) => void;
  compact?: boolean;
}

const PREVIEW_RAM_OPTIONS = [3, 4, 6, 8];

export const ModelSelectorCard: React.FC<Props> = ({
  selectedTier: controlledTier,
  onSelectTier,
  compact = false
}) => {
  const [deviceInfo, setDeviceInfo] = useState<DeviceRamInfo>({
    tierGb: 4,
    rawTotalGb: 4,
    availMb: null,
    isLowRamDevice: false,
    source: "estimated"
  });
  const [previewRamGb, setPreviewRamGb] = useState<number | null>(null);
  const [showPreviewControls, setShowPreviewControls] = useState(false);
  const [internalTier, setInternalTier] = useState<ModelTierId>(() => readSavedModelTier() ?? "medium");
  const [preferLocal, setPreferLocal] = useState<boolean>(() => readPreferLocalAi());
  const [shakingTier, setShakingTier] = useState<ModelTierId | null>(null);
  const [notice, setNotice] = useState<{ kind: "err" | "ok" | "info"; text: string } | null>(null);

  const [engineStatus, setEngineStatus] = useState<LocalEngineStatus | null>(null);
  const [storageInfo, setStorageInfo] = useState<LocalStorageInfo | null>(null);
  const [localFiles, setLocalFiles] = useState<Record<string, LocalModelFileInfo>>({});
  const [downloadingTier, setDownloadingTier] = useState<ModelTierId | null>(null);
  const [progress, setProgress] = useState<ModelDownloadProgress | null>(null);

  const shakeTimerRef = useRef<number | null>(null);

  const refreshLocalState = useCallback(async () => {
    const [status, storage, modelsState] = await Promise.all([
      getLocalEngineStatus(),
      getLocalStorageInfo(),
      getLocalModelsState()
    ]);
    setEngineStatus(status);
    setStorageInfo(storage);
    setLocalFiles(modelsState.files);
    if (modelsState.downloading && modelsState.activeTierId) {
      setDownloadingTier(modelsState.activeTierId);
      if (modelsState.activeProgress) {
        setProgress(modelsState.activeProgress);
      }
    } else if (!modelsState.downloading) {
      setDownloadingTier(null);
      setProgress(null);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;

    void detectDeviceRam().then((info) => {
      if (!active) return;
      setDeviceInfo(info);
      const safe = resolveSafeModelTier(
        controlledTier ?? readSavedModelTier(),
        info.tierGb,
        info.isLowRamDevice
      );
      setInternalTier(safe);
      saveModelTier(safe);
      onSelectTier?.(safe);
    });

    void refreshLocalState();
    void subscribeDownloadProgress(
      (evt) => {
        if (!active) return;
        setProgress(evt);
        if (evt.tierId === "small" || evt.tierId === "medium" || evt.tierId === "high") {
          setDownloadingTier(evt.tierId);
        }
      },
      (doneEvt) => {
        if (!active) return;
        setDownloadingTier(null);
        setProgress(null);
        if (doneEvt.fileName) {
          setNotice({
            kind: "ok",
            text: `${doneEvt.fileName} downloaded successfully (${formatBytes(doneEvt.bytes ?? 0)}).`
          });
        }
        void refreshLocalState();
      },
      (errEvt) => {
        if (!active) return;
        setDownloadingTier(null);
        setProgress(null);
        setNotice({
          kind: "err",
          text: errEvt.error || "Model download failed."
        });
        void refreshLocalState();
      }
    ).then((fn) => {
      if (active) {
        unsubscribe = fn;
      } else {
        fn();
      }
    });

    return () => {
      active = false;
      unsubscribe?.();
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
      }
    };
    // Intentionally run once on mount to detect hardware RAM & local storage
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const effectiveRamGb = previewRamGb ?? deviceInfo.tierGb;
  const effectiveLowRam = previewRamGb !== null ? previewRamGb <= 3 : deviceInfo.isLowRamDevice;
  const recommendedId = getRecommendedTierId(effectiveRamGb, effectiveLowRam);

  const activeTierId = useMemo(
    () => resolveSafeModelTier(controlledTier ?? internalTier, effectiveRamGb, effectiveLowRam),
    [controlledTier, internalTier, effectiveRamGb, effectiveLowRam]
  );

  const activeSpec = getModelTierById(activeTierId);

  // If RAM preview drops below the active tier's requirement, snap to highest safe tier
  useEffect(() => {
    const current = controlledTier ?? internalTier;
    const spec = getModelTierById(current);
    if (isModelTierLocked(spec, effectiveRamGb, effectiveLowRam)) {
      const safe = resolveSafeModelTier(current, effectiveRamGb, effectiveLowRam);
      setInternalTier(safe);
      if (previewRamGb === null) {
        saveModelTier(safe);
      }
      onSelectTier?.(safe);
    }
  }, [effectiveRamGb, effectiveLowRam, controlledTier, internalTier, previewRamGb, onSelectTier]);

  const osPct = Math.min(100, (OS_OVERHEAD_GB / effectiveRamGb) * 100);
  const modelPct = Math.min(100 - osPct, (activeSpec.activeRamGb / effectiveRamGb) * 100);
  const freeGb = Math.max(0, effectiveRamGb - OS_OVERHEAD_GB - activeSpec.activeRamGb);

  const sourceLabel =
    previewRamGb !== null
      ? "Preview"
      : deviceInfo.source === "android-native"
      ? "Detected"
      : deviceInfo.source === "browser"
      ? "Browser est."
      : "Estimated";

  const triggerShake = (tier: ModelTierSpec, reason: string) => {
    setShakingTier(tier.id);
    setNotice({ kind: "err", text: reason });
    if (shakeTimerRef.current !== null) {
      window.clearTimeout(shakeTimerRef.current);
    }
    shakeTimerRef.current = window.setTimeout(() => {
      setShakingTier(null);
    }, 450);
  };

  const handleSelect = (tier: ModelTierSpec) => {
    const locked = isModelTierLocked(tier, effectiveRamGb, effectiveLowRam);
    if (locked) {
      const reason = getLockReason(tier, effectiveRamGb, effectiveLowRam);
      if (reason) triggerShake(tier, reason);
      return;
    }
    setNotice(null);
    setInternalTier(tier.id);
    if (previewRamGb === null) {
      saveModelTier(tier.id);
    }
    onSelectTier?.(tier.id);
  };

  const handleTogglePreferLocal = (next: boolean) => {
    setPreferLocal(next);
    savePreferLocalAi(next);
  };

  const handleDownload = async (tier: ModelTierSpec, e: React.MouseEvent) => {
    e.stopPropagation();
    const locked = isModelTierLocked(tier, effectiveRamGb, effectiveLowRam);
    if (locked) {
      const reason = getLockReason(tier, effectiveRamGb, effectiveLowRam);
      if (reason) triggerShake(tier, reason);
      return;
    }
    if (downloadingTier) return;

    setDownloadingTier(tier.id);
    setProgress({
      tierId: tier.id,
      fileName: tier.fileName,
      bytesDownloaded: localFiles[`${tier.fileName}.part`]?.bytes ?? 0,
      totalBytes: tier.expectedBytes,
      percent: 0,
      speedBps: 0
    });
    setNotice({ kind: "info", text: `Downloading ${tier.modelName} (${tier.quantization})…` });

    try {
      const saved = await downloadLocalModel(tier);
      setLocalFiles((prev) => {
        const next = { ...prev };
        delete next[`${tier.fileName}.part`];
        next[saved.fileName] = saved;
        return next;
      });
      setInternalTier(tier.id);
      if (previewRamGb === null) saveModelTier(tier.id);
      onSelectTier?.(tier.id);
      setNotice({
        kind: "ok",
        text: `${tier.modelName} downloaded (${formatBytes(saved.bytes)}) into app storage.`
      });
      void refreshLocalState();
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Model download failed."
      });
      void refreshLocalState();
    } finally {
      setDownloadingTier(null);
      setProgress(null);
    }
  };

  const handleCancelDownload = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await cancelLocalModelDownload();
  };

  const handleDelete = async (tier: ModelTierSpec, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await deleteLocalModel(tier.fileName);
      setNotice({ kind: "info", text: `Removed ${tier.modelName} from device storage.` });
      await refreshLocalState();
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Failed to delete model."
      });
    }
  };

  const renderTierIcon = (id: ModelTierId) => {
    if (id === "small") return <Zap size={16} />;
    if (id === "medium") return <Cpu size={16} />;
    return <Sparkles size={16} />;
  };

  return (
    <div className={`model-selector-card ${compact ? "is-compact" : ""}`}>
      <div className="model-selector-head">
        <div className="model-selector-title-wrap">
          <div className="model-selector-eyebrow">
            <Smartphone size={13} />
            <span>On-Device AI Model</span>
          </div>
          <h4 className="model-selector-heading">Choose accuracy for your phone</h4>
        </div>

        <div className="model-ram-pill-group">
          <span
            className={`model-ram-pill ${effectiveRamGb <= 3 ? "is-low" : effectiveRamGb >= 6 ? "is-high" : ""}`}
            title={
              deviceInfo.availMb !== null && previewRamGb === null
                ? `${deviceInfo.rawTotalGb.toFixed(2)} GB total · ${Math.round(deviceInfo.availMb)} MB free now`
                : `${sourceLabel} device memory`
            }
          >
            <ShieldCheck size={13} />
            <span>{effectiveRamGb} GB RAM</span>
            <small>{sourceLabel}</small>
          </span>
          <button
            type="button"
            className={`model-preview-toggle ${showPreviewControls ? "is-open" : ""}`}
            onClick={() => setShowPreviewControls((prev) => !prev)}
            title="Preview RAM lockout for other phones"
            aria-label="Preview RAM lockout for other phones"
          >
            <SlidersHorizontal size={13} />
          </button>
        </div>
      </div>

      {storageInfo && (
        <div className="model-storage-line">
          <span>
            <HardDrive size={12} /> App storage: <strong>{formatBytes(storageInfo.freeBytes)}</strong> free
          </span>
          <span className="model-storage-path" title={storageInfo.modelsDir}>
            {engineStatus?.recommendedThreads && engineStatus?.cpuCores
              ? `${engineStatus.recommendedThreads}/${engineStatus.cpuCores} threads (75%)`
              : "Dynamic sandbox (justnotes/models)"}
          </span>
        </div>
      )}

      {engineStatus && !engineStatus.inferenceAvailable && (
        <div className="model-engine-banner">
          <Info size={13} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{engineStatus.reason}</span>
        </div>
      )}

      {showPreviewControls && (
        <div className="model-preview-bar">
          <span className="model-preview-label">Test RAM lockout:</span>
          <div className="model-preview-pills">
            <button
              type="button"
              className={`model-preview-chip ${previewRamGb === null ? "is-active" : ""}`}
              onClick={() => {
                setPreviewRamGb(null);
                setNotice(null);
              }}
            >
              Auto ({deviceInfo.tierGb}G)
            </button>
            {PREVIEW_RAM_OPTIONS.map((gb) => (
              <button
                key={gb}
                type="button"
                className={`model-preview-chip ${previewRamGb === gb ? "is-active" : ""}`}
                onClick={() => {
                  setPreviewRamGb(gb);
                  setNotice(null);
                }}
              >
                {gb} GB
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="ram-meter" aria-label={`Estimated RAM usage for ${activeSpec.label} model`}>
        <div className="ram-meter-top">
          <span>Estimated active memory</span>
          <strong>
            {(OS_OVERHEAD_GB + activeSpec.activeRamGb).toFixed(1)} / {effectiveRamGb} GB
            <span className="ram-meter-free"> · {freeGb.toFixed(1)} GB headroom</span>
          </strong>
        </div>
        <div className="ram-meter-track">
          <div
            className="ram-meter-seg is-os"
            style={{ width: `${osPct}%` }}
            title={`OS + UI (~${OS_OVERHEAD_GB.toFixed(1)} GB)`}
          />
          <div
            className={`ram-meter-seg is-model is-tier-${activeSpec.id}`}
            style={{ width: `${modelPct}%` }}
            title={`${activeSpec.modelName} (~${activeSpec.activeRamGb.toFixed(1)} GB)`}
          />
        </div>
        <div className="ram-meter-legend">
          <span><i className="legend-dot is-os" /> OS & UI</span>
          <span><i className={`legend-dot is-model is-tier-${activeSpec.id}`} /> {activeSpec.modelName}</span>
          <span><i className="legend-dot is-free" /> Free buffer</span>
        </div>
      </div>

      <div className="model-tier-grid" role="radiogroup" aria-label="On-device model accuracy tier">
        {MODEL_TIERS.map((tier, idx) => {
          const locked = isModelTierLocked(tier, effectiveRamGb, effectiveLowRam);
          const selected = activeTierId === tier.id;
          const recommended = recommendedId === tier.id;
          const lockReason = getLockReason(tier, effectiveRamGb, effectiveLowRam);
          const isShaking = shakingTier === tier.id;

          const fileInfo = localFiles[tier.fileName];
          const partialInfo = localFiles[`${tier.fileName}.part`];
          const isDownloaded = Boolean(fileInfo && !fileInfo.partial);
          const isDownloadingThis = downloadingTier === tier.id;
          const pct = isDownloadingThis && progress ? progress.percent : 0;

          return (
            <div
              key={tier.id}
              role="radio"
              tabIndex={locked ? -1 : 0}
              aria-checked={selected}
              aria-disabled={locked}
              className={[
                "model-tier-option",
                `is-tier-${tier.id}`,
                selected ? "is-selected" : "",
                locked ? "is-locked" : "",
                isShaking ? "is-shaking" : ""
              ]
                .filter(Boolean)
                .join(" ")}
              style={{ animationDelay: `${idx * 55}ms` }}
              onClick={() => handleSelect(tier)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  handleSelect(tier);
                }
              }}
            >
              <div className="model-tier-top">
                <span className={`model-tier-icon is-tier-${tier.id}`}>
                  {locked ? <Lock size={15} /> : renderTierIcon(tier.id)}
                </span>

                <div className="model-tier-heading-col">
                  <div className="model-tier-name-row">
                    <span className="model-tier-name">{tier.label}</span>
                    <span className={`model-tier-acc-badge is-tier-${tier.id}`}>
                      {tier.accuracyLabel}
                    </span>
                    {recommended && !locked && (
                      <span className="model-tier-rec-badge">Recommended</span>
                    )}
                    {isDownloaded && (
                      <span className="model-tier-downloaded-badge">
                        <Check size={10} /> Downloaded
                      </span>
                    )}
                    {locked && (
                      <span className="model-tier-lock-badge">
                        <Lock size={10} /> {tier.minRamGb} GB+
                      </span>
                    )}
                  </div>
                  <div className="model-tier-meta">
                    <span>{tier.modelName}</span>
                    <span>·</span>
                    <span>{tier.paramsLabel}</span>
                    <span>·</span>
                    <span>{tier.quantization}</span>
                  </div>
                </div>

                <span className={`model-tier-radio ${selected ? "is-checked" : ""}`}>
                  {selected ? <Check size={12} /> : null}
                </span>
              </div>

              <p className="model-tier-summary">{tier.summary}</p>

              <div className="model-tier-specs-row">
                <div className="model-tier-specs">
                  <span>
                    <HardDrive size={11} />{" "}
                    {isDownloaded ? formatBytes(fileInfo.bytes) : `${tier.downloadSizeGb} GB`}
                  </span>
                  <span>
                    <Cpu size={11} /> ~{tier.activeRamGb} GB RAM
                  </span>
                  <span>Min {tier.minRamGb} GB</span>
                </div>

                {!locked && (
                  <div className="model-tier-actions">
                    {isDownloadingThis ? (
                      <button
                        type="button"
                        className="model-action-btn is-cancel"
                        onClick={(e) => void handleCancelDownload(e)}
                      >
                        <X size={12} /> Cancel
                      </button>
                    ) : isDownloaded ? (
                      <button
                        type="button"
                        className="model-action-btn is-delete"
                        onClick={(e) => void handleDelete(tier, e)}
                        title={`Delete ${tier.fileName}`}
                      >
                        <Trash2 size={12} /> Delete
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="model-action-btn is-download"
                        disabled={downloadingTier !== null || !engineStatus?.nativePluginAvailable}
                        onClick={(e) => void handleDownload(tier, e)}
                        title={
                          engineStatus?.nativePluginAvailable
                            ? `Download ${tier.fileName}`
                            : "Open JustNotes Android app to download"
                        }
                      >
                        <Download size={12} />{" "}
                        {partialInfo ? "Resume" : "Download"}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {isDownloadingThis && progress && (
                <div className="model-download-progress">
                  <div className="model-download-bar">
                    <div
                      className="model-download-fill"
                      style={{ width: `${Math.min(100, Math.max(2, pct))}%` }}
                    />
                  </div>
                  <div className="model-download-meta">
                    <span>
                      <Loader2 size={11} className="spin" /> {pct.toFixed(1)}% ·{" "}
                      {formatBytes(progress.bytesDownloaded)} /{" "}
                      {formatBytes(progress.totalBytes || tier.expectedBytes)}
                    </span>
                    <span>
                      {progress.speedBps > 0 ? `${formatBytes(progress.speedBps)}/s` : "Connecting…"}
                    </span>
                  </div>
                </div>
              )}

              {locked && lockReason && (
                <div className="model-tier-lock-msg">
                  <AlertTriangle size={12} />
                  <span>{lockReason}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <label className="model-prefer-local-row">
        <input
          type="checkbox"
          checked={preferLocal}
          onChange={(e) => handleTogglePreferLocal(e.target.checked)}
        />
        <span>
          <strong>Use on-device model by default</strong> when pressing “Clean notes with AI”
          (falls back to Cloud API if not downloaded or unavailable)
        </span>
      </label>

      {notice && (
        <div
          className={`model-lock-toast is-${notice.kind}`}
          role={notice.kind === "err" ? "alert" : "status"}
        >
          {notice.kind === "err" ? (
            <AlertTriangle size={13} />
          ) : notice.kind === "ok" ? (
            <Check size={13} />
          ) : (
            <Info size={13} />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      <div className="model-ocr-footnote">
        <strong>OCR:</strong> {OCR_ENGINE_SPEC.name} ({OCR_ENGINE_SPEC.ramLabel}, {OCR_ENGINE_SPEC.languages})
        <span> — {OCR_ENGINE_SPEC.note}</span>
      </div>
    </div>
  );
};
