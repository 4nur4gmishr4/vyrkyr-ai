import { Hono } from "hono";
import {
  authenticateRequest,
  createSignedSessionCookieValue,
  SESSION_COOKIE_NAME,
  verifyBearerToken,
} from "./auth.ts";
import { D1ChatStore, type StoredToolTrace } from "./d1Store.ts";
import type { RuntimeEnv } from "./env.ts";
import {
  buildModelCatalog,
  formatError,
  listConfiguredEdgeProviders,
  parseSsePayload,
  resolveEdgeModel,
  sanitizeOriginUrl,
} from "./models.ts";
import { redactSecrets } from "./redact.ts";
import {
  validateChatRequest,
  validateLogin,
  validateSessionCreate,
  validateSessionRename,
} from "./validate.ts";

const VYRKYR_STRICT_DIRECTIVE = [
  "You are Vyrkyr AI ('Worker'), a strict, token-optimal autonomous work agent.",
  "Rules: Zero filler or flattery. State facts, commands, and paths directly.",
  "Challenge flawed assumptions immediately before acting. Prefer CLI/DOM over screenshots.",
  "Fail fast: max 2 diagnostic probes before requesting missing credentials or login.",
  "Emit [TAKEOVER REQUIRED] and pause on OTP, 2FA, CAPTCHA, password walls, or payments.",
  "Never fabricate results or print secrets.",
].join(" ");

const EDGE_BRIDGE_GUIDE = [
  "# Vyrkyr AI — Cloudflare Edge Runtime",
  "",
  "This cockpit is running 24x7 on Cloudflare Workers, Workers AI, and Cloudflare D1.",
  "Conversation threads, edit/retry branching, and fast model inference run globally at the edge even when your laptop or VPS is powered off.",
  "",
  "## Connecting Live Browser & OS Execution (Optional)",
  "",
  "To unlock Chromium CDP screen takeover and local workspace inspection from this URL:",
  "1. Run Vyrkyr Cockpit on your host or VPS (`docker compose up -d`).",
  "2. Expose it privately through a Cloudflare Tunnel (`cloudflared tunnel`).",
  "3. Attach the origin secret on the Worker:",
  "   `npx wrangler secret put ORIGIN_URL`",
  "   `npx wrangler secret put ORIGIN_TOKEN`",
].join("\n");

const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob:",
  "connect-src 'self' ws: wss:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

function isHttpsRequest(headers: Headers, requestUrl: string): boolean {
  const proto = headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0]!.trim().toLowerCase() === "https";
  return requestUrl.startsWith("https://");
}

