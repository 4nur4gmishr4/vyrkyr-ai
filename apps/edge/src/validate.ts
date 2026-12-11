export type ValidationResult<T> =
  | { success: true; data: T }
  | { success: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateLogin(raw: unknown): ValidationResult<{ token: string }> {
  if (!isRecord(raw)) return { success: false, error: "Invalid login payload" };
  const token = raw.token === undefined ? "" : typeof raw.token === "string" ? raw.token.trim() : null;
  if (token === null || token.length > 512) {
    return { success: false, error: "Invalid login payload" };
  }
  return { success: true, data: { token } };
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
