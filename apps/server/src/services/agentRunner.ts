import crypto from "node:crypto";
import type { AppConfig } from "../config/env.ts";
import { redactSecrets } from "../security/redact.ts";
import { resolveDirectUpstream } from "./directProviders.ts";
import type { TelemetryService, WorkerPhase } from "./telemetry.ts";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface RunAgentInput {
  message: string;
  sessionId: string;
  model?: string;
  mode: "auto" | "openclaw" | "omniroute" | "direct";
  history?: ChatTurn[];
  signal: AbortSignal;
}

export type VyrkyrStreamEvent =
  | { type: "meta"; runId: string; route: "openclaw" | "omniroute" | "direct"; model: string; sessionId: string; ts: string }
  | { type: "phase"; phase: WorkerPhase }
  | { type: "heartbeat"; elapsedMs: number; detail: string }
  | { type: "delta"; delta: string }
  | { type: "tool_call"; id: string; name: string; arguments: string }
  | { type: "usage"; usage: { promptTokens: number; completionTokens: number; totalTokens: number } }
  | { type: "error"; message: string }
  | { type: "done"; latencyMs: number };

const VYRKYR_STRICT_DIRECTIVE = [
  "You are Vyrkyr AI ('Worker'), a strict, token-optimal autonomous work agent.",
  "Rules: Zero filler or flattery. State facts, commands, and paths directly.",
  "Challenge flawed assumptions immediately before acting. Prefer CLI/DOM over screenshots.",
  "Fail fast: max 2 diagnostic probes before requesting missing credentials or login.",
  "Emit [TAKEOVER REQUIRED] and pause on OTP, 2FA, CAPTCHA, password walls, or payments.",
  "Never fabricate results or print secrets.",
].join(" ");

interface OpenAiChunk {
  choices?: Array<{
    delta?: {
      content?: string;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

async function openUpstreamStream(opts: {
  url: string;
  apiKey: string;
  model: string;
  message: string;
  history: ChatTurn[];
  sessionId: string;
  includeSystemPrompt: boolean;
  signal: AbortSignal;
  fetchImpl: typeof fetch;
}): Promise<Response> {
  const messages: Array<{ role: string; content: string }> = [];
  if (opts.includeSystemPrompt) {
    messages.push({ role: "system", content: VYRKYR_STRICT_DIRECTIVE });
  }
  for (const turn of opts.history.slice(-8)) {
    messages.push({ role: turn.role, content: turn.content });
  }
  messages.push({ role: "user", content: opts.message });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-openclaw-session-key": opts.sessionId,
  };
  if (opts.apiKey) {
    headers.Authorization = `Bearer ${opts.apiKey}`;
  }

  return opts.fetchImpl(opts.url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: opts.model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
    }),
    signal: opts.signal,
  });
}

function waitMs(ms: number): Promise<"__heartbeat__"> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("__heartbeat__"), ms);
    timer.unref?.();
  });
}

