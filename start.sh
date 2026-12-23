#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export PYTHONUTF8=1
export PYTHONIOENCODING=utf-8
if command -v python3 >/dev/null 2>&1; then
  exec python3 server.py "$@"
else
  exec python server.py "$@"
fi
