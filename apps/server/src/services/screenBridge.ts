import http from "node:http";
import { WebSocket } from "ws";
import { z } from "zod";
import type { AppConfig } from "../config/env.ts";

export interface BrowserPageInfo {
  id: string;
  title: string;
  url: string;
}

export interface ScreenState {
  running: boolean;
  pages: BrowserPageInfo[];
  activePage: BrowserPageInfo | null;
}

export interface ScreenShotResult {
  image: string;
  width: number;
  height: number;
  pageId: string;
  url: string;
  title: string;
}

export const ScreenInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("click"),
    x: z.number().min(0).max(8192),
    y: z.number().min(0).max(8192),
    button: z.enum(["left", "right", "middle"]).default("left"),
    pageId: z.string().trim().max(128).optional(),
  }),
  z.object({
    kind: z.literal("wheel"),
    x: z.number().min(0).max(8192),
    y: z.number().min(0).max(8192),
    deltaX: z.number().min(-4000).max(4000).default(0),
    deltaY: z.number().min(-4000).max(4000).default(0),
    pageId: z.string().trim().max(128).optional(),
  }),
  z.object({
    kind: z.literal("text"),
    text: z.string().min(1).max(2048),
    pageId: z.string().trim().max(128).optional(),
  }),
  z.object({
    kind: z.literal("key"),
    key: z.string().min(1).max(32),
    pageId: z.string().trim().max(128).optional(),
  }),
  z.object({
    kind: z.literal("navigate"),
    url: z.string().trim().min(1).max(2048),
    pageId: z.string().trim().max(128).optional(),
  }),
  z.object({
    kind: z.literal("nav"),
    action: z.enum(["back", "forward", "reload"]),
    pageId: z.string().trim().max(128).optional(),
  }),
]);

export type ScreenInputCommand = z.infer<typeof ScreenInputSchema>;

interface RawCdpTarget {
  id?: string;
  title?: string;
  type?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

const KEY_CODES: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Backspace: { code: "Backspace", keyCode: 8 },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Delete: { code: "Delete", keyCode: 46 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  " ": { code: "Space", keyCode: 32, text: " " },
};

/** Validates interactive browser navigation targets strictly to safe http/https URLs. */
export function validateSafeNavigationUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const hasExplicitScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
  const normalized = hasExplicitScheme ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error("Invalid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are allowed");
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "169.254.169.254" || host === "metadata.google.internal") {
    throw new Error("Blocked metadata host");
  }
  return parsed.toString();
}

export function rewriteCdpWebSocketUrl(rawWsUrl: string, cdpBaseUrl: string): string {
  const base = new URL(cdpBaseUrl);
  const target = new URL(rawWsUrl);
  const wsProto = base.protocol === "https:" ? "wss:" : "ws:";
  const port = base.port || (base.protocol === "https:" ? "443" : "80");
  return `${wsProto}//${base.hostname}:${port}${target.pathname}${target.search}`;
}

async function fetchCdpJson<T>(cdpBaseUrl: string, reqPath: string, timeoutMs = 2000): Promise<T> {
  const base = new URL(cdpBaseUrl);
  const port = Number(base.port || 80);
  return new Promise<T>((resolve, reject) => {
    const req = http.request(
      {
        hostname: base.hostname,
        port,
        path: reqPath,
        method: "GET",
        agent: false,
        headers: {
          Host: "127.0.0.1:18800",
          Accept: "application/json",
          Connection: "close",
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          if ((res.statusCode ?? 500) >= 400) {
            reject(new Error(`CDP HTTP ${res.statusCode}`));
            return;
          }
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
            resolve(parsed);
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("CDP timeout"));
    });
    req.on("error", reject);
    req.end();
  });
}

async function getRawCdpTargets(config: AppConfig): Promise<RawCdpTarget[]> {
  if (!config.browserCdpUrl) return [];
  try {
    const list = await fetchCdpJson<RawCdpTarget[]>(config.browserCdpUrl, "/json/list");
    if (!Array.isArray(list)) return [];
    return list.filter(
      (t) =>
        t.type === "page" &&
        typeof t.id === "string" &&
        typeof t.webSocketDebuggerUrl === "string" &&
        !String(t.url ?? "").startsWith("devtools://"),
    );
  } catch {
    return [];
  }
}

