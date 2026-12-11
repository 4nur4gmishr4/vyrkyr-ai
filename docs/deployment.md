# Deployment

Running Vyrkyr 24x7 requires an always-on host (cloud VPS or home server) and your own AI provider keys.

## Hosting options

| Option | Resources | Cost | Trade-offs |
| :--- | :--- | :--- | :--- |
| Cloudflare Workers + D1 + Workers AI (`apps/edge`) | Global Workers edge, D1 SQLite, free-tier Workers AI models (`*.workers.dev`) | Free tier | Always-on 24x7 chat & history without a custom domain; live Chromium/shell execution requires attaching an `ORIGIN_URL` tunnel |
| Oracle Cloud Always Free (`VM.Standard.A1.Flex`) | 2 OCPUs (ARM64), 12 GB RAM, up to 200 GB storage | Free tier | Card verification required; datacenter IPs trigger more CAPTCHAs; instances under 20% CPU over 7 days may be reclaimed |
| Dedicated Home Mini PC / Old Laptop + Tailscale | Local hardware | Hardware + power | Residential IP avoids most bot blocks; requires local power/network uptime |

## Cloudflare Workers Edge (no custom domain required)

`apps/edge` hosts the Vyrkyr cockpit globally on a free `*.workers.dev` subdomain backed by Cloudflare D1 and the native Workers AI binding (`env.AI`).

```bash
npm --prefix apps/web ci && npm --prefix apps/web run build
cd apps/edge && npm ci

# Create a D1 database, place its database_id in apps/edge/wrangler.jsonc, then migrate:
npx wrangler d1 execute vyrkyr-db --remote --file=schema.sql

# Set the signing/operator secret and deploy:
npx wrangler secret put VYRKYR_UI_TOKEN
npx wrangler deploy
```

Optional Edge Worker secrets for multi-user rollouts:
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (callback URI: `https://<worker>.workers.dev/api/auth/google/callback`) to enable one-click Google sign-in.
- `INVITE_CODE` to require an invite code during account signup.
- `EDGE_DAILY_LIMIT` (default `40`) to cap daily free-tier Workers AI requests per account.

To attach a local or VPS OpenClaw + Chromium backend to your deployed Worker, expose the cockpit privately through a Cloudflare Tunnel and set the Worker's origin bridge secrets (`ORIGIN_URL` and `ORIGIN_TOKEN`).

## Provisioning a VPS

### Option A: Cloud-Init (automatic first boot)

When creating an Ubuntu 24.04 (`arm64` or `amd64`) VM, paste [cloud-init.yaml](../infra/cloud-init.yaml) into User Data (override `VYRKYR_REPO_URL` only if using a fork). It installs Docker and Tailscale, creates a 4 GB swapfile, enables UFW (`22/tcp` and `tailscale0` only), initializes `.env`, and starts the stack in `/opt/vyrkyr-ai`.

### Option B: Manual setup

Copy the project directory to the VPS and run:

```bash
./scripts/setup-vps.sh
```

To migrate an existing local OmniRoute database (providers and combos encrypted with `STORAGE_ENCRYPTION_KEY`), run `./scripts/export-omniroute.sh` locally first and restore `migration/storage.sqlite` plus `STORAGE_ENCRYPTION_KEY` onto the VPS before booting.

## Remote exposure via Cloudflare Tunnel

All containers bind strictly to `127.0.0.1`. Do not open ports `3000`, `18789`, or `20128` in your cloud firewall.

1. In **Cloudflare Zero Trust -> Networks -> Tunnels**, create a tunnel and copy the token.
2. Add a Public Hostname routing HTTPS traffic to `http://vyrkyr-cockpit:3000` (matching [infra/cloudflare/config.yml](../infra/cloudflare/config.yml)).
3. Under **Zero Trust -> Access -> Applications**, create a Self-hosted policy restricting that hostname to your verified email/SSO identity.
4. Set these variables in `.env`:
   ```env
   CLOUDFLARE_TUNNEL_TOKEN=<tunnel-token>
   CF_ACCESS_TEAM_DOMAIN=<team>.cloudflareaccess.com
   CF_ACCESS_AUD=<application-audience-tag>
   TRUST_CLOUDFLARE_HEADERS=true
   ```
5. Start the tunnel profile:
   ```bash
   docker compose --profile cloudflare up -d --build
   ```

## Private access via Tailscale

As an alternative to public domains, authenticate Tailscale on the VPS (`sudo tailscale up`) and expose port `3000` over your private tailnet only:

```bash
sudo tailscale serve --bg 3000
```
