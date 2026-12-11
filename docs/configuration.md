# Configuration

## Environment variables (`.env`)

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `VYRKYR_UI_PORT` | `3000` | Localhost port for web server and API |
| `VYRKYR_UI_TOKEN` | Generated | Operator bearer token required when Cloudflare Access is absent |
| `OMNIROUTE_API_KEY` | Generated | Client key used by OpenClaw and `apps/server` against OmniRoute |
| `OPENCLAW_GATEWAY_TOKEN` | Generated | Shared token protecting OpenClaw Gateway HTTP/WS endpoints |
| `GEMINI_API_KEY` | Empty | Google AI Studio key used directly and as OpenClaw fallback |
| `GROQ_API_KEY` | Empty | Groq Cloud API key used directly and as OpenClaw fallback |
| `CEREBRAS_API_KEY` | Empty | Cerebras Inference API key used directly and as OpenClaw fallback |
| `NVIDIA_API_KEY` | Empty | NVIDIA NIM API key used directly and as OpenClaw fallback |
| `CF_ACCOUNT_ID` | Empty | Cloudflare account ID for Workers AI (`CF_API_TOKEN`) |
| `CF_API_TOKEN` | Empty | Cloudflare API token for Workers AI |
| `OLLAMA_BASE_URL` | Empty | Local or LAN Ollama endpoint (e.g. `http://127.0.0.1:11434`) |
| `TELEGRAM_BOT_TOKEN` | Empty | Telegram bot token from `@BotFather` (enables Telegram channel when set) |
| `CLOUDFLARE_TUNNEL_TOKEN` | Empty | Token for optional `cloudflared` container profile |
| `CF_ACCESS_TEAM_DOMAIN` | Empty | Cloudflare Access team domain for `Cf-Access-Jwt-Assertion` validation |
| `CF_ACCESS_AUD` | Empty | Cloudflare Access application AUD claim |
| `TRUST_CLOUDFLARE_HEADERS` | `false` | Trust `CF-Connecting-IP` for per-IP rate limiting when behind Cloudflare Tunnel |
| `BROWSER_CDP_URL` | `http://127.0.0.1:18800` | Chromium DevTools endpoint powering the interactive `Screen` tab |
| `RATE_LIMIT_MAX` | `120` | Maximum `/api/*` requests per window per client IP |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate limit sliding window in milliseconds |
| `VYRKYR_DEFAULT_MODEL` | `tokenrouter/deepseek/deepseek-v4.1-flash-1017-free` | Default model ID for Fast Chat mode |

## OpenClaw config (`config/openclaw.json`)

- `gateway`: Enables token authentication (`${OPENCLAW_GATEWAY_TOKEN}`) and `POST /v1/chat/completions`.
- `tools.allow`: Restricts active agent tools to 10 core actions (`exec`, `process`, `read`, `write`, `edit`, `browser`, `web_search`, `web_fetch`, `memory_search`, `memory_get`) to keep prompt token usage low.
- `plugins.allow`: Restricts startup plugins to `browser` and `memory-core` (adding `telegram` dynamically when `TELEGRAM_BOT_TOKEN` is set).
- `browser`: Headful Chromium (`headless: false`, `noSandbox: true`) running inside `Xvfb :99`, bridged interactively to the web UI `Screen` tab via CDP.
- `channels.telegram`: Enabled automatically when `TELEGRAM_BOT_TOKEN` is configured, enforcing `dmPolicy: "pairing"`.

## Agent instructions (`workspace/`)

- `workspace/SOUL.md`: Enforces direct output, assumption pushback, lowest-token tool selection (`CLI -> Browser DOM -> Desktop screenshot`), and mandatory pauses on logins/payments.
- `workspace/AGENTS.md`: Stepwise execution and output reporting protocol.
- `workspace/TOOLS.md`: File and browser safety constraints.
