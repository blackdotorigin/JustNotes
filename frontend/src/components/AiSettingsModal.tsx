import React, { useEffect, useState } from "react";
import { Check, Loader2, Sparkles, X } from "lucide-react";
import { detectAiModel, fetchAiSettings, saveAiSettings, testAiSettings } from "../api";
import type { AiSettings } from "../types";

interface Props {
  onClose: () => void;
  onSaved: (settings: AiSettings) => void;
}

const PRESETS: {
  id: string;
  label: string;
  base_url: string;
  model: string;
  needsKey: boolean;
  hint: string;
}[] = [
  {
    id: "gemini",
    label: "Google Gemini (Free Tier)",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "",
    needsKey: true,
    hint: "Get a free key from Google AI Studio (aistudio.google.com). Best model is auto-detected from your key."
  },
  {
    id: "groq",
    label: "Groq (Free Tier, Fast)",
    base_url: "https://api.groq.com/openai/v1",
    model: "",
    needsKey: true,
    hint: "Get a free key from console.groq.com. Best model is auto-detected from your key."
  },
  {
    id: "openrouter",
    label: "OpenRouter (:free models)",
    base_url: "https://openrouter.ai/api/v1",
    model: "",
    needsKey: true,
    hint: "Get a free key from openrouter.ai. Best model is auto-detected."
  },
  {
    id: "ollama",
    label: "Local Ollama (Offline, $0)",
    base_url: "http://127.0.0.1:11434/v1",
    model: "",
    needsKey: false,
    hint: "Runs locally via Ollama or llama-server (no API key needed)."
  },
  {
    id: "openai",
    label: "OpenAI",
    base_url: "https://api.openai.com/v1",
    model: "",
    needsKey: true,
    hint: "Use your personal OpenAI API key. Best model is auto-detected."
  },
  {
    id: "custom",
    label: "Custom OpenAI-compatible",
    base_url: "",
    model: "",
    needsKey: false,
    hint: "Any server implementing POST /v1/chat/completions."
  }
];

export const AiSettingsModal: React.FC<Props> = ({ onClose, onSaved }) => {
  const [provider, setProvider] = useState("gemini");
  const [baseUrl, setBaseUrl] = useState(PRESETS[0].base_url);
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [hasStoredKey, setHasStoredKey] = useState(false);
  const [maskedKey, setMaskedKey] = useState("");
  const [autoClean, setAutoClean] = useState(true);

  const [detecting, setDetecting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    fetchAiSettings()
      .then((s) => {
        setProvider(s.provider || "gemini");
        setBaseUrl(s.base_url);
        setModel(s.model);
        setHasStoredKey(s.has_api_key);
        setMaskedKey(s.api_key_masked);
        setAutoClean(s.auto_clean_on_import);
      })
      .catch(() => null);
  }, []);

  const currentPreset = PRESETS.find((p) => p.id === provider) ?? PRESETS[5];

  const handlePresetChange = (nextId: string) => {
    setProvider(nextId);
    setStatusMsg(null);
    const p = PRESETS.find((x) => x.id === nextId);
    if (p && p.id !== "custom") {
      setBaseUrl(p.base_url);
      setModel(p.model);
    }
  };

  const handleDetectModel = async () => {
    setDetecting(true);
    setStatusMsg(null);
    try {
      const res = await detectAiModel({
        provider,
        base_url: baseUrl,
        api_key: apiKey || undefined
      });
      if (res.ok && res.model) {
        setModel(res.model);
        setStatusMsg({ ok: true, text: `Auto-detected model: ${res.model}` });
      } else {
        setStatusMsg({ ok: false, text: res.error ?? "Could not detect a model" });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : "Auto-detect failed" });
    } finally {
      setDetecting(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setStatusMsg(null);
    try {
      const res = await testAiSettings({
        provider,
        base_url: baseUrl,
        model,
        api_key: apiKey || undefined
      });
      if (res.ok) {
        const picked = res.model ?? model;
        if (!model.trim() && picked) {
          setModel(picked);
        }
        setStatusMsg({ ok: true, text: `Connected using ${picked} (${res.reply ?? "OK"})` });
      } else {
        setStatusMsg({ ok: false, text: res.error ?? "Connection failed" });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : "Test failed" });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    try {
      const saved = await saveAiSettings({
        provider,
        base_url: baseUrl,
        model,
        api_key: apiKey || undefined,
        auto_clean_on_import: autoClean
      });
      onSaved(saved);
      onClose();
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : "Failed to save" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal-card"
        onSubmit={handleSave}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h3 style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={16} /> Connect Personal AI
          </h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <p style={{ margin: "0 0 14px", fontSize: "0.84rem", color: "var(--ink-secondary)" }}>
            Link your API key once and JustNotes automatically picks the best model and turns OCR +
            video into clean textbook notes in <strong>one single request</strong>. Your key is
            stored securely inside your workspace configuration.
          </p>

          <div className="field">
            <label htmlFor="ai-provider">Provider</label>
            <select
              id="ai-provider"
              value={provider}
              onChange={(e) => handlePresetChange(e.target.value)}
            >
              {PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            <small style={{ color: "var(--ink-muted)", fontSize: "0.76rem" }}>
              {currentPreset.hint}
            </small>
          </div>

          <div className="field">
            <label htmlFor="ai-base-url">OpenAI-Compatible Base URL</label>
            <input
              id="ai-base-url"
              type="text"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://generativelanguage.googleapis.com/v1beta/openai"
              required
            />
          </div>

          <div className="field">
            <label htmlFor="ai-model" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span>Model <span style={{ color: "var(--ink-muted)", fontWeight: 400 }}>(optional — auto-detected)</span></span>
              <button
                type="button"
                className="subtle-btn"
                style={{ padding: "2px 8px", fontSize: "0.74rem" }}
                onClick={() => void handleDetectModel()}
                disabled={detecting}
              >
                {detecting ? "Detecting..." : "Auto-detect"}
              </button>
            </label>
            <input
              id="ai-model"
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="Leave blank to auto-detect best model from API key"
            />
          </div>

          <div className="field">
            <label htmlFor="ai-key">
              API Key {currentPreset.needsKey ? "" : "(optional for local)"}{" "}
              {hasStoredKey && (
                <span style={{ color: "var(--ok)", fontWeight: 400 }}>
                  · saved ({maskedKey})
                </span>
              )}
            </label>
            <input
              id="ai-key"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={hasStoredKey ? "Leave blank to keep saved key" : "Paste your API key..."}
            />
          </div>

          <label className="check-row" style={{ marginTop: 4, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={autoClean}
              onChange={(e) => setAutoClean(e.target.checked)}
            />
            <span>Automatically generate clean notes after every video</span>
          </label>

          {statusMsg && (
            <div
              className="ai-status-msg"
              style={{
                marginTop: 12,
                padding: "8px 10px",
                borderRadius: 6,
                fontSize: "0.81rem",
                background: statusMsg.ok ? "var(--ok-soft)" : "var(--err-soft)",
                color: statusMsg.ok ? "var(--ok)" : "var(--err)"
              }}
            >
              {statusMsg.ok ? <Check size={13} style={{ verticalAlign: -2, marginRight: 5 }} /> : null}
              {statusMsg.text}
            </div>
          )}
        </div>

        <div className="modal-foot" style={{ justifyContent: "space-between" }}>
          <button type="button" className="subtle-btn" onClick={() => void handleTest()} disabled={testing}>
            {testing ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
            {testing ? "Testing..." : "Test Connection"}
          </button>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="subtle-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="accent-btn" disabled={saving}>
              {saving ? "Saving..." : "Save Settings"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
