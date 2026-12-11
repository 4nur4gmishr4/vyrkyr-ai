import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createEdgeApp } from "../src/index.ts";
import { parseSsePayload, resolveEdgeModel, sanitizeOriginUrl } from "../src/models.ts";
import type { RuntimeEnv } from "../src/env.ts";

class InMemoryD1Statement {
  private readonly db: DatabaseSync;
  private readonly sql: string;
  private params: unknown[] = [];

  constructor(db: DatabaseSync, sql: string) {
    this.db = db;
    this.sql = sql;
  }

  bind(...values: unknown[]) {
    this.params = values.map((v) => (v === undefined ? null : v));
    return this;
  }

  async first<T = unknown>(): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...(this.params as Array<string | number | null>));
    return (row as T | undefined) ?? null;
  }

  async run() {
    const stmt = this.db.prepare(this.sql);
    const res = stmt.run(...(this.params as Array<string | number | null>));
    return {
      success: true,
      meta: {
        changes: Number(res.changes ?? 0),
        last_row_id: Number(res.lastInsertRowid ?? 0),
      },
      results: [],
    };
  }

  async all<T = unknown>() {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...(this.params as Array<string | number | null>));
    return {
      success: true,
      meta: {},
      results: rows as T[],
    };
  }
}

function createTestD1(): D1Database {
  const db = new DatabaseSync(":memory:");
  const schema = fs.readFileSync(path.resolve(import.meta.dirname, "../schema.sql"), "utf8");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(schema);
  return {
    prepare(sql: string) {
      return new InMemoryD1Statement(db, sql) as unknown as D1PreparedStatement;
    },
    dump: async () => new ArrayBuffer(0),
    batch: async () => [],
    exec: async () => ({ count: 0, duration: 0 }),
    withSession: () => {
      throw new Error("not implemented");
    },
  } as unknown as D1Database;
}

