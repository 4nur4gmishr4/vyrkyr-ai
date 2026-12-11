import { useState, type FormEvent } from "react";
import type { UserProfile } from "../types/vyrkyr";
import { VyrkyrHexMark } from "./Icons";

interface OnboardingGateProps {
  user: UserProfile;
  onComplete: (payload: {
    name: string;
    roleFocus: string;
    preferredLanguage: string;
    responseStyle: string;
    customInstructions: string;
    onboarded: true;
  }) => Promise<void>;
  onSignOut: () => Promise<void>;
}

const FOCUS_OPTIONS = [
  { id: "coding", label: "Coding" },
  { id: "research", label: "Research" },
  { id: "writing", label: "Writing & Ops" },
  { id: "general", label: "General" },
];

export function OnboardingGate({ user, onComplete, onSignOut }: OnboardingGateProps) {
  const [name, setName] = useState(user.name || "");
  const [roleFocus, setRoleFocus] = useState(user.roleFocus || "coding");
  const [preferredLanguage, setPreferredLanguage] = useState(user.preferredLanguage || "English");
  const [responseStyle, setResponseStyle] = useState(user.responseStyle || "direct");
  const [customInstructions, setCustomInstructions] = useState(user.customInstructions || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setError("Enter your name so Vyrkyr knows how to address you.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onComplete({
        name: cleanName,
        roleFocus,
        preferredLanguage,
        responseStyle,
        customInstructions: customInstructions.trim(),
        onboarded: true,
      });
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="center-stage">
      <div className="auth-frame auth-frame-wide">
        <form className="auth-panel" onSubmit={(e) => void handleSubmit(e)}>
          <div className="onboarding-head">
            <div className="brand-group">
              <VyrkyrHexMark />
              <h1 className="brand-title">Welcome to Vyrkyr</h1>
            </div>
            <button
              type="button"
              className="auth-switch-link"
              onClick={() => void onSignOut()}
            >
              Sign out
            </button>
          </div>

          <p className="auth-subtitle">
            Signed in as <strong>{user.email}</strong>. Configure your workspace preferences once.
          </p>

          <label className="field-block">
            <span className="field-label">What should Vyrkyr call you?</span>
            <input
              type="text"
              className="text-input"
              placeholder="Your name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              required
            />
          </label>

          <div className="field-block">
            <span className="field-label">Primary focus</span>
            <div className="pill-grid">
              {FOCUS_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className="choice-pill"
                  data-selected={roleFocus === opt.id ? "true" : "false"}
                  onClick={() => setRoleFocus(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="field-row-2">
            <label className="field-block">
              <span className="field-label">Response style</span>
              <select
                className="text-input"
                value={responseStyle}
                onChange={(e) => setResponseStyle(e.target.value)}
              >
                <option value="direct">Direct & concise</option>
                <option value="detailed">Step-by-step detailed</option>
              </select>
            </label>

            <label className="field-block">
              <span className="field-label">Language</span>
              <select
                className="text-input"
                value={preferredLanguage}
                onChange={(e) => setPreferredLanguage(e.target.value)}
              >
                <option value="English">English</option>
                <option value="Hinglish">Hinglish</option>
                <option value="Hindi">Hindi</option>
              </select>
            </label>
          </div>

          <label className="field-block">
            <span className="field-label">Custom instructions (optional)</span>
            <textarea
              className="text-area-input"
              rows={2}
              placeholder="E.g. Prefer TypeScript, skip basics, show commands first."
              value={customInstructions}
              onChange={(e) => setCustomInstructions(e.target.value)}
            />
          </label>

          {error && (
            <div role="alert" style={{ color: "var(--err)", fontSize: "13px" }}>
              {error}
            </div>
          )}

          <button type="submit" className="signal-btn" disabled={busy || !name.trim()}>
            <span>{busy ? "Saving..." : "Start workspace"}</span>
          </button>
        </form>
      </div>
    </main>
  );
}