export async function getScreenState(config: AppConfig): Promise<ScreenState> {
  const targets = await getRawCdpTargets(config);
  const pages: BrowserPageInfo[] = targets.map((t) => ({
    id: t.id!,
    title: (t.title || "Untitled").slice(0, 120),
    url: t.url || "about:blank",
  }));
  return {
    running: pages.length > 0,
    pages,
    activePage: pages[0] ?? null,
  };
}

export async function launchManagedBrowser(
  config: AppConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<ScreenState> {
  if (config.openclawUrl && config.openclawGatewayToken) {
    try {
      await fetchImpl(`${config.openclawUrl}/tools/invoke`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.openclawGatewayToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ tool: "browser", args: { action: "start" } }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      // Fall through to probe CDP directly
    }
  }
  return getScreenState(config);
}

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();
  private eventHandlers = new Set<(method: string, params: Record<string, unknown>) => void>();

  constructor(wsUrl: string) {
    this.ws = new WebSocket(wsUrl, {
      headers: { Host: "127.0.0.1:18800" },
    });
    this.ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
          result?: Record<string, unknown>;
          error?: { message?: string };
        };
        if (typeof msg.id === "number") {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) {
              entry.reject(new Error(msg.error.message || "CDP error"));
            } else {
              entry.resolve(msg.result ?? {});
            }
          }
          return;
        }
        if (msg.method) {
          for (const h of this.eventHandlers) {
            h(msg.method, msg.params ?? {});
          }
        }
      } catch {
        // Ignore malformed CDP message
      }
    });
    this.ws.on("close", () => {
      for (const entry of this.pending.values()) {
        entry.reject(new Error("CDP socket closed"));
      }
      this.pending.clear();
    });
  }

  waitOpen(timeoutMs = 3000): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP WS open timeout")), timeoutMs);
      this.ws.once("open", () => {
        clearTimeout(timer);
        resolve();
      });
      this.ws.once("error", (err) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  onEvent(handler: (method: string, params: Record<string, unknown>) => void): void {
    this.eventHandlers.add(handler);
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 4000): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout calling ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function withPageCdp<T>(
  config: AppConfig,
  pageId: string | undefined,
  fn: (client: CdpClient, page: BrowserPageInfo) => Promise<T>,
): Promise<T> {
  const targets = await getRawCdpTargets(config);
  const picked = (pageId ? targets.find((t) => t.id === pageId) : targets[0]) ?? targets[0];
  if (!picked?.webSocketDebuggerUrl || !picked.id) {
    throw new Error("Browser is not running yet. Click Start Browser or run a browser task.");
  }

  const wsUrl = rewriteCdpWebSocketUrl(picked.webSocketDebuggerUrl, config.browserCdpUrl);
  const client = new CdpClient(wsUrl);
  try {
    await client.waitOpen();
    return await fn(client, {
      id: picked.id,
      title: (picked.title || "Untitled").slice(0, 120),
      url: picked.url || "about:blank",
    });
  } finally {
    client.close();
  }
}

async function applyCommandOnClient(client: CdpClient, cmd: ScreenInputCommand): Promise<void> {
  if (cmd.kind === "click") {
    await client.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: Math.round(cmd.x),
      y: Math.round(cmd.y),
    });
    await client.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: Math.round(cmd.x),
      y: Math.round(cmd.y),
      button: cmd.button,
      clickCount: 1,
    });
    await client.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: Math.round(cmd.x),
      y: Math.round(cmd.y),
      button: cmd.button,
      clickCount: 1,
    });
    return;
  }

  if (cmd.kind === "wheel") {
    await client.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: Math.round(cmd.x),
      y: Math.round(cmd.y),
      deltaX: cmd.deltaX,
      deltaY: cmd.deltaY,
    });
    return;
  }

  if (cmd.kind === "text") {
    await client.send("Input.insertText", { text: cmd.text });
    return;
  }

  if (cmd.kind === "key") {
    const mapped = KEY_CODES[cmd.key];
    if (mapped) {
      await client.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: cmd.key,
        code: mapped.code,
        windowsVirtualKeyCode: mapped.keyCode,
        nativeVirtualKeyCode: mapped.keyCode,
        ...(mapped.text ? { text: mapped.text } : {}),
      });
      await client.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: cmd.key,
        code: mapped.code,
        windowsVirtualKeyCode: mapped.keyCode,
        nativeVirtualKeyCode: mapped.keyCode,
      });
    } else if (cmd.key.length === 1) {
      await client.send("Input.insertText", { text: cmd.key });
    }
    return;
  }

  if (cmd.kind === "navigate") {
    const safeUrl = validateSafeNavigationUrl(cmd.url);
    await client.send("Page.enable", {});
    await client.send("Page.navigate", { url: safeUrl });
    return;
  }

  if (cmd.kind === "nav") {
    if (cmd.action === "reload") {
      await client.send("Page.enable", {});
      await client.send("Page.reload", {});
    } else if (cmd.action === "back") {
      await client.send("Runtime.evaluate", { expression: "history.back()" });
    } else if (cmd.action === "forward") {
      await client.send("Runtime.evaluate", { expression: "history.forward()" });
    }
  }
}

