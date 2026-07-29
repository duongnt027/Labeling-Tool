# Hướng dẫn chạy ứng dụng & khôi phục backup

Tài liệu này mô tả cách **chạy Image Captioning** (Docker và không Docker), **xuất backup** và **nhận lại dữ liệu** từ thư mục `backup_data/` (có thể copy/rename thành `backup/` khi chuyển máy — nội dung giống nhau).

---

## 1. Chạy bằng Docker (khuyến nghị)

### Yêu cầu

- Docker Engine + Docker Compose v2
- Port trống: **5432** (Postgres), **8000** (API), **5173** (UI)

### Khởi động

```bash
cd /path/to/image-caption
docker compose up -d --build
```

- Giao diện: http://localhost:5173  
- API health: http://localhost:8000/health  

### Biến môi trường (tuỳ chọn)

Tạo file `.env` cạnh `docker-compose.yml` nếu cần:

```env
MYDATASET_HOST_PATH=./mydataset
UVICORN_WORKERS=4
COMPOSE_PROFILES=tunnel
```

- **mydataset**: mount thư mục host để import task không upload ZIP (xem README.md).
- **tunnel**: bật Cloudflare Quick Tunnel (URL public).

### Dừng / reset DB

```bash
docker compose down          # giữ volume Postgres
docker compose down -v       # xóa luôn volume DB (mất user/task trong Postgres)
```

Dữ liệu ảnh & `annos.json` nằm trên host tại `./data/` (volume mount), không nằm trong volume Postgres.

---

## 2. Chạy không Docker (dev local)

Chạy từng service trên máy — phù hợp khi debug backend/frontend.

### 2.1 PostgreSQL

Cài Postgres 16 (hoặc tươ thích), tạo database:

```bash
createdb -U postgres image_caption
# hoặc psql: CREATE DATABASE image_caption;
```

Mặc định compose dùng user/pass `postgres` / `postgres` — nên dùng cùng credential khi dev local cho đơn giản.

### 2.2 Backend

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

export DATABASE_URL="postgresql+psycopg://postgres:postgres@127.0.0.1:5432/image_caption"
export DATA_ROOT="$(pwd)/../data"
export MYDATASET_ROOT="$(pwd)/../mydataset"
export SECRET_KEY="dev-secret"

mkdir -p "$DATA_ROOT" "$MYDATASET_ROOT"
./entrypoint.sh
# hoặc: uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

Backend phục vụ API tại http://127.0.0.1:8000 .

### 2.3 Frontend

```bash
cd frontend
npm install
npm run dev
```

Vite proxy `/api` và `/auth` tới `http://127.0.0.1:8000` (mặc định). Mở http://localhost:5173 .

> Trong Docker, frontend container set `VITE_DEV_PROXY_TARGET=http://backend:8000` — không cần đổi tay.

### 2.4 User mặc định

Lần đầu backend khởi động sẽ tạo schema và 3 user: `admin` / `reviewer1` / `annotator1` (password `1`). Chi tiết xem README.md.

---

## 3. Backup toàn bộ dữ liệu

Backup gồm:

| Thành phần | Nội dung |
|------------|----------|
| `backup_data/postgres.dump` | User, task, job, label, lock state, … (PostgreSQL) |
| `backup_data/data/` | Ảnh, `annos.json`, marker `.users_reset_v2`, cấu trúc `tasks/<id>/jobs/<id>/` |
| `backup_data/manifest.json` | Metadata lần backup |

### Tạo backup

```bash
chmod +x scripts/backup_data.sh scripts/restore_backup.sh
./scripts/backup_data.sh
```

Script tự dùng Postgres trong Docker nếu service `db` đang chạy; nếu không, thử `pg_dump` local (port 5432).

Tuỳ chọn:

```bash
BACKUP_DIR=/path/to/my_snapshot ./scripts/backup_data.sh
DATA_SRC=/custom/data ./scripts/backup_data.sh
```

Thư mục `backup_data/` đã được thêm vào `.gitignore` — **không commit** backup lên git.

### Lưu ý symlink ảnh

Import từ **mydataset** có thể tạo symlink trỏ ra ngoài `./data`. Backup vẫn copy symlink; khi restore sang máy khác, cần mount/copy lại **mydataset** đúng đường dẫn hoặc import lại task từ ZIP.

---

## 4. Khôi phục từ `backup_data/` (hoặc folder `backup/`)

Chuẩn bị: đặt bản backup vào `backup_data/` với cấu trúc:

```text
backup_data/
  manifest.json      # tuỳ chọn
  postgres.dump      # bắt buộc
  data/              # nên có (ảnh + annos)
    .users_reset_v2
    tasks/
      ...
```

Nếu bạn chỉ có folder tên `backup/`, trỏ biến môi trường:

```bash
BACKUP_DIR=./backup ./scripts/restore_backup.sh
```

### Các bước khôi phục

1. **Dừng backend** (tránh ghi `annos.json` trong lúc restore — service `db` vẫn cần chạy cho bước Postgres):

   ```bash
   docker compose stop backend
   ```

2. **Chạy restore** (sẽ hỏi xác nhận):

   ```bash
   ./scripts/restore_backup.sh
   ```

   Không tương tác:

   ```bash
   RESTORE_YES=1 ./scripts/restore_backup.sh
   ```

3. **Khởi động lại**:

   ```bash
   docker compose up -d
   # hoặc backend + frontend local như mục 2
   ```

Script sẽ:

- Drop & tạo lại database `image_caption`, import `postgres.dump`
- Ghi đè `./data/` bằng `backup_data/data/`

### File `.users_reset_v2`

Nếu sau restore **thiếu** `data/.users_reset_v2`, lần startup backend có thể **reset user về 3 tài khoản mặc định** (logic migrate cũ). Backup đầy đủ luôn kèm file này — đừng xóa khi copy `data/`.

### Khôi phục chỉ file ảnh/annotation (không đụng DB)

```bash
rsync -a backup_data/data/ ./data/
docker compose restart backend
```

Dùng khi DB vẫn đúng nhưng mất/thay thế thư mục `data/`.

### Khôi phục chỉ DB

```bash
docker compose exec -T db psql -U postgres -d postgres -c "DROP DATABASE IF EXISTS image_caption;"
docker compose exec -T db psql -U postgres -d postgres -c "CREATE DATABASE image_caption;"
docker compose exec -T db pg_restore -U postgres -d image_caption --no-owner --no-acl < backup_data/postgres.dump
docker compose restart backend
```

---

## 5. Kiểm tra sau restore

1. Đăng nhập bằng user đã có trong backup (không phải mặc định nếu bạn đã tạo thêm user trước đó).
2. Admin → mở task, job → mở vài ảnh, kiểm tra bbox/caption.
3. Nếu ảnh lỗi 404: kiểm tra symlink hoặc thiếu file trong `data/tasks/.../images/`.

---

## 6. Tóm tắt lệnh

| Mục đích | Lệnh |
|----------|------|
| Chạy Docker | `docker compose up -d --build` |
| Backup | `./scripts/backup_data.sh` |
| Restore | `./scripts/restore_backup.sh` |
| Restore từ folder khác | `BACKUP_DIR=./backup RESTORE_YES=1 ./scripts/restore_backup.sh` |

Chi tiết tunnel, export task, format `annos.json`: xem [README.md](README.md) và [ui_template.md](ui_template.md).
