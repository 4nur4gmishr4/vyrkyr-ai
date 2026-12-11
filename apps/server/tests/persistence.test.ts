import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createVyrkyrApp } from "../src/app.ts";
import type { AppConfig } from "../src/config/env.ts";
import {
  createSignedSessionCookieValue,
  SESSION_COOKIE_NAME,
  verifySignedSessionCookieValue,
} from "../src/security/auth.ts";
import { ChatStore } from "../src/services/chatStore.ts";

function makeTestConfig(tmpDir: string): AppConfig {
  return {
    port: 3000,
    host: "127.0.0.1",
    openclawUrl: "http://127.0.0.1:18789",
    openclawGatewayToken: "gw-test-token",
    omnirouteUrl: "http://127.0.0.1:20128",
    omnirouteApiKey: "omni-test-key",
    vyrkyrUiToken: "ui-secret-token-xyz",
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
    rateLimitMax: 120,
    rateLimitWindowMs: 60_000,
    defaultModel: "tokenrouter/deepseek/deepseek-v4.1-flash-1017-free",
  };
}

describe("Chat persistence & HttpOnly signed session cookies", () => {
  it("issues and verifies HMAC HttpOnly session cookies and rejects tampering or expiry", async () => {
    const now = 1_797_000_000;
    const cookieVal = createSignedSessionCookieValue("ui-secret-token-xyz", {
      ttlSeconds: 3600,
      nowSeconds: now,
    });
    const cookieHeader = `${SESSION_COOKIE_NAME}=${encodeURIComponent(cookieVal)}`;

    assert.equal(verifySignedSessionCookieValue(cookieHeader, "ui-secret-token-xyz", now + 100), true);
    assert.equal(verifySignedSessionCookieValue(cookieHeader, "wrong-secret", now + 100), false);
    assert.equal(verifySignedSessionCookieValue(cookieHeader, "ui-secret-token-xyz", now + 4000), false);
    assert.equal(verifySignedSessionCookieValue(`${SESSION_COOKIE_NAME}=tampered.sig`, "ui-secret-token-xyz", now), false);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vyrkyr-cookie-"));
    const { app, chatStore } = createVyrkyrApp({
      config: makeTestConfig(tmp),
      fetchImpl: async () => new Response("{}", { status: 200 }),
    });

    const badLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "bad-token" }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "ui-secret-token-xyz" }),
    });
    assert.equal(goodLogin.status, 200);
    const setCookie = goodLogin.headers.get("set-cookie") ?? "";
    assert.ok(setCookie.includes(`${SESSION_COOKIE_NAME}=`));
    assert.ok(setCookie.includes("HttpOnly"));
    assert.ok(setCookie.includes("SameSite=Strict"));

    const cookiePair = setCookie.split(";")[0]!;
    const authedSession = await app.request("/api/sessions", {
      headers: { Cookie: cookiePair },
    });
    assert.equal(authedSession.status, 200);

    const logout = await app.request("/api/auth/logout", { method: "POST" });
    assert.equal(logout.status, 200);
    assert.ok((logout.headers.get("set-cookie") ?? "").includes("Max-Age=0"));

    chatStore.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("persists sessions & messages across restarts, supports rename/delete/edit truncation/regenerate", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vyrkyr-sqlite-"));
    const cfg = makeTestConfig(tmp);

    const sseFirst = [
      'data: {"choices":[{"delta":{"content":"First answer"}}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
      "data: [DONE]\n\n",
    ].join("");
    const sseSecond = [
      'data: {"choices":[{"delta":{"content":"Regenerated answer"}}],"usage":{"prompt_tokens":11,"completion_tokens":6}}\n\n',
      "data: [DONE]\n\n",
    ].join("");

    let callNum = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/v1/chat/completions")) {
        callNum += 1;
        return new Response(callNum === 1 ? sseFirst : sseSecond, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response(JSON.stringify({ status: "healthy" }), { status: 200 });
    };

    // Boot instance 1
    const inst1 = createVyrkyrApp({ config: cfg, fetchImpl: mockFetch });
    const createRes = await inst1.app.request("/api/sessions", {
      method: "POST",
      headers: { Authorization: "Bearer ui-secret-token-xyz", "Content-Type": "application/json" },
      body: JSON.stringify({ id: "thread-alpha" }),
    });
    assert.equal(createRes.status, 201);

    const chat1 = await inst1.app.request("/api/chat", {
      method: "POST",
      headers: { Authorization: "Bearer ui-secret-token-xyz", "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "thread-alpha", message: "Inspect disk usage cleanly" }),
    });
    assert.equal(chat1.status, 200);
    const meta1 = (await chat1.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string; userMessageId?: string; assistantMessageId?: string })
      .find((e) => e.type === "meta");
    assert.ok(meta1?.userMessageId && meta1?.assistantMessageId);

    // Close DB cleanly to simulate container restart
    inst1.chatStore.close();

    // Boot instance 2 from same dataDir
    const inst2 = createVyrkyrApp({ config: cfg, fetchImpl: mockFetch });
    const msgsRes = await inst2.app.request("/api/sessions/thread-alpha/messages", {
      headers: { Authorization: "Bearer ui-secret-token-xyz" },
    });
    assert.equal(msgsRes.status, 200);
    const msgsJson = (await msgsRes.json()) as {
      session: { title: string } | null;
      messages: Array<{ id: string; role: string; content: string }>;
    };
    assert.equal(msgsJson.session?.title, "Inspect disk usage cleanly");
    assert.equal(msgsJson.messages.length, 2);
    assert.equal(msgsJson.messages[1]?.content, "First answer");

    // Regenerate assistant turn without duplicating user prompt
    const regenRes = await inst2.app.request("/api/chat", {
      method: "POST",
      headers: { Authorization: "Bearer ui-secret-token-xyz", "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "thread-alpha",
        message: "Inspect disk usage cleanly",
        replaceFromMessageId: meta1!.assistantMessageId,
        reuseLastUser: true,
      }),
    });
    assert.equal(regenRes.status, 200);
    await regenRes.text();

    const afterRegen = await inst2.app.request("/api/sessions/thread-alpha/messages", {
      headers: { Authorization: "Bearer ui-secret-token-xyz" },
    });
    const afterRegenJson = (await afterRegen.json()) as {
      messages: Array<{ role: string; content: string }>;
    };
    assert.equal(afterRegenJson.messages.length, 2);
    assert.equal(afterRegenJson.messages[0]?.role, "user");
    assert.equal(afterRegenJson.messages[1]?.content, "Regenerated answer");

    // Rename & delete session
    const renameRes = await inst2.app.request("/api/sessions/thread-alpha", {
      method: "PATCH",
      headers: { Authorization: "Bearer ui-secret-token-xyz", "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Disk audit thread" }),
    });
    assert.equal(renameRes.status, 200);
    const delRes = await inst2.app.request("/api/sessions/thread-alpha", {
      method: "DELETE",
      headers: { Authorization: "Bearer ui-secret-token-xyz" },
    });
    assert.equal(delRes.status, 200);

    // Direct store edge test
    const rawStore = new ChatStore(cfg.dataDir);
    assert.equal(rawStore.listSessions().length, 0);
    rawStore.close();

    inst2.chatStore.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("isolates multiple registered users, verifies passwords, and saves onboarding profiles", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vyrkyr-users-"));
    const cfg = makeTestConfig(tmp);
    const { app, chatStore } = createVyrkyrApp({ config: cfg });

    const regA = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "usera@example.com", password: "password-alpha-1" }),
    });
    assert.equal(regA.status, 201);
    const cookieA = (regA.headers.get("set-cookie") ?? "").split(";")[0]!;

    const regB = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "userb@example.com", password: "password-beta-2" }),
    });
    assert.equal(regB.status, 201);
    const cookieB = (regB.headers.get("set-cookie") ?? "").split(";")[0]!;

    // User A completes onboarding
    const onboardA = await app.request("/api/profile/onboarding", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ name: "Anurag", roleFocus: "coding", preferredLanguage: "Hinglish" }),
    });
    assert.equal(onboardA.status, 200);
    const onboardJson = (await onboardA.json()) as { user: { name: string; onboarded: boolean } };
    assert.equal(onboardJson.user.name, "Anurag");
    assert.equal(onboardJson.user.onboarded, true);

    // User A creates a session; User B cannot list or delete it
    const sessA = await app.request("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ id: "user-a-private", title: "Private Thread" }),
    });
    assert.equal(sessA.status, 201);

    const listB = await (
      await app.request("/api/sessions", { headers: { Cookie: cookieB } })
    ).json();
    assert.equal((listB as { sessions: unknown[] }).sessions.length, 0);

    const delB = await app.request("/api/sessions/user-a-private", {
      method: "DELETE",
      headers: { Cookie: cookieB },
    });
    assert.equal(delB.status, 404);

    // User A signs in with email + password cleanly
    const loginA = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "usera@example.com", password: "password-alpha-1" }),
    });
    assert.equal(loginA.status, 200);

    chatStore.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
