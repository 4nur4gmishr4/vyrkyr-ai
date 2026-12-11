import type {
  ApiKeyStatus,
  AuthSessionState,
  ChatMode,
  ChatSessionSummary,
  ChatTurnItem,
  ScreenInputCommand,
  ScreenShotResult,
  ScreenState,
  StreamEvent,
  TelemetrySnapshot,
  UsageQuota,
  UserProfile,
  WorkspaceEntry,
} from "../types/vyrkyr";

const TOKEN_STORAGE_KEY = "vyrkyr_ui_token";
const ACTIVE_SESSION_STORAGE_KEY = "vyrkyr_active_session";

export function getStoredToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setStoredToken(token: string): void {
  try {
    if (token) sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    else sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage restriction
  }
}

function sessionStorageKey(userId?: string): string {
  return userId && userId !== "operator"
    ? `${ACTIVE_SESSION_STORAGE_KEY}:${userId}`
    : ACTIVE_SESSION_STORAGE_KEY;
}

export function getStoredActiveSessionId(userId?: string): string {
  try {
    return (
      localStorage.getItem(sessionStorageKey(userId)) ||
      (userId && userId !== "operator" ? "" : "cockpit-main")
    );
  } catch {
    return userId && userId !== "operator" ? "" : "cockpit-main";
  }
}

export function setStoredActiveSessionId(sessionId: string, userId?: string): void {
  try {
    localStorage.setItem(sessionStorageKey(userId), sessionId);
  } catch {
    // Ignore storage restriction
  }
}

function authHeaders(token?: string): Record<string, string> {
  const active = token ?? getStoredToken();
  return active ? { Authorization: `Bearer ${active}` } : {};
}

export async function checkSession(
  token?: string,
): Promise<Omit<AuthSessionState, "checked">> {
  const res = await fetch("/api/auth/session", {
    headers: authHeaders(token),
    credentials: "include",
  });
  if (!res.ok) throw new Error(`Auth check failed (${res.status})`);
  const data = (await res.json()) as Partial<Omit<AuthSessionState, "checked">>;
  return {
    authenticated: Boolean(data.authenticated),
    mode: data.mode ?? "cookie",
    role: data.role ?? null,
    email: data.email ?? null,
    googleAuthEnabled: Boolean(data.googleAuthEnabled),
    inviteRequired: Boolean(data.inviteRequired),
    user: data.user ?? null,
    apiKeys: data.apiKeys ?? {
      geminiConfigured: false,
      groqConfigured: false,
      cerebrasConfigured: false,
    },
    usage: data.usage ?? { usedToday: 0, dailyLimit: 40 },
  };
}

export async function registerAccount(input: {
  email: string;
  password: string;
  name?: string;
  inviteCode?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch("/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(input),
  });
  if (res.ok) return { ok: true };
  const errData = (await res.json().catch(() => ({}))) as { error?: string };
  return { ok: false, error: errData.error || `Signup failed (${res.status})` };
}

export async function loginWithCredentials(input: {
  email: string;
  password: string;
}): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(input),
  });
  if (res.ok) return { ok: true };
  const errData = (await res.json().catch(() => ({}))) as { error?: string };
  return { ok: false, error: errData.error || `Sign-in failed (${res.status})` };
}

export async function loginWithToken(token: string): Promise<{
  authenticated: boolean;
  mode: "cf-access" | "bearer" | "cookie" | "open";
}> {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ token }),
  });
  if (res.status === 401) {
    return { authenticated: false, mode: "bearer" };
  }
  if (!res.ok) throw new Error(`Sign-in failed (${res.status})`);
  return res.json();
}

export async function saveProfile(payload: {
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
}): Promise<{
  user: UserProfile;
  apiKeys?: ApiKeyStatus;
  usage?: UsageQuota;
}> {
  const res = await fetch("/api/profile", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errData = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errData.error || `Save profile failed (${res.status})`);
  }
  return res.json();
}

export async function logoutSession(): Promise<void> {
  setStoredToken("");
  await fetch("/api/auth/logout", {
    method: "POST",
    credentials: "include",
  }).catch(() => {});
}

export async function fetchTelemetry(): Promise<TelemetrySnapshot> {
  const res = await fetch("/api/telemetry", {
    headers: authHeaders(),
    credentials: "include",
  });
  if (!res.ok) throw new Error(`Telemetry error (${res.status})`);
  return res.json();
}

export async function fetchSessions(): Promise<ChatSessionSummary[]> {
  const res = await fetch("/api/sessions", {
    headers: authHeaders(),
    credentials: "include",
  });
  if (!res.ok) throw new Error(`Session list error (${res.status})`);
  const data = (await res.json()) as { sessions: ChatSessionSummary[] };
  return data.sessions;
}

export async function createSession(title?: string): Promise<ChatSessionSummary> {
  const res = await fetch("/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify(title ? { title } : {}),
  });
  if (!res.ok) throw new Error(`Create session failed (${res.status})`);
  const data = (await res.json()) as { session: ChatSessionSummary };
  return data.session;
}

export async function renameSession(sessionId: string, title: string): Promise<ChatSessionSummary> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify({ title }),
  });
  if (!res.ok) throw new Error(`Rename failed (${res.status})`);
  const data = (await res.json()) as { session: ChatSessionSummary };
  return data.session;
}

