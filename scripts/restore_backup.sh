#!/usr/bin/env bash
# Khôi phục từ backup_data/ (hoặc BACKUP_DIR) vào Postgres + ./data
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BACKUP_DIR="${BACKUP_DIR:-$ROOT/backup_data}"
DATA_DST="${DATA_DST:-$ROOT/data}"
COMPOSE=(docker compose -f "$ROOT/docker-compose.yml")

DB_NAME="${POSTGRES_DB:-image_caption}"
DB_USER="${POSTGRES_USER:-postgres}"
DB_PASS="${POSTGRES_PASSWORD:-postgres}"

DUMP_PATH="$BACKUP_DIR/postgres.dump"
DATA_SRC="$BACKUP_DIR/data"

if [[ ! -f "$DUMP_PATH" ]]; then
  echo "[restore] ERROR: Không thấy $DUMP_PATH" >&2
  exit 1
fi

echo "[restore] Nguồn: $BACKUP_DIR"
if [[ -f "$BACKUP_DIR/manifest.json" ]]; then
  echo "[restore] manifest:"
  cat "$BACKUP_DIR/manifest.json"
  echo
fi

read -r -p "Khôi phục sẽ GHI ĐÈ DB '$DB_NAME' và thư mục $DATA_DST. Tiếp tục? [y/N] " ans
if [[ "${RESTORE_YES:-}" != "1" && "${ans,,}" != "y" && "${ans,,}" != "yes" ]]; then
  echo "[restore] Đã hủy."
  exit 0
fi

restore_db_docker() {
  "${COMPOSE[@]}" exec -T db psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 \
    -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$DB_NAME' AND pid <> pg_backend_pid();" \
    || true
  "${COMPOSE[@]}" exec -T db psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 \
    -c "DROP DATABASE IF EXISTS \"$DB_NAME\";"
  "${COMPOSE[@]}" exec -T db psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 \
    -c "CREATE DATABASE \"$DB_NAME\";"
  cat "$DUMP_PATH" | "${COMPOSE[@]}" exec -T db pg_restore -U "$DB_USER" -d "$DB_NAME" --no-owner --no-acl
}

restore_db_local() {
  PGPASSWORD="$DB_PASS" psql -h "${PGHOST:-127.0.0.1}" -p "${PGPORT:-5432}" -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 \
    -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$DB_NAME' AND pid <> pg_backend_pid();" \
    || true
  PGPASSWORD="$DB_PASS" psql -h "${PGHOST:-127.0.0.1}" -p "${PGPORT:-5432}" -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 \
    -c "DROP DATABASE IF EXISTS \"$DB_NAME\";"
  PGPASSWORD="$DB_PASS" psql -h "${PGHOST:-127.0.0.1}" -p "${PGPORT:-5432}" -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 \
    -c "CREATE DATABASE \"$DB_NAME\";"
  PGPASSWORD="$DB_PASS" pg_restore -h "${PGHOST:-127.0.0.1}" -p "${PGPORT:-5432}" -U "$DB_USER" -d "$DB_NAME" --no-owner --no-acl "$DUMP_PATH"
}

if "${COMPOSE[@]}" ps --status running db 2>/dev/null | grep -q db; then
  echo "[restore] Postgres (Docker)..."
  restore_db_docker
elif command -v pg_restore >/dev/null 2>&1; then
  echo "[restore] Postgres (local)..."
  restore_db_local
else
  echo "[restore] ERROR: Cần Docker service db hoặc pg_restore local." >&2
  exit 1
fi

if [[ -d "$DATA_SRC" ]]; then
  echo "[restore] Sao chép data/ -> $DATA_DST"
  mkdir -p "$DATA_DST"
  if docker info >/dev/null 2>&1 && [[ -f "$ROOT/docker-compose.yml" ]]; then
    echo "[restore] Ghi /data qua container backend (one-off, backend có thể đang dừng)"
    tar -C "$DATA_SRC" -cf - . | "${COMPOSE[@]}" run --rm --no-deps --entrypoint sh backend -c '
      set -e
      cd /data
      find . -mindepth 1 -maxdepth 1 -exec rm -rf {} +
      tar -xf -
    '
  elif command -v rsync >/dev/null 2>&1; then
    rsync -a --delete "$DATA_SRC/" "$DATA_DST/"
  else
    rm -rf "$DATA_DST"
    mkdir -p "$DATA_DST"
    cp -a "$DATA_SRC/." "$DATA_DST/"
  fi
else
  echo "[restore] WARN: Không có $DATA_SRC — chỉ restore DB."
fi

if [[ ! -f "$DATA_DST/.users_reset_v2" ]]; then
  echo "[restore] WARN: Thiếu data/.users_reset_v2 — lần khởi động backend tiếp theo có thể reset user về 3 mặc định."
  echo "[restore]        Nếu backup có file này, hãy copy lại từ backup_data/data/.users_reset_v2"
fi

echo "[restore] Xong. Khởi động lại backend: docker compose restart backend"
echo "[restore] (hoặc chạy lại uvicorn nếu không dùng Docker)"
