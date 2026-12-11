import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { WebSocketServer } from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(webDir, "../..");
const serverEntry = path.join(repoRoot, "apps", "server", "dist", "server.mjs");
const webDist = path.join(webDir, "dist");

function findChromiumExecutable() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) {
    return process.env.CHROMIUM_PATH;
  }
  const cacheRoot = path.join(os.homedir(), ".cache", "ms-playwright");
  if (fs.existsSync(cacheRoot)) {
    const dirs = fs.readdirSync(cacheRoot).filter((d) => d.startsWith("chromium-")).sort().reverse();
    for (const dir of dirs) {
      const candidate = path.join(cacheRoot, dir, "chrome-linux64", "chrome");
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  for (const sysPath of ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"]) {
    if (fs.existsSync(sysPath)) return sysPath;
  }
  return undefined;
}

async function waitForHttpReady(url, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vyrkyr-e2e-"));
const dataDir = path.join(tmpDir, "data");
const workspaceDir = path.join(tmpDir, "workspace");
const configDir = path.join(tmpDir, "config");
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });
fs.mkdirSync(configDir, { recursive: true });
fs.writeFileSync(path.join(workspaceDir, "README.md"), "# E2E Workspace\nClean test.\n");
fs.writeFileSync(
  path.join(configDir, "openclaw.json"),
  JSON.stringify({ browser: { enabled: true } }),
);

// 1x1 dark PNG encoded in base64 for CDP mock screenshot
const TINY_JPEG_B64 =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

const cdpActions = [];
let chatTurnSeq = 0;

// Mock upstream OpenClaw + OmniRoute + Chromium CDP server
const mockUpstream = http.createServer((req, res) => {
  const url = req.url || "/";
  if (url === "/api/monitoring/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "healthy" }));
    return;
  }
  if (url === "/v1/models") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "free-stack" }] }));
    return;
  }
  if (url === "/json/list") {
    const addr = mockUpstream.address();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify([
        {
          id: "E2E_PAGE",
          type: "page",
          title: "Gmail Sign-in Mock",
          url: "https://accounts.google.com/",
          webSocketDebuggerUrl: `ws://127.0.0.1:${addr.port}/devtools/page/E2E_PAGE`,
        },
      ]),
    );
    return;
  }
  if (url === "/v1/chat/completions" && req.method === "POST") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      chatTurnSeq += 1;
      let userMsg = "";
      try {
        const body = JSON.parse(raw);
        const msgs = Array.isArray(body.messages) ? body.messages : [];
        userMsg = msgs[msgs.length - 1]?.content ?? "";
      } catch {
        // ignore
      }
      const replyText =
        chatTurnSeq === 2
          ? `Retried answer for: ${userMsg}`
          : `Executed step ${chatTurnSeq} cleanly for: **${userMsg}**`;

      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
      });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: replyText } }], usage: { prompt_tokens: 18, completion_tokens: 9 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
    return;
  }
  if (url === "/") {
    res.writeHead(200);
    res.end("ok");
    return;
  }
  res.writeHead(404).end();
});

const mockCdpWss = new WebSocketServer({ server: mockUpstream });
mockCdpWss.on("connection", (ws) => {
  ws.on("message", (raw) => {
    const msg = JSON.parse(String(raw));
    cdpActions.push(msg.method);
    if (msg.method === "Page.captureScreenshot") {
      ws.send(JSON.stringify({ id: msg.id, result: { data: TINY_JPEG_B64 } }));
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
          result: { result: { value: { title: "Gmail Sign-in Mock", url: "https://accounts.google.com/" } } },
        }),
      );
    } else {
      ws.send(JSON.stringify({ id: msg.id, result: {} }));
    }
  });
});

await new Promise((resolve) => mockUpstream.listen(0, "127.0.0.1", resolve));
const upPort = mockUpstream.address().port;

// Pick free port for Cockpit server
const probePortSrv = http.createServer();
await new Promise((resolve) => probePortSrv.listen(0, "127.0.0.1", resolve));
const uiPort = probePortSrv.address().port;
await new Promise((resolve) => probePortSrv.close(resolve));

