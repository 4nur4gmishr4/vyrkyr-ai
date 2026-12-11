import { Hono } from "hono";
import {
  authenticateRequest,
  createSignedOAuthState,
  createSignedSessionCookieValue,
  decryptApiKeys,
  encryptApiKeys,
  hashPassword,
  OAUTH_STATE_COOKIE_NAME,
  resolveSigningSecret,
  SESSION_COOKIE_NAME,
  verifyBearerToken,
  verifyPassword,
  verifySignedOAuthState,
  type AuthResult,
} from "./auth.ts";
import {
  D1ChatStore,
  SessionOwnershipError,
  toPublicProfile,
  type UserProfile,
  type UserRecord,
} from "./d1Store.ts";
import type { RuntimeEnv } from "./env.ts";
import {
  buildModelCatalog,
  formatError,
  listConfiguredEdgeProviders,
  parseSsePayload,
  resolveEdgeModel,
  sanitizeOriginUrl,
  type EffectiveProviderKeys,
} from "./models.ts";
import { redactSecrets } from "./redact.ts";
import {
  validateChatRequest,
  validateLogin,
  validateProfilePatch,
  validateRegister,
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
  "This workspace runs 24x7 on Cloudflare Workers, Workers AI, and Cloudflare D1.",
  "Each user gets isolated D1 conversation history, custom profile preferences, and optional BYOK keys.",
  "",
  "## Connecting Live Browser & OS Execution (Optional)",
  "",
  "To unlock Chromium CDP screen takeover and local workspace inspection from this URL:",
  "1. Run Vyrkyr Cockpit on your host or VPS (`docker compose up -d`).",
  "2. Expose it privately through a Cloudflare Tunnel (`cloudflared tunnel`).",
  "3. Attach the origin secrets on the Worker:",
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

const DEFAULT_DAILY_LIMIT = 40;

type EdgeVariables = {
  auth: AuthResult;
};

function isHttpsRequest(headers: Headers, requestUrl: string): boolean {
  const proto = headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0]!.trim().toLowerCase() === "https";
  return requestUrl.startsWith("https://");
}

function cookieAttributes(headers: Headers, requestUrl: string, maxAgeSeconds: number): string {
  const secureAttr = isHttpsRequest(headers, requestUrl) ? "; Secure" : "";
  return `HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secureAttr}`;
}

