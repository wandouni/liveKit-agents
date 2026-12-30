#!/usr/bin/env bash
# 本地一键启动：LiveKit Server（Docker）+ Token 服务 + 星辰 TokenHub 语音 Agent
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PY="$ROOT/.venv/bin/python"

TOKEN_PID=""
cleanup() {
  [ -n "$TOKEN_PID" ] && kill "$TOKEN_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# 1. LiveKit Server（--dev 模式，固定 devkey/secret）
if docker ps --format '{{.Names}}' | grep -qx 'livekit-server'; then
  echo "LiveKit Server 已在运行"
else
  echo "启动 LiveKit Server ..."
  docker rm -f livekit-server >/dev/null 2>&1 || true
  docker run -d --name livekit-server \
    -p 7880:7880 -p 7881:7881 -p 7882:7882/udp \
    livekit/livekit-server --dev --bind 0.0.0.0 >/dev/null
  for _ in $(seq 1 30); do
    nc -z 127.0.0.1 7880 2>/dev/null && break
    sleep 0.5
  done
  echo "LiveKit Server 已启动: ws://localhost:7880"
fi

# 2. Token 签发服务（前端不再持有 API Secret）
if curl -sf http://127.0.0.1:8090/healthz >/dev/null 2>&1; then
  echo "Token 服务已在运行"
else
  echo "启动 Token 服务 ..."
  "$PY" "$ROOT/examples/ctyun/token_server.py" >/tmp/ctyun-token.log 2>&1 &
  TOKEN_PID=$!
  for _ in $(seq 1 30); do
    curl -sf http://127.0.0.1:8090/healthz >/dev/null 2>&1 && break
    sleep 0.5
  done
  echo "Token 服务已启动: http://localhost:8090/token"
fi

# 3. Agent
export LIVEKIT_URL="${LIVEKIT_URL:-ws://localhost:7880}"
export LIVEKIT_API_KEY="${LIVEKIT_API_KEY:-devkey}"
export LIVEKIT_API_SECRET="${LIVEKIT_API_SECRET:-secret}"

echo "Agent 启动中 ...（Ctrl+C 停止 agent 和 Token 服务）"
"$PY" "$ROOT/examples/ctyun/agent.py" dev
