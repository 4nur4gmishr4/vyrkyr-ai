# Security

## Network isolation

- `docker-compose.yml` binds ports `3000`, `18789`, and `20128` strictly to `127.0.0.1` so Docker never exposes internal listeners on public interfaces. Chromium DevTools (`18800`/`18801`) stays isolated on loopback/internal container bridge only.
- `scripts/setup-vps.sh` configures UFW to drop all inbound traffic except `22/tcp` (SSH) and `tailscale0`.
- Remote access is intended strictly through Cloudflare Tunnel with Zero Trust Access or Tailscale Serve.

## Authentication and headers

- **Cloudflare Access:** When `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` are set, `apps/server` verifies the `Cf-Access-Jwt-Assertion` RS256 signature against Cloudflare's JWKS (`https://<team>/cdn-cgi/access/certs`), issuer, audience, and expiry.
- **User accounts and sessions:** `POST /api/auth/register` hashes passwords with salted PBKDF2-SHA256 (`100,000` iterations) verified via constant-time `timingSafeEqual`. Sign-in issues a per-user HMAC-SHA256 signed `HttpOnly; SameSite=Strict` cookie (`vyrkyr_session`) alongside optional Google OAuth (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` with signed CSRF state cookie) and `Authorization: Bearer` operator access.
- **Data isolation and quotas:** Conversation queries (`sessions`, `messages`) enforce strict `user_id` ownership checks; cross-account access attempts return `403`/`404`. Personal BYOK provider keys stored in D1 (`api_keys_enc`) are encrypted with AES-256-GCM (`enc:v1:<iv>:<ciphertext>`) and are never returned to clients. Free-tier Edge usage enforces `EDGE_DAILY_LIMIT` runs/day per user unless superseded by personal BYOK keys.
- **HTTP headers:** Enforces strict CSP (`default-src 'self'`, `script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`.

## Workspace, screen bridge, and secret handling

- `/api/workspace` and `/api/workspace/file` resolve `fs.realpathSync` strictly inside `workspace/` and reject path traversal (`..`), escaping symlinks, hidden files, `.env`, `.key`, `.pem`, `.sqlite`, and files over 256 KB.
- Interactive browser navigation via `/api/screen/input` and `/ws/screen` permits `http:` and `https:` URLs only and blocks cloud metadata endpoints (`169.254.169.254`, `metadata.google.internal`).
- Error outputs and telemetry strings pass through `redactSecrets()` to scrub API keys (`sk-`, `omni-`, `AIza`, `Bearer`, `enc:v1:`).

## Provider Terms of Service

Use official developer API keys or self-hosted models (Google AI Studio, Groq, Cerebras, Cloudflare Workers AI, NVIDIA NIM, Ollama). Do not proxy consumer OAuth tokens through third-party gateways, as providers suspend accounts for OAuth token harvesting.

## Human-in-the-loop boundaries

Vyrkyr is configured via `workspace/SOUL.md` to emit `[TAKEOVER REQUIRED]` and pause when encountering OTPs, 2FA, CAPTCHAs, password prompts, or irreversible actions. Do not store primary banking or primary personal email credentials in unattended browser profiles.
