<p align="center">
  <img src="apps/web/public/favicon.svg" width="56" height="56" alt="Vyrkyr logo" />
</p>

# Vyrkyr

Vyrkyr (pronounced "Worker") is a self-hosted autonomous worker that executes shell, filesystem, and live browser tasks through a web workspace or Telegram.

## Capabilities

- **Autonomous execution:** Executes commands, edits scoped files, and operates headful Chromium via Chrome DevTools Protocol inside an isolated container runtime.
- **Interactive browser takeover:** Streams the live remote browser into the web `Screen` panel (`/ws/screen`) so an operator can click, type credentials or OTPs, and resume tasks on `[TAKEOVER REQUIRED]`.
- **Direct and routed inference:** Supports official provider APIs directly (`GEMINI_API_KEY`, `GROQ_API_KEY`, `CEREBRAS_API_KEY`, `CF_API_TOKEN`, `NVIDIA_API_KEY`, `OLLAMA_BASE_URL`) as well as OmniRoute (`127.0.0.1:20128/v1`) failover.
- **Persistent workspace:** Stores multi-thread conversation history locally in SQLite (`node:sqlite`), with response copy, edit-and-resend, retry, concise/detail refinement, read-aloud, and Markdown export actions.
- **Zero-open-port security:** Binds all services to `127.0.0.1`, authenticates browser sessions with HMAC-signed `HttpOnly; SameSite=Strict` cookies, and supports Cloudflare Tunnel with Zero Trust JWT verification or Tailscale.

## Requirements

- Linux (`x86_64` or `arm64`) with Docker and Docker Compose v2
- At least one AI provider key (for example Google AI Studio, Groq, Cerebras, Cloudflare Workers AI, NVIDIA NIM, Ollama, or an OmniRoute setup)
- Optional: Telegram bot token from `@BotFather`
- Optional: Linux VPS (minimum 2 vCPU, 8 GB RAM recommended when running Chromium) for continuous 24x7 operation

## Quickstart

```bash
git clone https://github.com/4nur4gmishr4/vyrkyr-ai.git
cd vyrkyr-ai
chmod +x install.sh scripts/*.sh
./install.sh
```

The installer creates `.env` (`chmod 600`) with generated cryptographic secrets, prompts for optional keys, and starts the Compose stack. Open `http://127.0.0.1:3000` and authenticate with `VYRKYR_UI_TOKEN` from `.env`.

## Architecture

```text
Web / Telegram -> Vyrkyr Server (:3000) -> OpenClaw Gateway (:18789) -> Providers / OmniRoute (:20128)
                       |                            |
                       +-- /ws/screen <-------------+-- Chromium + Xvfb (:18800)
```

- [apps/server](apps/server): Hono + Node HTTP/WebSocket API, SQLite session store, signed `HttpOnly` cookie and Cloudflare Access auth, direct provider router, rate limiter, workspace jail, and CDP screen bridge.
- [apps/edge](apps/edge): Cloudflare Workers serverless backend with Workers Assets SPA hosting, Cloudflare D1 conversation persistence, Workers AI binding, and optional origin tunnel forwarding (`ORIGIN_URL`).
- [apps/web](apps/web): React + TypeScript web interface bundled for both Node self-hosting and Cloudflare Workers Static Assets.
- [config/openclaw.json](config/openclaw.json): Base OpenClaw runtime profile (10-tool allowlist and browser wiring; active providers and Telegram are rendered dynamically by [gateway-entrypoint.sh](scripts/gateway-entrypoint.sh)).
- [workspace/](workspace): Strict agent instructions (`SOUL.md`, `AGENTS.md`, `TOOLS.md`, `IDENTITY.md`, `USER.md`).

## Documentation

- [Quickstart](docs/quickstart.md) -- First-time local setup and verification.
- [Deployment](docs/deployment.md) -- VPS provisioning, Cloud-Init, and Cloudflare Tunnel / Tailscale.
- [Configuration](docs/configuration.md) -- Environment variables and OpenClaw runtime reference.
- [Security](docs/security.md) -- Threat model, authentication, screen URL guards, and operational boundaries.