export async function captureScreenShot(
  config: AppConfig,
  pageId?: string,
): Promise<ScreenShotResult> {
  return withPageCdp(config, pageId, async (client, page) => {
    const [shot, metrics, meta] = await Promise.all([
      client.send("Page.captureScreenshot", { format: "jpeg", quality: 76 }),
      client.send("Page.getLayoutMetrics", {}),
      client
        .send("Runtime.evaluate", {
          expression: "({ title: document.title, url: location.href })",
          returnByValue: true,
        })
        .catch(() => ({})),
    ]);

    const data = typeof shot.data === "string" ? shot.data : "";
    const cssVp = (metrics.cssLayoutViewport ?? metrics.layoutViewport ?? {}) as {
      clientWidth?: number;
      clientHeight?: number;
    };
    const metaVal = ((meta as { result?: { value?: { title?: string; url?: string } } }).result?.value ??
      {}) as { title?: string; url?: string };

    return {
      image: `data:image/jpeg;base64,${data}`,
      width: Number(cssVp.clientWidth || 1280),
      height: Number(cssVp.clientHeight || 800),
      pageId: page.id,
      url: metaVal.url || page.url,
      title: metaVal.title || page.title,
    };
  });
}

export async function dispatchScreenInput(
  config: AppConfig,
  cmd: ScreenInputCommand,
): Promise<ScreenShotResult> {
  return withPageCdp(config, cmd.pageId, async (client, page) => {
    await applyCommandOnClient(client, cmd);
    const [shot, metrics, meta] = await Promise.all([
      client.send("Page.captureScreenshot", { format: "jpeg", quality: 76 }),
      client.send("Page.getLayoutMetrics", {}),
      client
        .send("Runtime.evaluate", {
          expression: "({ title: document.title, url: location.href })",
          returnByValue: true,
        })
        .catch(() => ({})),
    ]);
    const data = typeof shot.data === "string" ? shot.data : "";
    const cssVp = (metrics.cssLayoutViewport ?? metrics.layoutViewport ?? {}) as {
      clientWidth?: number;
      clientHeight?: number;
    };
    const metaVal = ((meta as { result?: { value?: { title?: string; url?: string } } }).result?.value ??
      {}) as { title?: string; url?: string };

    return {
      image: `data:image/jpeg;base64,${data}`,
      width: Number(cssVp.clientWidth || 1280),
      height: Number(cssVp.clientHeight || 800),
      pageId: page.id,
      url: metaVal.url || page.url,
      title: metaVal.title || page.title,
    };
  });
}

