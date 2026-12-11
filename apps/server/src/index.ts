import net from "node:net";
import { serve } from "@hono/node-server";
import { WebSocketServer, type WebSocket } from "ws";
import { loadConfig } from "./config/env.ts";
import { authenticateHeaders, createVyrkyrApp } from "./app.ts";
import { startOmniRouteBootstrapLoop } from "./services/omnirouteBootstrap.ts";
import { attachScreenWebSocket } from "./services/screenBridge.ts";

const config = loadConfig();
const { app, telemetry, getJwks, chatStore } = createVyrkyrApp({ config });
const stopBootstrap = startOmniRouteBootstrapLoop(config);

const server = serve(
  {
    fetch: app.fetch,
    port: config.port,
    hostname: config.host,
  },
  (info) => {
    console.log(`[vyrkyr-engine] listening on http://${config.host}:${info.port}`);
  },
);

// Prevent Node's 300s default requestTimeout from killing long autonomous agent runs
if ("requestTimeout" in server) {
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 65_000;
}

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", async (req, socket, head) => {
  try {
    const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    if (
      reqUrl.pathname !== "/ws/telemetry" &&
      reqUrl.pathname !== "/ws/vnc" &&
      reqUrl.pathname !== "/ws/screen"
    ) {
      socket.destroy();
      return;
    }

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }
    const queryToken = reqUrl.searchParams.get("token");
    if (queryToken && !headers.has("authorization")) {
      headers.set("authorization", `Bearer ${queryToken}`);
    }

    const auth = await authenticateHeaders(headers, config, getJwks);
    if (!auth.authenticated) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      if (reqUrl.pathname === "/ws/telemetry") {
        let alive = true;
        const push = async () => {
          if (!alive || ws.readyState !== ws.OPEN) return;
          try {
            const snap = await telemetry.getSnapshot();
            ws.send(JSON.stringify({ type: "telemetry", data: snap }));
          } catch {
            // Skip transient poll errors
          }
        };
        void push();
        const timer = setInterval(() => void push(), 3000);
        ws.on("close", () => {
          alive = false;
          clearInterval(timer);
        });
        return;
      }

      if (reqUrl.pathname === "/ws/screen") {
        const pageId = reqUrl.searchParams.get("pageId") || undefined;
        void attachScreenWebSocket(ws, config, pageId).catch((err) => {
          if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify({ type: "error", message: String(err) }));
            ws.close(1011, "Screen bridge error");
          }
        });
        return;
      }

      // Authenticated raw RFB bridge to loopback VNC (when VNC backend is present)
      const tcp = net.createConnection({ host: config.vncHost, port: config.vncPort });
      tcp.on("data", (chunk) => {
        if (ws.readyState === ws.OPEN) ws.send(chunk);
      });
      tcp.on("error", () => ws.close(1011, "VNC upstream unavailable"));
      tcp.on("close", () => ws.close());
      ws.on("message", (msg) => {
        if (Buffer.isBuffer(msg)) tcp.write(msg);
        else if (Array.isArray(msg)) tcp.write(Buffer.concat(msg));
        else if (msg instanceof ArrayBuffer) tcp.write(Buffer.from(msg));
      });
      ws.on("close", () => tcp.destroy());
    });
  } catch {
    socket.destroy();
  }
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    stopBootstrap();
    wss.close();
    server.close(() => {
      chatStore.close();
      process.exit(0);
    });
  });
}
