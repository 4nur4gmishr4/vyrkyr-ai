export type ValidationResult<T> =
  | { success: true; data: T }
  | { success: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function validateRegister(raw: unknown): ValidationResult<{
  email: string;
  password: string;
  name?: string;
  inviteCode?: string;
}> {
  if (!isRecord(raw)) return { success: false, error: "Invalid signup payload" };
  if (typeof raw.email !== "string") return { success: false, error: "Email is required" };
  const email = raw.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 160) {
    return { success: false, error: "Enter a valid email address" };
  }
  if (typeof raw.password !== "string" || raw.password.length < 8 || raw.password.length > 128) {
    return { success: false, error: "Password must be 8-128 characters" };
  }
  let name: string | undefined;
  if (raw.name !== undefined) {
    if (typeof raw.name !== "string") return { success: false, error: "Invalid name" };
    const clean = raw.name.trim();
    if (clean.length > 80) return { success: false, error: "Name is too long" };
    if (clean) name = clean;
  }
  let inviteCode: string | undefined;
  if (raw.inviteCode !== undefined) {
    if (typeof raw.inviteCode !== "string" || raw.inviteCode.length > 128) {
      return { success: false, error: "Invalid invite code" };
    }
    const clean = raw.inviteCode.trim();
    if (clean) inviteCode = clean;
  }
  return { success: true, data: { email, password: raw.password, name, inviteCode } };
}

export function validateLogin(
  raw: unknown,
): ValidationResult<{ token?: string; email?: string; password?: string }> {
  if (!isRecord(raw)) return { success: false, error: "Invalid login payload" };
  if (typeof raw.token === "string" && raw.token.trim().length > 0) {
    const token = raw.token.trim();
    if (token.length > 512) return { success: false, error: "Invalid access token" };
    return { success: true, data: { token } };
  }

  if (typeof raw.email !== "string" || typeof raw.password !== "string") {
    return { success: false, error: "Email and password are required" };
  }
  const email = raw.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 160 || raw.password.length === 0 || raw.password.length > 128) {
    return { success: false, error: "Invalid email or password" };
  }
  return { success: true, data: { email, password: raw.password } };
}

export function validateProfilePatch(raw: unknown): ValidationResult<{
  name?: string;
  roleFocus?: string;
  preferredLanguage?: string;
  responseStyle?: string;
  customInstructions?: string;
  onboarded?: boolean;
  apiKeys?: {
    geminiApiKey?: string;
    groqApiKey?: string;
    cerebrasApiKey?: string;
  };
}> {
  if (!isRecord(raw)) return { success: false, error: "Invalid profile payload" };

  const out: {
    name?: string;
    roleFocus?: string;
    preferredLanguage?: string;
    responseStyle?: string;
    customInstructions?: string;
    onboarded?: boolean;
    apiKeys?: {
      geminiApiKey?: string;
      groqApiKey?: string;
      cerebrasApiKey?: string;
    };
  } = {};

  if (raw.name !== undefined) {
    if (typeof raw.name !== "string") return { success: false, error: "Invalid name" };
    const clean = raw.name.trim();
    if (!clean || clean.length > 80) return { success: false, error: "Name must be 1-80 characters" };
    out.name = clean;
  }
  if (raw.roleFocus !== undefined) {
    if (typeof raw.roleFocus !== "string" || raw.roleFocus.trim().length > 40) {
      return { success: false, error: "Invalid focus selection" };
    }
    out.roleFocus = raw.roleFocus.trim() || "general";
  }
  if (raw.preferredLanguage !== undefined) {
    if (typeof raw.preferredLanguage !== "string" || raw.preferredLanguage.trim().length > 40) {
      return { success: false, error: "Invalid language preference" };
    }
    out.preferredLanguage = raw.preferredLanguage.trim() || "English";
  }
  if (raw.responseStyle !== undefined) {
    if (typeof raw.responseStyle !== "string" || raw.responseStyle.trim().length > 40) {
      return { success: false, error: "Invalid response style" };
    }
    out.responseStyle = raw.responseStyle.trim() || "direct";
  }
  if (raw.customInstructions !== undefined) {
    if (typeof raw.customInstructions !== "string" || raw.customInstructions.length > 1200) {
      return { success: false, error: "Custom instructions must be under 1200 characters" };
    }
    out.customInstructions = raw.customInstructions.trim();
  }
  if (raw.onboarded !== undefined) {
    if (typeof raw.onboarded !== "boolean") {
      return { success: false, error: "Invalid onboarded flag" };
    }
    out.onboarded = raw.onboarded;
  }
  if (raw.apiKeys !== undefined) {
    if (!isRecord(raw.apiKeys)) return { success: false, error: "Invalid API keys payload" };
    out.apiKeys = {};
    for (const field of ["geminiApiKey", "groqApiKey", "cerebrasApiKey"] as const) {
      const val = raw.apiKeys[field];
      if (val !== undefined) {
        if (typeof val !== "string" || val.length > 256) {
          return { success: false, error: `Invalid ${field}` };
        }
        out.apiKeys[field] = val.trim();
      }
    }
  }
  return { success: true, data: out };
}

