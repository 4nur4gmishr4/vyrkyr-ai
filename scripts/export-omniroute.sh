#!/usr/bin/env bash
set -euo pipefail

# Packages your existing ~/.omniroute database + STORAGE_ENCRYPTION_KEY for safe VPS migration
# without printing secrets to terminal.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="$ROOT_DIR/migration"
OMNI_DIR="$HOME/.omniroute"

if [[ ! -f "$OMNI_DIR/storage.sqlite" || ! -f "$OMNI_DIR/.env" ]]; then
  echo "ERROR: $OMNI_DIR/storage.sqlite or .env not found."
  exit 1
fi

mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"

python3 - <<PY
import sqlite3
from pathlib import Path

src = Path("$OMNI_DIR/storage.sqlite")
dst = Path("$OUT_DIR/storage.sqlite")
# Safe online SQLite backup so WAL state is cleanly checkpointed
s_conn = sqlite3.connect(str(src))
d_conn = sqlite3.connect(str(dst))
s_conn.backup(d_conn)
d_conn.close()
s_conn.close()
dst.chmod(0o600)

enc_line = ""
for line in Path("$OMNI_DIR/.env").read_text().splitlines():
    if line.startswith("STORAGE_ENCRYPTION_KEY="):
        enc_line = line
        break
Path("$OUT_DIR/omniroute.env.part").write_text(enc_line + "\n")
Path("$OUT_DIR/omniroute.env.part").chmod(0o600)
print("Exported SQLite backup and STORAGE_ENCRYPTION_KEY safely into migration/ (chmod 600).")
PY
