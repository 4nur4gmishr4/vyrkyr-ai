import { useState, type FormEvent } from "react";
import { LockIcon, VyrkyrHexMark } from "./Icons";

interface AuthGateProps {
  googleAuthEnabled: boolean;
  inviteRequired: boolean;
  onSignIn: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  onSignUp: (input: {
    email: string;
    password: string;
    name?: string;
    inviteCode?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  onOperatorUnlock: (token: string) => Promise<boolean>;
}

function initialAuthError(): string {
  if (typeof window === "undefined") return "";
  const err = new URLSearchParams(window.location.search).get("auth_error");
  if (!err) return "";
  return "Google sign-in could not be completed. Try email login.";
}

export function AuthGate({
  googleAuthEnabled,
  inviteRequired,
  onSignIn,
  onSignUp,
  onOperatorUnlock,
}: AuthGateProps) {
  const [view, setView] = useState<"signin" | "signup" | "operator">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [operatorToken, setOperatorToken] = useState("");
  const [error, setError] = useState(initialAuthError);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");

    if (view === "operator") {
      if (!operatorToken.trim()) return;
      setBusy(true);
      const ok = await onOperatorUnlock(operatorToken.trim());
      setBusy(false);
      if (!ok) setError("Invalid operator token.");
      return;
    }

    if (view === "signin") {
      if (!email.trim() || !password) return;
      setBusy(true);
      const res = await onSignIn(email.trim(), password);
      setBusy(false);
      if (!res.ok) setError(res.error || "Invalid email or password.");
      return;
    }

    if (!email.trim() || password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    setBusy(true);
    const res = await onSignUp({
      email: email.trim(),
      password,
      name: name.trim() || undefined,
      inviteCode: inviteCode.trim() || undefined,
    });
    setBusy(false);
    if (!res.ok) setError(res.error || "Could not create account.");
  };

  return (
    <main className="center-stage">
      <div className="auth-frame">
        <form className="auth-panel" onSubmit={(e) => void handleSubmit(e)}>
          <div className="brand-group">
            <VyrkyrHexMark />
            <h1 className="brand-title">Vyrkyr</h1>
          </div>

          {view !== "operator" ? (
            <>
              <div className="auth-tabs" role="tablist" aria-label="Authentication mode">
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === "signin"}
                  className="auth-tab-btn"
                  onClick={() => {
                    setView("signin");
                    setError("");
                  }}
                >
                  Sign in
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === "signup"}
                  className="auth-tab-btn"
                  onClick={() => {
                    setView("signup");
                    setError("");
                  }}
                >
                  Create account
                </button>
              </div>

              {googleAuthEnabled && (
                <>
                  <a href="/api/auth/google" className="ghost-btn auth-google-btn">
                    Continue with Google
                  </a>
                  <div className="auth-divider">
                    <span>or</span>
                  </div>
                </>
              )}

              {view === "signup" && (
                <input
                  type="text"
                  aria-label="Full name"
                  className="text-input"
                  placeholder="Your name (optional)"
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              )}

              <input
                type="email"
                aria-label="Email address"
                className="text-input"
                placeholder="you@example.com"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoFocus
                required
              />

              <input
                type="password"
                aria-label="Password"
                className="text-input"
                placeholder={view === "signup" ? "Password (min 8 chars)" : "Password"}
                autoComplete={view === "signup" ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />

              {view === "signup" && inviteRequired && (
                <input
                  type="text"
                  aria-label="Invite code"
                  className="text-input"
                  placeholder="Invite code"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                  required
                />
              )}
            </>
          ) : (
            <>
              <p className="auth-subtitle">
                Enter operator access token for headless admin session.
              </p>
              <input
                id="vyrkyr-token-input"
                type="password"
                aria-label="Operator token"
                className="text-input"
                placeholder="Operator access token"
                autoComplete="off"
                value={operatorToken}
                onChange={(e) => setOperatorToken(e.target.value)}
                autoFocus
              />
            </>
          )}

          {error && (
            <div role="alert" style={{ color: "var(--err)", fontSize: "13px" }}>
              {error}
            </div>
          )}

          <button
            type="submit"
            className="signal-btn"
            disabled={
              busy ||
              (view === "operator"
                ? !operatorToken.trim()
                : !email.trim() || !password)
            }
          >
            {view === "operator" && <LockIcon />}
            <span>
              {busy
                ? "Checking..."
                : view === "signup"
                  ? "Create account"
                  : view === "operator"
                    ? "Unlock with token"
                    : "Continue"}
            </span>
          </button>

          <button
            type="button"
            className="auth-switch-link"
            onClick={() => {
              setView(view === "operator" ? "signin" : "operator");
              setError("");
            }}
          >
            {view === "operator" ? "Back to email sign in" : "Operator token sign in"}
          </button>
        </form>
      </div>
    </main>
  );
}