export function validateSessionCreate(
  raw: unknown,
): ValidationResult<{ title?: string; id?: string }> {
  if (!isRecord(raw)) return { success: false, error: "Invalid session payload" };
  let title: string | undefined;
  let id: string | undefined;
  if (raw.title !== undefined) {
    if (typeof raw.title !== "string") return { success: false, error: "Invalid session title" };
    const clean = raw.title.trim();
    if (!clean || clean.length > 80) return { success: false, error: "Invalid session title" };
    title = clean;
  }
  if (raw.id !== undefined) {
    if (typeof raw.id !== "string") return { success: false, error: "Invalid session id" };
    const clean = raw.id.trim();
    if (!clean || clean.length > 128) return { success: false, error: "Invalid session id" };
    id = clean;
  }
  return { success: true, data: { title, id } };
}

export function validateSessionRename(raw: unknown): ValidationResult<{ title: string }> {
  if (!isRecord(raw) || typeof raw.title !== "string") {
    return { success: false, error: "Invalid session title" };
  }
  const clean = raw.title.trim();
  if (!clean || clean.length > 80) {
    return { success: false, error: "Invalid session title" };
  }
  return { success: true, data: { title: clean } };
}

export interface ValidatedChatRequest {
  message: string;
  sessionId: string;
  model?: string;
  mode: "auto" | "openclaw" | "omniroute" | "direct";
  replaceFromMessageId?: string;
  reuseLastUser?: boolean;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
}

const VALID_MODES = new Set(["auto", "openclaw", "omniroute", "direct"]);

export function validateChatRequest(raw: unknown): ValidationResult<ValidatedChatRequest> {
  if (!isRecord(raw) || typeof raw.message !== "string") {
    return { success: false, error: "Invalid request parameters" };
  }
  const message = raw.message.trim();
  if (!message || message.length > 16_000) {
    return { success: false, error: "Message must be 1-16000 characters" };
  }

  let sessionId = "cockpit-main";
  if (raw.sessionId !== undefined) {
    if (typeof raw.sessionId !== "string") {
      return { success: false, error: "Invalid sessionId" };
    }
    const clean = raw.sessionId.trim();
    if (!clean || clean.length > 128) {
      return { success: false, error: "Invalid sessionId" };
    }
    sessionId = clean;
  }

  let model: string | undefined;
  if (raw.model !== undefined) {
    if (typeof raw.model !== "string" || raw.model.trim().length > 160) {
      return { success: false, error: "Invalid model" };
    }
    model = raw.model.trim() || undefined;
  }

  let mode: ValidatedChatRequest["mode"] = "auto";
  if (raw.mode !== undefined) {
    if (typeof raw.mode !== "string" || !VALID_MODES.has(raw.mode)) {
      return { success: false, error: "Invalid mode" };
    }
    mode = raw.mode as ValidatedChatRequest["mode"];
  }

  let replaceFromMessageId: string | undefined;
  if (raw.replaceFromMessageId !== undefined) {
    if (typeof raw.replaceFromMessageId !== "string") {
      return { success: false, error: "Invalid replaceFromMessageId" };
    }
    const clean = raw.replaceFromMessageId.trim();
    if (!clean || clean.length > 128) {
      return { success: false, error: "Invalid replaceFromMessageId" };
    }
    replaceFromMessageId = clean;
  }

  let reuseLastUser: boolean | undefined;
  if (raw.reuseLastUser !== undefined) {
    if (typeof raw.reuseLastUser !== "boolean") {
      return { success: false, error: "Invalid reuseLastUser" };
    }
    reuseLastUser = raw.reuseLastUser;
  }

  let history: Array<{ role: "user" | "assistant"; content: string }> | undefined;
  if (raw.history !== undefined) {
    if (!Array.isArray(raw.history) || raw.history.length > 16) {
      return { success: false, error: "Invalid history array" };
    }
    history = [];
    for (const item of raw.history) {
      if (
        !isRecord(item) ||
        (item.role !== "user" && item.role !== "assistant") ||
        typeof item.content !== "string" ||
        item.content.length > 16_000
      ) {
        return { success: false, error: "Invalid history turn" };
      }
      history.push({ role: item.role, content: item.content });
    }
  }

  return {
    success: true,
    data: {
      message,
      sessionId,
      model,
      mode,
      replaceFromMessageId,
      reuseLastUser,
      history,
    },
  };
}
