#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

export HOST="${HOST:-0.0.0.0}"
export PORT="${PORT:-3400}"

if command -v node >/dev/null 2>&1; then
  exec node src/server.ts
elif [ -x "/Applications/Antigravity.app/Contents/MacOS/Antigravity" ]; then
  exec env ELECTRON_RUN_AS_NODE=1 "/Applications/Antigravity.app/Contents/MacOS/Antigravity" src/server.ts
else
  echo "Error: Node.js (>=22.13) or Antigravity runtime not found." >&2
  exit 1
fi
