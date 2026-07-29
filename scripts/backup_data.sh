#!/usr/bin/env bash
# Xuất toàn bộ dữ liệu app vào backup_data/ (PostgreSQL + thư mục data/).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BACKUP_DIR="${BACKUP_DIR:-$ROOT/backup_data}"
DATA_SRC="${DATA_SRC:-$ROOT/data}"
COMPOSE=(docker compose -f "$ROOT/docker-compose.yml")

DB_NAME="${POSTGRES_DB:-image_caption}"
DB_USER="${POSTGRES_USER:-postgres}"
DB_PASS="${POSTGRES_PASSWORD:-postgres}"

mkdir -p "$BACKUP_DIR"
DUMP_PATH="$BACKUP_DIR/postgres.dump"
MANIFEST="$BACKUP_DIR/manifest.json"
TS="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"

echo "[backup] Thư mục đích: $BACKUP_DIR"

dump_via_docker() {
  "${COMPOSE[@]}" exec -T db pg_dump -U "$DB_USER" -d "$DB_NAME" -Fc --no-owner --no-acl
}

dump_via_local() {
  PGPASSWORD="$DB_PASS" pg_dump -h "${PGHOST:-127.0.0.1}" -p "${PGPORT:-5432}" -U "$DB_USER" -d "$DB_NAME" -Fc --no-owner --no-acl
}

if "${COMPOSE[@]}" ps --status running db 2>/dev/null | grep -q db; then
  echo "[backup] PostgreSQL (Docker) -> postgres.dump"
  dump_via_docker > "$DUMP_PATH"
elif command -v pg_dump >/dev/null 2>&1 && PGPASSWORD="$DB_PASS" pg_isready -h "${PGHOST:-127.0.0.1}" -p "${PGPORT:-5432}" -U "$DB_USER" >/dev/null 2>&1; then
  echo "[backup] PostgreSQL (local) -> postgres.dump"
  dump_via_local > "$DUMP_PATH"
else
  echo "[backup] ERROR: Không kết nối được Postgres (chạy docker compose up -d db hoặc cài pg_dump local)." >&2
  exit 1
fi

if [[ -d "$DATA_SRC" ]]; then
  echo "[backup] Sao chép data -> backup_data/data/"
  rm -rf "$BACKUP_DIR/data"
  mkdir -p "$BACKUP_DIR/data"
  copied=0
  if "${COMPOSE[@]}" ps --status running backend 2>/dev/null | grep -q backend; then
    echo "[backup] Dùng container backend (tar /data) để đọc đủ quyền file"
    "${COMPOSE[@]}" exec -T backend tar -C /data -cf - . | tar -C "$BACKUP_DIR/data" -xf -
    copied=1
  fi
  if [[ "$copied" -eq 0 ]]; then
    if command -v rsync >/dev/null 2>&1; then
      rsync -a --delete "$DATA_SRC/" "$BACKUP_DIR/data/" || {
        echo "[backup] WARN: rsync thiếu quyền một số file — thử: docker compose up -d backend && chạy lại script." >&2
        exit 1
      }
    else
      cp -a "$DATA_SRC/." "$BACKUP_DIR/data/"
    fi
  fi
else
  echo "[backup] WARN: Không thấy $DATA_SRC — chỉ backup DB."
  mkdir -p "$BACKUP_DIR/data"
fi

TASK_COUNT=0
JOB_DIRS=0
if [[ -d "$BACKUP_DIR/data/tasks" ]]; then
  TASK_COUNT="$(find "$BACKUP_DIR/data/tasks" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l | tr -d ' ')"
  JOB_DIRS="$(find "$BACKUP_DIR/data/tasks" -path '*/jobs/*' -mindepth 4 -maxdepth 4 -type d 2>/dev/null | wc -l | tr -d ' ')"
fi

DUMP_BYTES="$(wc -c < "$DUMP_PATH" | tr -d ' ')"
DATA_BYTES="$(du -sb "$BACKUP_DIR/data" 2>/dev/null | cut -f1 || echo 0)"

cat > "$MANIFEST" <<EOF
{
  "created_at_utc": "$TS",
  "postgres_dump": "postgres.dump",
  "data_dir": "data",
  "database": "$DB_NAME",
  "stats": {
    "postgres_dump_bytes": $DUMP_BYTES,
    "data_dir_bytes": $DATA_BYTES,
    "task_folders": $TASK_COUNT,
    "job_folders": $JOB_DIRS
  },
  "restore_hint": "./scripts/restore_backup.sh"
}
EOF

echo "[backup] Xong. manifest: $MANIFEST"
echo "[backup] Postgres: $(numfmt --to=iec-i --suffix=B "$DUMP_BYTES" 2>/dev/null || echo "${DUMP_BYTES} bytes")"
echo "[backup] Data: $(du -sh "$BACKUP_DIR/data" 2>/dev/null | cut -f1)"
