import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocketServer } from "ws";

import { createVyrkyrApp } from "../src/app.ts";
import type { AppConfig } from "../src/config/env.ts";
import {
  rewriteCdpWebSocketUrl,
  validateSafeNavigationUrl,
} from "../src/services/screenBridge.ts";

describe("Screen takeover CDP bridge & URL safety", () => {
  it("validates navigation URLs strictly and rewrites CDP WebSocket origin", () => {
    assert.equal(validateSafeNavigationUrl("accounts.google.com"), "https://accounts.google.com/");
    assert.equal(validateSafeNavigationUrl("http://localhost:8080/login"), "http://localhost:8080/login");
    assert.throws(() => validateSafeNavigationUrl("file:///etc/passwd"), /Only http/);
    assert.throws(() => validateSafeNavigationUrl("javascript:alert(1)"), /Only http/);
    assert.throws(() => validateSafeNavigationUrl("http://169.254.169.254/latest/meta-data/"), /Blocked/);

    assert.equal(
      rewriteCdpWebSocketUrl("ws://127.0.0.1:18800/devtools/page/PAGE1", "http://vyrkyr-gateway:18801"),
      "ws://vyrkyr-gateway:18801/devtools/page/PAGE1",
    );
  });

  it("queries /api/screen/state, captures screenshots, and relays click/text/navigate over mock CDP", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vyrkyr-screen-"));
    const dispatched: Array<{ method: string; params: Record<string, unknown> }> = [];
    let currentUrl = "https://accounts.google.com/";

    const mockHttp = http.createServer((req, res) => {
      if (req.url === "/json/list") {
        const addr = mockHttp.address() as { port: number };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([
            {
              id: "PAGE_1",
              type: "page",
              title: "Sign in - Google Accounts",
              url: currentUrl,
              webSocketDebuggerUrl: `ws://127.0.0.1:${addr.port}/devtools/page/PAGE_1`,
            },
          ]),
        );
        return;
      }
      res.writeHead(404).end();
    });

    const mockWss = new WebSocketServer({ server: mockHttp });
    mockWss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        dispatched.push({ method: msg.method, params: msg.params ?? {} });

        if (msg.method === "Page.navigate" && typeof msg.params?.url === "string") {
          currentUrl = msg.params.url;
        }

        if (msg.method === "Page.captureScreenshot") {
          ws.send(JSON.stringify({ id: msg.id, result: { data: "ZmFrZV9qcGVn" } }));
        } else if (msg.method === "Page.getLayoutMetrics") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              result: { cssLayoutViewport: { clientWidth: 1280, clientHeight: 800 } },
            }),
          );
        } else if (msg.method === "Runtime.evaluate") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              result: { result: { value: { title: "Sign in", url: currentUrl } } },
            }),
          );
        } else {
          ws.send(JSON.stringify({ id: msg.id, result: {} }));
        }
      });
    });

    await new Promise<void>((resolve) => mockHttp.listen(0, "127.0.0.1", () => resolve()));
    const { port } = mockHttp.address() as { port: number };

    const cfg: AppConfig = {
      port: 3000,
      host: "127.0.0.1",
      openclawUrl: "http://127.0.0.1:18789",
      openclawGatewayToken: "gw",
      omnirouteUrl: "http://127.0.0.1:20128",
      omnirouteApiKey: "",
      vyrkyrUiToken: "screen-tok",
      cfAccessTeamDomain: "",
      cfAccessAud: "",
      trustCloudflareHeaders: false,
      workspaceDir: tmp,
      dataDir: path.join(tmp, "data"),
      configFile: path.join(tmp, "openclaw.json"),
      webDistDir: path.join(tmp, "none"),
      vncHost: "127.0.0.1",
      vncPort: 5900,
      browserCdpUrl: `http://127.0.0.1:${port}`,
      geminiApiKey: "",
      groqApiKey: "",
      cerebrasApiKey: "",
      nvidiaApiKey: "",
      cloudflareAccountId: "",
      cloudflareAiToken: "",
      ollamaUrl: "",
      rateLimitMax: 100,
      rateLimitWindowMs: 60_000,
      defaultModel: "free-stack",
    };

    const { app, chatStore } = createVyrkyrApp({ config: cfg });
    const headers = { Authorization: "Bearer screen-tok", "Content-Type": "application/json" };

    try {
      const stateRes = await app.request("/api/screen/state", { headers });
      assert.equal(stateRes.status, 200);
      const state = (await stateRes.json()) as { running: boolean; pages: Array<{ id: string }> };
      assert.equal(state.running, true);
      assert.equal(state.pages[0]?.id, "PAGE_1");

      const shotRes = await app.request("/api/screen/shot", { headers });
      assert.equal(shotRes.status, 200);
      const shot = (await shotRes.json()) as { image: string; width: number; height: number };
      assert.equal(shot.image, "data:image/jpeg;base64,ZmFrZV9qcGVn");
      assert.equal(shot.width, 1280);

      const clickRes = await app.request("/api/screen/input", {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "click", x: 320, y: 240 }),
      });
      assert.equal(clickRes.status, 200);
      assert.ok(dispatched.some((d) => d.method === "Input.dispatchMouseEvent" && d.params.type === "mousePressed"));

      const textRes = await app.request("/api/screen/input", {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "text", text: "123456" }),
      });
      assert.equal(textRes.status, 200);
      assert.ok(dispatched.some((d) => d.method === "Input.insertText" && d.params.text === "123456"));

      const badNav = await app.request("/api/screen/input", {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "navigate", url: "file:///etc/passwd" }),
      });
      assert.equal(badNav.status, 400);
    } finally {
      chatStore.close();
      for (const c of mockWss.clients) c.terminate();
      mockWss.close();
      mockHttp.closeAllConnections?.();
      await new Promise<void>((resolve) => mockHttp.close(() => resolve()));
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
