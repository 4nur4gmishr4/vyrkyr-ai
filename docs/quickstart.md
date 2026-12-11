# Quickstart

## 1. Prerequisites

1. **AI provider key:** Set at least one key in `.env`, such as a free key from [Google AI Studio](https://aistudio.google.com/apikey) (`GEMINI_API_KEY`), Groq (`GROQ_API_KEY`), Cerebras (`CEREBRAS_API_KEY`), or a local Ollama endpoint (`OLLAMA_BASE_URL`). OmniRoute (`127.0.0.1:20128`) is also supported for multi-provider fallback.
2. **Telegram bot (optional):** Message `@BotFather` on Telegram, run `/newbot`, and save the token. When `TELEGRAM_BOT_TOKEN` is left empty, Telegram integration remains disabled cleanly.
3. **Host:** Linux with Docker Engine and Docker Compose v2.

## 2. Install and start

```bash
chmod +x install.sh scripts/*.sh
./install.sh
```

`./install.sh` performs the following actions:
1. Installs Docker Engine on Debian/Ubuntu hosts if missing.
2. Runs `./scripts/init-env.sh` to create `.env` (`chmod 600`) with generated internal secrets (`JWT_SECRET`, `API_KEY_SECRET`, `INITIAL_PASSWORD`, `OMNIROUTE_API_KEY`, `OPENCLAW_GATEWAY_TOKEN`, `VYRKYR_UI_TOKEN`).
3. Prompts interactively for optional `GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, and `CLOUDFLARE_TUNNEL_TOKEN`.
4. Starts `docker-compose.local.yml` if OmniRoute is already listening on `127.0.0.1:20128`, or `docker-compose.yml` otherwise (bootstrapping `OMNIROUTE_API_KEY` automatically on fresh OmniRoute startup).

## 3. Authenticate

- **Web:** Open `http://127.0.0.1:3000`. When prompted, enter the `VYRKYR_UI_TOKEN` value from `.env`. Authentication exchanges the token for a persistent `HttpOnly; SameSite=Strict` session cookie.
- **Screen takeover:** Open `Workspace -> Screen` inside the web UI to launch, monitor, click, scroll, and type directly into Chromium when logins, OTPs, or CAPTCHAs pause the agent.
- **Telegram (if enabled):** Send `/start` to your bot, then inspect logs to approve your pairing code:
  ```bash
  docker compose logs -f vyrkyr-gateway
  ```

## 4. Verify health

```bash
./scripts/verify.sh
```

Checks container status, `http://127.0.0.1:3000/api/health`, `http://127.0.0.1:20128/api/monitoring/health` (if running OmniRoute), and recent gateway logs.
