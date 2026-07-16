import hashlib
import io
import json
import logging
import os
import shutil
import tempfile
import time
import zipfile
from datetime import datetime, timedelta
from pathlib import Path
from typing import Callable, Optional

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from jose import JWTError, jwt
from PIL import Image as PILImage
from PIL import ImageOps
from sqlalchemy import create_engine, func, inspect, text
from sqlalchemy.orm import Session, sessionmaker

from .models import Base, Job, Label, Task, User
from .schemas import (
    AnnotationItem,
    JobAssigneeUpdate,
    JobDetail,
    JobOut,
    LabelOut,
    LabelResolveRequest,
    LabelResolveResponse,
    LabelUsageOut,
    MountDatasetOut,
    MountDatasetsResponse,
    TaskCreate,
    TaskOut,
    TaskUpdate,
    TokenResponse,
    UserCreate,
    UserOut,
    UserUpdate,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("image_caption")

app = FastAPI(title="Image Captioning API")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.exception_handler(HTTPException)
async def http_exception_handler(request, exc):
    logger.error("HTTP error: status_code=%d detail=%s", exc.status_code, exc.detail)
    from fastapi.responses import JSONResponse
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})

@app.exception_handler(Exception)
async def general_exception_handler(request, exc):
    logger.error("Internal Server Error: %s", str(exc), exc_info=True)
    from fastapi.responses import JSONResponse
    return JSONResponse(status_code=500, content={"detail": "Internal Server Error"})


SECRET_KEY = os.getenv("SECRET_KEY", "dev-secret")
ALGORITHM = os.getenv("ALGORITHM", "HS256")
ACCESS_TOKEN_EXPIRE_MINUTES = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", "1440"))
DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./image_caption.db")
DATA_ROOT = os.getenv("DATA_ROOT", str(Path(__file__).resolve().parents[2] / "data"))
MYDATASET_ROOT = os.getenv("MYDATASET_ROOT", "/mydataset")
Path(DATA_ROOT).mkdir(parents=True, exist_ok=True)
Path(MYDATASET_ROOT).mkdir(parents=True, exist_ok=True)

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    # Mặc định SQLAlchemy chỉ cho tối đa 5+10=15 kết nối đồng thời/process — dễ
    # nghẽn khi nhiều người cùng thao tác song song. Mỗi Uvicorn worker (xem
    # backend/entrypoint.sh) có pool RIÊNG nên tổng số kết nối tới Postgres =
    # số worker × (pool_size + max_overflow); với tối đa 4 worker theo mặc
    # định tự tính, 4 × 20 = 80 kết nối, vẫn dưới max_connections=100 mặc định
    # của Postgres.
    pool_size=10,
    max_overflow=10,
)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".tif", ".tiff"}


def is_junk_path(path: Path) -> bool:
    """Bỏ metadata macOS (__MACOSX, .DS_Store, AppleDouble ._*)."""
    if path.name == ".DS_Store" or path.name.startswith("._"):
        return True
    return "__MACOSX" in path.parts


def should_skip_zip_member(name: str) -> bool:
    norm = name.replace("\\", "/")
    if norm.startswith("__MACOSX/") or "/__MACOSX/" in norm:
        return True
    base = Path(norm).name
    return base.startswith("._") or base == ".DS_Store"


def safe_extract_zip(zf: zipfile.ZipFile, dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    for member in zf.infolist():
        if should_skip_zip_member(member.filename):
            continue
        zf.extract(member, dest)


def cleanup_junk_files(root: Path) -> None:
    for path in sorted(root.rglob("*"), reverse=True):
        if path.is_file() and is_junk_path(path):
            path.unlink(missing_ok=True)
        elif path.is_dir() and path.name == "__MACOSX":
            shutil.rmtree(path, ignore_errors=True)


def json_looks_like_annos(path: Path) -> bool:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError, OSError):
        return False
    if not isinstance(data, list):
        return False
    if not data:
        return True
    return all(
        isinstance(item, dict) and (item.get("path") or item.get("filename"))
        for item in data
    )

# 3 user mặc định duy nhất sau khi migrate/reset (mục "User Roles" trong offer.md).
DEFAULT_USERS = [
    {"username": "admin", "password": "1", "role": "admin", "supervisor_username": None},
    {"username": "reviewer1", "password": "1", "role": "reviewer", "supervisor_username": "admin"},
    {"username": "annotator1", "password": "1", "role": "annotator", "supervisor_username": "reviewer1"},
]
DEFAULT_USERNAMES = {spec["username"] for spec in DEFAULT_USERS}


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None):
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.utcnow() + expires_delta
    else:
        expire = datetime.utcnow() + timedelta(minutes=15)
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


def verify_password(plain_password, hashed_password):
    return hashlib.sha256(plain_password.encode("utf-8")).hexdigest() == hashed_password


def get_password_hash(password):
    return hashlib.sha256(password.encode("utf-8")).hexdigest()


ROLE_RANK = {"annotator": 1, "reviewer": 2, "admin": 3}


def role_rank(role: str) -> int:
    return ROLE_RANK.get(role, 0)


def validate_supervisor(db: Session, username: str, user_role: str, supervisor_username: Optional[str]) -> None:
    if not supervisor_username:
        return
    if supervisor_username == username:
        raise HTTPException(status_code=400, detail="User cannot be their own supervisor")
    sup = db.query(User).filter(User.username == supervisor_username).first()
    if sup is None:
        raise HTTPException(status_code=400, detail="Supervisor not found")
    if role_rank(sup.role) < role_rank(user_role):
        raise HTTPException(status_code=400, detail="Supervisor must have role >= user's role")


def extract_token(authorization: Optional[str] = Header(default=None), token: str = Query(default="")) -> str:
    if token:
        return token
    if authorization and authorization.lower().startswith("bearer "):
        return authorization.split(" ", 1)[1].strip()
    return ""


def get_current_user(token: str, db: Session):
    if not token:
        raise HTTPException(status_code=401, detail="Unauthorized")
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        username = payload.get("sub")
        if username is None:
            raise JWTError("Missing subject")
    except JWTError:
        raise HTTPException(status_code=401, detail="Unauthorized")

    user = db.query(User).filter(User.username == username).first()
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    return user


def get_current_user_dep(
    db: Session = Depends(get_db),
    token: str = Depends(extract_token),
):
    return get_current_user(token, db)


def require_role(user: User, role: str):
    if role == "admin" and user.role != "admin":
        raise HTTPException(status_code=403, detail="Forbidden")
    if role == "reviewer" and user.role not in {"admin", "reviewer"}:
        raise HTTPException(status_code=403, detail="Forbidden")


def get_supervised_usernames(user: User, db: Session) -> list[str]:
    """Danh sách Annotator mà Reviewer `user` đang quản lý (supervisor_username)."""
    return [u.username for u in db.query(User).filter(User.supervisor_username == user.username).all()]


def get_scope_filter(user: User, db: Session):
    if user.role == "admin":
        return None
    if user.role == "reviewer":
        supervised = get_supervised_usernames(user, db)
        return Job.assignee_username.in_(supervised + [user.username])
    return Job.assignee_username == user.username


def user_can_access_job(user: User, job: Job, db: Session) -> bool:
    if user.role == "admin":
        return True
    if job.assignee_username == user.username:
        return True
    if user.role == "reviewer":
        supervised = get_supervised_usernames(user, db)
        return job.assignee_username in supervised
    return False


# Lock của 1 Job tự hết hạn nếu người giữ không có hoạt động (mở/lưu) gì
# trong khoảng thời gian này — tránh 1 Job bị khóa vĩnh viễn khi ai đó tắt
# tab/mất mạng giữa chừng mà không gọi được /unlock.
JOB_LOCK_TIMEOUT_MINUTES = 60


def is_lock_stale(job: Job) -> bool:
    if not job.is_locked:
        return False
    # Lock cũ không có timestamp — coi là hết hạn để không treo vĩnh viễn.
    if not job.lock_acquired_at:
        return True
    return datetime.utcnow() - job.lock_acquired_at > timedelta(minutes=JOB_LOCK_TIMEOUT_MINUTES)


def maybe_clear_stale_lock(job: Job, db: Session) -> bool:
    if not is_lock_stale(job):
        return False
    job.is_locked = False
    job.locked_by = None
    job.lock_acquired_at = None
    return True


def is_task_creator(user: User, job: Job, db: Session) -> bool:
    """Tài khoản đã tạo Task chứa Job này — được ưu tiên tuyệt đối khi giành
    lock chỉnh sửa (mục yêu cầu: ai tạo Task thì ưu tiên chỉnh sửa Task/Job đó).
    """
    task = db.query(Task).filter(Task.id == job.task_id).first()
    return bool(task and task.creator_username == user.username)