/** Streams real-time NDJSON agent execution events over OpenClaw, OmniRoute, or direct provider APIs. */
export async function* streamVyrkyrRun(
  input: RunAgentInput,
  deps: {
    config: AppConfig;
    telemetry: TelemetryService;
    fetchImpl?: typeof fetch;
    heartbeatIntervalMs?: number;
  },
): AsyncGenerator<VyrkyrStreamEvent> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const heartbeatIntervalMs = deps.heartbeatIntervalMs ?? 3000;
  const runId = `run_${crypto.randomUUID().slice(0, 12)}`;
  const startedAt = Date.now();
  const requestedModel = input.model?.trim() || deps.config.defaultModel;
  const explicitDirectModel = requestedModel.startsWith("direct/");

  let route: "openclaw" | "omniroute" | "direct" =
    input.mode === "direct" || explicitDirectModel
      ? "direct"
      : input.mode === "omniroute"
        ? "omniroute"
        : "openclaw";
  let activeModel = requestedModel;
  let upstreamRes: Response | null = null;
  let lastErrorText = "";

  // 1. Try full autonomous OpenClaw Worker unless user requested direct/fast mode or a direct/* model
  if (input.mode !== "omniroute" && input.mode !== "direct" && !explicitDirectModel) {
    try {
      const ocRes = await openUpstreamStream({
        url: `${deps.config.openclawUrl}/v1/chat/completions`,
        apiKey: deps.config.openclawGatewayToken,
        model: "openclaw:main",
        message: input.message,
        history: input.history ?? [],
        sessionId: input.sessionId,
        includeSystemPrompt: false,
        signal: input.signal,
        fetchImpl,
      });
      if (ocRes.ok && ocRes.body) {
        route = "openclaw";
        activeModel = "openclaw:main";
        upstreamRes = ocRes;
      } else {
        const errBody = await ocRes.text().catch(() => "");
        lastErrorText = `OpenClaw gateway returned ${ocRes.status}: ${errBody.slice(0, 300)}`;
        if (input.mode === "openclaw") {
          yield { type: "error", message: redactSecrets(lastErrorText) };
          yield { type: "done", latencyMs: Date.now() - startedAt };
          return;
        }
      }
    } catch (err) {
      if (input.signal.aborted) {
        yield { type: "error", message: "Stopped." };
        yield { type: "done", latencyMs: Date.now() - startedAt };
        return;
      }
      lastErrorText = `OpenClaw gateway unreachable: ${String(err)}`;
      if (input.mode === "openclaw") {
        yield { type: "error", message: redactSecrets(lastErrorText) };
        yield { type: "done", latencyMs: Date.now() - startedAt };
        return;
      }
    }
  }

  // 2. Try OmniRoute (skipped if user explicitly chose a direct/* provider model or has no OmniRoute URL/key when direct keys exist)
  const directTarget = resolveDirectUpstream(requestedModel, deps.config);
  const shouldPreferDirect =
    explicitDirectModel || (input.mode === "direct" && !deps.config.omnirouteApiKey && Boolean(directTarget));

  if (!upstreamRes && !shouldPreferDirect && input.mode !== "openclaw") {
    if (deps.config.omnirouteUrl && (deps.config.omnirouteApiKey || !directTarget)) {
      try {
        const omniRes = await openUpstreamStream({
          url: `${deps.config.omnirouteUrl}/v1/chat/completions`,
          apiKey: deps.config.omnirouteApiKey,
          model: requestedModel,
          message: input.message,
          history: input.history ?? [],
          sessionId: input.sessionId,
          includeSystemPrompt: true,
          signal: input.signal,
          fetchImpl,
        });
        if (omniRes.ok && omniRes.body) {
          route = "omniroute";
          activeModel = requestedModel;
          upstreamRes = omniRes;
        } else {
          const errText = await omniRes.text().catch(() => "");
          lastErrorText = `Upstream omniroute error (${omniRes.status}): ${errText.slice(0, 300)}`;
        }
      } catch (err) {
        if (input.signal.aborted) {
          yield { type: "error", message: "Stopped." };
          yield { type: "done", latencyMs: Date.now() - startedAt };
          return;
        }
        lastErrorText = `Upstream inference unreachable: ${String(err)}`;
      }
    }
  }

  // 3. Direct first-party provider API fallback or explicit direct/* model (Gemini, Groq, Cerebras, Cloudflare, NVIDIA, Ollama)
  if (!upstreamRes && directTarget && input.mode !== "openclaw") {
    try {
      const directRes = await openUpstreamStream({
        url: directTarget.url,
        apiKey: directTarget.apiKey,
        model: directTarget.upstreamModel,
        message: input.message,
        history: input.history ?? [],
        sessionId: input.sessionId,
        includeSystemPrompt: true,
        signal: input.signal,
        fetchImpl,
      });
      if (directRes.ok && directRes.body) {
        route = "direct";
        activeModel = directTarget.displayModel;
        upstreamRes = directRes;
      } else {
        const errText = await directRes.text().catch(() => "");
        lastErrorText = `Upstream direct (${directTarget.providerId}) error (${directRes.status}): ${errText.slice(0, 300)}`;
      }
    } catch (err) {
      if (input.signal.aborted) {
        yield { type: "error", message: "Stopped." };
        yield { type: "done", latencyMs: Date.now() - startedAt };
        return;
      }
      lastErrorText = `Direct provider (${directTarget.providerId}) unreachable: ${String(err)}`;
    }
  }

  if (!upstreamRes || !upstreamRes.ok || !upstreamRes.body) {
    yield {
      type: "error",
      message: redactSecrets(
        lastErrorText ||
          "No active AI provider responded. Configure OMNIROUTE_API_KEY, GEMINI_API_KEY, GROQ_API_KEY, CEREBRAS_API_KEY, CF_API_TOKEN, or OLLAMA_BASE_URL in .env.",
      ),
    };
    yield { type: "done", latencyMs: Date.now() - startedAt };
    return;
  }

  deps.telemetry.recordRunStart(route, activeModel);
  yield {
    type: "meta",
    runId,
    route,
    model: activeModel,
    sessionId: input.sessionId,
    ts: new Date().toISOString(),
  };
  yield { type: "phase", phase: "EXECUTING" };
  deps.telemetry.recordPhase("EXECUTING");

  let promptTokens = 0;
  let completionTokens = 0;
  let fullTextBuffer = "";
  let takeoverSignaled = false;

  const reader = upstreamRes.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = "";
  let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;

  try {
    while (true) {
      if (!pendingRead) {
        pendingRead = reader.read();
      }
      const raced = await Promise.race([pendingRead, waitMs(heartbeatIntervalMs)]);
      if (raced === "__heartbeat__") {
        yield {
          type: "heartbeat",
          elapsedMs: Date.now() - startedAt,
          detail: route === "openclaw" ? "Executing tools & reasoning" : "Waiting for model",
        };
        continue;
      }

      pendingRead = null;
      const { value, done } = raced;
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });

      const lines = sseBuffer.split(/\r?\n/);
      sseBuffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;

        let parsed: OpenAiChunk;
        try {
          parsed = JSON.parse(payload) as OpenAiChunk;
        } catch {
          continue;
        }

        if (parsed.usage) {
          promptTokens = parsed.usage.prompt_tokens ?? promptTokens;
          completionTokens = parsed.usage.completion_tokens ?? completionTokens;
          yield {
            type: "usage",
            usage: {
              promptTokens,
              completionTokens,
              totalTokens: parsed.usage.total_tokens ?? promptTokens + completionTokens,
            },
          };
        }

        const choice = parsed.choices?.[0];
        if (!choice?.delta) continue;

        if (choice.delta.tool_calls) {
          for (const tc of choice.delta.tool_calls) {
            yield {
              type: "tool_call",
              id: tc.id ?? `tool_${tc.index ?? 0}`,
              name: tc.function?.name ?? "tool",
              arguments: tc.function?.arguments ?? "",
            };
          }
        }

        if (typeof choice.delta.content === "string" && choice.delta.content.length > 0) {
          fullTextBuffer += choice.delta.content;
          yield { type: "delta", delta: choice.delta.content };

          if (!takeoverSignaled && fullTextBuffer.includes("[TAKEOVER REQUIRED]")) {
            takeoverSignaled = true;
            deps.telemetry.recordPhase("TAKEOVER_REQUIRED");
            yield { type: "phase", phase: "TAKEOVER_REQUIRED" };
          }
        }
      }
    }
  } catch (err) {
    if (!input.signal.aborted) {
      yield { type: "error", message: redactSecrets(`Stream interrupted: ${String(err)}`) };
      deps.telemetry.recordPhase("ERROR");
    }
  } finally {
    reader.releaseLock();
    const latencyMs = Date.now() - startedAt;
    deps.telemetry.recordRunComplete(latencyMs, promptTokens, completionTokens);
    yield { type: "done", latencyMs };
  }
}
