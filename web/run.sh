#!/usr/bin/env bash
# Build the frontend and serve the whole app (API + SPA) from one FastAPI server.
#
# Usage: web/run.sh [host] [port]
#   Requires: the rdsa-web venv at web/backend/.venv, npm, and a sourced ROS env
#   (or RDSA_ROBOTS_YAML pointing at config/robots.yaml).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST="${1:-127.0.0.1}"
PORT="${2:-8000}"

echo "[run] building frontend..."
( cd "$HERE/frontend" && npm install && npm run build )

echo "[run] starting backend on http://$HOST:$PORT ..."
cd "$HERE/backend"
# shellcheck disable=SC1091
. .venv/bin/activate
export RDSA_FRONTEND_DIST="$HERE/frontend/dist"
exec uvicorn rdsa_web.app:app --host "$HOST" --port "$PORT"
