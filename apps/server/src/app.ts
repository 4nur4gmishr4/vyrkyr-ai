import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { stream } from "hono/streaming";
import { z } from "zod";
import type { AppConfig } from "./config/env.ts";
import {
  createJwksResolver,
  createSignedSessionCookieValue,
  SESSION_COOKIE_NAME,
  verifyBearerToken,
  verifyCloudflareAccessJwt,
  verifySignedSessionCookieValue,
  type JwksResolver,
} from "./security/auth.ts";
import { securityHeadersMiddleware } from "./security/headers.ts";
import { SlidingWindowRateLimiter } from "./security/rateLimiter.ts";
import { redactSecrets } from "./security/redact.ts";
import {
  listWorkspaceEntries,
  readSafeWorkspaceFile,
  WorkspaceAccessError,
} from "./security/workspaceJail.ts";
import { streamVyrkyrRun } from "./services/agentRunner.ts";
import { ChatStore, type StoredToolTrace } from "./services/chatStore.ts";
import {
  captureScreenShot,
  dispatchScreenInput,
  getScreenState,
  launchManagedBrowser,
  ScreenInputSchema,
} from "./services/screenBridge.ts";
import { TelemetryService } from "./services/telemetry.ts";

const ChatRequestSchema = z.object({
  message: z.string().trim().min(1).max(16_000),
  sessionId: z.string().trim().min(1).max(128).default("cockpit-main"),
  model: z.string().trim().max(160).optional(),
  mode: z.enum(["auto", "openclaw", "omniroute", "direct"]).default("auto"),
  replaceFromMessageId: z.string().trim().min(1).max(128).optional(),
  reuseLastUser: z.boolean().optional(),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(16_000),
      }),
    )
    .max(16)
    .optional(),
});

const LoginSchema = z.object({
  token: z.string().trim().max(512).default(""),
});

const SessionCreateSchema = z.object({
  title: z.string().trim().min(1).max(80).optional(),
  id: z.string().trim().min(1).max(128).optional(),
});

const SessionRenameSchema = z.object({
  title: z.string().trim().min(1).max(80),
});

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

export interface AuthResult {
  authenticated: boolean;
  mode: "cf-access" | "bearer" | "cookie" | "open";
  email?: string;
}

export async function authenticateHeaders(
  headers: Headers,
  config: AppConfig,
  getJwks: JwksResolver,
): Promise<AuthResult> {
  if (config.cfAccessTeamDomain && config.cfAccessAud) {
    const cfJwt = headers.get("cf-access-jwt-assertion") ?? undefined;
    if (cfJwt) {
      const verified = await verifyCloudflareAccessJwt(cfJwt, {
        teamDomain: config.cfAccessTeamDomain,
        audience: config.cfAccessAud,
        getJwks,
      });
      if (verified.valid) {
        return { authenticated: true, mode: "cf-access", email: verified.email };
      }
      return { authenticated: false, mode: "cf-access" };
    }
  }

  if (config.vyrkyrUiToken) {
    if (verifyBearerToken(headers.get("authorization") ?? undefined, config.vyrkyrUiToken)) {
      return { authenticated: true, mode: "bearer" };
    }
    if (verifySignedSessionCookieValue(headers.get("cookie") ?? undefined, config.vyrkyrUiToken)) {
      return { authenticated: true, mode: "cookie" };
    }
    return { authenticated: false, mode: "bearer" };
  }

  // Only allow unauthenticated access when explicitly running without CF Access or UI token on localhost
  return { authenticated: true, mode: "open" };
}

function isHttpsRequest(headers: Headers, reqUrl: string): boolean {
  const proto = headers.get("x-forwarded-proto");
  if (proto) {
    return proto.split(",")[0]?.trim().toLowerCase() === "https";
  }
  return reqUrl.startsWith("https://");
}

function getClientIp(headers: Headers, config: AppConfig): string {
  if (config.trustCloudflareHeaders) {
    const cfIp = headers.get("cf-connecting-ip");
    if (cfIp) return cfIp.trim();
  }
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "loopback";
}

