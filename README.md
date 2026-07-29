# Image Captioning Web Application

Self-hosted image captioning workflow with FastAPI, React/Vite, and PostgreSQL.

## Run with Docker Compose

```bash
docker compose up -d
```

- Frontend: http://localhost:5173
- Backend: http://localhost:8000/health

**Backup & khôi phục dữ liệu, chạy không Docker:** xem [HUONG_DAN_CHAY_VA_BACKUP.md](HUONG_DAN_CHAY_VA_BACKUP.md).

## Public URL qua Cloudflare Tunnel (miễn phí)

Muốn cho người khác truy cập app từ internet (không chỉ localhost), dùng
[Cloudflare Quick Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/)
để tạo 1 URL công khai trỏ vào frontend. Vite đã proxy sẵn `/api`, `/auth` sang
backend nên chỉ cần public đúng 1 cổng 5173 là đủ toàn bộ app hoạt động.

**Không cần tài khoản Cloudflare** — Quick Tunnel hoàn toàn miễn phí.

1. (Tuỳ chọn) Thêm vào file `.env` để tunnel tự chạy cùng app:

   ```env
   # Có dòng này thì `docker compose up` sẽ TỰ chạy luôn cloudflared, không cần thêm
   # cờ --profile mỗi lần. Không muốn tự chạy thì comment/xóa dòng này đi.
   COMPOSE_PROFILES=tunnel
   ```

2. Chạy app như bình thường — cloudflared sẽ tự khởi động cùng (nếu đã set bước 1):

   ```bash
   docker compose up -d
   ```

   Không muốn set `COMPOSE_PROFILES` (tức chỉ muốn bật tunnel khi cần) thì bỏ
   qua bước 1, và mỗi lần cần public thì chạy tay:

   ```bash
   docker compose --profile tunnel up -d cloudflared
   ```

3. Lấy URL public vừa được cấp (đợi vài giây sau khi container khởi động):

   ```bash
   ./scripts/tunnel-url.sh
   # hoặc: docker compose logs cloudflared | grep trycloudflare
   ```

4. Gửi URL đó (dạng `https://xxxx.trycloudflare.com`) cho người cần truy cập. Mọi
   request `/api`, `/auth` từ URL này đều được Vite proxy vào backend nội bộ
   như bình thường, không cần public thêm cổng 8000.

Tắt tunnel khi không cần nữa:

```bash
docker compose stop cloudflared
# nếu đang set COMPOSE_PROFILES=tunnel và muốn nó không tự chạy lại lần sau,
# xóa/comment dòng COMPOSE_PROFILES trong .env luôn.
```

> Lưu ý: URL Quick Tunnel **đổi mỗi lần khởi động lại** container cloudflared.
> Cần URL cố định thì tạo Named Tunnel trên Cloudflare Zero Trust (miễn phí có
> giới hạn) và chạy cloudflared với token riêng — xem tài liệu Cloudflare.

⚠️ Lưu ý bảo mật: URL tunnel là public, ai có link đều truy cập được app (kể cả
đăng nhập bằng user mặc định `admin/1`). Nên đổi mật khẩu các user mặc định
trước khi public, hoặc chỉ bật tunnel trong thời gian cần dùng rồi tắt ngay.

## Reset database (fresh start)

To wipe PostgreSQL and remove old sample tasks:

```bash
docker compose down -v
sudo rm -rf data/tasks   # sample data may be owned by docker
docker compose up -d --build
```

## Default users

Chỉ có 3 role: **Admin**, **Reviewer**, **Annotator** (gọi chung là "User"). Lần khởi
động đầu tiên (hoặc khi nâng cấp từ schema cũ), backend tự xóa toàn bộ user cũ và
chỉ tạo đúng 3 user mặc định dưới đây; các lần khởi động sau sẽ không xóa thêm user
nào khác mà Admin đã tạo.

| Username    | Password | Role      | Supervisor |
|-------------|----------|-----------|------------|
| admin       | 1        | admin     | —          |
| reviewer1   | 1        | reviewer  | admin      |
| annotator1  | 1        | annotator | reviewer1  |

## Scale cho nhiều người dùng cùng lúc (multi-worker)

Backend chạy bằng Uvicorn, có thể scale nhiều worker process để phục vụ nhiều
người dùng đồng thời hơn.

- **Tự động**: `backend/entrypoint.sh` tự tính số worker theo số CPU của máy
  chạy Docker, mặc định tối thiểu 1, **tối đa 4** (để không chiếm hết tài
  nguyên máy nếu máy đang chạy chung nhiều app/dịch vụ khác). Công thức:
  `worker = max(1, min(4, số_CPU // 2))`.
- **Ép cứng số worker**: set biến `UVICORN_WORKERS` trong `.env` (ví dụ
  `UVICORN_WORKERS=8`) rồi `docker compose up -d --build backend` lại. Bỏ
  trống thì quay lại tự tính theo CPU.
