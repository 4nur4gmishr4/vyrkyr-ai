export type WorkerPhase =
  | "IDLE"
  | "PLANNING"
  | "EXECUTING"
  | "BROWSING"
  | "TAKEOVER_REQUIRED"
  | "ERROR";

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  roleFocus: string;
  preferredLanguage: string;
  responseStyle: string;
  customInstructions: string;
  onboarded: boolean;
}

export interface ApiKeyStatus {
  geminiConfigured: boolean;
  groqConfigured: boolean;
  cerebrasConfigured: boolean;
}

export interface UsageQuota {
  usedToday: number;
  dailyLimit: number;
}

export interface AuthSessionState {
  checked: boolean;
  authenticated: boolean;
  mode: "cf-access" | "bearer" | "cookie" | "open";
  role: "user" | "operator" | null;
  email: string | null;
  googleAuthEnabled: boolean;
  inviteRequired: boolean;
  user: UserProfile | null;
  apiKeys: ApiKeyStatus;
  usage: UsageQuota;
}

export type ChatMode = "auto" | "openclaw" | "omniroute" | "direct";

export interface ModelOption {
  id: string;
  label: string;
}

export interface DirectProviderInfo {
  id: string;
  label: string;
  configured: boolean;
  defaultModelId: string;
  models: ModelOption[];
}

export interface TelemetrySnapshot {
  ts: string;
  product: "Vyrkyr AI";
  pronounced: "Worker AI";
  openclaw: { online: boolean; url: string; latencyMs: number | null };
  omniroute: {
    online: boolean;
    url: string;
    modelCount: number;
    models: string[];
    modelOptions?: ModelOption[];
  };
  providers?: DirectProviderInfo[];
  channels: { telegramConfigured: boolean; browserEnabled: boolean; desktopEnabled: boolean };
  stats: {
    activeRuns: number;
    totalRuns: number;
    totalPromptTokens: number;
    totalCompletionTokens: number;
    lastRoute: "openclaw" | "omniroute" | "direct" | "none";
    lastModel: string;
    lastLatencyMs: number;
    phase: WorkerPhase;
  };
}

export interface WorkspaceEntry {
  path: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface ToolTrace {
  id: string;
  name: string;
  arguments: string;
}

export interface ChatTurnItem {
  id: string;
  role: "user" | "assistant";
  content: string;
  route?: "openclaw" | "omniroute" | "direct";
  model?: string;
  latencyMs?: number;
  tokens?: { prompt: number; completion: number; total: number };
  tools?: ToolTrace[];
  elapsedMs?: number;
  statusDetail?: string;
  takeoverRequired?: boolean;
  error?: string;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  lastPreview: string;
}

export interface BrowserPageInfo {
  id: string;
  title: string;
  url: string;
}

export interface ScreenState {
  running: boolean;
  pages: BrowserPageInfo[];
  activePage: BrowserPageInfo | null;
}

export interface ScreenShotResult {
  image: string;
  width: number;
  height: number;
  pageId: string;
  url: string;
  title: string;
}

export type ScreenInputCommand =
  | { kind: "click"; x: number; y: number; button?: "left" | "right" | "middle"; pageId?: string }
  | { kind: "wheel"; x: number; y: number; deltaX?: number; deltaY?: number; pageId?: string }
  | { kind: "text"; text: string; pageId?: string }
  | { kind: "key"; key: string; pageId?: string }
  | { kind: "navigate"; url: string; pageId?: string }
  | { kind: "nav"; action: "back" | "forward" | "reload"; pageId?: string };

export type StreamEvent =
  | {
      type: "meta";
      runId: string;
      route: "openclaw" | "omniroute" | "direct";
      model: string;
      sessionId: string;
      ts: string;
      userMessageId?: string;
      assistantMessageId?: string;
    }
  | { type: "phase"; phase: WorkerPhase }
  | { type: "heartbeat"; elapsedMs: number; detail: string }
  | { type: "delta"; delta: string }
  | { type: "tool_call"; id: string; name: string; arguments: string }
  | { type: "usage"; usage: { promptTokens: number; completionTokens: number; totalTokens: number } }
  | { type: "error"; message: string }
  | { type: "done"; latencyMs: number };
