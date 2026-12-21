import React, { useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Bookmark,
  Check,
  Eye,
  EyeOff,
  Folder,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Loader2,
  PenTool,
  Star
} from "lucide-react";
import {
  getApiBaseUrl,
  isCapacitorShell,
  loginAccount,
  registerAccount,
  setApiBaseUrl,
  setAuthToken
} from "../api";
import type { AuthUser, ThemeId } from "../types";

interface AuthPageProps {
  theme: ThemeId;
  onThemeChange: (t: ThemeId) => void;
  onAuthenticated: (user: AuthUser) => void;
}

const THEME_OPTIONS: { id: ThemeId; label: string; color: string }[] = [
  { id: "light", label: "Sage", color: "#EEF3EE" },
  { id: "paper", label: "Blush", color: "#FBE6D7" },
  { id: "nord", label: "Mist", color: "#E6EEF1" },
  { id: "dark", label: "Night", color: "#151D21" }
];

export const AuthPage: React.FC<AuthPageProps> = ({
  theme,
  onThemeChange,
  onAuthenticated
}) => {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [showServerField, setShowServerField] = useState(false);
  const [serverUrl, setServerUrl] = useState(() => getApiBaseUrl());
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const switchMode = (next: "login" | "register") => {
    setMode(next);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanEmail = email.trim();
    if (showServerField) {
      setApiBaseUrl(serverUrl);
    }
    if (isCapacitorShell() && !getApiBaseUrl()) {
      setShowServerField(true);
      setError("Please enter your JustNotes Server URL (e.g. https://justnotes-0a1s.onrender.com).");
      return;
    }
    if (!cleanEmail) {
      setError("Please enter your email address.");
      return;
    }
    if (mode === "register" && password.length < 8) {
      setError("Password must be at least 8 characters long.");
      return;
    }
    if (!password) {
      setError("Please enter your password.");
      return;
    }

    setLoading(true);
    try {
      const resp =
        mode === "login"
          ? await loginAccount({ email: cleanEmail, password })
          : await registerAccount({
              email: cleanEmail,
              password,
              display_name: displayName.trim() || undefined
            });
      setAuthToken(resp.token);
      onAuthenticated(resp.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="vn-auth-page">
      {/* Subtle floating top-right bookmark badge + theme dots */}
      <div className="vn-auth-float-bar">
        <div className="vn-theme-dots" role="group" aria-label="Color theme">
          {THEME_OPTIONS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`vn-theme-dot ${theme === t.id ? "active" : ""}`}
              style={{ background: t.color }}
              title={`${t.label} theme`}
              onClick={() => onThemeChange(t.id)}
            />
          ))}
        </div>
        <div className="vn-bookmark-orb" aria-hidden="true">
          <Bookmark size={16} fill="currentColor" />
        </div>
      </div>

      <main className="vn-auth-stage">
        {/* Left Misty Sage Editorial Note Canvas */}
        <section className="vn-canvas-card" aria-label="About JustNotes">
          <aside className="vn-mini-rail" aria-hidden="true">
            <span className="vn-rail-btn active">
              <PenTool size={15} />
            </span>
            <span className="vn-rail-btn">
              <List size={15} />
            </span>
            <span className="vn-rail-btn">
              <LayoutGrid size={15} />
            </span>
            <span className="vn-rail-btn">
              <Star size={15} />
            </span>
            <span className="vn-rail-btn">
              <Folder size={15} />
            </span>
          </aside>

          <div className="vn-canvas-body">
            <div className="vn-canvas-top">
              <span className="vn-year-stamp">2 0 2 6</span>
              <div className="vn-tool-pill" aria-hidden="true">
                <span className="vn-aa">Aa</span>
                <ImageIcon size={14} />
                <svg width="16" height="14" viewBox="0 0 20 14" fill="none">
                  <path
                    d="M2 10C4.5 2 6.5 11 9.5 6C12 2 14.5 11.5 18 5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
              </div>
            </div>

            <div className="vn-hero-headings">
              <h1 className="vn-brand-headline">JUST NOTES</h1>
              <p className="vn-brand-subline">Make room for your ideas.</p>
              {/* Hand-drawn teal brush underline */}
              <svg className="vn-brush-line" viewBox="0 0 360 18" fill="none" aria-hidden="true">
                <path
                  d="M4 13C75 5 220 3 356 8"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  opacity="0.55"
                />
                <path
                  d="M22 15C110 9 235 7 338 11"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  opacity="0.32"
                />
              </svg>
            </div>

            <div className="vn-canvas-lower">
              <div className="vn-copy-col">
                <p className="vn-editorial-copy">
                  A serene space to think clearly, turn lectures into visual textbooks, and keep
                  every note privately yours.
                </p>
                <span className="vn-caret" aria-hidden="true" />

                <ul className="vn-checklist">
                  <li className="done">
                    <span className="vn-check-box checked">
                      <Check size={12} strokeWidth={3} />
                    </span>
                    <span>Private per-user vault</span>
                  </li>
                  <li>
                    <span className="vn-check-box" />
                    <span>Visual lecture notes</span>
                  </li>
                  <li>
                    <span className="vn-check-box" />
                    <span>Instant full-text search</span>
                  </li>
                </ul>
              </div>

              {/* Hand-drawn botanical mountain & lake SVG sketch */}
              <div className="vn-sketch-wrap" aria-hidden="true">
                <span className="vn-sketch-note">
                  Ideas
                  <br />
                  take shape
                  <br />
                  here.
                </span>
                <svg viewBox="0 0 260 165" fill="none" className="vn-sketch-svg">
                  {/* Sun */}
                  <circle cx="195" cy="46" r="24" stroke="currentColor" strokeWidth="1" opacity="0.55" />
                  <path d="M180 58L244 40" stroke="currentColor" strokeWidth="0.85" opacity="0.4" />
                  {/* Curved arrow */}
                  <path
                    d="M116 48C136 52 146 66 146 84"
                    stroke="currentColor"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                    opacity="0.7"
                  />
                  <path
                    d="M141 79L146 85L152 79"
                    stroke="currentColor"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity="0.7"
                  />
                  {/* Mountain ridges */}
                  <path
                    d="M16 122L68 82L98 106L146 66L182 96L216 70L252 104"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M68 82L78 106M146 66L134 102M146 66L164 104M216 70L202 98"
                    stroke="currentColor"
                    strokeWidth="0.9"
                    strokeLinecap="round"
                    opacity="0.5"
                  />
                  {/* Pine trees */}
                  <path
                    d="M62 126V98M55 110L62 98L69 110M53 119L62 105L71 119"
                    stroke="currentColor"
                    strokeWidth="1.25"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M80 128V104M74 114L80 104L86 114M72 122L80 110L88 122"
                    stroke="currentColor"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M188 122V104M183 113L188 104L193 113M181 119L188 110L195 119"
                    stroke="currentColor"
                    strokeWidth="1.05"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity="0.75"
                  />
                  {/* Lake ripples */}
                  <path
                    d="M28 134C80 130 132 138 184 134C208 132 230 134 248 136"
                    stroke="currentColor"
                    strokeWidth="1"
                    strokeLinecap="round"
                    opacity="0.55"
                  />
                  <path
                    d="M64 146C106 142 150 150 202 145"
                    stroke="currentColor"
                    strokeWidth="0.9"
                    strokeLinecap="round"
                    opacity="0.4"
                  />
                  <path
                    d="M96 156C130 153 156 157 184 154"
                    stroke="currentColor"
                    strokeWidth="0.8"
                    strokeLinecap="round"
                    opacity="0.3"
                  />
                </svg>
              </div>
            </div>
          </div>
        </section>

        {/* Right Warm Apricot-Peach "My Notes" Auth Panel */}
        <section className="vn-auth-panel" aria-label="Sign in or create account">
          <div className="vn-panel-head">
            <h2 className="vn-panel-title">My Notes</h2>
            <p className="vn-panel-sub">
              {mode === "login"
                ? "Sign in to continue writing"
                : "Create your private workspace"}
            </p>
          </div>

          {/* Midnight Navy Pill Filter Tabs (matches reference All / Work / Personal / Ideas) */}
          <div className="vn-pill-tabs" role="tablist" aria-label="Account mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              className={`vn-pill-tab ${mode === "login" ? "active" : ""}`}
              onClick={() => switchMode("login")}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              className={`vn-pill-tab ${mode === "register" ? "active" : ""}`}
              onClick={() => switchMode("register")}
            >
              Register
            </button>
          </div>

          {error && (
            <div className="vn-auth-error" role="alert">
              <AlertCircle size={15} />
              <span>{error}</span>
            </div>
          )}

          <form className="vn-auth-form" onSubmit={(e) => void handleSubmit(e)}>
            {showServerField && (
              <div className="vn-field-card">
                <label htmlFor="vn-server-url">Server URL</label>
                <input
                  id="vn-server-url"
                  type="text"
                  inputMode="url"
                  placeholder="https://your-justnotes-server.com"
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  disabled={loading}
                />
              </div>
            )}

            {mode === "register" && (
              <div className="vn-field-card">
                <label htmlFor="vn-name">Full name</label>
                <input
                  id="vn-name"
                  type="text"
                  placeholder="Alex Rivera"
                  autoComplete="name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  disabled={loading}
                />
              </div>
            )}

            <div className="vn-field-card">
              <label htmlFor="vn-email">Email address</label>
              <input
                id="vn-email"
                type="email"
                placeholder="you@domain.com"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={loading}
              />
            </div>

            <div className="vn-field-card has-action">
              <label htmlFor="vn-password">
                {mode === "register" ? "Password (min 8 chars)" : "Password"}
              </label>
              <div className="vn-input-line">
                <input
                  id="vn-password"
                  type={showPassword ? "text" : "password"}
                  placeholder="••••••••"
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={loading}
                />
                <button
                  type="button"
                  className="vn-eye-btn"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <button type="submit" className="vn-submit-btn" disabled={loading}>
              {loading ? (
                <>
                  <Loader2 size={16} className="spin" />
                  <span>{mode === "login" ? "Opening notes..." : "Creating vault..."}</span>
                </>
              ) : (
                <>
                  <span>{mode === "login" ? "Open My Notes" : "Create Account"}</span>
                  <ArrowRight size={16} />
                </>
              )}
            </button>
          </form>

          <p className="vn-switch-note">
            {mode === "login" ? "First time here?" : "Already have a vault?"}{" "}
            <button
              type="button"
              onClick={() => switchMode(mode === "login" ? "register" : "login")}
            >
              {mode === "login" ? "Create an account" : "Sign in"}
            </button>
            {!showServerField && (
              <>
                {" · "}
                <button type="button" onClick={() => setShowServerField(true)}>
                  Server URL
                </button>
              </>
            )}
          </p>

          <p className="vn-meta-foot">
            {mode === "register"
              ? "First account automatically becomes workspace Admin."
              : "Private Neon Postgres vault · RBAC protected"}
          </p>
        </section>
      </main>
    </div>
  );
};