def is_image_file(path: Path) -> bool:
    return path.is_file() and not is_junk_path(path) and path.suffix.lower() in IMAGE_EXTENSIONS


def count_images_in_dir(path: Path) -> int:
    if not path.is_dir():
        return 0
    return sum(1 for p in path.iterdir() if is_image_file(p))


def resolve_images_source(source: Path) -> Optional[Path]:
    if not source.is_dir():
        return None
    images_sub = source / "images"
    if images_sub.is_dir() and count_images_in_dir(images_sub) > 0:
        return images_sub
    if count_images_in_dir(source) > 0:
        return source
    for child in sorted(source.rglob("images")):
        if child.is_dir() and count_images_in_dir(child) > 0:
            return child
    return None


def describe_mount_entry(entry: Path, root: Path) -> Optional[MountDatasetOut]:
    images_source = resolve_images_source(entry)
    image_count = count_images_in_dir(images_source) if images_source else 0
    has_annos = find_annos_path(entry) is not None
    has_nested_dirs = any(child.is_dir() for child in entry.iterdir()) if entry.is_dir() else False
    if not images_source and not has_annos and not has_nested_dirs:
        return None
    relative = "." if entry.resolve() == root.resolve() else str(entry.relative_to(root))
    name = root.name if relative == "." else entry.name
    return MountDatasetOut(
        name=name,
        relative_path=relative,
        image_count=image_count,
        has_annos=has_annos,
    )


def ensure_task_dir(task_id: int) -> Path:
    root = Path(DATA_ROOT) / "tasks" / str(task_id)
    root.mkdir(parents=True, exist_ok=True)
    return root


def ensure_job_dir(task_id: int, job_id: int) -> Path:
    root = Path(DATA_ROOT) / "tasks" / str(task_id) / "jobs" / str(job_id)
    (root / "images").mkdir(parents=True, exist_ok=True)
    return root


def build_job_image_path(task_id: int, job_id: int, filename: str) -> str:
    """Đường dẫn container (mục 5, 6 offer.md) dùng cho field `path` trong annos.json của Job."""
    return f"{DATA_ROOT.rstrip('/')}/tasks/{task_id}/jobs/{job_id}/images/{filename}"


def build_task_image_path(task_id: int, filename: str) -> str:
    return f"{DATA_ROOT.rstrip('/')}/tasks/{task_id}/images/{filename}"


def write_json_atomic(path: Path, payload):
    """Ghi file JSON an toàn khi có nhiều request/worker cùng ghi 1 file: dùng
    tên tạm DUY NHẤT theo từng lần gọi (mkstemp) rồi os.replace, thay vì 1 tên
    tạm cố định — nếu không, 2 request ghi song song (nhiều worker) có thể
    cùng ghi đè lên đúng 1 file .tmp và làm hỏng nội dung của nhau."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2)
        os.replace(tmp_name, path)
    except Exception:
        Path(tmp_name).unlink(missing_ok=True)
        raise


def resolve_mydataset_path(relative_or_absolute: str) -> Path:
    """Resolve a dataset path and ensure it stays inside MYDATASET_ROOT."""
    root = Path(MYDATASET_ROOT).resolve()
    if relative_or_absolute in {".", ""}:
        resolved = root
    else:
        candidate = Path(relative_or_absolute)
        if not candidate.is_absolute():
            candidate = root / candidate
        resolved = candidate.resolve()
    if resolved != root and root not in resolved.parents:
        raise HTTPException(status_code=400, detail="Dataset path must be inside mydataset mount")
    if not resolved.exists():
        raise HTTPException(status_code=404, detail="Dataset path not found")
    return resolved


def link_or_copy_tree(source: Path, dest: Path, use_symlink: bool):
    if dest.exists() or dest.is_symlink():
        if dest.is_symlink():
            dest.unlink()
        elif dest.is_dir():
            shutil.rmtree(dest)
        else:
            dest.unlink()
    dest.parent.mkdir(parents=True, exist_ok=True)
    if use_symlink:
        dest.symlink_to(source, target_is_directory=True)
    else:
        shutil.copytree(source, dest, dirs_exist_ok=True)


def link_or_copy_file(source: Path, dest: Path, use_symlink: bool):
    if dest.exists() or dest.is_symlink():
        if dest.is_symlink():
            dest.unlink()
        elif dest.is_file():
            dest.unlink()
    dest.parent.mkdir(parents=True, exist_ok=True)
    if use_symlink:
        dest.symlink_to(source.resolve())
    else:
        shutil.copy2(source, dest)


def load_annotations(path: Path) -> list:
    """Đọc annos.json thô, không migrate field."""
    if not path.exists():
        return []
    try:
        with path.open("r", encoding="utf-8") as fh:
            return json.load(fh)
    except json.JSONDecodeError:
        return []


def _numeric_bbox_values(box: dict) -> list[float]:
    values: list[float] = []
    for key in ("x", "y", "w", "h"):
        v = box.get(key, 0)
        if isinstance(v, (int, float)):
            values.append(float(v))
    return values


def infer_xywh_coord_format(values: list[float]) -> str:
    """Nhận diện hệ tọa độ của x/y/w/h.

    - normalized: tất cả trong [0, 1] (sai số float nhỏ) — KHÔNG chia thêm.
    - percent   : tất cả trong [0, 100] và có giá trị > 1 — chia 100.
    - pixel     : còn lại — chia theo kích thước ảnh thật.
    """
    if not values:
        return "normalized"
    max_v = max(values)
    min_v = min(values)
    if max_v <= 1.01:
        return "normalized"
    if max_v <= 100.01 and min_v >= -0.01:
        return "percent"
    return "pixel"


def infer_segment_coord_format(segment: list) -> str:
    values: list[float] = []
    for point in segment:
        if isinstance(point, (list, tuple)) and len(point) >= 2:
            for coord in point[:2]:
                if isinstance(coord, (int, float)):
                    values.append(float(coord))
    return infer_xywh_coord_format(values)


def needs_bbox_coord_conversion(box: dict) -> bool:
    """True nếu x/y/w/h hoặc segment cần quy đổi về normalized 0..1."""
    if infer_xywh_coord_format(_numeric_bbox_values(box)) != "normalized":
        return True
    segment = box.get("segment") or []
    if segment and infer_segment_coord_format(segment) != "normalized":
        return True
    return False


def looks_like_pixel_coords(box: dict) -> bool:
    """Giữ tên cũ cho chỗ gọi — thực tế là 'cần quy đổi tọa độ'."""
    return needs_bbox_coord_conversion(box)


def get_image_pixel_size(path: Path) -> Optional[tuple[int, int]]:
    """Trả về kích thước ảnh ĐÚNG NHƯ TRÌNH DUYỆT HIỂN THỊ (đã xoay theo EXIF).

    Ảnh chụp từ điện thoại thường có EXIF Orientation yêu cầu xoay 90°/270° khi
    hiển thị (cảm biến chụp theo chiều ngang, EXIF đánh dấu xoay dọc lại).
    Trình duyệt (thẻ <img> ở frontend) tự động xoay theo EXIF này, NHƯNG
    `Image.open(...).size` mặc định trả về kích thước THÔ — trước khi xoay.
    Nếu dùng thẳng kích thước thô để quy đổi tọa độ pixel -> chuẩn hóa, những
    ảnh DỌC (thường là ảnh đã xoay theo EXIF, ví dụ orientation 6/8) sẽ bị
    hoán đổi nhầm width/height, khiến box lệch hẳn vị trí/tỷ lệ; còn ảnh NGANG
    (thường orientation=1, không cần xoay) thì không bị ảnh hưởng gì — đúng
    khớp triệu chứng "ảnh dọc lệch, ảnh ngang bình thường". exif_transpose()
    xoay ảnh về đúng chiều hiển thị trước khi lấy .size để khớp với browser.
    """
    try:
        with PILImage.open(path) as img:
            img = ImageOps.exif_transpose(img)
            return img.size  # (width, height) sau khi đã xoay theo EXIF
    except Exception as exc:
        logger.warning("Không đọc được kích thước ảnh %s để quy đổi bbox: %s", path, exc)
        return None


def normalize_box_to_unit(box: dict, image_size: Optional[tuple[int, int]]) -> dict:
    """Quy đổi bbox về tỷ lệ chuẩn hóa 0..1 theo đúng hệ tọa độ nguồn."""
    converted = dict(box)
    xywh_fmt = infer_xywh_coord_format(_numeric_bbox_values(box))

    if xywh_fmt == "percent":
        converted["x"] = box.get("x", 0) / 100.0
        converted["y"] = box.get("y", 0) / 100.0
        converted["w"] = box.get("w", 0) / 100.0
        converted["h"] = box.get("h", 0) / 100.0
    elif xywh_fmt == "pixel":
        if not image_size or image_size[0] <= 0 or image_size[1] <= 0:
            logger.warning(
                "Bbox có tọa độ dạng pixel nhưng không xác định được kích thước ảnh thật: %s",
                box,
            )
            return box
        img_w, img_h = image_size
        converted["x"] = box.get("x", 0) / img_w
        converted["y"] = box.get("y", 0) / img_h
        converted["w"] = box.get("w", 0) / img_w
        converted["h"] = box.get("h", 0) / img_h

    segment = box.get("segment") or []
    if segment:
        seg_fmt = infer_segment_coord_format(segment)
        if seg_fmt == "percent":
            converted["segment"] = [[p[0] / 100.0, p[1] / 100.0] for p in segment]
        elif seg_fmt == "pixel":
            if not image_size or image_size[0] <= 0 or image_size[1] <= 0:
                logger.warning(
                    "Segment dạng pixel nhưng không xác định được kích thước ảnh thật: %s",
                    box,
                )
            else:
                img_w, img_h = image_size
                converted["segment"] = [[p[0] / img_w, p[1] / img_h] for p in segment]

    return converted


def migrate_box(box: dict) -> dict:
    """Chuẩn hóa 1 bbox về đúng field của mục 5 offer.md (caption/ocr/class/segment)."""
    migrated = dict(box)
    if "class" not in migrated:
        migrated["class"] = migrated.pop("label", None) or migrated.pop("cls", None)
    migrated.setdefault("caption", "")
    migrated.setdefault("ocr", "")
    migrated.setdefault("segment", [])
    if "visible" not in migrated:
        migrated["visible"] = True
    return migrated


def migrate_annotation_item(
    item: dict,
    path_builder: Callable[[str], str],
    image_dir: Optional[Path] = None,
) -> dict:
    """Chuyển 1 item annos.json format cũ (filename/image_caption/boxes) sang
    format mới (path/caption/bboxes) theo mục 5 offer.md. Path luôn được build
    lại theo vị trí vật lý hiện tại (không tin path cũ trong file) để tránh
    nhầm ảnh khi import/export.

    image_dir (nếu có): thư mục chứa ảnh THẬT tương ứng — dùng để đọc kích
    thước ảnh thật khi phát hiện bbox đang ở dạng pixel (xem
    looks_like_pixel_coords), quy đổi đúng tỷ lệ trước khi lưu. Chỉ mở ảnh khi
    thực sự cần (có box nghi là pixel) để không tốn I/O cho trường hợp bình
    thường (đã chuẩn hóa từ trước)."""
    migrated = dict(item)
    filename = item_filename(migrated)
    if filename:
        migrated["path"] = path_builder(filename)
    migrated.pop("filename", None)
    if "caption" not in migrated:
        migrated["caption"] = migrated.pop("image_caption", None)
    else:
        migrated.pop("image_caption", None)
    boxes = migrated.pop("boxes", None)
    if migrated.get("bboxes") is None:
        migrated["bboxes"] = boxes or []
    bboxes = [migrate_box(b) for b in migrated["bboxes"]]
    if filename and image_dir and any(looks_like_pixel_coords(b) for b in bboxes):
        image_size = get_image_pixel_size(image_dir / filename)
        bboxes = [normalize_box_to_unit(b, image_size) for b in bboxes]
    migrated["bboxes"] = bboxes
    return migrated


def load_and_migrate_annotations(
    path: Path,
    path_builder: Callable[[str], str],
    image_dir: Optional[Path] = None,
) -> list:
    raw = load_annotations(path)
    migrated = [migrate_annotation_item(item, path_builder, image_dir) for item in raw]
    if migrated != raw:
        write_json_atomic(path, migrated)
    return migrated


def get_job_annotations(task_id: int, job_id: int) -> list:
    job_dir = ensure_job_dir(task_id, job_id)
    return load_and_migrate_annotations(
        job_dir / "annos.json",
        lambda fn: build_job_image_path(task_id, job_id, fn),
        job_dir / "images",
    )


def get_task_annotations(task_id: int) -> list:
    task_dir = ensure_task_dir(task_id)
    return load_and_migrate_annotations(
        task_dir / "annos.json",
        lambda fn: build_task_image_path(task_id, fn),
        task_dir / "images",
    )


def get_task_annotations_from_jobs(db: Session, task_id: int) -> list:
    """Annos hiện tại của cả Task = gộp annos.json mới nhất của TỪNG Job thuộc Task.

    Không dùng tasks/{id}/annos.json (get_task_annotations) ở đây vì file đó chỉ là
    snapshot lúc import/chia Job, KHÔNG được đồng bộ khi Annotator lưu chỉnh sửa
    (bbox/segment/ocr/caption) trong lúc làm Job — dẫn đến export Task bị thiếu dữ
    liệu (mất segment...) so với export từng Job riêng lẻ.
    """
    jobs = db.query(Job).filter(Job.task_id == task_id).order_by(Job.id).all()
    merged: list = []
    for job in jobs:
        merged.extend(get_job_annotations(task_id, job.id))
    return merged


def get_job_image_files(task_id: int, job_id: int):
    job_dir = ensure_job_dir(task_id, job_id)
    images_dir = job_dir / "images"
    if not images_dir.exists():
        return []
    return sorted([p.name for p in images_dir.iterdir() if p.is_file()])


def ensure_annotations_for_images(task_id: int, job_id: int):
    """Auto-initialize annotation entries for images that don't have one yet."""
    images = get_job_image_files(task_id, job_id)
    job_dir = ensure_job_dir(task_id, job_id)
    annos = get_job_annotations(task_id, job_id)
    existing_filenames = {Path(a["path"]).name for a in annos if a.get("path")}
    max_id = max((a.get("id", 0) for a in annos), default=0)
    changed = False
    for img in images:
        if img not in existing_filenames:
            max_id += 1
            annos.append(
                {
                    "id": max_id,
                    "path": build_job_image_path(task_id, job_id, img),
                    "caption": None,
                    "bboxes": [],
                }
            )
            changed = True
    if changed:
        write_json_atomic(job_dir / "annos.json", annos)
    return annos


