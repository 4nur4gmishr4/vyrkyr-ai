import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createVyrkyrApp } from "../src/app.ts";
import { streamVyrkyrRun } from "../src/services/agentRunner.ts";
import { formatModelLabel, TelemetryService } from "../src/services/telemetry.ts";
import type { AppConfig } from "../src/config/env.ts";

function makeTestConfig(workspaceDir: string): AppConfig {
  return {
    port: 3000,
    host: "127.0.0.1",
    openclawUrl: "http://127.0.0.1:18789",
    openclawGatewayToken: "gw-test-token",
    omnirouteUrl: "http://127.0.0.1:20128",
    omnirouteApiKey: "omni-test-key",
    vyrkyrUiToken: "ui-test-token-1234",
    cfAccessTeamDomain: "",
    cfAccessAud: "",
    trustCloudflareHeaders: false,
    workspaceDir,
    dataDir: path.join(workspaceDir, ".vyrkyr-data"),
    configFile: path.join(workspaceDir, "openclaw.json"),
    webDistDir: path.join(workspaceDir, "no-web-dist"),
    vncHost: "127.0.0.1",
    vncPort: 5900,
    browserCdpUrl: "http://127.0.0.1:18800",
    geminiApiKey: "",
    groqApiKey: "",
    cerebrasApiKey: "",
    nvidiaApiKey: "",
    cloudflareAccountId: "",
    cloudflareAiToken: "",
    ollamaUrl: "",
    rateLimitMax: 60,
    rateLimitWindowMs: 60_000,
    defaultModel: "tokenrouter/deepseek/deepseek-v4.1-flash-1017-free",
  };
}

describe("Vyrkyr API routes", () => {
  it("exposes health without auth and enforces strict security headers", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vyrkyr-app-"));
    fs.writeFileSync(path.join(tmp, "IDENTITY.md"), "# Vyrkyr");

    const { app, chatStore } = createVyrkyrApp({
      config: makeTestConfig(tmp),
      fetchImpl: async () => new Response(JSON.stringify({ status: "healthy" }), { status: 200 }),
    });

    const res = await app.request("/api/health");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.ok(res.headers.get("content-security-policy")?.includes("default-src 'self'"));

    const unauth = await app.request("/api/telemetry");
    assert.equal(unauth.status, 401);

    const authed = await app.request("/api/workspace/file?path=IDENTITY.md", {
      headers: { Authorization: "Bearer ui-test-token-1234" },
    });
    assert.equal(authed.status, 200);
    const body = (await authed.json()) as { content: string };
    assert.equal(body.content, "# Vyrkyr");

    const traversal = await app.request("/api/workspace/file?path=../etc/passwd", {
      headers: { Authorization: "Bearer ui-test-token-1234" },
    });
    assert.equal(traversal.status, 403);

    chatStore.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("streams NDJSON agent execution events and flags [TAKEOVER REQUIRED]", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vyrkyr-stream-"));
    const ssePayload = [
      'data: {"choices":[{"delta":{"content":"Checking portal... "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"[TAKEOVER REQUIRED] Enter OTP in viewport."}}],"usage":{"prompt_tokens":42,"completion_tokens":18}}\n\n',
      "data: [DONE]\n\n",
    ].join("");

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/monitoring/health")) {
        return new Response(JSON.stringify({ status: "healthy" }), { status: 200 });
      }
      if (url.includes("/v1/chat/completions")) {
        return new Response(ssePayload, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const { app, chatStore } = createVyrkyrApp({
      config: makeTestConfig(tmp),
      fetchImpl: mockFetch,
    });

    const res = await app.request("/api/chat", {
      method: "POST",
      headers: {
        Authorization: "Bearer ui-test-token-1234",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: "Check portal login",
        sessionId: "cockpit-main",
      }),
    });

    assert.equal(res.status, 200);
    const lines = (await res.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; phase?: string; delta?: string; usage?: { promptTokens: number } });

    assert.ok(lines.some((e) => e.type === "meta"));
    assert.ok(lines.some((e) => e.type === "delta" && e.delta?.includes("Checking portal")));
    assert.ok(lines.some((e) => e.type === "phase" && e.phase === "TAKEOVER_REQUIRED"));
    assert.ok(lines.some((e) => e.type === "usage" && e.usage?.promptTokens === 42));
    assert.equal(lines[lines.length - 1]?.type, "done");

    chatStore.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("falls back to OmniRoute when OpenClaw is offline and enforces rate limits + secret redaction", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vyrkyr-fallback-"));
    const cfg = { ...makeTestConfig(tmp), rateLimitMax: 3 };

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith("http://127.0.0.1:18789")) {
        throw new Error("ECONNREFUSED openclaw");
      }
      if (url.startsWith("http://127.0.0.1:20128/v1/chat/completions")) {
        return new Response("Invalid Authorization: Bearer sk-secretkey99999999", {
          status: 502,
        });
      }
      return new Response("{}", { status: 200 });
    };

    const { app, chatStore } = createVyrkyrApp({ config: cfg, fetchImpl: mockFetch });

    const chatRes = await app.request("/api/chat", {
      method: "POST",
      headers: {
        Authorization: "Bearer ui-test-token-1234",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message: "Ping", mode: "auto" }),
    });
    assert.equal(chatRes.status, 200);
    const events = (await chatRes.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string; message?: string });
    const errEvent = events.find((e) => e.type === "error");
    assert.ok(errEvent);
    assert.ok(!errEvent.message?.includes("sk-secretkey99999999"));

    // Rate limiter test (4th request exceeds max 3)
    await app.request("/api/health");
    await app.request("/api/health");
    const limited = await app.request("/api/health");
    assert.equal(limited.status, 429);

    assert.equal(formatModelLabel("auto/best-coding"), "Best Coding");
    assert.equal(
      formatModelLabel("tokenrouter/deepseek/deepseek-v4.1-flash-1017-free"),
      "DeepSeek V4.1 Flash",
    );

    // Heartbeat test on slow silent upstream stream (prevents Cloudflare 524 / frozen UI)
    const slowStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder();
        setTimeout(() => {
          controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Done"}}]}\n\n'));
          controller.enqueue(enc.encode("data: [DONE]\n\n"));
          controller.close();
        }, 65);
      },
    });
    const slowFetch: typeof fetch = async () =>
      new Response(slowStream, { status: 200, headers: { "content-type": "text/event-stream" } });
    const telemetry = new TelemetryService(cfg, slowFetch);
    const streamed: string[] = [];
    for await (const ev of streamVyrkyrRun(
      {
        message: "slow test",
        sessionId: "hb-test",
        mode: "openclaw",
        signal: new AbortController().signal,
      },
      { config: cfg, telemetry, fetchImpl: slowFetch, heartbeatIntervalMs: 20 },
    )) {
      streamed.push(ev.type);
    }
    assert.ok(streamed.includes("heartbeat"));
    assert.ok(streamed.includes("delta"));
    assert.equal(streamed[streamed.length - 1], "done");

    chatStore.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