- Mỗi worker là 1 process riêng, có pool kết nối DB riêng
  (`pool_size=10, max_overflow=10`). Tổng kết nối tới Postgres ≈ số worker ×
  20 — với 4 worker là 80, vẫn dưới `max_connections=100` mặc định của
  Postgres. Nếu tăng `UVICORN_WORKERS` lên nhiều (vd 8-10+), nên tăng thêm
  `max_connections` của Postgres (thêm `command: postgres -c max_connections=200`
  vào service `db` trong `docker-compose.yml`) để tránh lỗi "too many clients".
- Đã xử lý race-condition khi nhiều worker cùng khởi động: dùng
  `pg_advisory_lock` để đảm bảo chỉ 1 worker chạy migration/tạo user mặc định
  lúc khởi động, và ghi file `annos.json` bằng tên file tạm duy nhất
  (`tempfile.mkstemp`) để 2 request lưu cùng lúc không đè hỏng file của nhau.

**1 worker xử lý được bao nhiêu người?** Không có số chính xác vì phụ thuộc
cấu hình máy, tốc độ đĩa, và độ trễ mạng/tunnel, nhưng vì đây là app tương tác thủ
công (người dùng vẽ box/segment, gõ caption — phần lớn thời gian không gửi
request nào, chỉ thỉnh thoảng gọi API lưu/tải ảnh) chứ không phải API chịu tải
liên tục, nên 1 worker thường phục vụ ổn khoảng **10–20 người dùng đang hoạt
động cùng lúc** (tức đang thật sự bấm lưu/tải ảnh tại đúng thời điểm đó), và
có thể "gánh" nhiều hơn nếu tính cả người chỉ đang mở tab/xem mà chưa thao
tác. Với "vài chục+ người dùng cùng lúc" như bạn cần, cấu hình mặc định 4
worker (hoặc set `UVICORN_WORKERS` cao hơn nếu máy nhiều CPU) là đủ dư.

## mydataset mount (import without upload)

Host folder is mounted read/write into the backend container for fast import via symlink (no image copy).

Default in `.env`:

```env
MYDATASET_HOST_PATH=./mydataset
MYDATASET_ROOT=/mydataset
```

Docker Compose maps `${MYDATASET_HOST_PATH}` → `/mydataset` inside backend.

To use another host path (e.g. `/mydataset` on the machine):

```env
MYDATASET_HOST_PATH=/mydataset
```

Place data on the host under the mount folder. Each import source can be:

- a subfolder with `images/` and optional `annos.json`
- a subfolder containing image files directly
- image files placed directly in the mount root

Example:

```text
mydataset/
  project-a/
    images/
      000001.jpg
    annos.json          # optional
  project-b/
    photo1.jpg          # images directly in folder
    photo2.png
  loose-images/
    img001.jpg          # also listed as import source
```

In the admin dashboard, choose **Import → Từ mydataset (mount)** and pick the folder. Images are symlinked, not uploaded.

## App data layout

Task/job annotation data lives under `./data` (mounted as `/data` in backend):

```text
data/tasks/<task_id>/jobs/<job_id>/images/
data/tasks/<task_id>/jobs/<job_id>/annos.json
```

## Annotation format (annos.json)

Mỗi ảnh có `id`, `path` (đường dẫn tuyệt đối trong container, ví dụ
`/data/tasks/1/jobs/2/images/000001.jpg`), `caption` (caption của ảnh) và
`bboxes`. Mỗi bbox có tọa độ chuẩn hóa `x,y,w,h` cùng `caption` (caption của vật
thể), `ocr` (text nhận dạng), `class` (nhãn đã chuẩn hóa theo Task) và `segment`
(danh sách điểm đa giác nếu vật thể được vẽ bằng tool Segment):

```json
[
  {
    "id": 1,
    "path": "/data/tasks/1/jobs/2/images/000001.jpg",
    "caption": "A dog running on grass.",
    "bboxes": [
      {
        "id": 1,
        "x": 0.15,
        "y": 0.32,
        "w": 0.18,
        "h": 0.27,
        "caption": "brown dog",
        "ocr": "",
        "class": "dog",
        "segment": []
      }
    ]
  }
]
```

## Annotation tools (mục 11–13 offer.md)

Floating toolbar bên trái canvas gồm 3 tool chính:

- **Bbox (`B`)**: kéo thả trên ảnh để vẽ 1 bbox thuần.
- **Segment (`S`)**: click (hoặc nhấn `S`) để thêm điểm đa giác, `Enter` để đóng —
  luôn tạo 1 bbox mới với `x,y,w,h` tính từ bounding box của đa giác.
- **Image Caption (`N`)**: focus vào ô caption của ảnh.

Chuột phải vào 1 bbox đang chọn để mở context menu với 3 lựa chọn (cũng có phím
tắt riêng khi đã chọn bbox): **OCR (`O`)**, **Caption (`R`)**, **Class (`C`)**.
Khi nhập Class, tên nhãn được chuẩn hóa (không phân biệt hoa/thường) theo danh
sách nhãn đã có trong Task.

`Ctrl + lăn chuột` để zoom in/out trên canvas.
