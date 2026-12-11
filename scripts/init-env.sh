#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

mkdir -p config workspace data logs/omniroute

if [[ -f ".env" ]]; then
  echo "[init-env] .env already exists; leaving it untouched."
  exit 0
fi

gen_hex() {
  local bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  else
    python3 -c "import secrets; print(secrets.token_hex($bytes))"
  fi
}

gen_b64() {
  local bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 "$bytes" | tr -d '\n'
  else
    python3 -c "import secrets, base64; print(base64.b64encode(secrets.token_bytes($bytes)).decode())"
  fi
}

JWT_VAL="$(gen_b64 48)"
API_KEY_VAL="$(gen_hex 32)"
INIT_PASS_VAL="$(gen_hex 16)"
OMNI_KEY_VAL="sk-vyr$(gen_hex 20)"
GW_TOKEN_VAL="$(gen_hex 24)"
UI_TOKEN_VAL="vyr-$(gen_hex 24)"

cp .env.example .env
python3 - <<PY
from pathlib import Path

env_path = Path(".env")
text = env_path.read_text()
replacements = {
    "CHANGE_ME_OPENSSL_RAND_BASE64_48": """$JWT_VAL""",
    "CHANGE_ME_OPENSSL_RAND_HEX_32": """$API_KEY_VAL""",
    "CHANGE_ME_ADMIN_PASSWORD": """$INIT_PASS_VAL""",
    "CHANGE_ME_OMNIROUTE_INTERNAL_KEY": """$OMNI_KEY_VAL""",
    "CHANGE_ME_GATEWAY_TOKEN": """$GW_TOKEN_VAL""",
    "CHANGE_ME_VYRKYR_UI_TOKEN": """$UI_TOKEN_VAL""",
}
for old, new in replacements.items():
    text = text.replace(old, new, 1)
env_path.write_text(text)
PY

chmod 600 .env
echo "[init-env] Created .env with fresh random internal secrets (permissions 600)."
echo "[init-env] Next: edit .env and fill GEMINI_API_KEY and TELEGRAM_BOT_TOKEN."