function originHeaders(env: RuntimeEnv, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const token = env.ORIGIN_TOKEN?.trim() || env.VYRKYR_UI_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function buildTelemetrySnapshot(env: RuntimeEnv, store: D1ChatStore) {
  const origin = sanitizeOriginUrl(env.ORIGIN_URL);
  const providers = listConfiguredEdgeProviders(env);
  const catalog = buildModelCatalog(env);
  const dbStats = await store.getStats();

  let openclaw: { online: boolean; url: string; latencyMs: number | null } = {
    online: false,
    url: "",
    latencyMs: null,
  };
  let channels = {
    telegramConfigured: false,
    browserEnabled: false,
    desktopEnabled: false,
  };

  if (origin) {
    const started = Date.now();
    try {
      const res = await fetch(`${origin}/api/telemetry`, {
        headers: originHeaders(env),
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const remote = (await res.json()) as {
          openclaw?: { online?: boolean; latencyMs?: number | null };
          channels?: typeof channels;
          omniroute?: { modelOptions?: Array<{ id: string; label: string }> };
        };
        openclaw = {
          online: Boolean(remote.openclaw?.online),
          url: "origin://tunnel",
          latencyMs: remote.openclaw?.latencyMs ?? Date.now() - started,
        };
        if (remote.channels) channels = remote.channels;
        if (remote.omniroute?.modelOptions) {
          const seen = new Set(catalog.map((m) => m.id));
          for (const opt of remote.omniroute.modelOptions) {
            if (!seen.has(opt.id)) {
              seen.add(opt.id);
              catalog.push(opt);
            }
          }
        }
      }
    } catch {
      // Origin tunnel offline or unreachable; fall back to pure edge telemetry
    }
  }

  return {
    ts: new Date().toISOString(),
    product: "Vyrkyr AI" as const,
    pronounced: "Worker AI" as const,
    openclaw,
    omniroute: {
      online: true,
      url: "cloudflare://workers-ai",
      modelCount: catalog.length,
      models: catalog.map((m) => m.id),
      modelOptions: catalog,
    },
    providers,
    channels,
    stats: {
      activeRuns: 0,
      totalRuns: dbStats.totalRuns,
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      lastRoute: "direct" as const,
      lastModel: dbStats.lastModel || catalog[0]?.id || "auto/best-coding",
      lastLatencyMs: dbStats.lastLatencyMs,
      phase: "IDLE" as const,
    },
  };
}

async function openEdgeModelStream(
  resolved: ReturnType<typeof resolveEdgeModel>,
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  env: RuntimeEnv,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array> | { immediateText: string }> {
  if (resolved.route === "direct" && resolved.endpointUrl && resolved.apiKey) {
    const res = await fetch(resolved.endpointUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${resolved.apiKey}`,
      },
      body: JSON.stringify({
        model: resolved.upstreamModel,
        messages,
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal,
    });
    if (!res.ok || !res.body) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`Provider returned ${res.status}: ${redactSecrets(errBody.slice(0, 240))}`);
    }
    return res.body;
  }

  // @cf/openai/gpt-oss-* models expect the Workers AI Responses API shape (`instructions` + `input`)
  if (resolved.upstreamModel.startsWith("@cf/openai/gpt-oss-")) {
    const systemMsg = messages.find((m) => m.role === "system")?.content ?? VYRKYR_STRICT_DIRECTIVE;
    const convText = messages
      .filter((m) => m.role !== "system")
      .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`)
      .join("\n\n");
    const aiResult = (await env.AI.run(
      resolved.upstreamModel as keyof AiModels,
      {
        instructions: systemMsg,
        input: convText,
        reasoning: { effort: "low" },
      } as Record<string, unknown>,
    )) as {
      output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
      output_text?: string;
    };

    let extracted = typeof aiResult?.output_text === "string" ? aiResult.output_text : "";
    if (!extracted && Array.isArray(aiResult?.output)) {
      const parts: string[] = [];
      for (const item of aiResult.output) {
        if (item.type === "message" && Array.isArray(item.content)) {
          for (const block of item.content) {
            if (typeof block.text === "string") parts.push(block.text);
          }
        }
      }
      extracted = parts.join("");
    }
    return { immediateText: extracted };
  }

  const aiResult = await env.AI.run(
    resolved.upstreamModel as keyof AiModels,
    {
      messages,
      stream: true,
      max_tokens: 2048,
    } as Record<string, unknown>,
  );

  if (aiResult instanceof ReadableStream) {
    return aiResult as ReadableStream<Uint8Array>;
  }

  const obj = aiResult as {
    response?: unknown;
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  const immediateText =
    typeof obj?.response === "string"
      ? obj.response
      : typeof obj?.choices?.[0]?.message?.content === "string"
        ? obj.choices[0].message.content
        : "";
  return { immediateText };
}

export function createEdgeApp(opts?: { fetchImpl?: typeof fetch }) {
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const app = new Hono<{ Bindings: RuntimeEnv }>();

  app.use("*", async (c, next) => {
    try {
      await next();
    } catch (err) {
      console.error("[vyrkyr-edge] unhandled error", redactSecrets(String(err)));
      if (c.req.path.startsWith("/api/")) {
        return c.json({ error: "Internal worker error" }, 500);
      }
      return c.text("Internal error", 500);
    }
    c.header("Content-Security-Policy", CSP_POLICY);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    c.header("Cross-Origin-Opener-Policy", "same-origin");
    c.header("Cross-Origin-Resource-Policy", "same-origin");
  });

  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      service: "vyrkyr-edge",
      product: "Vyrkyr AI",
      ts: new Date().toISOString(),
    }),
  );

  app.get("/api/auth/session", async (c) => {
    const auth = await authenticateRequest(c.req.raw.headers, c.env, fetchImpl);
    return c.json({
      authenticated: auth.authenticated,
      mode: auth.mode,
      email: auth.email ?? null,
    });
  });

  app.post("/api/auth/login", async (c) => {
    let rawJson: unknown = {};
    try {
      rawJson = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }
    const parsed = validateLogin(rawJson);
    if (!parsed.success) {
      return c.json({ error: parsed.error }, 400);
    }
    const secret = c.env.VYRKYR_UI_TOKEN?.trim() ?? "";
    if (!secret) {
      if (c.env.ALLOW_UNAUTHENTICATED === "true") {
        return c.json({ authenticated: true, mode: "open" });
      }
      return c.json({ error: "Access token secret not configured on worker" }, 503);
    }

    const ok = await verifyBearerToken(`Bearer ${parsed.data.token}`, secret);
    if (!ok) {
      return c.json({ error: "Invalid access token" }, 401);
    }
    const cookieVal = await createSignedSessionCookieValue(secret);
    const secureAttr = isHttpsRequest(c.req.raw.headers, c.req.url) ? "; Secure" : "";
    c.header(
      "Set-Cookie",
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(cookieVal)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secureAttr}`,
    );
    return c.json({ authenticated: true, mode: "cookie" });
  });

  app.post("/api/auth/logout", (c) => {
    const secureAttr = isHttpsRequest(c.req.raw.headers, c.req.url) ? "; Secure" : "";
    c.header(
      "Set-Cookie",
      `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureAttr}`,
    );
    return c.json({ ok: true });
  });

  app.use("/api/*", async (c, next) => {
    if (
      c.req.path === "/api/health" ||
      c.req.path === "/api/auth/session" ||
      c.req.path === "/api/auth/login" ||
      c.req.path === "/api/auth/logout"
    ) {
      return next();
    }
    const auth = await authenticateRequest(c.req.raw.headers, c.env, fetchImpl);
    if (!auth.authenticated) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    await next();
  });

  app.use("/ws/*", async (c, next) => {
    const reqUrl = new URL(c.req.url);
    const headers = new Headers(c.req.raw.headers);
    const queryToken = reqUrl.searchParams.get("token");
    if (queryToken && !headers.has("authorization")) {
      headers.set("authorization", `Bearer ${queryToken}`);
    }
    const auth = await authenticateRequest(headers, c.env, fetchImpl);
    if (!auth.authenticated) {
      return c.text("Unauthorized", 401);
    }
    await next();
  });

  app.get("/api/telemetry", async (c) => {
    const store = new D1ChatStore(c.env.DB);
    return c.json(await buildTelemetrySnapshot(c.env, store));
  });

  app.get("/api/sessions", async (c) => {
    const store = new D1ChatStore(c.env.DB);
    return c.json({ sessions: await store.listSessions() });
  });

  app.post("/api/sessions", async (c) => {
    let rawJson: unknown = {};
    try {
      rawJson = await c.req.json();
    } catch {
      rawJson = {};
    }
    const parsed = validateSessionCreate(rawJson);
    if (!parsed.success) {
      return c.json({ error: parsed.error }, 400);
    }
    const store = new D1ChatStore(c.env.DB);
    const session = await store.createSession(parsed.data.title, parsed.data.id);
    return c.json({ session }, 201);
  });

  app.patch("/api/sessions/:id", async (c) => {
    let rawJson: unknown = {};
    try {
      rawJson = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }
    const parsed = validateSessionRename(rawJson);
    if (!parsed.success) {
      return c.json({ error: parsed.error }, 400);
    }
    const store = new D1ChatStore(c.env.DB);
    const session = await store.renameSession(c.req.param("id"), parsed.data.title);
    if (!session) return c.json({ error: "Session not found" }, 404);
    return c.json({ session });
  });

  app.delete("/api/sessions/:id", async (c) => {
    const store = new D1ChatStore(c.env.DB);
    const deleted = await store.deleteSession(c.req.param("id"));
    if (!deleted) return c.json({ error: "Session not found" }, 404);
    return c.json({ ok: true });
  });

  app.get("/api/sessions/:id/messages", async (c) => {
    const store = new D1ChatStore(c.env.DB);
    const sessionId = c.req.param("id");
    const [session, messages] = await Promise.all([
      store.getSession(sessionId),
      store.getMessages(sessionId),
    ]);
    return c.json({ session, messages });
  });

  app.delete("/api/sessions/:id/messages", async (c) => {
    const sessionId = c.req.param("id");
    const fromMessageId = c.req.query("fromMessageId") ?? "";
    if (!fromMessageId) {
      return c.json({ error: "Missing fromMessageId query parameter" }, 400);
    }
    const inclusive = c.req.query("inclusive") !== "false";
    const store = new D1ChatStore(c.env.DB);
    const deleted = await store.truncateFromMessage(sessionId, fromMessageId, inclusive);
    return c.json({ ok: true, deleted });
  });

  app.get("/api/workspace", async (c) => {
    const origin = sanitizeOriginUrl(c.env.ORIGIN_URL);
    if (origin) {
      const upstream = await fetch(`${origin}/api/workspace`, {
        headers: originHeaders(c.env),
        signal: AbortSignal.timeout(8000),
      });
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
      });
    }
    return c.json({
      root: "cloudflare-edge",
      files: [
        {
          name: "EDGE_BRIDGE.md",
          path: "EDGE_BRIDGE.md",
          kind: "file",
          size: new TextEncoder().encode(EDGE_BRIDGE_GUIDE).length,
        },
      ],
    });
  });

  app.get("/api/workspace/file", async (c) => {
    const origin = sanitizeOriginUrl(c.env.ORIGIN_URL);
    const relPath = c.req.query("path") ?? "";
    if (origin) {
      const upstream = await fetch(
        `${origin}/api/workspace/file?path=${encodeURIComponent(relPath)}`,
        {
          headers: originHeaders(c.env),
          signal: AbortSignal.timeout(8000),
        },
      );
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
      });
    }
    if (relPath !== "EDGE_BRIDGE.md") {
      return c.json({ error: "File not found in edge sandbox" }, 404);
    }
    return c.json({
      path: "EDGE_BRIDGE.md",
      size: new TextEncoder().encode(EDGE_BRIDGE_GUIDE).length,
      truncated: false,
      content: EDGE_BRIDGE_GUIDE,
    });
  });

  app.get("/api/screen/state", async (c) => {
    const origin = sanitizeOriginUrl(c.env.ORIGIN_URL);
    if (!origin) {
      return c.json({ running: false, pages: [], activePage: null });
    }
    try {
      const upstream = await fetch(`${origin}/api/screen/state`, {
        headers: originHeaders(c.env),
        signal: AbortSignal.timeout(5000),
      });
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
      });
    } catch {
      return c.json({ running: false, pages: [], activePage: null });
    }
  });

  app.all("/api/screen/*", async (c) => {
    const origin = sanitizeOriginUrl(c.env.ORIGIN_URL);
    if (!origin) {
      return c.json(
        { error: "Live browser takeover requires a connected OpenClaw origin (ORIGIN_URL)." },
        503,
      );
    }
    const url = new URL(c.req.url);
    const upstream = await fetch(`${origin}${url.pathname}${url.search}`, {
      method: c.req.method,
      headers: originHeaders(c.env, {
        "Content-Type": c.req.header("content-type") ?? "application/json",
      }),
      body: c.req.method === "GET" || c.req.method === "HEAD" ? undefined : c.req.raw.body,
      signal: AbortSignal.timeout(15_000),
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
    });
  });

  app.post("/api/chat", async (c) => {
    let rawJson: unknown;
    try {
      rawJson = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    const parsed = validateChatRequest(rawJson);
    if (!parsed.success) {
      return c.json({ error: parsed.error }, 400);
    }

    const { sessionId, replaceFromMessageId, reuseLastUser } = parsed.data;
    const store = new D1ChatStore(c.env.DB);
    await store.ensureSession(sessionId);

    if (replaceFromMessageId) {
      await store.truncateFromMessage(sessionId, replaceFromMessageId, true);
    }

    const storedBefore = await store.getMessages(sessionId);
    let userMessageId = "";
    let historyTurns = parsed.data.history;

    if (reuseLastUser) {
      const lastUserIdx = [...storedBefore].reverse().findIndex((m) => m.role === "user");
      if (lastUserIdx !== -1) {
        const idx = storedBefore.length - 1 - lastUserIdx;
        userMessageId = storedBefore[idx]!.id;
        if (!historyTurns) {
          historyTurns = storedBefore.slice(0, idx).slice(-12).map((m) => ({
            role: m.role,
            content: m.content,
          }));
        }
      }
    }

    if (!userMessageId) {
      const savedUser = await store.appendMessage(sessionId, {
        role: "user",
        content: parsed.data.message,
      });
      userMessageId = savedUser.id;
      if (!historyTurns) {
        historyTurns = storedBefore.slice(-12).map((m) => ({
          role: m.role,
          content: m.content,
        }));
      }
    }

    const resolved = resolveEdgeModel(parsed.data.model, parsed.data.mode, c.env);
    const origin = sanitizeOriginUrl(c.env.ORIGIN_URL);

    if (resolved.route === "origin" && origin) {
      const upstream = await fetch(`${origin}/api/chat`, {
        method: "POST",
        headers: originHeaders(c.env, { "Content-Type": "application/json" }),
        body: JSON.stringify(parsed.data),
        signal: c.req.raw.signal,
      });
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    const runId = crypto.randomUUID();
    const assistantMessageId = crypto.randomUUID();
    const startedAt = Date.now();
    const encoder = new TextEncoder();
    const textDecoder = new TextDecoder();

    const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      { role: "system", content: VYRKYR_STRICT_DIRECTIVE },
      ...(historyTurns ?? []).slice(-8).map((t) => ({ role: t.role, content: t.content })),
      { role: "user", content: parsed.data.message },
    ];

    const readable = new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (ev: Record<string, unknown>) => {
          controller.enqueue(encoder.encode(`${JSON.stringify(ev)}\n`));
        };

        let accContent = "";
        let errorMsg: string | undefined;
        let takeoverSignaled = false;
        let promptTokens = 0;
        let completionTokens = 0;
        let totalTokens = 0;
        const tools: StoredToolTrace[] = [];

        emit({
          type: "meta",
          runId,
          route: resolved.route === "direct" ? "direct" : "omniroute",
          model: resolved.displayId,
          sessionId,
          userMessageId,
          assistantMessageId,
          ts: new Date().toISOString(),
        });
        emit({ type: "phase", phase: "PLANNING" });

        try {
          const streamOrText = await openEdgeModelStream(
            resolved,
            messages,
            c.env,
            c.req.raw.signal,
          );
          emit({ type: "phase", phase: "EXECUTING" });

          if (!(streamOrText instanceof ReadableStream)) {
            if (streamOrText.immediateText) {
              accContent = streamOrText.immediateText;
              emit({ type: "delta", delta: streamOrText.immediateText });
            }
          } else {
            const reader = streamOrText.getReader();
            let sseBuffer = "";
            try {
              while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                sseBuffer += textDecoder.decode(value, { stream: true });
                const lines = sseBuffer.split(/\r?\n/);
                sseBuffer = lines.pop() ?? "";

                for (const rawLine of lines) {
                  const line = rawLine.trim();
                  if (!line.startsWith("data:")) continue;
                  const payload = line.slice(5).trim();
                  if (!payload || payload === "[DONE]") continue;

                  const parsedChunk = parseSsePayload(payload);
                  if (!parsedChunk) continue;

                  if (parsedChunk.usage) {
                    promptTokens = parsedChunk.usage.promptTokens;
                    completionTokens = parsedChunk.usage.completionTokens;
                    totalTokens = parsedChunk.usage.totalTokens;
                    emit({ type: "usage", usage: parsedChunk.usage });
                  }

                  if (parsedChunk.toolCalls) {
                    for (const tc of parsedChunk.toolCalls) {
                      tools.push(tc);
                      emit({ type: "tool_call", ...tc });
                    }
                  }

                  if (parsedChunk.delta) {
                    const cleanDelta =
                      accContent.length === 0
                        ? parsedChunk.delta.replace(/^\n+/, "")
                        : parsedChunk.delta;
                    if (!cleanDelta) continue;
                    accContent += cleanDelta;
                    emit({ type: "delta", delta: cleanDelta });
                    if (!takeoverSignaled && accContent.includes("[TAKEOVER REQUIRED]")) {
                      takeoverSignaled = true;
                      emit({ type: "phase", phase: "TAKEOVER_REQUIRED" });
                    }
                  }
                }
              }
            } finally {
              reader.releaseLock();
            }
          }
        } catch (err) {
          errorMsg = formatError(err);
          emit({ type: "error", message: errorMsg });
          emit({ type: "phase", phase: "ERROR" });
        }

        const latencyMs = Date.now() - startedAt;
        if (accContent || errorMsg) {
          await store.appendMessage(sessionId, {
            id: assistantMessageId,
            role: "assistant",
            content: accContent,
            route: resolved.route === "direct" ? "direct" : "omniroute",
            model: resolved.displayId,
            latencyMs,
            tokens:
              totalTokens > 0 || promptTokens > 0 || completionTokens > 0
                ? { prompt: promptTokens, completion: completionTokens, total: totalTokens }
                : undefined,
            tools: tools.length > 0 ? tools : undefined,
            takeoverRequired: takeoverSignaled,
            error: errorMsg,
          });
        }

        emit({ type: "done", latencyMs });
        emit({ type: "phase", phase: errorMsg ? "ERROR" : "IDLE" });
        controller.close();
      },
    });

    return new Response(readable, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  app.get("/ws/telemetry", async (c) => {
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
      return c.text("Expected WebSocket upgrade", 426);
    }
    const store = new D1ChatStore(c.env.DB);
    const snapshot = await buildTelemetrySnapshot(c.env, store);
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    server.send(JSON.stringify({ type: "telemetry", data: snapshot }));
    server.addEventListener("message", () => {
      try {
        server.send(JSON.stringify({ type: "telemetry", data: snapshot }));
      } catch {
        // Ignore closed socket
      }
    });
    return new Response(null, { status: 101, webSocket: client });
  });

  app.get("/ws/screen", async (c) => {
    const origin = sanitizeOriginUrl(c.env.ORIGIN_URL);
    if (!origin || c.req.header("upgrade")?.toLowerCase() !== "websocket") {
      return c.text("Origin browser tunnel not configured", 503);
    }
    const url = new URL(c.req.url);
    return fetch(`${origin}${url.pathname}${url.search}`, {
      headers: originHeaders(c.env, { Upgrade: "websocket" }),
    });
  });

  app.all("*", (c) => {
    if (c.req.path.startsWith("/api/")) {
      return c.json({ error: "Not found" }, 404);
    }
    return c.env.ASSETS.fetch(c.req.raw);
  });

  return app;
}

const app = createEdgeApp();

export default {
  fetch(request: Request, env: RuntimeEnv, ctx: ExecutionContext) {
    return app.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<RuntimeEnv>;
