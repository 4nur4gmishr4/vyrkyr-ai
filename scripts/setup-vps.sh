#!/usr/bin/env bash
set -euo pipefail

# Bootstrap script for Ubuntu 24.04 ARM64 / AMD64 VPS hosts.
# Run as a sudo-capable user inside the repository root.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "Vyrkyr VPS Bootstrap"

echo "[1/6] Installing system prerequisites..."
sudo apt-get update -y
sudo apt-get install -y ca-certificates curl gnupg ufw jq openssl python3

if ! command -v docker >/dev/null 2>&1; then
  echo "[2/6] Installing Docker Engine & Compose plugin..."
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER" || true
else
  echo "[2/6] Docker already installed."
fi

if ! swapon --show | grep -q '/swapfile'; then
  echo "[3/6] Creating 4G swapfile for Chromium stability..."
  sudo fallocate -l 4G /swapfile || sudo dd if=/dev/zero of=/swapfile bs=1M count=4096 status=none
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile >/dev/null
  sudo swapon /swapfile
  if ! grep -q '/swapfile' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  fi
else
  echo "[3/6] Swap already configured."
fi

if ! command -v tailscale >/dev/null 2>&1; then
  echo "[4/6] Installing Tailscale..."
  curl -fsSL https://tailscale.com/install.sh | sh
else
  echo "[4/6] Tailscale already installed."
fi

echo "[5/6] Configuring UFW firewall (SSH + Tailscale only)..."
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp comment 'SSH'
sudo ufw allow in on tailscale0 comment 'Tailscale private mesh'
sudo ufw --force enable

echo "[6/6] Initializing .env and starting stack..."
./scripts/init-env.sh

has_provider="$(grep -E '^(GEMINI_API_KEY|GROQ_API_KEY|CEREBRAS_API_KEY|NVIDIA_API_KEY|CF_API_TOKEN|OLLAMA_BASE_URL|OPENROUTER_API_KEY)=.+' .env || true)"
if [[ -z "$has_provider" ]]; then
  echo "INFO: No external provider keys set yet in .env; configure one in .env or OmniRoute UI (http://127.0.0.1:20128)."
fi

sudo docker compose pull
sudo docker compose up -d --build
echo "Ready. Run ./scripts/verify.sh to inspect container health."