def find_annos_path(source: Path) -> Optional[Path]:
    direct = source / "annos.json"
    if direct.is_file() and not is_junk_path(direct):
        return direct
    for candidate in sorted(source.rglob("annos.json")):
        if candidate.is_file() and not is_junk_path(candidate):
            return candidate

    # ZIP thường có đúng 1 file .json annotation (không tên annos.json) cạnh folder ảnh.
    json_candidates = [
        p
        for p in sorted(source.rglob("*.json"))
        if p.is_file() and not is_junk_path(p) and p.name != "annos.json" and json_looks_like_annos(p)
    ]
    if len(json_candidates) == 1:
        return json_candidates[0]
    return None


def validate_dataset_has_images(source: Path):
    images_source = resolve_images_source(source)
    annos_path = find_annos_path(source)
    if annos_path and images_source is None:
        raise HTTPException(status_code=400, detail="Dataset contains labels but no images")
    if images_source is None:
        raise HTTPException(status_code=400, detail="No images found in dataset (expected images/ folder or image files)")


def normalize_task_dataset(task_dir: Path) -> Path:
    images_source = resolve_images_source(task_dir)
    if images_source is None:
        raise HTTPException(status_code=400, detail="No images found in imported dataset")

    target_images = task_dir / "images"
    if images_source.resolve() != target_images.resolve():
        link_or_copy_tree(images_source, target_images, use_symlink=False)

    annos_path = find_annos_path(task_dir)
    target_annos = task_dir / "annos.json"
    if annos_path and annos_path.resolve() != target_annos.resolve():
        shutil.copy2(annos_path, target_annos)
    elif not target_annos.exists():
        write_json_atomic(target_annos, [])

    cleanup_junk_files(task_dir)
    return target_images


def get_sorted_image_names(images_dir: Path) -> list[str]:
    return sorted(p.name for p in images_dir.iterdir() if is_image_file(p))


def item_filename(item: dict) -> Optional[str]:
    """Lấy tên file thuần từ 1 item annos.json để map với ảnh thật trên đĩa.

    Luôn lấy phần basename (Path(...).name) dù giá trị nằm ở "path" hay
    "filename", và dù có dạng tương đối kiểu "./images/img.jpg",
    "images/img.jpg" hay đường dẫn tuyệt đối — nếu không chuẩn hóa, các dataset
    import có path tương đối sẽ không khớp được với tên file ảnh thật, khiến
    annotation (bbox/class/segment) bị bỏ qua khi tạo Task/import labels.
    """
    raw = item.get("path") or item.get("filename")
    if not raw:
        return None
    return Path(raw).name


