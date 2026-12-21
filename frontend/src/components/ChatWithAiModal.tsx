import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Cpu,
  FileText,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
  Trash2,
  X,
  Zap
} from "lucide-react";
import {
  generateWithNativeLocalModel,
  getLocalEngineStatus,
  getLocalModelsState,
  type LocalEngineStatus
} from "../lib/localAi";
import { getModelTierById, type ModelTierId } from "../lib/modelTiers";
import type { PackDetail } from "../types";

interface Props {
  modelTier: ModelTierId;
  activePack?: PackDetail | null;
  onClose: () => void;
  onOpenAiSettings: () => void;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  modelLabel?: string;
  durationMs?: number;
  error?: boolean;
}

const QUICK_PROMPTS = [
  "Say hi in one sentence",
  "Explain recursion simply in 3 bullets",
  "Return valid JSON: {\"ok\": true, \"app\": \"JustNotes\"}"
];

const MAX_NOTE_CONTEXT_CHARS = 8_000;

export const ChatWithAiModal: React.FC<Props> = ({
  modelTier,
  activePack,
  onClose,
  onOpenAiSettings
}) => {
  const tierSpec = getModelTierById(modelTier);
  const [engineStatus, setEngineStatus] = useState<LocalEngineStatus | null>(null);
  const [modelDownloaded, setModelDownloaded] = useState(false);
  const [checking, setChecking] = useState(true);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    text: string;
    durationMs: number;
  } | null>(null);
  const [includeNote, setIncludeNote] = useState(Boolean(activePack));
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const endRef = useRef<HTMLDivElement>(null);

  const refreshStatus = useCallback(async () => {
    setChecking(true);
    try {
      const [status, modelsState] = await Promise.all([
        getLocalEngineStatus(),
        getLocalModelsState()
      ]);
      setEngineStatus(status);
      const file = modelsState.files[tierSpec.fileName];
      setModelDownloaded(Boolean(file && !file.partial));
    } finally {
      setChecking(false);
    }
  }, [tierSpec.fileName]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  const localReady = Boolean(engineStatus?.inferenceAvailable && modelDownloaded);

  const buildSystemPrompt = () => {
    const base =
      "You are JustNotes local AI assistant. Be concise, accurate, and helpful.\n/no_think";
    if (includeNote && activePack?.notes_md?.trim()) {
      const trimmed = activePack.notes_md.slice(0, MAX_NOTE_CONTEXT_CHARS);
      return `${base}\n\nActive note title: ${activePack.metadata.title}\n---\n${trimmed}\n---`;
    }
    return base;
  };

  const handleRunQuickTest = async () => {
    if (testing || sending) return;
    setTesting(true);
    setTestResult(null);
    const started = performance.now();
    try {
      const res = await generateWithNativeLocalModel({
        tierId: modelTier,
        systemPrompt: "Reply briefly with just OK.\n/no_think",
        userPrompt: "Health check: reply with OK.",
        maxTokens: 24,
        contextSize: 1024
      });
      const durationMs = Math.round(performance.now() - started);
      const reply = res.text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim() || "(empty reply)";
      setTestResult({
        ok: true,
        text: `Local AI works! Reply: "${reply}" (${(durationMs / 1000).toFixed(2)}s · ${res.modelUsed})`,
        durationMs
      });
    } catch (err) {
      const durationMs = Math.round(performance.now() - started);
      setTestResult({
        ok: false,
        text: err instanceof Error ? err.message : "Local AI test failed.",
        durationMs
      });
    } finally {
      setTesting(false);
    }
  };

  const sendMessage = async (textToSend?: string) => {
    const prompt = (textToSend ?? input).trim();
    if (!prompt || sending || testing) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: prompt
    };
    setMessages((prev) => [...prev, userMsg]);
    if (!textToSend) setInput("");
    setSending(true);

    const started = performance.now();
    try {
      const contextPrefix = messages
        .filter((m) => !m.error && (m.role === "user" || m.role === "assistant"))
        .slice(-4)
        .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`)
        .join("\n");

      const userPrompt = contextPrefix
        ? `${contextPrefix}\nUser: ${prompt}\nAssistant:`
        : prompt;

      const res = await generateWithNativeLocalModel({
        tierId: modelTier,
        systemPrompt: buildSystemPrompt(),
        userPrompt,
        maxTokens: 512,
        contextSize: modelTier === "small" ? 2048 : 3072
      });
      const durationMs = Math.round(performance.now() - started);
      const cleanReply =
        res.text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim() || "(Model returned an empty response)";

      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          content: cleanReply,
          modelLabel: res.modelUsed,
          durationMs
        }
      ]);
    } catch (err) {
      const durationMs = Math.round(performance.now() - started);
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: "assistant",
          content: err instanceof Error ? err.message : "Failed to generate reply.",
          durationMs,
          error: true
        }
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      // Ignore clipboard failures
    }
  };

  const statusText = checking
    ? "Checking local AI…"
    : localReady
    ? `${tierSpec.modelName} ready${
        engineStatus?.recommendedThreads && engineStatus?.cpuCores
          ? ` · ${engineStatus.recommendedThreads}/${engineStatus.cpuCores} inference threads configured`
          : ""
      }`
    : !engineStatus?.inferenceAvailable
    ? "Local model not ready"
    : `${tierSpec.modelName} not downloaded yet`;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card chat-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Chat with Local AI"
      >
        <div className="modal-head">
          <h3 style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <MessageSquare size={16} /> Chat with AI
          </h3>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {messages.length > 0 && (
              <button
                type="button"
                className="icon-btn"
                onClick={() => setMessages([])}
                title="Clear chat"
                aria-label="Clear chat"
              >
                <Trash2 size={15} />
              </button>
            )}
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="chat-status-bar">
          <div className={`chat-status-pill ${localReady ? "is-ready" : "is-warn"}`}>
            <Cpu size={13} />
            <span>{statusText}</span>
          </div>
          <div className="chat-status-actions">
            <button
              type="button"
              className="model-action-btn is-download"
              onClick={() => void handleRunQuickTest()}
              disabled={testing || sending || checking}
            >
              {testing ? <Loader2 size={12} className="spin" /> : <Zap size={12} />}
              {testing ? "Testing…" : "Test Local AI"}
            </button>
            {!localReady && (
              <button
                type="button"
                className="model-action-btn"
                onClick={() => {
                  onClose();
                  onOpenAiSettings();
                }}
              >
                <Sparkles size={12} /> Setup Model
              </button>
            )}
          </div>
        </div>

        {testResult && (
          <div
            className={`chat-test-result ${testResult.ok ? "is-ok" : "is-err"}`}
            role={testResult.ok ? "status" : "alert"}
          >
            {testResult.ok ? <Check size={14} /> : <AlertTriangle size={14} />}
            <span>{testResult.text}</span>
          </div>
        )}

        {activePack && (
          <label className="chat-context-toggle">
            <input
              type="checkbox"
              checked={includeNote}
              onChange={(e) => setIncludeNote(e.target.checked)}
            />
            <FileText size={13} />
            <span>
              Include current note context (<strong>{activePack.metadata.title}</strong>)
            </span>
          </label>
        )}

        <div className="chat-messages">
          {messages.length === 0 ? (
            <div className="chat-empty">
              <Cpu size={28} />
              <h4>Verify your on-device model</h4>
              <p>
                Tap <strong>Test Local AI</strong> for a quick health check, or pick a prompt below
                to chat directly with <strong>{tierSpec.modelName}</strong> offline.
              </p>
              <div className="chat-quick-chips">
                {QUICK_PROMPTS.map((qp) => (
                  <button
                    key={qp}
                    type="button"
                    className="chat-chip"
                    disabled={sending || testing}
                    onClick={() => void sendMessage(qp)}
                  >
                    {qp}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={`chat-bubble is-${m.role} ${m.error ? "is-error" : ""}`}
              >
                <div className="chat-bubble-text">{m.content}</div>
                <div className="chat-bubble-meta">
                  <span>
                    {m.role === "user"
                      ? "You"
                      : m.error
                      ? "Error"
                      : m.modelLabel || tierSpec.modelName}
                    {typeof m.durationMs === "number"
                      ? ` · ${(m.durationMs / 1000).toFixed(2)}s`
                      : ""}
                  </span>
                  {m.role === "assistant" && !m.error && (
                    <button
                      type="button"
                      className="chat-copy-btn"
                      onClick={() => void handleCopy(m.id, m.content)}
                      aria-label="Copy reply"
                    >
                      {copiedId === m.id ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
          {sending && (
            <div className="chat-bubble is-assistant is-thinking">
              <Loader2 size={14} className="spin" />
              <span>Running {tierSpec.modelName} on-device…</span>
            </div>
          )}
          <div ref={endRef} />
        </div>

        <form
          className="chat-composer"
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage();
          }}
        >
          <div className="chat-composer-field">
            <textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                localReady
                  ? `Ask ${tierSpec.modelName} anything offline…`
                  : "Test local AI or ask a question…"
              }
              aria-label="Message to AI"
              disabled={sending}
            />
            <small className="chat-composer-hint">Enter for a new line</small>
          </div>
          <button
            type="submit"
            className="accent-btn chat-send-btn"
            disabled={sending || testing || !input.trim()}
            aria-label="Send message"
          >
            {sending ? <Loader2 size={15} className="spin" /> : <Send size={15} />}
            {sending ? "Sending…" : "Send"}
          </button>
        </form>
      </div>
    </div>
  );
};
