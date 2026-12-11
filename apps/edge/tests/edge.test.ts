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

  private execRun() {
    const stmt = this.db.prepare(this.sql);
    return stmt.run(...(this.params as Array<string | number | null>));
  }

  async first<T = unknown>(): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...(this.params as Array<string | number | null>));
    return (row as T | undefined) ?? null;
  }

  async run() {
    const res = this.execRun();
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
      run: async () =>
        new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            controller.enqueue(
              enc.encode('data: {"choices":[{"delta":{"content":"EDGE_OK"}}]}\n\n'),
            );
            controller.enqueue(enc.encode('data: {"response":"!"}\n\n'));
            controller.enqueue(enc.encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
    } as unknown as Ai,
    ASSETS: {
      fetch: async () => new Response("<!doctype html><html><body>SPA</body></html>", { status: 200 }),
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

  it("maps aliases, stale tokenrouter presets, and direct providers cleanly", () => {
    const env = createTestEnv({ GEMINI_API_KEY: "test-gemini-key-placeholder" });
    expect(resolveEdgeModel("auto/best-coding", "auto", env).upstreamModel).toBe(
      "@cf/qwen/qwen2.5-coder-32b-instruct",
    );
    expect(resolveEdgeModel("auto/best-reasoning", "auto", env).upstreamModel).toBe(
      "@cf/qwen/qwen3.8-27b",
    );
    expect(
      resolveEdgeModel("tokenrouter/deepseek/deepseek-v4.1-flash-1017-free", "auto", env)
        .upstreamModel,
    ).toBe("@cf/qwen/qwen3.8-27b");
    expect(resolveEdgeModel("direct/google/gemini-2.5-flash", "direct", env).route).toBe("direct");
    expect(sanitizeOriginUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeOriginUrl("https://tunnel.example.com/extra")).toBe("https://tunnel.example.com");
  });
});

describe("Edge Worker auth, D1 persistence, and chat streaming", () => {
  it("fails closed when VYRKYR_UI_TOKEN is missing or wrong", async () => {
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

    const sessionsFail = await app.request(
      "https://ai.vyrkyr.workers.dev/api/sessions",
      {},
      createTestEnv(),
    );
    expect(sessionsFail.status).toBe(401);
  });

  it("authenticates via signed HttpOnly cookie, streams chat, and persists D1 history", async () => {
    const app = createEdgeApp();
    const env = createTestEnv();

    const loginRes = await app.request(
      "https://ai.vyrkyr.workers.dev/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "vyr-test-secret-token-123456" }),
      },
      env,
    );
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("vyrkyr_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).toContain("Secure");

    const cookiePair = setCookie.split(";")[0]!;

    // Tampered cookie must be rejected
    const badRes = await app.request(
      "https://ai.vyrkyr.workers.dev/api/sessions",
      { headers: { Cookie: `${cookiePair}tampered` } },
      env,
    );
    expect(badRes.status).toBe(401);

    // Valid cookie streams /api/chat and persists to D1
    const chatRes = await app.request(
      "https://ai.vyrkyr.workers.dev/api/chat",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookiePair,
        },
        body: JSON.stringify({
          message: "Ping edge worker",
          sessionId: "edge-test-1",
          model: "auto/best-coding",
          mode: "auto",
        }),
      },
      env,
    );
    expect(chatRes.status).toBe(200);
    const ndjson = (await chatRes.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

    const metaEvent = ndjson.find((ev) => ev.type === "meta");
    expect(metaEvent.userMessageId).toBeTruthy();
    expect(metaEvent.assistantMessageId).toBeTruthy();

    const deltas = ndjson.filter((ev) => ev.type === "delta").map((ev) => ev.delta).join("");
    expect(deltas).toBe("EDGE_OK!");
    expect(ndjson.some((ev) => ev.type === "done")).toBe(true);

    // Messages must persist immediately after stream closes
    const historyRes = await app.request(
      "https://ai.vyrkyr.workers.dev/api/sessions/edge-test-1/messages",
      { headers: { Cookie: cookiePair } },
      env,
    );
    expect(historyRes.status).toBe(200);
    const historyData = (await historyRes.json()) as {
      session: { id: string; messageCount: number };
      messages: Array<{ id: string; role: string; content: string }>;
    };
    expect(historyData.session.messageCount).toBe(2);
    expect(historyData.messages.map((m) => m.content)).toEqual(["Ping edge worker", "EDGE_OK!"]);

    // Regenerate/branch reuseLastUser
    const retryRes = await app.request(
      "https://ai.vyrkyr.workers.dev/api/chat",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookiePair,
        },
        body: JSON.stringify({
          message: "Ping edge worker",
          sessionId: "edge-test-1",
          replaceFromMessageId: metaEvent.assistantMessageId,
          reuseLastUser: true,
        }),
      },
      env,
    );
    expect(retryRes.status).toBe(200);
    await retryRes.text();

    const afterRetry = await app.request(
      "https://ai.vyrkyr.workers.dev/api/sessions/edge-test-1/messages",
      { headers: { Cookie: cookiePair } },
      env,
    );
    const afterData = (await afterRetry.json()) as { messages: Array<{ id: string }> };
    expect(afterData.messages).toHaveLength(2);
    expect(afterData.messages[0]!.id).toBe(metaEvent.userMessageId);

    // Non-API routes delegate cleanly to ASSETS
    const spaRes = await app.request("https://ai.vyrkyr.workers.dev/chat/123", {}, env);
    expect(spaRes.status).toBe(200);
    expect(await spaRes.text()).toContain("SPA");

    // Supports @cf/openai/gpt-oss-120b Responses API output structure
    const gptOssEnv = createTestEnv({
      AI: {
        run: async () => ({
          output: [
            { type: "reasoning", content: [{ type: "reasoning_text", text: "think" }] },
            { type: "message", content: [{ type: "output_text", text: "GPT_OSS_OK" }] },
          ],
        }),
      } as unknown as Ai,
    });
    const ossChat = await app.request(
      "https://ai.vyrkyr.workers.dev/api/chat",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({
          message: "Ping GPT-OSS",
          sessionId: "edge-oss-1",
          model: "direct/cloudflare/@cf/openai/gpt-oss-120b",
        }),
      },
      gptOssEnv,
    );
    expect(ossChat.status).toBe(200);
    expect(await ossChat.text()).toContain("GPT_OSS_OK");
  });
});
