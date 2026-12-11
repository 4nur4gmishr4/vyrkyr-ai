#!/usr/bin/env bash
set -euo pipefail

# Vyrkyr AI Zero-Friction Installer
# Works on Ubuntu/Debian (including Oracle Cloud ARM64) and Arch Linux.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

echo "Vyrkyr Installer"
echo "----------------"

if ! command -v docker >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then
    echo "Installing Docker Engine..."
    sudo apt-get update -y
    sudo apt-get install -y ca-certificates curl openssl python3
    curl -fsSL https://get.docker.com | sudo sh
    sudo usermod -aG docker "$USER" || true
  else
    echo "Docker is required. Install Docker and Docker Compose, then re-run ./install.sh."
    exit 1
  fi
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose v2 plugin is required."
  exit 1
fi

./scripts/init-env.sh

set_env_if_empty() {
  local key="$1"
  local prompt="$2"
  local current
  current="$(grep -E "^${key}=" .env | head -n1 | cut -d'=' -f2- || true)"
  if [[ -n "$current" ]]; then
    return 0
  fi
  if [[ ! -t 0 ]]; then
    return 0
  fi
  printf "%s (press Enter to skip): " "$prompt"
  read -r -s val
  echo ""
  if [[ -n "$val" ]]; then
    python3 - "$key" "$val" <<'PY'
import sys
from pathlib import Path
k, v = sys.argv[1], sys.argv[2]
p = Path(".env")
lines = [f"{k}={v}" if line.startswith(f"{k}=") else line for line in p.read_text().splitlines()]
p.write_text("\n".join(lines) + "\n")
PY
  fi
}

set_env_if_empty "GEMINI_API_KEY" "Google AI Studio API Key"
set_env_if_empty "TELEGRAM_BOT_TOKEN" "Telegram Bot Token (@BotFather)"
set_env_if_empty "CLOUDFLARE_TUNNEL_TOKEN" "Cloudflare Tunnel Token"

if command -v apt-get >/dev/null 2>&1 && ! swapon --show | grep -q '/swapfile'; then
  mem_kb="$(awk '/MemTotal/ {print $2}' /proc/meminfo)"
  if [[ "$mem_kb" -lt 14000000 ]]; then
    echo "Configuring 4G swapfile for browser stability..."
    sudo fallocate -l 4G /swapfile || sudo dd if=/dev/zero of=/swapfile bs=1M count=4096 status=none
    sudo chmod 600 /swapfile
    sudo mkswap /swapfile >/dev/null
    sudo swapon /swapfile
    grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  fi
fi

if curl -fsS http://127.0.0.1:20128/api/monitoring/health >/dev/null 2>&1; then
  echo "Detected local OmniRoute on 127.0.0.1:20128. Starting local stack..."
  docker compose -f docker-compose.local.yml up -d --build
else
  CF_TOK="$(grep -E '^CLOUDFLARE_TUNNEL_TOKEN=' .env | head -n1 | cut -d'=' -f2- || true)"
  if [[ -n "$CF_TOK" ]]; then
    echo "Starting full stack with Cloudflare Tunnel..."
    docker compose --profile cloudflare up -d --build
  else
    echo "Starting full stack (localhost-bound)..."
    docker compose up -d --build
  fi
fi

echo ""
echo "Ready."
echo "  Web UI : http://127.0.0.1:3000"
echo "  Token  : read VYRKYR_UI_TOKEN from $ROOT_DIR/.env"
