import { useState, type FormEvent } from "react";
import { LockIcon, VyrkyrHexMark } from "./Icons";

interface AuthGateProps {
  onUnlock: (token: string) => Promise<boolean>;
}

export function AuthGate({ onUnlock }: AuthGateProps) {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    setBusy(true);
    setError("");
    const ok = await onUnlock(token.trim());
    setBusy(false);
    if (!ok) {
      setError("Invalid access token.");
    }
  };

  return (
    <main className="center-stage">
      <div className="auth-frame">
        <form className="auth-panel" onSubmit={(e) => void handleSubmit(e)}>
          <div className="brand-group">
            <VyrkyrHexMark />
            <h1 className="brand-title">Vyrkyr</h1>
          </div>
          <p style={{ margin: 0, fontSize: "14px", color: "var(--ink-secondary)" }}>
            Enter your access token to continue.
          </p>
          <input
            id="vyrkyr-token-input"
            type="password"
            aria-label="Access token"
            className="text-input"
            placeholder="Access token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoFocus
          />
          {error && (
            <div role="alert" style={{ color: "var(--err)", fontSize: "13px" }}>
              {error}
            </div>
          )}
          <button type="submit" className="signal-btn" disabled={busy || !token.trim()}>
            <LockIcon />
            <span>{busy ? "Checking..." : "Continue"}</span>
          </button>
        </form>
      </div>
    </main>
  );
}