/** Attaches an authenticated UI WebSocket to live Chromium CDP screencast + bidirectional input. */
export async function attachScreenWebSocket(
  uiWs: WebSocket,
  config: AppConfig,
  pageId?: string,
): Promise<void> {
  const targets = await getRawCdpTargets(config);
  const picked = (pageId ? targets.find((t) => t.id === pageId) : targets[0]) ?? targets[0];
  if (!picked?.webSocketDebuggerUrl || !picked.id) {
    uiWs.send(JSON.stringify({ type: "status", running: false, reason: "no-browser-page" }));
    uiWs.close(1000, "No browser page");
    return;
  }

  const wsUrl = rewriteCdpWebSocketUrl(picked.webSocketDebuggerUrl, config.browserCdpUrl);
  const client = new CdpClient(wsUrl);
  await client.waitOpen();
  await client.send("Page.enable", {});

  const sendShot = async () => {
    if (uiWs.readyState !== WebSocket.OPEN) return;
    try {
      const [shot, metrics, meta] = await Promise.all([
        client.send("Page.captureScreenshot", { format: "jpeg", quality: 72 }),
        client.send("Page.getLayoutMetrics", {}),
        client
          .send("Runtime.evaluate", {
            expression: "({ title: document.title, url: location.href })",
            returnByValue: true,
          })
          .catch(() => ({})),
      ]);
      const cssVp = (metrics.cssLayoutViewport ?? metrics.layoutViewport ?? {}) as {
        clientWidth?: number;
        clientHeight?: number;
      };
      const metaVal = ((meta as { result?: { value?: { title?: string; url?: string } } }).result
        ?.value ?? {}) as { title?: string; url?: string };
      if (uiWs.readyState === WebSocket.OPEN && typeof shot.data === "string") {
        uiWs.send(
          JSON.stringify({
            type: "frame",
            image: `data:image/jpeg;base64,${shot.data}`,
            width: Number(cssVp.clientWidth || 1280),
            height: Number(cssVp.clientHeight || 800),
            pageId: picked.id,
            url: metaVal.url || picked.url || "about:blank",
            title: metaVal.title || picked.title || "Browser",
          }),
        );
      }
    } catch {
      // Transient screenshot error while navigating
    }
  };

  let lastMetaUrl = picked.url ?? "";
  let lastMetaTitle = picked.title ?? "Browser";

  client.onEvent((method, params) => {
    if (method === "Page.screencastFrame" && uiWs.readyState === WebSocket.OPEN) {
      const data = typeof params.data === "string" ? params.data : "";
      const sessionId = Number(params.sessionId ?? 0);
      const md = (params.metadata ?? {}) as {
        deviceWidth?: number;
        deviceHeight?: number;
      };
      if (data) {
        uiWs.send(
          JSON.stringify({
            type: "frame",
            image: `data:image/jpeg;base64,${data}`,
            width: Number(md.deviceWidth || 1280),
            height: Number(md.deviceHeight || 800),
            pageId: picked.id,
            url: lastMetaUrl,
            title: lastMetaTitle,
          }),
        );
      }
      if (sessionId) {
        void client.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
      }
    } else if (method === "Page.frameNavigated") {
      const frame = (params.frame ?? {}) as { url?: string; parentId?: string };
      if (!frame.parentId && frame.url) {
        lastMetaUrl = frame.url;
      }
    }
  });

  await client.send("Page.startScreencast", {
    format: "jpeg",
    quality: 72,
    maxWidth: 1280,
    maxHeight: 800,
    everyNthFrame: 1,
  });
  await sendShot();

  const metaTimer = setInterval(() => {
    if (uiWs.readyState !== WebSocket.OPEN) return;
    void client
      .send("Runtime.evaluate", {
        expression: "({ title: document.title, url: location.href })",
        returnByValue: true,
      })
      .then((res) => {
        const val = (res as { result?: { value?: { title?: string; url?: string } } }).result?.value;
        if (val?.url) lastMetaUrl = val.url;
        if (val?.title) lastMetaTitle = val.title;
      })
      .catch(() => {});
  }, 1500);

  uiWs.on("message", (raw) => {
    void (async () => {
      try {
        const parsedJson = JSON.parse(String(raw)) as unknown;
        const cmd = ScreenInputSchema.safeParse(parsedJson);
        if (!cmd.success) return;
        await applyCommandOnClient(client, cmd.data);
        setTimeout(() => void sendShot(), 120);
      } catch {
        // Ignore invalid input frame
      }
    })();
  });

  uiWs.on("close", () => {
    clearInterval(metaTimer);
    void client.send("Page.stopScreencast", {}).catch(() => {}).finally(() => client.close());
  });
}
