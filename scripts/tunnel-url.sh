#!/usr/bin/env bash
# In ra URL public hiện tại của Cloudflare Quick Tunnel (đọc từ log cloudflared).
# Yêu cầu: cloudflared đã chạy — hoặc do COMPOSE_PROFILES=tunnel trong .env (tự chạy
# cùng `docker compose up`), hoặc chạy tay: docker compose --profile tunnel up -d cloudflared
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

URL=$(
  docker compose logs cloudflared 2>&1 \
    | grep -oE 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' \
    | tail -1
)

if [ -z "$URL" ]; then
  echo "Chưa thấy tunnel URL. Thử:" >&2
  echo "  docker compose --profile tunnel up -d cloudflared" >&2
  echo "  docker compose logs -f cloudflared" >&2
  exit 1
fi

echo "$URL"