function originHeaders(env: RuntimeEnv, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const token = env.ORIGIN_TOKEN?.trim() || env.VYRKYR_UI_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function getDailyLimit(env: RuntimeEnv): number {
  const parsed = Number.parseInt(env.EDGE_DAILY_LIMIT ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_DAILY_LIMIT;
}

function buildPersonalizedDirective(user: UserProfile | null): string {
  if (!user || user.id === "operator") return VYRKYR_STRICT_DIRECTIVE;
  const segments: string[] = [VYRKYR_STRICT_DIRECTIVE];
  const ctxParts: string[] = [];
  if (user.name) ctxParts.push(`Address user cleanly as "${user.name}".`);
  if (user.roleFocus && user.roleFocus !== "general") {
    ctxParts.push(`Primary focus: ${user.roleFocus}.`);
  }
  if (user.preferredLanguage && user.preferredLanguage !== "English") {
    ctxParts.push(`Respond in ${user.preferredLanguage} unless asked otherwise.`);
  }
  if (user.responseStyle === "detailed") {
    ctxParts.push("Provide thorough step-by-step explanations when helpful.");
  }
  if (ctxParts.length > 0) segments.push(ctxParts.join(" "));
  if (user.customInstructions) {
    segments.push(`User preferences: ${user.customInstructions}`);
  }
  return segments.join(" ");
}

function operatorProfile(email?: string): UserProfile {
  return {
    id: "operator",
    email: email ?? "operator@local",
    name: "Operator",
    roleFocus: "engineering",
    preferredLanguage: "English",
    responseStyle: "direct",
    customInstructions: "",
    onboarded: true,
  };
}

async function resolveUserContext(
  auth: AuthResult,
  env: RuntimeEnv,
  store: D1ChatStore,
): Promise<{
  profile: UserProfile | null;
  record: UserRecord | null;
  userKeys: EffectiveProviderKeys;
  apiKeysStatus: { geminiConfigured: boolean; groqConfigured: boolean; cerebrasConfigured: boolean };
  usedToday: number;
  dailyLimit: number;
}> {
  const dailyLimit = getDailyLimit(env);
  if (!auth.authenticated || !auth.userId) {
    return {
      profile: null,
      record: null,
      userKeys: {},
      apiKeysStatus: { geminiConfigured: false, groqConfigured: false, cerebrasConfigured: false },
      usedToday: 0,
      dailyLimit,
    };
  }

  if (auth.role === "operator") {
    return {
      profile: operatorProfile(auth.email),
      record: null,
      userKeys: {},
      apiKeysStatus: {
        geminiConfigured: Boolean(env.GEMINI_API_KEY?.trim()),
        groqConfigured: Boolean(env.GROQ_API_KEY?.trim()),
        cerebrasConfigured: Boolean(env.CEREBRAS_API_KEY?.trim()),
      },
      usedToday: 0,
      dailyLimit,
    };
  }

  const [record, usedToday] = await Promise.all([
    store.getUserById(auth.userId),
    store.getDailyUsage(auth.userId),
  ]);
  if (!record) {
    return {
      profile: null,
      record: null,
      userKeys: {},
      apiKeysStatus: { geminiConfigured: false, groqConfigured: false, cerebrasConfigured: false },
      usedToday: 0,
      dailyLimit,
    };
  }

  const signingSecret = resolveSigningSecret(env);
  const userKeys = signingSecret ? await decryptApiKeys(record.apiKeysEnc, signingSecret) : {};

  return {
    profile: toPublicProfile(record),
    record,
    userKeys,
    apiKeysStatus: {
      geminiConfigured: Boolean(userKeys.geminiApiKey),
      groqConfigured: Boolean(userKeys.groqApiKey),
      cerebrasConfigured: Boolean(userKeys.cerebrasApiKey),
    },
    usedToday,
    dailyLimit,
  };
}

async function buildTelemetrySnapshot(
  env: RuntimeEnv,
  store: D1ChatStore,
  userId: string,
  userKeys: EffectiveProviderKeys,
) {
  const origin = sanitizeOriginUrl(env.ORIGIN_URL);
  const providers = listConfiguredEdgeProviders(env, userKeys);
  const catalog = buildModelCatalog(env, userKeys);
  const dbStats = await store.getStats(userId);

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
      // Origin tunnel offline; fall back to edge telemetry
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
  const app = new Hono<{ Bindings: RuntimeEnv; Variables: EdgeVariables }>();

  app.onError((err, c) => {
    const res =
      err instanceof SessionOwnershipError
        ? c.json({ error: err.message }, 403)
        : (() => {
            console.error("[vyrkyr-edge] unhandled error", redactSecrets(String(err)));
            return c.req.path.startsWith("/api/")
              ? c.json({ error: "Internal worker error" }, 500)
              : c.text("Internal error", 500);
          })();
    res.headers.set("Content-Security-Policy", CSP_POLICY);
    res.headers.set("X-Content-Type-Options", "nosniff");
    res.headers.set("X-Frame-Options", "DENY");
    res.headers.set("Referrer-Policy", "no-referrer");
    return res;
  });

  app.use("*", async (c, next) => {
    await next();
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
    const store = new D1ChatStore(c.env.DB);
    const ctx = await resolveUserContext(auth, c.env, store);
    const effectiveAuth = auth.authenticated && (auth.role === "operator" || ctx.profile !== null);

    return c.json({
      authenticated: effectiveAuth,
      mode: effectiveAuth ? auth.mode : "cookie",
      role: effectiveAuth ? auth.role : null,
      email: ctx.profile?.email ?? auth.email ?? null,
      googleAuthEnabled: Boolean(c.env.GOOGLE_CLIENT_ID?.trim() && c.env.GOOGLE_CLIENT_SECRET?.trim()),
      inviteRequired: Boolean(c.env.INVITE_CODE?.trim()),
      user: ctx.profile,
      apiKeys: ctx.apiKeysStatus,
      usage: {
        usedToday: ctx.usedToday,
        dailyLimit: ctx.dailyLimit,
      },
    });
  });

  app.post("/api/auth/register", async (c) => {
    let rawJson: unknown = {};
    try {
      rawJson = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }
    const parsed = validateRegister(rawJson);
    if (!parsed.success) {
      return c.json({ error: parsed.error }, 400);
    }

    const signingSecret = resolveSigningSecret(c.env);
    if (!signingSecret) {
      return c.json({ error: "Signing secret not configured on worker" }, 503);
    }

    const expectedInvite = c.env.INVITE_CODE?.trim();
    if (expectedInvite && parsed.data.inviteCode !== expectedInvite) {
      return c.json({ error: "Valid invite code is required to join" }, 403);
    }

    const store = new D1ChatStore(c.env.DB);
    const existing = await store.getUserByEmail(parsed.data.email);
    if (existing) {
      return c.json({ error: "An account already exists with this email" }, 409);
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const user = await store.createUser({
      email: parsed.data.email,
      passwordHash,
      name: parsed.data.name,
      onboarded: false,
    });

    const cookieVal = await createSignedSessionCookieValue(signingSecret, {
      userId: user.id,
      role: "user",
    });
    c.header(
      "Set-Cookie",
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(cookieVal)}; ${cookieAttributes(c.req.raw.headers, c.req.url, 30 * 24 * 60 * 60)}`,
    );

    return c.json(
      {
        authenticated: true,
        mode: "cookie",
        role: "user",
        user: toPublicProfile(user),
        apiKeys: { geminiConfigured: false, groqConfigured: false, cerebrasConfigured: false },
        usage: { usedToday: 0, dailyLimit: getDailyLimit(c.env) },
      },
      201,
    );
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
      return c.json({ error: parsed.error }, 401);
    }

    const signingSecret = resolveSigningSecret(c.env);
    const operatorSecret = c.env.VYRKYR_UI_TOKEN?.trim() ?? "";

    // Operator access token path (optional CLI / admin fallback)
    if (parsed.data.token !== undefined) {
      if (!operatorSecret) {
        return c.json({ error: "Operator token not configured on worker" }, 503);
      }
      const ok = await verifyBearerToken(`Bearer ${parsed.data.token}`, operatorSecret);
      if (!ok) {
        return c.json({ error: "Invalid operator token" }, 401);
      }
      const cookieVal = await createSignedSessionCookieValue(signingSecret || operatorSecret, {
        userId: "operator",
        role: "operator",
      });
      c.header(
        "Set-Cookie",
        `${SESSION_COOKIE_NAME}=${encodeURIComponent(cookieVal)}; ${cookieAttributes(c.req.raw.headers, c.req.url, 30 * 24 * 60 * 60)}`,
      );
      return c.json({
        authenticated: true,
        mode: "cookie",
        role: "operator",
        user: operatorProfile(),
      });
    }

    if (!signingSecret) {
      return c.json({ error: "Signing secret not configured on worker" }, 503);
    }

    const store = new D1ChatStore(c.env.DB);
    const user = await store.getUserByEmail(parsed.data.email!);
    if (!user || !(await verifyPassword(parsed.data.password!, user.passwordHash))) {
      return c.json({ error: "Invalid email or password" }, 401);
    }

    const cookieVal = await createSignedSessionCookieValue(signingSecret, {
      userId: user.id,
      role: "user",
    });
    c.header(
      "Set-Cookie",
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(cookieVal)}; ${cookieAttributes(c.req.raw.headers, c.req.url, 30 * 24 * 60 * 60)}`,
    );

    return c.json({
      authenticated: true,
      mode: "cookie",
      role: "user",
      user: toPublicProfile(user),
    });
  });

  app.get("/api/auth/google", async (c) => {
    const clientId = c.env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = c.env.GOOGLE_CLIENT_SECRET?.trim();
    const signingSecret = resolveSigningSecret(c.env);
    if (!clientId || !clientSecret || !signingSecret) {
      return c.json({ error: "Google sign-in is not configured" }, 503);
    }

    const origin = new URL(c.req.url).origin;
    const redirectUri = `${origin}/api/auth/google/callback`;
    const state = await createSignedOAuthState(signingSecret);

    const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", "openid email profile");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("prompt", "select_account");

    const secureAttr = isHttpsRequest(c.req.raw.headers, c.req.url) ? "; Secure" : "";
    c.header(
      "Set-Cookie",
      `${OAUTH_STATE_COOKIE_NAME}=${encodeURIComponent(state)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${secureAttr}`,
    );
    return c.redirect(authUrl.toString(), 302);
  });

  app.get("/api/auth/google/callback", async (c) => {
    const clientId = c.env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = c.env.GOOGLE_CLIENT_SECRET?.trim();
    const signingSecret = resolveSigningSecret(c.env);
    if (!clientId || !clientSecret || !signingSecret) {
      return c.text("Google sign-in is not configured", 503);
    }

    const code = c.req.query("code") ?? "";
    const state = c.req.query("state") ?? "";
    const stateValid = await verifySignedOAuthState(
      state,
      c.req.raw.headers.get("cookie") ?? undefined,
      signingSecret,
    );
    if (!code || !stateValid) {
      return c.redirect("/?auth_error=oauth_state", 302);
    }

    const origin = new URL(c.req.url).origin;
    const redirectUri = `${origin}/api/auth/google/callback`;
    const tokenRes = await fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    });
    if (!tokenRes.ok) {
      return c.redirect("/?auth_error=oauth_token", 302);
    }
    const tokens = (await tokenRes.json()) as { access_token?: string };
    if (!tokens.access_token) {
      return c.redirect("/?auth_error=oauth_token", 302);
    }

    const userInfoRes = await fetchImpl("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    if (!userInfoRes.ok) {
      return c.redirect("/?auth_error=oauth_userinfo", 302);
    }
    const profile = (await userInfoRes.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };
    if (!profile.email || !profile.sub || profile.email_verified === false) {
      return c.redirect("/?auth_error=oauth_email", 302);
    }

    const store = new D1ChatStore(c.env.DB);
    const user = await store.upsertGoogleUser({
      email: profile.email,
      googleSub: profile.sub,
      name: profile.name,
    });
    const sessionCookie = await createSignedSessionCookieValue(signingSecret, {
      userId: user.id,
      role: "user",
    });

    const secureAttr = isHttpsRequest(c.req.raw.headers, c.req.url) ? "; Secure" : "";
    const headers = new Headers();
    headers.set("Location", "/");
    headers.append(
      "Set-Cookie",
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionCookie)}; ${cookieAttributes(c.req.raw.headers, c.req.url, 30 * 24 * 60 * 60)}`,
    );
    headers.append(
      "Set-Cookie",
      `${OAUTH_STATE_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureAttr}`,
    );
    return new Response(null, { status: 302, headers });
  });

  app.post("/api/auth/logout", (c) => {
    c.header(
      "Set-Cookie",
      `${SESSION_COOKIE_NAME}=; ${cookieAttributes(c.req.raw.headers, c.req.url, 0)}`,
    );
    return c.json({ ok: true });
  });

  app.use("/api/*", async (c, next) => {
    if (
      c.req.path === "/api/health" ||
      c.req.path === "/api/auth/session" ||
      c.req.path === "/api/auth/register" ||
      c.req.path === "/api/auth/login" ||
      c.req.path === "/api/auth/google" ||
      c.req.path === "/api/auth/google/callback" ||
      c.req.path === "/api/auth/logout"
    ) {
      return next();
    }
    const auth = await authenticateRequest(c.req.raw.headers, c.env, fetchImpl);
    if (!auth.authenticated) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (auth.role === "user") {
      const store = new D1ChatStore(c.env.DB);
      const exists = await store.getUserById(auth.userId);
      if (!exists) {
        return c.json({ error: "Session user no longer exists" }, 401);
      }
    }
    c.set("auth", auth);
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
    c.set("auth", auth);
    await next();
  });

  app.get("/api/profile", async (c) => {
    const auth = c.get("auth");
    const store = new D1ChatStore(c.env.DB);
    const ctx = await resolveUserContext(auth, c.env, store);
    if (!ctx.profile) return c.json({ error: "User not found" }, 404);
    return c.json({
      user: ctx.profile,
      apiKeys: ctx.apiKeysStatus,
      usage: { usedToday: ctx.usedToday, dailyLimit: ctx.dailyLimit },
    });
  });

  const handleProfileSave = async (c: {
    req: { json: () => Promise<unknown> };
    get: (k: "auth") => AuthResult;
    env: RuntimeEnv;
    json: (data: unknown, status?: number) => Response;
  }) => {
    const auth = c.get("auth");
    if (auth.role === "operator") {
      return c.json({
        user: operatorProfile(auth.email),
        apiKeys: {
          geminiConfigured: Boolean(c.env.GEMINI_API_KEY?.trim()),
          groqConfigured: Boolean(c.env.GROQ_API_KEY?.trim()),
          cerebrasConfigured: Boolean(c.env.CEREBRAS_API_KEY?.trim()),
        },
        usage: { usedToday: 0, dailyLimit: getDailyLimit(c.env) },
      });
    }

    let rawJson: unknown = {};
    try {
      rawJson = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }
    const parsed = validateProfilePatch(rawJson);
    if (!parsed.success) {
      return c.json({ error: parsed.error }, 400);
    }

    const store = new D1ChatStore(c.env.DB);
    const existing = await store.getUserById(auth.userId);
    if (!existing) return c.json({ error: "User not found" }, 404);

    let nextApiKeysEnc: string | null | undefined;
    if (parsed.data.apiKeys) {
      const signingSecret = resolveSigningSecret(c.env);
      const currentKeys = signingSecret ? await decryptApiKeys(existing.apiKeysEnc, signingSecret) : {};
      const merged = {
        geminiApiKey:
          parsed.data.apiKeys.geminiApiKey !== undefined
            ? parsed.data.apiKeys.geminiApiKey
            : currentKeys.geminiApiKey,
        groqApiKey:
          parsed.data.apiKeys.groqApiKey !== undefined
            ? parsed.data.apiKeys.groqApiKey
            : currentKeys.groqApiKey,
        cerebrasApiKey:
          parsed.data.apiKeys.cerebrasApiKey !== undefined
            ? parsed.data.apiKeys.cerebrasApiKey
            : currentKeys.cerebrasApiKey,
      };
      const enc = await encryptApiKeys(merged, signingSecret);
      nextApiKeysEnc = enc || null;
    }

    const updated = await store.updateUserProfile(auth.userId, {
      name: parsed.data.name,
      roleFocus: parsed.data.roleFocus,
      preferredLanguage: parsed.data.preferredLanguage,
      responseStyle: parsed.data.responseStyle,
      customInstructions: parsed.data.customInstructions,
      onboarded: parsed.data.onboarded ?? true,
      apiKeysEnc: nextApiKeysEnc,
    });
    if (!updated) return c.json({ error: "User not found" }, 404);

    const ctx = await resolveUserContext(auth, c.env, store);
    return c.json({
      user: ctx.profile,
      apiKeys: ctx.apiKeysStatus,
      usage: { usedToday: ctx.usedToday, dailyLimit: ctx.dailyLimit },
    });
  };

  app.patch("/api/profile", (c) => handleProfileSave(c as never));
  app.post("/api/profile/onboarding", (c) => handleProfileSave(c as never));

  app.get("/api/telemetry", async (c) => {
    const auth = c.get("auth");
    const store = new D1ChatStore(c.env.DB);
    const ctx = await resolveUserContext(auth, c.env, store);
    return c.json(await buildTelemetrySnapshot(c.env, store, auth.userId, ctx.userKeys));
  });

  app.get("/api/sessions", async (c) => {
    const auth = c.get("auth");
    const store = new D1ChatStore(c.env.DB);
    return c.json({ sessions: await store.listSessions(auth.userId) });
  });

  app.post("/api/sessions", async (c) => {
    const auth = c.get("auth");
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
    const session = await store.createSession(auth.userId, parsed.data.title, parsed.data.id);
    return c.json({ session }, 201);
  });

  app.patch("/api/sessions/:id", async (c) => {
    const auth = c.get("auth");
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
    const session = await store.renameSession(c.req.param("id"), auth.userId, parsed.data.title);
    if (!session) return c.json({ error: "Session not found" }, 404);
    return c.json({ session });
  });

  app.delete("/api/sessions/:id", async (c) => {
    const auth = c.get("auth");
    const store = new D1ChatStore(c.env.DB);
    const deleted = await store.deleteSession(c.req.param("id"), auth.userId);
    if (!deleted) return c.json({ error: "Session not found" }, 404);
    return c.json({ ok: true });
  });

  app.get("/api/sessions/:id/messages", async (c) => {
    const auth = c.get("auth");
    const store = new D1ChatStore(c.env.DB);
    const sessionId = c.req.param("id");
    const [session, messages] = await Promise.all([
      store.getSession(sessionId, auth.userId),
      store.getMessages(sessionId, auth.userId),
    ]);
    return c.json({ session, messages });
  });

  app.delete("/api/sessions/:id/messages", async (c) => {
    const auth = c.get("auth");
    const sessionId = c.req.param("id");
    const fromMessageId = c.req.query("fromMessageId") ?? "";
    if (!fromMessageId) {
      return c.json({ error: "Missing fromMessageId query parameter" }, 400);
    }
    const inclusive = c.req.query("inclusive") !== "false";
    const store = new D1ChatStore(c.env.DB);
    const deleted = await store.truncateFromMessage(sessionId, auth.userId, fromMessageId, inclusive);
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
    const auth = c.get("auth");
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

    const store = new D1ChatStore(c.env.DB);
    const userCtx = await resolveUserContext(auth, c.env, store);
    const resolved = resolveEdgeModel(parsed.data.model, parsed.data.mode, c.env, userCtx.userKeys);

    if (
      auth.role === "user" &&
      resolved.route === "cloudflare" &&
      userCtx.usedToday >= userCtx.dailyLimit
    ) {
      return c.json(
        {
          error: `Daily free tier limit reached (${userCtx.dailyLimit}/${userCtx.dailyLimit}). Add your own API key in Profile -> API Keys to continue without limits.`,
        },
        429,
      );
    }

    const { sessionId, replaceFromMessageId, reuseLastUser } = parsed.data;
    await store.ensureSession(sessionId, auth.userId);

    if (replaceFromMessageId) {
      await store.truncateFromMessage(sessionId, auth.userId, replaceFromMessageId, true);
    }

    const storedBefore = await store.getMessages(sessionId, auth.userId);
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
      const savedUser = await store.appendMessage(sessionId, auth.userId, {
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

    if (auth.role === "user" && resolved.route === "cloudflare") {
      await store.incrementDailyUsage(auth.userId);
    }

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
      { role: "system", content: buildPersonalizedDirective(userCtx.profile) },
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
        const tools: Array<{ id: string; name: string; arguments: string }> = [];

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
          await store.appendMessage(sessionId, auth.userId, {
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
    const auth = c.get("auth");
    const store = new D1ChatStore(c.env.DB);
    const ctx = await resolveUserContext(auth, c.env, store);
    const snapshot = await buildTelemetrySnapshot(c.env, store, auth.userId, ctx.userKeys);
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