export async function deleteSession(sessionId: string): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
    headers: authHeaders(),
    credentials: "include",
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Delete session failed (${res.status})`);
  }
}

export async function fetchSessionMessages(sessionId: string): Promise<{
  session: ChatSessionSummary | null;
  messages: ChatTurnItem[];
}> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/messages`, {
    headers: authHeaders(),
    credentials: "include",
  });
  if (!res.ok) throw new Error(`Load messages failed (${res.status})`);
  return res.json();
}

export async function fetchWorkspaceFiles(): Promise<WorkspaceEntry[]> {
  const res = await fetch("/api/workspace", {
    headers: authHeaders(),
    credentials: "include",
  });
  if (!res.ok) throw new Error(`Workspace list error (${res.status})`);
  const data = (await res.json()) as { files: WorkspaceEntry[] };
  return data.files;
}

export async function fetchWorkspaceFile(relPath: string): Promise<{
  path: string;
  content: string;
  truncated: boolean;
  sizeBytes: number;
}> {
  const res = await fetch(`/api/workspace/file?path=${encodeURIComponent(relPath)}`, {
    headers: authHeaders(),
    credentials: "include",
  });
  if (!res.ok) throw new Error(`File read error (${res.status})`);
  return res.json();
}

export async function streamVyrkyrChat(
  params: {
    message: string;
    sessionId: string;
    model?: string;
    mode: ChatMode;
    history?: Array<{ role: "user" | "assistant"; content: string }>;
    replaceFromMessageId?: string;
    reuseLastUser?: boolean;
    signal: AbortSignal;
  },
  onEvent: (event: StreamEvent) => void,
): Promise<void> {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    credentials: "include",
    body: JSON.stringify({
      message: params.message,
      sessionId: params.sessionId,
      model: params.model,
      mode: params.mode,
      ...(params.history ? { history: params.history } : {}),
      ...(params.replaceFromMessageId
        ? { replaceFromMessageId: params.replaceFromMessageId }
        : {}),
      ...(params.reuseLastUser ? { reuseLastUser: true } : {}),
    }),
    signal: params.signal,
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Execute failed (${res.status}): ${errText || "No stream"}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        try {
          onEvent(JSON.parse(line) as StreamEvent);
        } catch {
          // Ignore malformed chunk
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function fetchScreenState(): Promise<ScreenState> {
  const res = await fetch("/api/screen/state", {
    headers: authHeaders(),
    credentials: "include",
  });
  if (!res.ok) throw new Error(`Screen status failed (${res.status})`);
  return res.json();
}

export async function launchScreenBrowser(): Promise<ScreenState> {
  const res = await fetch("/api/screen/launch", {
    method: "POST",
    headers: authHeaders(),
    credentials: "include",
  });
  if (!res.ok) throw new Error(`Browser start failed (${res.status})`);
  return res.json();
}

export async function fetchScreenShot(pageId?: string): Promise<ScreenShotResult> {
  const qs = pageId ? `?pageId=${encodeURIComponent(pageId)}` : "";
  const res = await fetch(`/api/screen/shot${qs}`, {
    headers: authHeaders(),
    credentials: "include",
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `Screen capture error (${res.status})`);
  }
  return res.json();
}

export async function sendScreenInput(cmd: ScreenInputCommand): Promise<ScreenShotResult> {
  const res = await fetch("/api/screen/input", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify(cmd),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `Screen input error (${res.status})`);
  }
  return res.json();
}

export function subscribeTelemetryWs(
  onSnapshot: (snap: TelemetrySnapshot) => void,
): () => void {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const token = getStoredToken();
  const qs = token ? `?token=${encodeURIComponent(token)}` : "";
  const ws = new WebSocket(`${proto}//${window.location.host}/ws/telemetry${qs}`);

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(String(ev.data)) as { type: string; data?: TelemetrySnapshot };
      if (msg.type === "telemetry" && msg.data) {
        onSnapshot(msg.data);
      }
    } catch {
      // Ignore invalid frame
    }
  };

  return () => {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  };
}

export function connectScreenWs(
  pageId: string | undefined,
  handlers: {
    onFrame: (shot: ScreenShotResult) => void;
    onClosed: (reason?: string) => void;
  },
): { send: (cmd: ScreenInputCommand) => boolean; close: () => void } {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const token = getStoredToken();
  const params = new URLSearchParams();
  if (token) params.set("token", token);
  if (pageId) params.set("pageId", pageId);
  const qs = params.toString() ? `?${params.toString()}` : "";
  const ws = new WebSocket(`${proto}//${window.location.host}/ws/screen${qs}`);

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(String(ev.data)) as
        | ({ type: "frame" } & ScreenShotResult)
        | { type: "status"; running?: boolean; reason?: string }
        | { type: "error"; message?: string };
      if (msg.type === "frame") {
        handlers.onFrame({
          image: msg.image,
          width: msg.width,
          height: msg.height,
          pageId: msg.pageId,
          url: msg.url,
          title: msg.title,
        });
      } else if (msg.type === "status") {
        handlers.onClosed(msg.reason);
      } else if (msg.type === "error") {
        handlers.onClosed(msg.message);
      }
    } catch {
      // Ignore malformed frame
    }
  };

  ws.onclose = () => handlers.onClosed();

  return {
    send: (cmd: ScreenInputCommand) => {
      if (ws.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify(cmd));
      return true;
    },
    close: () => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    },
  };
}