const serverProc = spawn(process.execPath, [serverEntry], {
  cwd: repoRoot,
  env: {
    ...process.env,
    VYRKYR_DISABLE_DOTENV: "true",
    VYRKYR_UI_HOST: "127.0.0.1",
    VYRKYR_UI_PORT: String(uiPort),
    VYRKYR_UI_TOKEN: "e2e-test-token-77",
    OPENCLAW_URL: `http://127.0.0.1:${upPort}`,
    OPENCLAW_GATEWAY_TOKEN: "gw-e2e",
    OMNIROUTE_URL: `http://127.0.0.1:${upPort}`,
    OMNIROUTE_API_KEY: "sk-e2e012345678901234567890123456789",
    BROWSER_CDP_URL: `http://127.0.0.1:${upPort}`,
    GEMINI_API_KEY: "AIzaE2EMockKey",
    VYRKYR_WORKSPACE_DIR: workspaceDir,
    VYRKYR_DATA_DIR: dataDir,
    VYRKYR_CONFIG_FILE: path.join(configDir, "openclaw.json"),
    VYRKYR_WEB_DIST: webDist,
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let browser;
const pageErrors = [];

try {
  await waitForHttpReady(`http://127.0.0.1:${uiPort}/api/health`);

  const executablePath = findChromiumExecutable();
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ["--no-sandbox"],
  });

  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("response", (res) => {
    if (res.url().includes("/api/") && res.status() >= 400) {
      console.log("[HTTP ERR]", res.status(), res.url());
    }
  });

  // 0. New user signup -> Onboarding -> Personalized Workspace -> Sign out
  await page.goto(`http://127.0.0.1:${uiPort}`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: "Create account" }).click();
  await page.getByLabel("Email address").fill("tester@example.com");
  await page.getByLabel("Password").fill("tester-password-99");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Welcome to Vyrkyr" }).waitFor();
  await page.getByLabel("What should Vyrkyr call you?").fill("Anurag");
  await page.getByRole("button", { name: "Coding" }).click();
  await page.getByRole("button", { name: "Start workspace" }).click();
  await page.getByRole("heading", { name: "What needs doing, Anurag?" }).waitFor();
  await page.getByRole("button", { name: "Account profile", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("tab", { name: "Sign in" }).waitFor();

  // 1. Operator AuthGate + HttpOnly cookie persistence across refresh
  await page.getByRole("button", { name: "Operator token sign in" }).click();
  await page.locator("#vyrkyr-token-input").fill("e2e-test-token-77");
  await page.getByRole("button", { name: /Unlock with token/i }).click();
  await page.getByRole("heading", { name: "What needs doing?" }).waitFor();

  // Confirm HttpOnly cookie keeps user logged in across page reload + unified favicon & canvas click-drag
  assert.equal(await page.evaluate(() => document.cookie.includes("vyrkyr_session")), false);
  const favHref = await page.locator('link[rel="icon"]').getAttribute("href");
  assert.equal(favHref, "/favicon.svg");
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "What needs doing?" }).waitFor();

  const core = page.locator("canvas.core-canvas");
  const coreBox = await core.boundingBox();
  assert.ok(coreBox && coreBox.width > 100);
  await page.mouse.move(coreBox.x + coreBox.width * 0.3, coreBox.y + coreBox.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(coreBox.x + coreBox.width * 0.7, coreBox.y + coreBox.height * 0.6, { steps: 6 });
  await page.mouse.up();

  // 2. Execute chat turn + verify real response action buttons (Copy, Retry, Edit)
  const composer = page.getByLabel("Message Vyrkyr");
  await composer.fill("Inspect disk logs");
  await composer.press("Enter");
  await page.getByText(/Executed step 1 cleanly/).waitFor();

  // Test Copy action button
  await page.getByRole("button", { name: "Copy response" }).first().click();
  await page.getByText("Copied").first().waitFor();
  const clipText = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(clipText.includes("Executed step 1 cleanly"));

  // Test Retry (Regenerate) button without duplicating user turn
  await page.getByRole("button", { name: "Regenerate response" }).first().click();
  await page.getByText(/Retried answer for: Inspect disk logs/).waitFor();
  assert.equal(await page.locator(".msg-user").count(), 1);

  // Test Edit & Resend on user turn
  await page.getByRole("button", { name: "Edit message" }).first().click();
  const editBox = page.getByLabel("Edit message");
  await editBox.fill("Check service status");
  await page.getByRole("button", { name: "Save & Send" }).click();
  await page.getByText(/Executed step 3 cleanly/).waitFor();

  // Confirm full conversation + sidebar survives hard refresh
  await page.reload({ waitUntil: "networkidle" });
  await page.getByText("Check service status").first().waitFor();
  await page.getByText(/Executed step 3 cleanly/).waitFor();

  // 3. Test History Sidebar New Chat, Rename, and Switch
  await page.getByRole("button", { name: "New chat" }).first().click();
  await page.getByRole("heading", { name: "What needs doing?" }).waitFor();
  await page.getByLabel("Message Vyrkyr").fill("Second session task");
  await page.getByLabel("Message Vyrkyr").press("Enter");
  await page.getByText(/Executed step 4 cleanly/).waitFor();

  // Switch back to first conversation cleanly
  await page.locator(".sidebar-select-btn", { hasText: "Inspect disk logs" }).click();
  await page.getByText(/Executed step 3 cleanly/).waitFor();

  // 4. Test Live Screen Viewer + Status direct providers
  await page.getByRole("button", { name: "Toggle workspace panel" }).click();
  const img = page.locator("img.screen-img");
  await img.waitFor();
  const box = await img.boundingBox();
  assert.ok(box && box.width > 100);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.getByLabel("Type text or OTP into browser").fill("994411");
  await page.getByRole("button", { name: "Type", exact: true }).click();
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(cdpActions.includes("Input.dispatchMouseEvent"));
  assert.ok(cdpActions.includes("Input.insertText"));

  await page.getByRole("tab", { name: "Status" }).click();
  await page.getByText("Google Gemini").waitFor();

  // 5. Mobile 390x844 overflow check
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Toggle workspace panel" }).click();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  assert.equal(overflow, false);
  assert.deepEqual(pageErrors, []);

  console.log("E2E_PASS: all 5 browser workflows passed cleanly.");
} catch (err) {
  if (browser) {
    const pages = browser.contexts().flatMap((c) => c.pages());
    if (pages[0]) {
      console.error("DOM TEXT:\n", await pages[0].locator("body").innerText().catch(() => ""));
    }
  }
  console.error("E2E_FAIL:", err);
  throw err;
} finally {
  if (browser) await browser.close();
  serverProc.kill("SIGTERM");
  for (const c of mockCdpWss.clients) c.terminate();
  mockCdpWss.close();
  mockUpstream.closeAllConnections?.();
  await new Promise((resolve) => mockUpstream.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