def populate_jobs_from_images(
    db: Session,
    task: Task,
    task_dir: Path,
    image_names: list[str],
    all_annos: list,
    chunk_size: int,
    use_symlink: bool = False,
):
    annos_by_filename = {item_filename(a): a for a in all_annos if item_filename(a)}
    if chunk_size <= 0:
        chunk_size = len(image_names) or 1

    task_images_dir = task_dir / "images"
    created_jobs: list[Job] = []
    merged_task_annos: list = []
    next_global_id = 1

    for offset in range(0, len(image_names), chunk_size):
        chunk = image_names[offset : offset + chunk_size]
        job = Job(
            task_id=task.id,
            assignee_username=None,
            last_annotator_username=None,
            state="Annotation",
            action="New",
        )
        db.add(job)
        db.commit()
        db.refresh(job)

        job_dir = ensure_job_dir(task.id, job.id)
        job_images_dir = job_dir / "images"
        for filename in chunk:
            src = task_images_dir / filename
            if src.exists():
                dest = job_images_dir / filename
                if not dest.exists():
                    link_or_copy_file(src, dest, use_symlink=use_symlink)

        chunk_annos = []
        for filename in chunk:
            source_item = annos_by_filename.get(filename)
            item = migrate_annotation_item(
                dict(source_item) if source_item else {"caption": None, "bboxes": []},
                lambda fn: build_job_image_path(task.id, job.id, fn),
                job_images_dir,
            )
            item["path"] = build_job_image_path(task.id, job.id, filename)
            item["id"] = next_global_id
            chunk_annos.append(item)

            task_item = dict(item)
            task_item["path"] = build_task_image_path(task.id, filename)
            merged_task_annos.append(task_item)
            next_global_id += 1

        write_json_atomic(job_dir / "annos.json", chunk_annos)
        created_jobs.append(job)

    write_json_atomic(task_dir / "annos.json", merged_task_annos)
    task.job_num = len(created_jobs)
    db.commit()
    return created_jobs


