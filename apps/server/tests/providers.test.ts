import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { AppConfig } from "../src/config/env.ts";
import { streamVyrkyrRun } from "../src/services/agentRunner.ts";
import { listConfiguredDirectProviders, resolveDirectUpstream } from "../src/services/directProviders.ts";
import { ensureOmniRouteKeyRegistered } from "../src/services/omnirouteBootstrap.ts";
import { TelemetryService } from "../src/services/telemetry.ts";

function makeProviderConfig(tmpDir: string, overrides?: Partial<AppConfig>): AppConfig {
  return {
    port: 3000,
    host: "127.0.0.1",
    openclawUrl: "http://127.0.0.1:18789",
    openclawGatewayToken: "gw-test",
    omnirouteUrl: "http://127.0.0.1:20128",
    omnirouteApiKey: "",
    vyrkyrUiToken: "ui-test",
    cfAccessTeamDomain: "",
    cfAccessAud: "",
    trustCloudflareHeaders: false,
    workspaceDir: tmpDir,
    dataDir: path.join(tmpDir, "data"),
    configFile: path.join(tmpDir, "openclaw.json"),
    webDistDir: path.join(tmpDir, "no-web-dist"),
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
    omnirouteInitialPassword: "",
    rateLimitMax: 120,
    rateLimitWindowMs: 60_000,
    defaultModel: "tokenrouter/deepseek/deepseek-v4.1-flash-1017-free",
    ...overrides,
  };
}

describe("Direct AI Providers & OmniRoute Cold-Boot Bootstrap", () => {
  it("resolves direct provider targets and routes directly without OmniRoute when configured", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vyrkyr-direct-"));
    const cfg = makeProviderConfig(tmp, {
      geminiApiKey: "AIzaSyTestGeminiKey123",
      groqApiKey: "gsk_testGroqKey456",
    });

    const configured = listConfiguredDirectProviders(cfg).filter((p) => p.configured);
    assert.deepEqual(
      configured.map((p) => p.id),
      ["google", "groq"],
    );

    const target = resolveDirectUpstream("direct/groq/llama-3.3-70b-versatile", cfg);
    assert.equal(target?.url, "https://api.groq.com/openai/v1/chat/completions");
    assert.equal(target?.upstreamModel, "llama-3.3-70b-versatile");

    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith("http://127.0.0.1:18789") || url.startsWith("http://127.0.0.1:20128")) {
        throw new Error("offline");
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        const sse =
          'data: {"choices":[{"delta":{"content":"Gemini direct OK"}}],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\ndata: [DONE]\n\n';
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    };

    const telemetry = new TelemetryService(cfg, mockFetch);
    const events = [];
    for await (const ev of streamVyrkyrRun(
      {
        message: "Say hi",
        sessionId: "direct-1",
        mode: "auto",
        signal: new AbortController().signal,
      },
      { config: cfg, telemetry, fetchImpl: mockFetch },
    )) {
      events.push(ev);
    }

    const meta = events.find((e) => e.type === "meta") as
      | { type: "meta"; route: string; model: string }
      | undefined;
    assert.equal(meta?.route, "direct");
    assert.equal(meta?.model, "direct/google/gemini-2.5-flash");
    assert.ok(calls.some((u) => u.includes("generativelanguage.googleapis.com")));

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("bootstraps unregistered OMNIROUTE_API_KEY via login + /api/keys/import on fresh boot", async () => {
    let imported = false;
    const validKey = "sk-vyr0123456789abcdef0123456789abcdef";

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/monitoring/health")) {
        return new Response(JSON.stringify({ status: "healthy" }), { status: 200 });
      }
      if (url.endsWith("/api/auth/login")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { password?: string };
        if (body.password !== "super-secret-init") {
          return new Response("Forbidden", { status: 403 });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "set-cookie": "omniroute_session=sess123; Path=/; HttpOnly" },
        });
      }
      if (url.endsWith("/api/keys/import")) {
        const cookie = (init?.headers as Record<string, string>)?.Cookie ?? "";
        const payload = JSON.parse(String(init?.body ?? "{}")) as { key?: string };
        if (cookie.includes("omniroute_session=sess123") && payload.key === validKey) {
          if (imported) {
            return new Response(JSON.stringify({ error: "duplicate" }), { status: 409 });
          }
          imported = true;
          return new Response(JSON.stringify({ id: "k1", key: validKey }), { status: 201 });
        }
        return new Response("Bad Request", { status: 400 });
      }
      return new Response("not found", { status: 404 });
    };

    const res1 = await ensureOmniRouteKeyRegistered({
      omnirouteUrl: "http://127.0.0.1:20128",
      omnirouteApiKey: validKey,
      initialPassword: "super-secret-init",
      fetchImpl: mockFetch,
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.status, "registered");

    const res2 = await ensureOmniRouteKeyRegistered({
      omnirouteUrl: "http://127.0.0.1:20128",
      omnirouteApiKey: validKey,
      initialPassword: "super-secret-init",
      fetchImpl: mockFetch,
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.status, "already-valid");
  });
});
