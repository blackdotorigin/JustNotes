import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Cpu,
  HardDrive,
  Lock,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Zap
} from "lucide-react";
import { detectDeviceRam, type DeviceRamInfo } from "../lib/deviceRam";
import {
  getLockReason,
  getModelTierById,
  getRecommendedTierId,
  isModelTierLocked,
  MODEL_TIERS,
  OCR_ENGINE_SPEC,
  OS_OVERHEAD_GB,
  readSavedModelTier,
  resolveSafeModelTier,
  saveModelTier,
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
  const [shakingTier, setShakingTier] = useState<ModelTierId | null>(null);
  const [lockNotice, setLockNotice] = useState<string | null>(null);
  const shakeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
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
    return () => {
      active = false;
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
      }
    };
    // Intentionally run once on mount to detect hardware RAM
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

  // If the user switches the RAM preview lower, automatically snap off any locked tier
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
    setLockNotice(reason);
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
    setLockNotice(null);
    setInternalTier(tier.id);
    if (previewRamGb === null) {
      saveModelTier(tier.id);
    }
    onSelectTier?.(tier.id);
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

      {showPreviewControls && (
        <div className="model-preview-bar">
          <span className="model-preview-label">Test RAM lockout:</span>
          <div className="model-preview-pills">
            <button
              type="button"
              className={`model-preview-chip ${previewRamGb === null ? "is-active" : ""}`}
              onClick={() => {
                setPreviewRamGb(null);
                setLockNotice(null);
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
                  setLockNotice(null);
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
            title={`Android + UI (~${OS_OVERHEAD_GB.toFixed(1)} GB)`}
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

          return (
            <button
              key={tier.id}
              type="button"
              role="radio"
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

              <div className="model-tier-specs">
                <span>
                  <HardDrive size={11} /> {tier.downloadSizeGb} GB download
                </span>
                <span>
                  <Cpu size={11} /> ~{tier.activeRamGb} GB RAM
                </span>
                <span>Min {tier.minRamGb} GB phone</span>
              </div>

              {locked && lockReason && (
                <div className="model-tier-lock-msg">
                  <AlertTriangle size={12} />
                  <span>{lockReason}</span>
                </div>
              )}
            </button>
          );
        })}
      </div>

      {lockNotice && (
        <div className="model-lock-toast" role="alert">
          <Lock size={13} />
          <span>{lockNotice}</span>
        </div>
      )}

      <div className="model-ocr-footnote">
        <strong>OCR:</strong> {OCR_ENGINE_SPEC.name} ({OCR_ENGINE_SPEC.ramLabel}, {OCR_ENGINE_SPEC.languages})
        <span> — {OCR_ENGINE_SPEC.note}</span>
      </div>
    </div>
  );
};