def parse_annos_payload(raw: bytes) -> list:
    try:
        data = json.loads(raw.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise HTTPException(status_code=400, detail="File labels không phải JSON hợp lệ")
    if not isinstance(data, list):
        raise HTTPException(status_code=400, detail="annos.json phải là một danh sách annotation")
    for item in data:
        if not isinstance(item, dict) or not item_filename(item):
            raise HTTPException(status_code=400, detail="Mỗi annotation phải có trường path (hoặc filename)")
    return data


async def extract_labels_from_upload(file: UploadFile) -> list:
    filename = (file.filename or "").lower()
    content = await file.read()
    if filename.endswith(".zip"):
        with tempfile.NamedTemporaryFile(delete=False, suffix=".zip") as tmp:
            tmp.write(content)
            temp_path = Path(tmp.name)
        try:
            with tempfile.TemporaryDirectory() as extract_dir:
                extract_path = Path(extract_dir)
                with zipfile.ZipFile(temp_path, "r") as zf:
                    safe_extract_zip(zf, extract_path)
                cleanup_junk_files(extract_path)
                annos_path = find_annos_path(extract_path)
                if not annos_path:
                    raise HTTPException(
                        status_code=400,
                        detail="Không tìm thấy file annotation (.json) hợp lệ trong file ZIP",
                    )
                return parse_annos_payload(annos_path.read_bytes())
        finally:
            temp_path.unlink(missing_ok=True)
    if filename.endswith(".json"):
        return parse_annos_payload(content)
    raise HTTPException(status_code=400, detail="Chỉ hỗ trợ file .json hoặc .zip chứa file annotation .json")


def merge_labels_into_annos(annos: list, labels_by_filename: dict, image_dir: Optional[Path] = None) -> tuple[list, int]:
    updated = 0
    for item in annos:
        filename = item_filename(item)
        label = labels_by_filename.get(filename)
        if label is None:
            continue
        item["caption"] = label.get("caption", label.get("image_caption"))
        bboxes = [migrate_box(b) for b in label.get("bboxes", label.get("boxes", []))]
        # File labels import có thể đến từ tool khác dùng bbox theo pixel tuyệt
        # đối — quy đổi về chuẩn hóa 0..1 theo ĐÚNG kích thước ảnh thật trong
        # job này, nếu không box sẽ hiển thị lệch/co lại khi vẽ đè lên ảnh.
        if filename and image_dir and any(looks_like_pixel_coords(b) for b in bboxes):
            image_size = get_image_pixel_size(image_dir / filename)
            bboxes = [normalize_box_to_unit(b, image_size) for b in bboxes]
        item["bboxes"] = bboxes
        updated += 1
    return annos, updated


def validate_annotator_assignee(db: Session, assignee_username: str) -> User:
    assignee = db.query(User).filter(User.username == assignee_username).first()
    if assignee is None:
        raise HTTPException(status_code=400, detail="Assignee not found")
    if assignee.role != "annotator":
        raise HTTPException(status_code=400, detail="Assignee must have role annotator")
    return assignee


def set_job_annotator_assignee(job: Job, assignee_username: str):
    """Gán Job cho 1 Annotator. Luôn cập nhật last_annotator_username — kể cả
    khi gán lại giữa chừng — theo yêu cầu ở mục 9 offer.md."""
    job.assignee_username = assignee_username
    job.last_annotator_username = assignee_username


def get_reviewer_for_job(job: Job, db: Session) -> str:
    username = job.last_annotator_username or job.assignee_username
    if username:
        user = db.query(User).filter(User.username == username).first()
        if user and user.supervisor_username:
            return user.supervisor_username
    return "admin"


def get_job_last_annotator(job: Job) -> Optional[str]:
    return job.last_annotator_username


def apply_admin_transition(job: Job, action: str, db: Session):
    if job.state == "Annotation" and action == "Completed":
        job.state = "Review"
        job.action = "Completed"
        job.assignee_username = get_reviewer_for_job(job, db)
    elif job.state == "Annotation" and action == "Rejected":
        job.state = "Annotation"
        job.action = "Rejected"
        target = get_job_last_annotator(job)
        if target:
            job.assignee_username = target
    elif job.state == "Review" and action == "Completed":
        job.state = "Done"
        job.action = "Completed"
        job.assignee_username = "admin"
    elif job.state == "Review" and action == "Rejected":
        job.state = "Annotation"
        job.action = "Rejected"
        target = get_job_last_annotator(job)
        if target:
            job.assignee_username = target
    elif job.state == "Done" and action == "Completed":
        job.state = "Done"
        job.action = "Completed"
        job.assignee_username = "admin"
    elif job.state == "Done" and action == "Rejected":
        job.state = "Annotation"
        job.action = "Rejected"
        target = get_job_last_annotator(job)
        if target:
            job.assignee_username = target
    else:
        raise HTTPException(status_code=400, detail="Invalid transition")


def user_can_access_task(user: User, task: Task, db: Session) -> bool:
    if user.role == "admin":
        return True
    if task.creator_username == user.username:
        return True
    jobs = db.query(Job).filter(Job.task_id == task.id).all()
    return any(user_can_access_job(user, job, db) for job in jobs)


def collect_label_usages(task: Task, label_name: str, db: Session) -> list[LabelUsageOut]:
    """Tìm ảnh/job đang dùng nhãn (so khớp class không phân biệt hoa/thường)."""
    normalized = (label_name or "").strip().lower()
    if not normalized:
        return []
    usages: list[LabelUsageOut] = []
    seen: set[tuple[int, str]] = set()
    task_dir = Path(DATA_ROOT) / "tasks" / str(task.id)
    jobs = db.query(Job).filter(Job.task_id == task.id).all()
    for job in jobs:
        annos = load_annotations(task_dir / "jobs" / str(job.id) / "annos.json")
        for item in annos:
            filename = item_filename(item) or "?"
            for box in item.get("bboxes", []):
                box_class = (box.get("class") or "").strip()
                if box_class.lower() != normalized:
                    continue
                key = (job.id, filename)
                if key in seen:
                    continue
                seen.add(key)
                usages.append(
                    LabelUsageOut(
                        filename=filename,
                        job_id=job.id,
                        task_id=task.id,
                        task_name=task.name,
                    )
                )
    return usages


def resolve_label_name(db: Session, task_id: int, name: str) -> Optional[str]:
    """Chuẩn hóa tên class theo danh sách Label đã có trong Task (mục 8, 12
    offer.md): trùng (không phân biệt hoa/thường) thì tái sử dụng tên đã có,
    không trùng thì tạo Label mới."""
    name = (name or "").strip()
    if not name:
        return None
    existing = (
        db.query(Label)
        .filter(Label.task_id == task_id, func.lower(Label.name) == name.lower())
        .first()
    )
    if existing:
        return existing.name
    label = Label(task_id=task_id, name=name)
    db.add(label)
    db.commit()
    return name


def ensure_schema() -> bool:
    """Đồng bộ schema với các cột/tên mới. Trả về True nếu vừa migrate từ
    schema cũ (last_user_username) — dùng để biết khi nào cần reset user."""
    inspector = inspect(engine)
    migrated_from_legacy = False
    if "jobs" in inspector.get_table_names():
        columns = {column["name"] for column in inspector.get_columns("jobs")}
        if "last_annotator_username" not in columns:
            migrated_from_legacy = True
            with engine.begin() as conn:
                if "last_user_username" in columns:
                    conn.execute(text("ALTER TABLE jobs RENAME COLUMN last_user_username TO last_annotator_username"))
                else:
                    conn.execute(text("ALTER TABLE jobs ADD COLUMN last_annotator_username VARCHAR"))
    return migrated_from_legacy


def upsert_default_users(db: Session):
    for spec in DEFAULT_USERS:
        record = db.query(User).filter(User.username == spec["username"]).first()
        password_hash = get_password_hash(spec["password"])
        if record:
            record.password_hash = password_hash
            record.role = spec["role"]
            record.supervisor_username = spec["supervisor_username"]
        else:
            db.add(
                User(
                    username=spec["username"],
                    password_hash=password_hash,
                    role=spec["role"],
                    supervisor_username=spec["supervisor_username"],
                )
            )
    db.commit()


def reset_users_to_default(db: Session):
    """Xóa toàn bộ user cũ, chỉ giữ lại đúng 3 user mặc định
    (admin/reviewer1/annotator1) theo yêu cầu migrate lần này.

    Đảm bảo 3 user mặc định tồn tại TRƯỚC khi xóa, vì Task/Job cũ (vd
    task.creator_username = "admin") có thể đang tham chiếu đúng những
    username này qua foreign key — xóa hết rồi tạo lại sẽ vi phạm FK.
    """
    upsert_default_users(db)

    legacy_usernames = {
        u.username
        for u in db.query(User).filter(~User.username.in_(DEFAULT_USERNAMES)).all()
    }
    if not legacy_usernames:
        return

    for task in db.query(Task).filter(Task.creator_username.in_(legacy_usernames)).all():
        task.creator_username = "admin"
    for job in db.query(Job).all():
        if job.assignee_username in legacy_usernames:
            job.assignee_username = None
        if job.last_annotator_username in legacy_usernames:
            job.last_annotator_username = None
    db.commit()

    db.query(User).filter(User.username.in_(legacy_usernames)).delete(synchronize_session=False)
    db.commit()


# Khóa cố định dùng cho pg_advisory_lock khi khởi động — số bất kỳ, chỉ cần
# duy nhất trong phạm vi DB này để không đụng khóa của ứng dụng khác.
STARTUP_ADVISORY_LOCK_KEY = 928374123


def init_db_with_retry(max_attempts: int = 30, delay_seconds: float = 1.0):
    reset_marker = Path(DATA_ROOT) / ".users_reset_v2"
    for attempt in range(1, max_attempts + 1):
        db = SessionLocal()
        lock_conn = None
        try:
            Base.metadata.create_all(bind=engine)
            # Khi chạy nhiều Uvicorn worker (nhiều process), MỖI worker đều tự
            # chạy startup event này cùng lúc — nếu không khóa lại, chúng có
            # thể cùng ALTER TABLE / cùng reset user 1 lúc, dẫn tới lỗi hoặc
            # đè dữ liệu lẫn nhau. pg_advisory_lock đảm bảo chỉ 1 worker chạy
            # đoạn migrate/reset tại 1 thời điểm, các worker khác đợi tới khi
            # xong rồi mới đọc lại state (lúc đó marker đã tồn tại nên tự bỏ qua).
            lock_conn = engine.connect()
            lock_conn.execute(text("SELECT pg_advisory_lock(:k)"), {"k": STARTUP_ADVISORY_LOCK_KEY})

            migrated_from_legacy = ensure_schema()
            if migrated_from_legacy or not reset_marker.exists():
                reset_users_to_default(db)
                reset_marker.parent.mkdir(parents=True, exist_ok=True)
                reset_marker.touch()
                logger.info("Reset users to 3 defaults: admin / reviewer1 / annotator1")
            else:
                upsert_default_users(db)
            logger.info("Database initialized (attempt %d)", attempt)
            return
        except Exception as exc:
            db.rollback()
            logger.warning("Database not ready (attempt %d/%d): %s", attempt, max_attempts, exc)
            if attempt == max_attempts:
                raise
            time.sleep(delay_seconds)
        finally:
            if lock_conn is not None:
                try:
                    lock_conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": STARTUP_ADVISORY_LOCK_KEY})
                except Exception:
                    pass
                lock_conn.close()
            db.close()


@app.on_event("startup")
def on_startup():
    init_db_with_retry()


@app.get("/health")
def health():
    return {"status": "ok"}


@app.api_route("/auth/login", methods=["GET", "POST"], response_model=TokenResponse)
def login(username: str, password: str, db: Session = Depends(get_db)):
    user = db.query(User).filter(User.username == username).first()
    if not user or not verify_password(password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid credentials")

    token = create_access_token({"sub": user.username}, expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES))
    logger.info("Login: %s", user.username)
    return TokenResponse(access_token=token, user=UserOut.model_validate(user))


@app.get("/auth/me", response_model=UserOut)
def me(user: User = Depends(get_current_user_dep)):
    return UserOut.model_validate(user)


@app.post("/auth/refresh", response_model=TokenResponse)
def refresh_session(user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    """Cấp token mới khi token hiện tại còn hợp lệ — frontend gọi định kỳ để tránh hết hạn giữa phiên làm việc."""
    token = create_access_token({"sub": user.username}, expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES))
    logger.info("Token refresh: %s", user.username)
    return TokenResponse(access_token=token, user=UserOut.model_validate(user))


@app.post("/auth/logout")
def logout(user: User = Depends(get_current_user_dep)):
    logger.info("Logout: %s", user.username)
    return {"ok": True}



@app.get("/api/users", response_model=list[UserOut])
def list_users(user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    require_role(user, "admin")
    users = db.query(User).all()
    return [UserOut.model_validate(u) for u in users]


@app.post("/api/users", response_model=UserOut)
def create_user(payload: UserCreate, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    require_role(user, "admin")
    exists = db.query(User).filter(User.username == payload.username).first()
    if exists:
        raise HTTPException(status_code=400, detail="User already exists")
    validate_supervisor(db, payload.username, payload.role, payload.supervisor_username)
    record = User(username=payload.username, password_hash=get_password_hash(payload.password), role=payload.role, supervisor_username=payload.supervisor_username)
    db.add(record)
    db.commit()
    db.refresh(record)
    return UserOut.model_validate(record)


@app.patch("/api/users/{username}", response_model=UserOut)
def update_user(
    username: str,
    payload: UserUpdate,
    user: User = Depends(get_current_user_dep),
    db: Session = Depends(get_db),
):
    require_role(user, "admin")
    record = db.query(User).filter(User.username == username).first()
    if record is None:
        raise HTTPException(status_code=404, detail="User not found")
    final_role = payload.role if payload.role is not None else record.role
    if payload.supervisor_username is not None:
        final_supervisor = payload.supervisor_username or None
    else:
        final_supervisor = record.supervisor_username
    validate_supervisor(db, username, final_role, final_supervisor)
    if payload.role is not None:
        record.role = payload.role
    if payload.supervisor_username is not None:
        record.supervisor_username = payload.supervisor_username or None
    if payload.password:
        record.password_hash = get_password_hash(payload.password)
    db.commit()
    db.refresh(record)
    logger.info("Update user: %s by=%s", username, user.username)
    return UserOut.model_validate(record)


@app.delete("/api/users/{username}")
def delete_user(username: str, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    require_role(user, "admin")
    if username == user.username:
        raise HTTPException(status_code=400, detail="Cannot delete your own account")
    record = db.query(User).filter(User.username == username).first()
    if record is None:
        raise HTTPException(status_code=404, detail="User not found")
    db.delete(record)
    db.commit()
    logger.info("Delete user: %s by=%s", username, user.username)
    return {"ok": True}


@app.get("/api/tasks", response_model=list[TaskOut])
def list_tasks(user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    if user.role == "admin":
        tasks = db.query(Task).all()
    else:
        tasks = db.query(Task).join(Job).filter(get_scope_filter(user, db)).all()
    return [TaskOut.model_validate(t) for t in tasks]


@app.post("/api/tasks", response_model=TaskOut)
def create_task(payload: TaskCreate, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    require_role(user, "admin")
    task = Task(name=payload.name, creator_username=user.username)
    db.add(task)
    db.commit()
    db.refresh(task)
    ensure_task_dir(task.id)
    write_json_atomic(Path(DATA_ROOT) / "tasks" / str(task.id) / "annos.json", [])
    return TaskOut.model_validate(task)


@app.patch("/api/tasks/{task_id}", response_model=TaskOut)
def update_task(task_id: int, payload: TaskUpdate, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    require_role(user, "admin")
    task = db.query(Task).filter(Task.id == task_id).first()
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    task.name = payload.name
    task.last_update = datetime.utcnow()
    db.commit()
    db.refresh(task)
    return TaskOut.model_validate(task)


@app.delete("/api/tasks/{task_id}")
def delete_task(task_id: int, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    require_role(user, "admin")
    task = db.query(Task).filter(Task.id == task_id).first()
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    task_dir = Path(DATA_ROOT) / "tasks" / str(task_id)
    db.delete(task)
    db.commit()
    if task_dir.exists():
        shutil.rmtree(task_dir, ignore_errors=True)
    logger.info("Delete task: task=%d by=%s", task_id, user.username)
    return {"ok": True}


@app.get("/api/datasets/mount", response_model=MountDatasetsResponse)
def list_mount_datasets(user: User = Depends(get_current_user_dep)):
    require_role(user, "admin")
    root = Path(MYDATASET_ROOT)
    host_hint = os.getenv("MYDATASET_HOST_PATH", "./mydataset")
    datasets: list[MountDatasetOut] = []
    if root.exists():
        root_entry = describe_mount_entry(root, root)
        if root_entry and (root_entry.image_count > 0 or root_entry.has_annos):
            datasets.append(root_entry)
        for entry in sorted(root.iterdir()):
            if not entry.is_dir():
                continue
            mount_entry = describe_mount_entry(entry, root)
            if mount_entry:
                datasets.append(mount_entry)
    return MountDatasetsResponse(
        container_path=MYDATASET_ROOT,
        host_path_hint=host_hint,
        datasets=datasets,
    )


@app.post("/api/tasks/import", response_model=TaskOut)
async def import_task(
    source_type: str = Form("zip"),
    chunk_size: int = Form(0),
    file: Optional[UploadFile] = File(None),
    source_path: Optional[str] = Form(None),
    user: User = Depends(get_current_user_dep),
    db: Session = Depends(get_db),
):
    require_role(user, "admin")

    task = Task(name="pending", creator_username=user.username)
    db.add(task)
    db.commit()
    db.refresh(task)
    task.name = f"task #{task.id}"
    db.commit()
    task_dir = ensure_task_dir(task.id)

    use_symlink = False
    if source_type == "mount":
        if not source_path:
            raise HTTPException(status_code=400, detail="source_path is required for mount import")
        source = resolve_mydataset_path(source_path)
        validate_dataset_has_images(source)
        use_symlink = True
        images_source = resolve_images_source(source)
        link_or_copy_tree(images_source, task_dir / "images", use_symlink=True)
        annos_path = find_annos_path(source)
        if annos_path:
            shutil.copy2(annos_path, task_dir / "annos.json")
        else:
            write_json_atomic(task_dir / "annos.json", [])
    elif file is not None and file.filename:
        with tempfile.NamedTemporaryFile(delete=False, suffix=".zip") as tmp:
            content = await file.read()
            tmp.write(content)
            temp_path = Path(tmp.name)
        try:
            with zipfile.ZipFile(temp_path, "r") as zf:
                safe_extract_zip(zf, task_dir)
            cleanup_junk_files(task_dir)
        finally:
            temp_path.unlink(missing_ok=True)
        normalize_task_dataset(task_dir)
    elif source_path:
        source = resolve_mydataset_path(source_path)
        validate_dataset_has_images(source)
        use_symlink = True
        images_source = resolve_images_source(source)
        link_or_copy_tree(images_source, task_dir / "images", use_symlink=True)
        annos_path = find_annos_path(source)
        if annos_path:
            shutil.copy2(annos_path, task_dir / "annos.json")
        else:
            write_json_atomic(task_dir / "annos.json", [])
    else:
        raise HTTPException(status_code=400, detail="Import source is required")

    images_dir = task_dir / "images"
    image_names = get_sorted_image_names(images_dir)
    if not image_names:
        db.delete(task)
        db.commit()
        if task_dir.exists():
            shutil.rmtree(task_dir, ignore_errors=True)
        raise HTTPException(status_code=400, detail="No images found in imported dataset")

    all_annos = load_annotations(task_dir / "annos.json")
    populate_jobs_from_images(db, task, task_dir, image_names, all_annos, chunk_size, use_symlink=use_symlink)

    logger.info(
        "Import: task=%d name=%s by=%s source_type=%s source_path=%s symlink=%s chunk_size=%d images=%d jobs=%d",
        task.id,
        task.name,
        user.username,
        source_type,
        source_path,
        use_symlink,
        chunk_size,
        len(image_names),
        task.job_num,
    )
    db.refresh(task)
    return TaskOut.model_validate(task)


@app.post("/api/tasks/{task_id}/import-labels")
async def import_labels(
    task_id: int,
    file: UploadFile = File(...),
    user: User = Depends(get_current_user_dep),
    db: Session = Depends(get_db),
):
    require_role(user, "admin")
    task = db.query(Task).filter(Task.id == task_id).first()
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")

    labels = await extract_labels_from_upload(file)
    labels_by_filename = {item_filename(item): item for item in labels}

    task_dir = ensure_task_dir(task_id)
    jobs = db.query(Job).filter(Job.task_id == task_id).all()

    total_updated = 0
    for job in jobs:
        job_dir = ensure_job_dir(task_id, job.id)
        job_annos = get_job_annotations(task_id, job.id)
        job_annos, updated = merge_labels_into_annos(job_annos, labels_by_filename, job_dir / "images")
        if updated:
            # Đăng ký luôn class trong file import vào bảng Label (chuẩn hóa
            # case-insensitive) — nếu không, class có trong bbox nhưng không
            # bao giờ xuất hiện ở danh sách gợi ý/chip màu (mục 8, 12 offer.md).
            for item in job_annos:
                for box in item.get("bboxes", []):
                    raw_class = box.get("class")
                    if raw_class:
                        box["class"] = resolve_label_name(db, task_id, raw_class)
            write_json_atomic(job_dir / "annos.json", job_annos)
            total_updated += updated

    task_annos = get_task_annotations(task_id)
    task_annos, _ = merge_labels_into_annos(task_annos, labels_by_filename, task_dir / "images")
    write_json_atomic(task_dir / "annos.json", task_annos)

    if total_updated == 0:
        raise HTTPException(
            status_code=400,
            detail="Không có ảnh nào trong task khớp với path/filename trong file labels",
        )

    task.last_update = datetime.utcnow()
    db.commit()

    logger.info("Import labels: task=%d by=%s updated_images=%d", task_id, user.username, total_updated)
    return {"ok": True, "updated_images": total_updated}


@app.post("/api/tasks/{task_id}/jobs", response_model=JobOut)
def create_job(
    task_id: int,
    assignee_username: Optional[str] = None,
    user: User = Depends(get_current_user_dep),
    db: Session = Depends(get_db),
):
    require_role(user, "admin")
    task = db.query(Task).filter(Task.id == task_id).first()
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    job = Job(task_id=task_id, state="Annotation", action="New")
    if assignee_username:
        assignee = validate_annotator_assignee(db, assignee_username)
        set_job_annotator_assignee(job, assignee.username)
    db.add(job)
    db.commit()
    db.refresh(job)
    task.job_num = (task.job_num or 0) + 1
    db.commit()
    ensure_job_dir(task_id, job.id)
    job_dir = ensure_job_dir(task_id, job.id)
    write_json_atomic(job_dir / "annos.json", [])
    return JobOut.model_validate(job)


@app.get("/api/tasks/{task_id}/jobs", response_model=list[JobOut])
def list_jobs_for_task(task_id: int, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    query = db.query(Job).filter(Job.task_id == task_id)
    if user.role == "annotator":
        query = query.filter(Job.assignee_username == user.username)
    elif user.role == "reviewer":
        supervised = get_supervised_usernames(user, db)
        query = query.filter(Job.assignee_username.in_(supervised + [user.username]))
    jobs = query.order_by(Job.id).all()
    changed = False
    for job in jobs:
        if maybe_clear_stale_lock(job, db):
            changed = True
    if changed:
        db.commit()
    return [JobOut.model_validate(j) for j in jobs]


@app.get("/api/jobs", response_model=list[JobOut])
def list_jobs(user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    if user.role == "admin":
        jobs = db.query(Job).order_by(Job.id).all()
    else:
        filter_clause = get_scope_filter(user, db)
        jobs = (
            db.query(Job).filter(filter_clause).order_by(Job.id).all()
            if filter_clause is not None
            else []
        )
    changed = False
    for job in jobs:
        if maybe_clear_stale_lock(job, db):
            changed = True
    if changed:
        db.commit()
    return [JobOut.model_validate(j) for j in jobs]


@app.patch("/api/jobs/{job_id}", response_model=JobOut)
def update_job(job_id: int, payload: JobAssigneeUpdate, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    require_role(user, "admin")
    job = db.query(Job).filter(Job.id == job_id).first()
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    assignee = validate_annotator_assignee(db, payload.assignee_username)
    set_job_annotator_assignee(job, assignee.username)
    job.last_update = datetime.utcnow()
    db.commit()
    db.refresh(job)
    logger.info("Update assignee: job=%d assignee=%s by=%s", job_id, payload.assignee_username, user.username)
    return JobOut.model_validate(job)


@app.get("/api/jobs/{job_id}", response_model=JobDetail)
def get_job(job_id: int, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    job = db.query(Job).filter(Job.id == job_id).first()
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    if not user_can_access_job(user, job, db):
        raise HTTPException(status_code=403, detail="Forbidden")
    if maybe_clear_stale_lock(job, db):
        db.commit()
    task = db.query(Task).filter(Task.id == job.task_id).first()
    images = get_job_image_files(task.id, job.id)
    # Auto-initialize annotations for images
    annotations = ensure_annotations_for_images(task.id, job.id)
    return JobDetail(job=JobOut.model_validate(job), task=TaskOut.model_validate(task), images=images, annotations=[AnnotationItem(**a) for a in annotations])


@app.post("/api/jobs/{job_id}/open")
def acquire_lock(job_id: int, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    """Thử giành quyền chỉnh sửa (lock) cho Job này — CHỈ khóa đúng Job đó,
    không ảnh hưởng các Job khác cùng Task.

    Khác với trước đây: KHÔNG raise lỗi khi bị người khác giữ lock nữa. Việc
    mở Job để xem (đổi ảnh, xem annotation) luôn được phép; chỉ có quyền
    CHỈNH SỬA/LƯU là bị khóa (frontend hiển thị chế độ chỉ xem, và
    save_annotations bên dưới cũng chặn lưu nếu không phải người giữ lock).
    Trả về acquired=False kèm locked_by để frontend biết ai đang giữ.
    """
    job = db.query(Job).filter(Job.id == job_id).first()
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    if not user_can_access_job(user, job, db):
        raise HTTPException(status_code=403, detail="Forbidden")

    maybe_clear_stale_lock(job, db)

    # Ưu tiên giành lock: tài khoản đã TẠO Task này luôn giành được lock ngay,
    # kể cả khi người khác (kể cả Admin khác) đang giữ — không hỏi/xác nhận gì.
    # Ngoài Creator ra, ai khác (Reviewer/Annotator/Admin khác) đều bình đẳng:
    # nếu lock chưa hết hạn (xem JOB_LOCK_TIMEOUT_MINUTES) thì phải đợi.
    is_creator = is_task_creator(user, job, db)
    if (
        job.is_locked
        and job.locked_by != user.username
        and not is_creator
        and not is_lock_stale(job)
    ):
        logger.info("Lock busy: job=%d requested_by=%s held_by=%s", job_id, user.username, job.locked_by)
        return {"ok": True, "acquired": False, "locked_by": job.locked_by}

    job.is_locked = True
    job.locked_by = user.username
    job.lock_acquired_at = datetime.utcnow()
    db.commit()
    logger.info("Lock acquired: job=%d by=%s creator_priority=%s", job_id, user.username, is_creator)
    return {"ok": True, "acquired": True, "locked_by": job.locked_by}


@app.post("/api/jobs/{job_id}/unlock")
def release_lock(job_id: int, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    job = db.query(Job).filter(Job.id == job_id).first()
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if job.is_locked and job.locked_by != user.username and user.role != "admin":
        raise HTTPException(status_code=403, detail="Forbidden")

    job.is_locked = False
    job.locked_by = None
    job.lock_acquired_at = None
    db.commit()
    logger.info("Unlock: job=%d by=%s", job_id, user.username)
    return {"ok": True}


@app.get("/api/jobs/{job_id}/annotations")
def get_annotations(job_id: int, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    job = db.query(Job).filter(Job.id == job_id).first()
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    if not user_can_access_job(user, job, db):
        raise HTTPException(status_code=403, detail="Forbidden")
    task = db.query(Task).filter(Task.id == job.task_id).first()
    return get_job_annotations(task.id, job.id)


@app.post("/api/jobs/{job_id}/annotations")
def save_annotations(job_id: int, payload: list[AnnotationItem], user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    job = db.query(Job).filter(Job.id == job_id).first()
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    if not user_can_access_job(user, job, db):
        raise HTTPException(status_code=403, detail="Forbidden")
    # Chặn cứng ở backend (không chỉ ẩn nút ở frontend): nếu job đang bị người
    # khác giữ lock hợp lệ (chưa hết hạn) và mình không phải chủ Task, không
    # cho lưu — tránh 2 người cùng sửa 1 job đè dữ liệu của nhau.
    is_creator = is_task_creator(user, job, db)
    if (
        job.is_locked
        and job.locked_by != user.username
        and not is_creator
        and not is_lock_stale(job)
    ):
        raise HTTPException(status_code=409, detail=f"Job đang được {job.locked_by} chỉnh sửa. Không thể lưu.")
    task = db.query(Task).filter(Task.id == job.task_id).first()
    job_dir = ensure_job_dir(task.id, job.id)
    write_json_atomic(
        job_dir / "annos.json",
        [item.model_dump(by_alias=True) for item in payload],
    )
    job.action = "In Progress"
    job.last_update = datetime.utcnow()
    # Đang lưu tức là đang thực sự hoạt động trên Job — gia hạn lock theo lần
    # sửa cuối, tránh lock tự hết hạn (JOB_LOCK_TIMEOUT_MINUTES) ngay giữa lúc
    # người dùng vẫn đang làm việc bình thường.
    if job.is_locked and job.locked_by == user.username:
        job.lock_acquired_at = datetime.utcnow()
    db.commit()
    logger.info("Save annotation: job=%d by=%s", job_id, user.username)
    return {"ok": True}


@app.get("/api/tasks/{task_id}/labels", response_model=list[LabelOut])
def list_labels(task_id: int, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    task = db.query(Task).filter(Task.id == task_id).first()
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    labels = db.query(Label).filter(Label.task_id == task_id).order_by(Label.name).all()
    return [LabelOut.model_validate(label) for label in labels]


@app.post("/api/tasks/{task_id}/labels/resolve", response_model=LabelResolveResponse)
def resolve_label(
    task_id: int,
    payload: LabelResolveRequest,
    user: User = Depends(get_current_user_dep),
    db: Session = Depends(get_db),
):
    """Chuẩn hóa tên class theo danh sách nhãn đã có trong Task (mục 8, 12 offer.md)."""
    task = db.query(Task).filter(Task.id == task_id).first()
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    canonical = resolve_label_name(db, task_id, payload.name)
    if canonical is None:
        raise HTTPException(status_code=400, detail="Class name is required")
    return LabelResolveResponse(name=canonical)


@app.delete("/api/tasks/{task_id}/labels")
def delete_label(
    task_id: int,
    name: str = Query(..., min_length=1),
    user: User = Depends(get_current_user_dep),
    db: Session = Depends(get_db),
):
    """Xóa nhãn khỏi Task nếu chưa có bbox nào dùng (quét mọi job trong task)."""
    task = db.query(Task).filter(Task.id == task_id).first()
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    if not user_can_access_task(user, task, db):
        raise HTTPException(status_code=403, detail="Forbidden")

    label_name = name.strip()
    label = (
        db.query(Label)
        .filter(Label.task_id == task_id, func.lower(Label.name) == label_name.lower())
        .first()
    )
    if label is None:
        raise HTTPException(status_code=404, detail="Label not found")

    usages = collect_label_usages(task, label.name, db)
    if usages:
        raise HTTPException(
            status_code=409,
            detail={
                "message": f'Nhãn "{label.name}" đang được dùng trong {len(usages)} ảnh',
                "usages": [usage.model_dump() for usage in usages],
            },
        )

    db.delete(label)
    db.commit()
    logger.info("Delete label: task=%d name=%s by=%s", task_id, label.name, user.username)
    return {"ok": True, "name": label.name}


@app.post("/api/jobs/{job_id}/transition")
def transition_job(job_id: int, action: str, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    job = db.query(Job).filter(Job.id == job_id).first()
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    if not user_can_access_job(user, job, db):
        raise HTTPException(status_code=403, detail="Forbidden")
    is_creator = is_task_creator(user, job, db)
    if (
        job.is_locked
        and job.locked_by != user.username
        and not is_creator
        and not is_lock_stale(job)
    ):
        raise HTTPException(status_code=409, detail=f"Job đang được {job.locked_by} chỉnh sửa. Không thể chuyển trạng thái.")

    old_state = job.state

    # Admin acts as the current annotator/reviewer depending on job state.
    if user.role == "admin":
        apply_admin_transition(job, action, db)
        job.last_update = datetime.utcnow()
        db.commit()
        logger.info("Transition: job=%d %s->%s action=%s by=%s", job_id, old_state, job.state, action, user.username)
        return {"ok": True, "state": job.state, "assignee_username": job.assignee_username}

    if job.state == "Annotation" and action == "Completed" and user.role == "annotator":
        job.state = "Review"
        job.action = "Completed"
        job.last_annotator_username = user.username
        job.assignee_username = user.supervisor_username
        job.last_update = datetime.utcnow()
        db.commit()
        logger.info("Transition: job=%d %s->%s action=%s by=%s", job_id, old_state, job.state, action, user.username)
        return {"ok": True, "state": job.state, "assignee_username": job.assignee_username}

    if job.state == "Annotation" and action == "Rejected" and user.role == "annotator":
        job.state = "Annotation"
        job.action = "Rejected"
        job.last_annotator_username = user.username
        job.assignee_username = user.username
        job.last_update = datetime.utcnow()
        db.commit()
        return {"ok": True, "state": job.state, "assignee_username": job.assignee_username}

    if job.state == "Review" and action == "Completed" and user.role == "reviewer":
        job.state = "Done"
        job.action = "Completed"
        job.assignee_username = "admin"
        job.last_update = datetime.utcnow()
        db.commit()
        logger.info("Transition: job=%d %s->%s action=%s by=%s", job_id, old_state, job.state, action, user.username)
        return {"ok": True, "state": job.state, "assignee_username": job.assignee_username}

    if job.state == "Review" and action == "Rejected" and user.role == "reviewer":
        target = get_job_last_annotator(job)
        job.state = "Annotation"
        job.action = "Rejected"
        job.assignee_username = target or job.assignee_username
        job.last_update = datetime.utcnow()
        db.commit()
        logger.info("Transition: job=%d %s->%s action=%s by=%s", job_id, old_state, job.state, action, user.username)
        return {"ok": True, "state": job.state, "assignee_username": job.assignee_username}

    raise HTTPException(status_code=400, detail="Invalid transition")


@app.get("/api/jobs/{job_id}/image/{filename}")
def get_image(job_id: int, filename: str, user: User = Depends(get_current_user_dep), db: Session = Depends(get_db)):
    job = db.query(Job).filter(Job.id == job_id).first()
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    if not user_can_access_job(user, job, db):
        raise HTTPException(status_code=403, detail="Forbidden")
    task = db.query(Task).filter(Task.id == job.task_id).first()
    path = Path(DATA_ROOT) / "tasks" / str(task.id) / "jobs" / str(job.id) / "images" / filename
    if not path.exists():
        raise HTTPException(status_code=404, detail="Image not found")
    return FileResponse(path)


def filter_visible_boxes(annos: list) -> list:
    """Chỉ giữ bbox có visible != false — dùng cho export visible."""
    filtered = []
    for item in annos:
        item_copy = dict(item)
        boxes = item.get("bboxes") or []
        item_copy["bboxes"] = [b for b in boxes if b.get("visible") is not False]
        filtered.append(item_copy)
    return filtered


def filter_invisible_boxes(annos: list) -> list:
    """Chỉ giữ bbox có visible == false — dùng cho export invisible."""
    filtered = []
    for item in annos:
        item_copy = dict(item)
        boxes = item.get("bboxes") or []
        item_copy["bboxes"] = [b for b in boxes if b.get("visible") is False]
        filtered.append(item_copy)
    return filtered


def apply_box_export_filter(annos: list, visible_only: bool, invisible_only: bool) -> list:
    if visible_only and invisible_only:
        raise HTTPException(status_code=400, detail="Cannot use visible_only and invisible_only together")
    if visible_only:
        return filter_visible_boxes(annos)
    if invisible_only:
        return filter_invisible_boxes(annos)
    return annos


@app.get("/api/tasks/{task_id}/export")
def export_task(
    task_id: int,
    include_images: bool = True,
    visible_only: bool = False,
    invisible_only: bool = False,
    user: User = Depends(get_current_user_dep),
    db: Session = Depends(get_db),
):
    require_role(user, "admin")
    task_dir = Path(DATA_ROOT) / "tasks" / str(task_id)
    if not task_dir.exists():
        raise HTTPException(status_code=404, detail="Task not found")

    annos = apply_box_export_filter(
        get_task_annotations_from_jobs(db, task_id),
        visible_only,
        invisible_only,
    )

    bytes_io = io.BytesIO()
    with zipfile.ZipFile(bytes_io, "w", zipfile.ZIP_DEFLATED) as zf:
        if include_images and (task_dir / "images").is_dir():
            for path in (task_dir / "images").iterdir():
                if path.is_file():
                    zf.write(path, Path("images") / path.name)
        zf.writestr("annos.json", json.dumps(annos, indent=2))
    bytes_io.seek(0)
    logger.info(
        "Export task: task=%d by=%s include_images=%s visible_only=%s invisible_only=%s",
        task_id,
        user.username,
        include_images,
        visible_only,
        invisible_only,
    )
    return StreamingResponse(bytes_io, media_type="application/zip", headers={"Content-Disposition": f"attachment; filename=task_{task_id}.zip"})


@app.get("/api/tasks/{task_id}/export-jobs")
def export_jobs(
    task_id: int,
    job_ids: str,
    include_images: bool = True,
    visible_only: bool = False,
    invisible_only: bool = False,
    user: User = Depends(get_current_user_dep),
    db: Session = Depends(get_db),
):
    """Export ZIP gộp các job được chọn (annos.json + images/), giống export task."""
    require_role(user, "admin")
    task_dir = Path(DATA_ROOT) / "tasks" / str(task_id)
    if not task_dir.exists():
        raise HTTPException(status_code=404, detail="Task not found")

    try:
        id_list = sorted({int(x.strip()) for x in job_ids.split(",") if x.strip()})
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid job_ids") from exc
    if not id_list:
        raise HTTPException(status_code=400, detail="No jobs selected")

    jobs = db.query(Job).filter(Job.task_id == task_id, Job.id.in_(id_list)).all()
    if len(jobs) != len(id_list):
        raise HTTPException(status_code=400, detail="One or more jobs not found in this task")

    merged: list = []
    for job in sorted(jobs, key=lambda j: j.id):
        annos = get_job_annotations(task_id, job.id)
        merged.extend(apply_box_export_filter(annos, visible_only, invisible_only))

    bytes_io = io.BytesIO()
    with zipfile.ZipFile(bytes_io, "w", zipfile.ZIP_DEFLATED) as zf:
        if include_images:
            for job in sorted(jobs, key=lambda j: j.id):
                images_dir = task_dir / "jobs" / str(job.id) / "images"
                if images_dir.is_dir():
                    for path in images_dir.iterdir():
                        if path.is_file():
                            zf.write(path, Path("images") / path.name)
        zf.writestr("annos.json", json.dumps(merged, indent=2))
    bytes_io.seek(0)
    logger.info(
        "Export jobs: task=%d jobs=%s by=%s include_images=%s visible_only=%s invisible_only=%s",
        task_id,
        id_list,
        user.username,
        include_images,
        visible_only,
        invisible_only,
    )
    return StreamingResponse(
        bytes_io,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename=task_{task_id}_jobs.zip"},
    )


@app.get("/api/jobs/{job_id}/export")
def export_job(
    job_id: int,
    include_images: bool = True,
    visible_only: bool = False,
    invisible_only: bool = False,
    user: User = Depends(get_current_user_dep),
    db: Session = Depends(get_db),
):
    # Chỉ Admin được export (job lẫn task) — Reviewer/Annotator không được phép
    # tải dữ liệu ra ngoài dưới bất kỳ hình thức nào.
    require_role(user, "admin")
    job = db.query(Job).filter(Job.id == job_id).first()
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    job_dir = Path(DATA_ROOT) / "tasks" / str(job.task_id) / "jobs" / str(job.id)
    if not job_dir.exists():
        raise HTTPException(status_code=404, detail="Job folder not found")

    annos = apply_box_export_filter(
        get_job_annotations(job.task_id, job.id),
        visible_only,
        invisible_only,
    )

    bytes_io = io.BytesIO()
    with zipfile.ZipFile(bytes_io, "w", zipfile.ZIP_DEFLATED) as zf:
        if include_images and (job_dir / "images").is_dir():
            for path in (job_dir / "images").iterdir():
                if path.is_file():
                    zf.write(path, Path("images") / path.name)
        zf.writestr("annos.json", json.dumps(annos, indent=2))
    bytes_io.seek(0)
    logger.info(
        "Export job: job=%d by=%s include_images=%s visible_only=%s invisible_only=%s",
        job_id,
        user.username,
        include_images,
        visible_only,
        invisible_only,
    )
    return StreamingResponse(bytes_io, media_type="application/zip", headers={"Content-Disposition": f"attachment; filename=job_{job_id}.zip"})
