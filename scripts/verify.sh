#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== Vyrkyr AI Container Status ==="
if docker ps --format '{{.Names}}' | grep -qx 'vyrkyr-cockpit-local'; then
  docker compose -f docker-compose.local.yml ps
  GATEWAY_CMD="docker compose -f docker-compose.local.yml"
else
  docker compose ps
  GATEWAY_CMD="docker compose"
fi

echo ""
echo "=== Vyrkyr Engine Health ==="
if curl -fsS http://127.0.0.1:3000/api/health; then
  echo ""
else
  echo "Vyrkyr Cockpit Engine not ready yet."
fi

echo ""
echo "=== OmniRoute Health ==="
if curl -fsS http://127.0.0.1:20128/api/monitoring/health; then
  echo ""
else
  echo "OmniRoute not ready yet."
fi

echo ""
echo "=== Vyrkyr Gateway Logs (Last 20 lines) ==="
$GATEWAY_CMD logs --tail=20 vyrkyr-gateway || true

echo ""
echo "=== Endpoints ==="
echo "  Vyrkyr Cockpit : http://127.0.0.1:3000"
echo "  OpenClaw UI    : http://127.0.0.1:18789"
echo "  OmniRoute      : http://127.0.0.1:20128"