function createTestEnv(overrides?: Partial<RuntimeEnv>): RuntimeEnv {
  return {
    DB: createTestD1(),
    AI: {
      run: async (_model: unknown, opts?: { messages?: Array<{ role: string; content: string }> }) => {
        const systemMsg = opts?.messages?.find((m) => m.role === "system")?.content ?? "";
        return new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            controller.enqueue(
              enc.encode('data: {"choices":[{"delta":{"content":"EDGE_OK"}}]}\n\n'),
            );
            if (systemMsg.includes("Alice")) {
              controller.enqueue(enc.encode('data: {"response":" ALICE_CTX"}\n\n'));
            }
            controller.enqueue(enc.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
      },
    } as unknown as Ai,
    ASSETS: {
      fetch: async () =>
        new Response("<!doctype html><html><body>SPA</body></html>", { status: 200 }),
    } as unknown as Fetcher,
    PRODUCT_NAME: "Vyrkyr AI",
    VYRKYR_UI_TOKEN: "vyr-test-secret-token-123456",
    ...overrides,
  };
}

describe("Edge model resolution and SSE parsing", () => {
  it("parses both native Workers AI and OpenAI SSE payloads", () => {
    expect(parseSsePayload('{"response":"hello"}')).toEqual({
      delta: "hello",
      usage: undefined,
      toolCalls: undefined,
    });
    expect(
      parseSsePayload(
        '{"choices":[{"delta":{"content":"world"}}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
      ),
    ).toEqual({
      delta: "world",
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      toolCalls: undefined,
    });
    expect(parseSsePayload("not-json")).toBeNull();
  });

  it("maps aliases, stale tokenrouter presets, and direct BYOK providers cleanly", () => {
    const env = createTestEnv();
    expect(resolveEdgeModel("auto/best-coding", "auto", env).upstreamModel).toBe(
      "@cf/qwen/qwen2.5-coder-32b-instruct",
    );
    expect(resolveEdgeModel("auto/best-reasoning", "auto", env).upstreamModel).toBe(
      "@cf/qwen/qwen3.8-27b",
    );
    expect(
      resolveEdgeModel("direct/google/gemini-2.5-flash", "direct", env, {
        geminiApiKey: "test-gemini-byok",
      }).route,
    ).toBe("direct");
    expect(sanitizeOriginUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeOriginUrl("https://tunnel.example.com/extra")).toBe("https://tunnel.example.com");
  });
});

describe("Multi-user signup, onboarding, D1 isolation, and operator auth", () => {
  it("enforces fail-closed auth and preserves operator token login", async () => {
    const app = createEdgeApp();
    const unconfiguredEnv = createTestEnv({ VYRKYR_UI_TOKEN: "" });

    const health = await app.request("https://ai.vyrkyr.workers.dev/api/health", {}, unconfiguredEnv);
    expect(health.status).toBe(200);
    expect(health.headers.get("X-Frame-Options")).toBe("DENY");

    const loginFail = await app.request(
      "https://ai.vyrkyr.workers.dev/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "anything" }),
      },
      unconfiguredEnv,
    );
    expect(loginFail.status).toBe(503);

    const env = createTestEnv();
    const operatorRes = await app.request(
      "https://ai.vyrkyr.workers.dev/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "vyr-test-secret-token-123456" }),
      },
      env,
    );
    expect(operatorRes.status).toBe(200);
    const cookie = (operatorRes.headers.get("set-cookie") ?? "").split(";")[0]!;
    const sessProbe = await app.request(
      "https://ai.vyrkyr.workers.dev/api/auth/session",
      { headers: { Cookie: cookie } },
      env,
    );
    const sessData = (await sessProbe.json()) as { authenticated: boolean; role: string };
    expect(sessData.authenticated).toBe(true);
    expect(sessData.role).toBe("operator");
  });

  it("isolates multiple signed-up users, saves onboarding & BYOK keys, and enforces daily quota", async () => {
    const app = createEdgeApp();
    const env = createTestEnv({ EDGE_DAILY_LIMIT: "2" });

    // Alice registers with email + password (auto-issued per-user HttpOnly cookie)
    const aliceReg = await app.request(
      "https://ai.vyrkyr.workers.dev/api/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "alice@example.com",
          password: "alice-password-123",
        }),
      },
      env,
    );
    expect(aliceReg.status).toBe(201);
    const aliceSetCookie = aliceReg.headers.get("set-cookie") ?? "";
    expect(aliceSetCookie).toContain("HttpOnly");
    expect(aliceSetCookie).toContain("SameSite=Strict");
    expect(aliceSetCookie).toContain("Secure");
    const aliceCookie = aliceSetCookie.split(";")[0]!;

    // Duplicate email rejected
    const dupReg = await app.request(
      "https://ai.vyrkyr.workers.dev/api/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "alice@example.com",
          password: "alice-password-123",
        }),
      },
      env,
    );
    expect(dupReg.status).toBe(409);

    // Alice completes onboarding + saves encrypted BYOK Gemini key
    const onboardRes = await app.request(
      "https://ai.vyrkyr.workers.dev/api/profile/onboarding",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: aliceCookie },
        body: JSON.stringify({
          name: "Alice",
          roleFocus: "coding",
          preferredLanguage: "Hinglish",
          responseStyle: "direct",
          customInstructions: "Always respond with short diffs.",
          apiKeys: { geminiApiKey: "test-user-gemini-key" },
        }),
      },
      env,
    );
    expect(onboardRes.status).toBe(200);
    const onboardJson = (await onboardRes.json()) as {
      user: { name: string; onboarded: boolean };
      apiKeys: { geminiConfigured: boolean; groqConfigured: boolean };
    };
    expect(onboardJson.user.name).toBe("Alice");
    expect(onboardJson.user.onboarded).toBe(true);
    expect(onboardJson.apiKeys.geminiConfigured).toBe(true);
    expect(JSON.stringify(onboardJson)).not.toContain("test-user-gemini-key");

    // Telemetry shows Alice's BYOK Gemini model
    const teleRes = await app.request(
      "https://ai.vyrkyr.workers.dev/api/telemetry",
      { headers: { Cookie: aliceCookie } },
      env,
    );
    const teleJson = (await teleRes.json()) as { omniroute: { models: string[] } };
    expect(teleJson.omniroute.models).toContain("direct/google/gemini-2.5-flash");

    // Alice sends first chat turn -> personalization injects Alice context cleanly
    const aliceChat = await app.request(
      "https://ai.vyrkyr.workers.dev/api/chat",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: aliceCookie },
        body: JSON.stringify({
          message: "Check deployment",
          sessionId: "alice-thread-1",
          model: "auto/best-coding",
        }),
      },
      env,
    );
    expect(aliceChat.status).toBe(200);
    const aliceBody = await aliceChat.text();
    expect(aliceBody).toContain("EDGE_OK");
    expect(aliceBody).toContain("ALICE_CTX");

    // Alice's second message succeeds (quota 2/2)
    const aliceChat2 = await app.request(
      "https://ai.vyrkyr.workers.dev/api/chat",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: aliceCookie },
        body: JSON.stringify({
          message: "Second check",
          sessionId: "alice-thread-1",
          model: "auto/best-coding",
        }),
      },
      env,
    );
    expect(aliceChat2.status).toBe(200);
    await aliceChat2.text();

    // Third free Workers AI message hits per-user daily cap (429)
    const aliceChat3 = await app.request(
      "https://ai.vyrkyr.workers.dev/api/chat",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: aliceCookie },
        body: JSON.stringify({
          message: "Third check",
          sessionId: "alice-thread-1",
          model: "auto/best-coding",
        }),
      },
      env,
    );
    expect(aliceChat3.status).toBe(429);

    // Bob registers as a separate user
    const bobReg = await app.request(
      "https://ai.vyrkyr.workers.dev/api/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "bob@example.com",
          password: "bob-password-123",
        }),
      },
      env,
    );
    expect(bobReg.status).toBe(201);
    const bobCookie = (bobReg.headers.get("set-cookie") ?? "").split(";")[0]!;

    // Bob MUST see zero sessions from Alice & cannot hijack or delete alice-thread-1
    const bobSessions = await (
      await app.request(
        "https://ai.vyrkyr.workers.dev/api/sessions",
        { headers: { Cookie: bobCookie } },
        env,
      )
    ).json();
    expect((bobSessions as { sessions: unknown[] }).sessions).toHaveLength(0);

    const bobHijackChat = await app.request(
      "https://ai.vyrkyr.workers.dev/api/chat",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: bobCookie },
        body: JSON.stringify({
          message: "Injected",
          sessionId: "alice-thread-1",
        }),
      },
      env,
    );
    expect(bobHijackChat.status).toBe(403);

    const bobDeleteAlice = await app.request(
      "https://ai.vyrkyr.workers.dev/api/sessions/alice-thread-1",
      { method: "DELETE", headers: { Cookie: bobCookie } },
      env,
    );
    expect(bobDeleteAlice.status).toBe(404);

    // Alice signs back in via email + password and retrieves her messages cleanly
    const aliceLogin = await app.request(
      "https://ai.vyrkyr.workers.dev/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "alice@example.com",
          password: "alice-password-123",
        }),
      },
      env,
    );
    expect(aliceLogin.status).toBe(200);
    const aliceCookie2 = (aliceLogin.headers.get("set-cookie") ?? "").split(";")[0]!;
    const aliceMsgs = await (
      await app.request(
        "https://ai.vyrkyr.workers.dev/api/sessions/alice-thread-1/messages",
        { headers: { Cookie: aliceCookie2 } },
        env,
      )
    ).json();
    expect((aliceMsgs as { messages: unknown[] }).messages).toHaveLength(4);
  });
});
