import { useEffect, useState, type FormEvent } from "react";
import type { ApiKeyStatus, UsageQuota, UserProfile } from "../types/vyrkyr";

interface ProfileModalProps {
  open: boolean;
  role: "user" | "operator" | null;
  user: UserProfile;
  apiKeys: ApiKeyStatus;
  usage: UsageQuota;
  onClose: () => void;
  onSave: (payload: {
    name?: string;
    roleFocus?: string;
    preferredLanguage?: string;
    responseStyle?: string;
    customInstructions?: string;
    apiKeys?: {
      geminiApiKey?: string;
      groqApiKey?: string;
      cerebrasApiKey?: string;
    };
  }) => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function ProfileModal({
  open,
  role,
  user,
  apiKeys,
  usage,
  onClose,
  onSave,
  onSignOut,
}: ProfileModalProps) {
  const [name, setName] = useState(user.name);
  const [roleFocus, setRoleFocus] = useState(user.roleFocus);
  const [preferredLanguage, setPreferredLanguage] = useState(user.preferredLanguage);
  const [responseStyle, setResponseStyle] = useState(user.responseStyle);
  const [customInstructions, setCustomInstructions] = useState(user.customInstructions);
  const [geminiDraft, setGeminiDraft] = useState("");
  const [groqDraft, setGroqDraft] = useState("");
  const [cerebrasDraft, setCerebrasDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (!open) return;
    setName(user.name);
    setRoleFocus(user.roleFocus);
    setPreferredLanguage(user.preferredLanguage);
    setResponseStyle(user.responseStyle);
    setCustomInstructions(user.customInstructions);
    setGeminiDraft("");
    setGroqDraft("");
    setCerebrasDraft("");
    setStatusMsg("");
    setErrorMsg("");
  }, [open, user]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const isOperator = role === "operator";
  const pct =
    usage.dailyLimit > 0 ? Math.min(100, Math.round((usage.usedToday / usage.dailyLimit) * 100)) : 0;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isOperator) {
      onClose();
      return;
    }
    setBusy(true);
    setStatusMsg("");
    setErrorMsg("");
    try {
      const apiKeysPatch: Record<string, string> = {};
      if (geminiDraft.trim()) apiKeysPatch.geminiApiKey = geminiDraft.trim();
      if (groqDraft.trim()) apiKeysPatch.groqApiKey = groqDraft.trim();
      if (cerebrasDraft.trim()) apiKeysPatch.cerebrasApiKey = cerebrasDraft.trim();

      await onSave({
        name: name.trim(),
        roleFocus,
        preferredLanguage,
        responseStyle,
        customInstructions: customInstructions.trim(),
        ...(Object.keys(apiKeysPatch).length > 0 ? { apiKeys: apiKeysPatch } : {}),
      });
      setGeminiDraft("");
      setGroqDraft("");
      setCerebrasDraft("");
      setStatusMsg("Profile updated.");
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  const clearSavedKey = async (field: "geminiApiKey" | "groqApiKey" | "cerebrasApiKey") => {
    setBusy(true);
    setErrorMsg("");
    try {
      await onSave({ apiKeys: { [field]: "" } });
      setStatusMsg("Key removed.");
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="palette-backdrop" onClick={onClose}>
      <div
        className="palette-dialog profile-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Account & Profile"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="profile-header">
          <div>
            <h2 className="profile-title">{user.name || "Account"}</h2>
            <p className="profile-email">{user.email}</p>
          </div>
          <button type="button" className="ghost-btn" onClick={onClose}>
            Close
          </button>
        </div>

        {!isOperator && (
          <div className="quota-box">
            <div className="quota-row">
              <span>Daily free edge allowance</span>
              <strong>
                {usage.usedToday} / {usage.dailyLimit} runs
              </strong>
            </div>
            <div className="quota-track">
              <div className="quota-fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
        )}

        <form className="profile-form" onSubmit={(e) => void handleSubmit(e)}>
          {!isOperator && (
            <>
              <div className="field-row-2">
                <label className="field-block">
                  <span className="field-label">Display name</span>
                  <input
                    type="text"
                    className="text-input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                  />
                </label>

                <label className="field-block">
                  <span className="field-label">Focus</span>
                  <select
                    className="text-input"
                    value={roleFocus}
                    onChange={(e) => setRoleFocus(e.target.value)}
                  >
                    <option value="coding">Coding</option>
                    <option value="research">Research</option>
                    <option value="writing">Writing & Ops</option>
                    <option value="general">General</option>
                  </select>
                </label>
              </div>

              <div className="field-row-2">
                <label className="field-block">
                  <span className="field-label">Style</span>
                  <select
                    className="text-input"
                    value={responseStyle}
                    onChange={(e) => setResponseStyle(e.target.value)}
                  >
                    <option value="direct">Direct & concise</option>
                    <option value="detailed">Step-by-step</option>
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
                <span className="field-label">Custom instructions</span>
                <textarea
                  className="text-area-input"
                  rows={2}
                  value={customInstructions}
                  onChange={(e) => setCustomInstructions(e.target.value)}
                />
              </label>

              <div className="byok-section">
                <span className="field-label">Personal API keys (encrypted, uncapped)</span>

                <div className="byok-row">
                  <input
                    type="password"
                    className="text-input byok-input"
                    placeholder={
                      apiKeys.geminiConfigured ? "Gemini key saved (enter to replace)" : "Gemini API key"
                    }
                    value={geminiDraft}
                    onChange={(e) => setGeminiDraft(e.target.value)}
                  />
                  {apiKeys.geminiConfigured && (
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => void clearSavedKey("geminiApiKey")}
                    >
                      Clear
                    </button>
                  )}
                </div>

                <div className="byok-row">
                  <input
                    type="password"
                    className="text-input byok-input"
                    placeholder={
                      apiKeys.groqConfigured ? "Groq key saved (enter to replace)" : "Groq API key"
                    }
                    value={groqDraft}
                    onChange={(e) => setGroqDraft(e.target.value)}
                  />
                  {apiKeys.groqConfigured && (
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => void clearSavedKey("groqApiKey")}
                    >
                      Clear
                    </button>
                  )}
                </div>

                <div className="byok-row">
                  <input
                    type="password"
                    className="text-input byok-input"
                    placeholder={
                      apiKeys.cerebrasConfigured
                        ? "Cerebras key saved (enter to replace)"
                        : "Cerebras API key"
                    }
                    value={cerebrasDraft}
                    onChange={(e) => setCerebrasDraft(e.target.value)}
                  />
                  {apiKeys.cerebrasConfigured && (
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => void clearSavedKey("cerebrasApiKey")}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            </>
          )}

          {statusMsg && <div style={{ color: "var(--ok)", fontSize: "13px" }}>{statusMsg}</div>}
          {errorMsg && <div style={{ color: "var(--err)", fontSize: "13px" }}>{errorMsg}</div>}

          <div className="profile-actions">
            <button type="button" className="ghost-btn" onClick={() => void onSignOut()}>
              Sign out
            </button>
            {!isOperator && (
              <button type="submit" className="signal-btn" disabled={busy || !name.trim()}>
                {busy ? "Saving..." : "Save changes"}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
