#!/usr/bin/env bash
# In ra URL public hiện tại của ngrok (đọc từ ngrok local API: localhost:4041).
# Yêu cầu: ngrok đã chạy — hoặc do COMPOSE_PROFILES=ngrok trong .env (tự chạy
# cùng `docker compose up`), hoặc chạy tay: docker compose --profile ngrok up -d ngrok
set -euo pipefail

URL=$(curl -s http://localhost:4041/api/tunnels | python3 -c "
import sys, json
data = json.load(sys.stdin)
tunnels = data.get('tunnels', [])
https = next((t['public_url'] for t in tunnels if t['public_url'].startswith('https')), None)
print(https or (tunnels[0]['public_url'] if tunnels else ''))
")

if [ -z "$URL" ]; then
  echo "Chưa thấy tunnel nào. Kiểm tra: docker compose logs ngrok" >&2
  exit 1
fi

echo "$URL"