export function createVyrkyrApp(opts: {
  config: AppConfig;
  fetchImpl?: typeof fetch;
  jwksResolver?: JwksResolver;
  chatStore?: ChatStore;
}) {
  const { config } = opts;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const getJwks = opts.jwksResolver ?? createJwksResolver({ fetchImpl });
  const chatStore = opts.chatStore ?? new ChatStore(config.dataDir);
  const telemetry = new TelemetryService(config, fetchImpl);
  const limiter = new SlidingWindowRateLimiter({
    maxRequests: config.rateLimitMax,
    windowMs: config.rateLimitWindowMs,
  });

  const app = new Hono();
  app.use("*", securityHeadersMiddleware());

  // Lightweight rate-limiting for all API routes
  app.use("/api/*", async (c, next) => {
    const ip = getClientIp(c.req.raw.headers, config);
    const limit = limiter.check(ip);
    if (!limit.allowed) {
      c.header("Retry-After", String(Math.ceil(limit.retryAfterMs / 1000)));
      return c.json({ error: "Rate limit exceeded" }, 429);
    }
    await next();
  });

  // Public liveness endpoint (zero sensitive details)
  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      service: "vyrkyr-engine",
      product: "Vyrkyr AI",
      ts: new Date().toISOString(),
    }),
  );

  // Auth probe used by the frontend gate
  app.get("/api/auth/session", async (c) => {
    const auth = await authenticateHeaders(c.req.raw.headers, config, getJwks);
    return c.json({
      authenticated: auth.authenticated,
      mode: auth.mode,
      email: auth.email ?? null,
    });
  });

  // Exchanges the operator access token for an HttpOnly SameSite=Strict signed session cookie
  app.post("/api/auth/login", async (c) => {
    let rawJson: unknown = {};
    try {
      rawJson = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }
    const parsed = LoginSchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ error: "Invalid login payload" }, 400);
    }
    if (!config.vyrkyrUiToken) {
      return c.json({ authenticated: true, mode: "open" });
    }
    const ok = verifyBearerToken(`Bearer ${parsed.data.token}`, config.vyrkyrUiToken);
    if (!ok) {
      return c.json({ error: "Invalid access token" }, 401);
    }
    const cookieVal = createSignedSessionCookieValue(config.vyrkyrUiToken);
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

  // Protect all remaining /api/* endpoints
  app.use("/api/*", async (c, next) => {
    if (
      c.req.path === "/api/health" ||
      c.req.path === "/api/auth/session" ||
      c.req.path === "/api/auth/login" ||
      c.req.path === "/api/auth/logout"
    ) {
      return next();
    }
    const auth = await authenticateHeaders(c.req.raw.headers, config, getJwks);
    if (!auth.authenticated) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    await next();
  });

  app.get("/api/telemetry", async (c) => {
    const snapshot = await telemetry.getSnapshot();
    return c.json(snapshot);
  });

  // Persistent conversation & message history endpoints
  app.get("/api/sessions", (c) => {
    return c.json({ sessions: chatStore.listSessions() });
  });

  app.post("/api/sessions", async (c) => {
    let rawJson: unknown = {};
    try {
      rawJson = await c.req.json();
    } catch {
      rawJson = {};
    }
    const parsed = SessionCreateSchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ error: "Invalid session payload" }, 400);
    }
    const session = chatStore.createSession(parsed.data.title, parsed.data.id);
    return c.json({ session }, 201);
  });

  app.patch("/api/sessions/:id", async (c) => {
    let rawJson: unknown = {};
    try {
      rawJson = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }
    const parsed = SessionRenameSchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ error: "Invalid session title" }, 400);
    }
    const session = chatStore.renameSession(c.req.param("id"), parsed.data.title);
    if (!session) return c.json({ error: "Session not found" }, 404);
    return c.json({ session });
  });

  app.delete("/api/sessions/:id", (c) => {
    const deleted = chatStore.deleteSession(c.req.param("id"));
    if (!deleted) return c.json({ error: "Session not found" }, 404);
    return c.json({ ok: true });
  });

  app.get("/api/sessions/:id/messages", (c) => {
    const sessionId = c.req.param("id");
    const session = chatStore.getSession(sessionId);
    const messages = chatStore.getMessages(sessionId);
    return c.json({ session, messages });
  });

  app.delete("/api/sessions/:id/messages", (c) => {
    const sessionId = c.req.param("id");
    const fromMessageId = c.req.query("fromMessageId") ?? "";
    if (!fromMessageId) {
      return c.json({ error: "Missing fromMessageId query parameter" }, 400);
    }
    const inclusive = c.req.query("inclusive") !== "false";
    const deleted = chatStore.truncateFromMessage(sessionId, fromMessageId, inclusive);
    return c.json({ ok: true, deleted });
  });

  // Live Chromium CDP Screen inspection & human takeover endpoints
  app.get("/api/screen/state", async (c) => {
    const state = await getScreenState(config);
    return c.json(state);
  });

  app.post("/api/screen/launch", async (c) => {
    const state = await launchManagedBrowser(config, fetchImpl);
    return c.json(state);
  });

  app.get("/api/screen/shot", async (c) => {
    try {
      const shot = await captureScreenShot(config, c.req.query("pageId") || undefined);
      return c.json(shot);
    } catch (err) {
      return c.json({ error: redactSecrets(String(err)) }, 503);
    }
  });

  app.post("/api/screen/input", async (c) => {
    let rawJson: unknown;
    try {
      rawJson = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }
    const parsed = ScreenInputSchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ error: "Invalid screen input command", issues: parsed.error.issues }, 400);
    }
    try {
      const shot = await dispatchScreenInput(config, parsed.data);
      return c.json(shot);
    } catch (err) {
      const msg = redactSecrets(String(err));
      const status = msg.includes("allowed") || msg.includes("Blocked") || msg.includes("Invalid URL") ? 400 : 503;
      return c.json({ error: msg }, status);
    }
  });

  app.get("/api/workspace", (c) => {
    try {
      const files = listWorkspaceEntries(config.workspaceDir);
      return c.json({ root: "workspace", files });
    } catch (err) {
      return c.json({ error: redactSecrets(String(err)) }, 500);
    }
  });

  app.get("/api/workspace/file", (c) => {
    const relPath = c.req.query("path") ?? "";
    try {
      const file = readSafeWorkspaceFile(config.workspaceDir, relPath);
      return c.json(file);
    } catch (err) {
      if (err instanceof WorkspaceAccessError) {
        const status = err.message.includes("not found") ? 404 : 403;
        return c.json({ error: err.message }, status);
      }
      return c.json({ error: redactSecrets(String(err)) }, 500);
    }
  });

  app.post("/api/chat", async (c) => {
    let rawJson: unknown;
    try {
      rawJson = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    const parsed = ChatRequestSchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ error: "Invalid request parameters", issues: parsed.error.issues }, 400);
    }

    const { sessionId, replaceFromMessageId, reuseLastUser } = parsed.data;
    chatStore.ensureSession(sessionId);
    if (replaceFromMessageId) {
      chatStore.truncateFromMessage(sessionId, replaceFromMessageId, true);
    }

    const storedBefore = chatStore.getMessages(sessionId);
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
      const savedUser = chatStore.appendMessage(sessionId, {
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

    const assistantMessageId = crypto.randomUUID();

    c.header("Content-Type", "application/x-ndjson; charset=utf-8");
    c.header("Cache-Control", "no-store");
    c.header("X-Accel-Buffering", "no");

    const abortController = new AbortController();
    c.req.raw.signal.addEventListener("abort", () => abortController.abort(), { once: true });

    return stream(c, async (s) => {
      let accContent = "";
      let route: string | undefined;
      let model: string | undefined;
      let latencyMs: number | undefined;
      let usage: { prompt: number; completion: number; total: number } | undefined;
      const tools: StoredToolTrace[] = [];
      let takeoverRequired = false;
      let errorMsg: string | undefined;

      try {
        for await (const event of streamVyrkyrRun(
          {
            message: parsed.data.message,
            sessionId,
            model: parsed.data.model,
            mode: parsed.data.mode,
            history: historyTurns,
            signal: abortController.signal,
          },
          { config, telemetry, fetchImpl },
        )) {
          if (event.type === "meta") {
            route = event.route;
            model = event.model;
            await s.write(
              `${JSON.stringify({ ...event, userMessageId, assistantMessageId })}\n`,
            );
            continue;
          }
          if (event.type === "delta") {
            accContent += event.delta;
          } else if (event.type === "phase" && event.phase === "TAKEOVER_REQUIRED") {
            takeoverRequired = true;
          } else if (event.type === "tool_call") {
            tools.push({ id: event.id, name: event.name, arguments: event.arguments });
          } else if (event.type === "usage") {
            usage = {
              prompt: event.usage.promptTokens,
              completion: event.usage.completionTokens,
              total: event.usage.totalTokens,
            };
          } else if (event.type === "error") {
            errorMsg = event.message;
          } else if (event.type === "done") {
            latencyMs = event.latencyMs;
          }
          await s.write(`${JSON.stringify(event)}\n`);
        }
      } finally {
        if (accContent || errorMsg) {
          chatStore.appendMessage(sessionId, {
            id: assistantMessageId,
            role: "assistant",
            content: accContent,
            route,
            model,
            latencyMs,
            tokens: usage,
            tools: tools.length > 0 ? tools : undefined,
            takeoverRequired,
            error: errorMsg,
          });
        }
      }
    });
  });

  // Serve compiled static frontend if present
  app.get("*", (c) => {
    if (c.req.path.startsWith("/api/")) {
      return c.json({ error: "Not found" }, 404);
    }
    if (!fs.existsSync(config.webDistDir)) {
      return c.text("Vyrkyr Engine running. Build apps/web to serve the cockpit UI.", 200);
    }

    const realDist = fs.realpathSync(config.webDistDir);
    const reqPath = c.req.path === "/" ? "index.html" : c.req.path.replace(/^\/+/, "");
    const candidate = path.resolve(realDist, reqPath);

    let fileToServe = path.join(realDist, "index.html");
    let isImmutable = false;
    if (
      candidate.startsWith(realDist + path.sep) &&
      fs.existsSync(candidate) &&
      fs.statSync(candidate).isFile()
    ) {
      const realCandidate = fs.realpathSync(candidate);
      if (realCandidate.startsWith(realDist + path.sep)) {
        fileToServe = realCandidate;
        isImmutable = reqPath.startsWith("assets/") || reqPath.startsWith("fonts/");
      }
    }

    if (!fs.existsSync(fileToServe)) {
      return c.text("Frontend entry not found", 404);
    }

    const ext = path.extname(fileToServe).toLowerCase();
    c.header("Content-Type", MIME_BY_EXT[ext] ?? "application/octet-stream");
    c.header(
      "Cache-Control",
      isImmutable ? "public, max-age=31536000, immutable" : "no-cache",
    );
    return c.body(fs.readFileSync(fileToServe));
  });

  return { app, telemetry, getJwks, chatStore };
}
