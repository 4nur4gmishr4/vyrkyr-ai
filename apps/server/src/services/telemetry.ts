import fs from "node:fs";
import type { AppConfig } from "../config/env.ts";
import { redactSecrets } from "../security/redact.ts";
import {
  listConfiguredDirectProviders,
  probeOllamaModels,
  type DirectProviderInfo,
} from "./directProviders.ts";

export type WorkerPhase =
  | "IDLE"
  | "PLANNING"
  | "EXECUTING"
  | "BROWSING"
  | "TAKEOVER_REQUIRED"
  | "ERROR";

export interface RuntimeStats {
  activeRuns: number;
  totalRuns: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  lastRoute: "openclaw" | "omniroute" | "direct" | "none";
  lastModel: string;
  lastLatencyMs: number;
  phase: WorkerPhase;
}

export interface ModelOption {
  id: string;
  label: string;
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
    modelOptions: ModelOption[];
  };
  providers: DirectProviderInfo[];
  channels: { telegramConfigured: boolean; browserEnabled: boolean; desktopEnabled: boolean };
  stats: RuntimeStats;
}

export function formatModelLabel(id: string): string {
  const map: Record<string, string> = {
    "free-stack": "Auto Stack (Balanced)",
    "free-summary": "Summary (High Context)",
    "auto/best-coding": "Best Coding",
    "auto/best-reasoning": "Deep Reasoning",
    "auto/best-fast": "Fast",
    "auto/best-chat": "General",
    "auto/coding": "Coding",
    "auto/fast": "Instant",
    "vision-agent": "Vision (Browser + Screen)",
    "tokenrouter/deepseek/deepseek-v4.1-flash-1017-free": "DeepSeek V4.1 Flash",
    "direct/google/gemini-2.5-flash": "Gemini 2.5 Flash (Direct)",
    "direct/google/gemini-2.5-pro": "Gemini 2.5 Pro (Direct)",
    "direct/cerebras/llama-3.3-70b": "Llama 3.3 70B (Cerebras)",
    "direct/cerebras/qwen-3-32b": "Qwen 3 32B (Cerebras)",
    "direct/groq/llama-3.3-70b-versatile": "Llama 3.3 70B (Groq)",
    "direct/groq/qwen/qwen3-32b": "Qwen 3 32B (Groq)",
    "direct/cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast": "Llama 3.3 70B (Cloudflare)",
    "direct/cloudflare/@cf/deepseek-ai/deepseek-v4.1-flash-1017": "DeepSeek V4.1 Flash (Cloudflare)",
    "direct/cloudflare/@cf/qwen/qwen3.8-27b": "Qwen 3.8 27B (Cloudflare)",
    "direct/nvidia/meta/llama-3.3-70b-instruct": "Llama 3.3 70B (NVIDIA)",
  };
  if (map[id]) return map[id]!;
  const tail = id.split("/").pop() ?? id;
  return tail
    .replace(/:free$|-free$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export class TelemetryService {
  private readonly config: AppConfig;
  private readonly fetchImpl: typeof fetch;
  private cachedModels: { items: string[]; expiresAt: number } = {
    items: [],
    expiresAt: 0,
  };
  readonly stats: RuntimeStats = {
    activeRuns: 0,
    totalRuns: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    lastRoute: "none",
    lastModel: "",
    lastLatencyMs: 0,
    phase: "IDLE",
  };

  constructor(config: AppConfig, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  recordRunStart(route: "openclaw" | "omniroute" | "direct", model: string): void {
    this.stats.activeRuns += 1;
    this.stats.totalRuns += 1;
    this.stats.lastRoute = route;
    this.stats.lastModel = model;
    this.stats.phase = "PLANNING";
  }

  recordPhase(phase: WorkerPhase): void {
    this.stats.phase = phase;
  }

  recordRunComplete(latencyMs: number, promptTokens = 0, completionTokens = 0): void {
    this.stats.activeRuns = Math.max(0, this.stats.activeRuns - 1);
    this.stats.lastLatencyMs = latencyMs;
    this.stats.totalPromptTokens += promptTokens;
    this.stats.totalCompletionTokens += completionTokens;
    if (this.stats.activeRuns === 0 && this.stats.phase !== "TAKEOVER_REQUIRED") {
      this.stats.phase = "IDLE";
    }
  }

  async checkOpenClawOnline(): Promise<{ online: boolean; latencyMs: number | null }> {
    const start = Date.now();
    try {
      const res = await this.fetchImpl(`${this.config.openclawUrl}/`, {
        signal: AbortSignal.timeout(1200),
      });
      // Any HTTP response means the Gateway listener is alive
      return { online: res.status > 0, latencyMs: Date.now() - start };
    } catch {
      return { online: false, latencyMs: null };
    }
  }

  async checkOmniRoute(): Promise<{ online: boolean; models: string[] }> {
    let online = false;
    try {
      const res = await this.fetchImpl(`${this.config.omnirouteUrl}/api/monitoring/health`, {
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        const body = (await res.json()) as { status?: string };
        online = body.status === "healthy" || res.ok;
      }
    } catch {
      online = false;
    }

    if (!online) {
      return { online: false, models: [] };
    }

    if (this.cachedModels.expiresAt > Date.now() && this.cachedModels.items.length > 0) {
      return { online: true, models: this.cachedModels.items };
    }

    if (!this.config.omnirouteApiKey) {
      return { online: true, models: [this.config.defaultModel] };
    }

    try {
      const mRes = await this.fetchImpl(`${this.config.omnirouteUrl}/v1/models`, {
        headers: { Authorization: `Bearer ${this.config.omnirouteApiKey}` },
        signal: AbortSignal.timeout(2000),
      });
      if (mRes.ok) {
        const payload = (await mRes.json()) as { data?: Array<{ id?: string }> };
        const prioritized = (payload.data ?? [])
          .map((m) => m.id ?? "")
          .filter(Boolean)
          .filter(
            (id) =>
              id === "free-stack" ||
              id === "free-summary" ||
              id.includes("tokenrouter") ||
              id.includes("gemini") ||
              id.includes("vision") ||
              id.startsWith("auto/"),
          )
          .slice(0, 40);
        const items = prioritized.length > 0 ? prioritized : [this.config.defaultModel];
        this.cachedModels = { items, expiresAt: Date.now() + 15_000 };
        return { online: true, models: items };
      }
    } catch {
      // Fallback to default model list on transient fetch error
    }

    return { online: true, models: [this.config.defaultModel] };
  }

  readChannelFlags(): {
    telegramConfigured: boolean;
    browserEnabled: boolean;
    desktopEnabled: boolean;
  } {
    const telegramConfigured = Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
    let browserEnabled = false;
    let desktopEnabled = false;
    try {
      if (fs.existsSync(this.config.configFile)) {
        const raw = fs.readFileSync(this.config.configFile, "utf8");
        browserEnabled = /"browser"\s*:\s*\{[^}]*"enabled"\s*:\s*true/s.test(raw);
        desktopEnabled = /"desktop"\s*:\s*\{[\s\S]*?"enabled"\s*:\s*true/.test(raw);
      }
    } catch {
      // Non-fatal metadata check
    }
    return { telegramConfigured, browserEnabled, desktopEnabled };
  }

  async getSnapshot(): Promise<TelemetrySnapshot> {
    const [openclaw, omniroute, ollamaModels] = await Promise.all([
      this.checkOpenClawOnline(),
      this.checkOmniRoute(),
      probeOllamaModels(this.config.ollamaUrl, this.fetchImpl),
    ]);

    const providers = listConfiguredDirectProviders(this.config).map((p) =>
      p.id === "ollama" && ollamaModels.length > 0 ? { ...p, models: ollamaModels } : p,
    );

    const directOptions: ModelOption[] = [];
    for (const p of providers) {
      if (p.configured) {
        directOptions.push(...p.models);
      }
    }

    const baseModels = omniroute.online ? omniroute.models : [];
    const seen = new Set<string>(baseModels);
    const mergedOptions: ModelOption[] = baseModels.map((id) => ({
      id,
      label: formatModelLabel(id),
    }));
    for (const opt of directOptions) {
      if (!seen.has(opt.id)) {
        seen.add(opt.id);
        mergedOptions.push(opt);
      }
    }
    if (mergedOptions.length === 0) {
      mergedOptions.push({
        id: this.config.defaultModel,
        label: formatModelLabel(this.config.defaultModel),
      });
    }

    const mergedIds = mergedOptions.map((o) => o.id);

    return {
      ts: new Date().toISOString(),
      product: "Vyrkyr AI",
      pronounced: "Worker AI",
      openclaw: { ...openclaw, url: redactSecrets(this.config.openclawUrl) },
      omniroute: {
        online: omniroute.online,
        url: redactSecrets(this.config.omnirouteUrl),
        modelCount: mergedIds.length,
        models: mergedIds,
        modelOptions: mergedOptions,
      },
      providers,
      channels: this.readChannelFlags(),
      stats: { ...this.stats },
    };
  }
}
