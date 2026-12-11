#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "Vyrkyr Local Launcher"

if ! curl -fsS http://127.0.0.1:20128/api/monitoring/health >/dev/null 2>&1; then
  echo "INFO: OmniRoute not detected on 127.0.0.1:20128; direct provider keys in .env remain active."
fi

if grep -qE '^TELEGRAM_BOT_TOKEN=$' .env; then
  echo "INFO: TELEGRAM_BOT_TOKEN is empty in .env; starting Web Cockpit without Telegram channel."
fi

docker compose -f docker-compose.local.yml up -d --build
echo ""
docker compose -f docker-compose.local.yml ps
echo ""
echo "Ready."
echo "  Cockpit UI : http://127.0.0.1:3000"
echo "  Gateway    : http://127.0.0.1:18789"
echo "  OmniRoute  : http://127.0.0.1:20128"
