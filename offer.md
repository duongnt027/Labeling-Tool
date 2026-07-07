# Image Captioning Web Application - Software Requirements Specification

## 1. Overview

Xây dựng một web application phục vụ tác vụ **Image Captioning** có khả năng **self-host** bằng Docker.

Mục tiêu của hệ thống là thay thế Label Studio cho tác vụ image captioning, hỗ trợ quản lý user, task, job và workflow Annotation → Review → Done.

UI và trải nghiệm người dùng tham khảo Label Studio nhưng chỉ tập trung vào tác vụ Image Captioning.

---

# 2. Technology Requirements

Không bắt buộc framework.

Ưu tiên:

- Frontend: React + Vite
- Backend: FastAPI
- Database: PostgreSQL
- Docker Compose để triển khai

Project phải có thể chạy bằng:

```bash
docker compose up -d
```

Không cần nginx.

Backend expose API trực tiếp.

---

# 3. Project Structure

```
project/

backend/

frontend/

data/

docker-compose.yml

.env
```

Trong đó

```
data/

task_1/

job_1/

images/

annos.json

job_2/

...

task_2/

...
```

---

# 4. Dataset Format

## Job

```
job/

images/

000001.jpg

000002.jpg

annos.json
```

Export Job sẽ xuất đúng format này.

---

## Task

Export Task

```
task/

images/

000001.jpg

000002.jpg

...

annos.json
```

Toàn bộ ảnh của các Job được gom vào cùng thư mục images.

annos.json chứa annotation của toàn Task.

Image ID phải là duy nhất trong Task.

---

## ZIP Import

Cho phép import

```
dataset.zip

images/

annos.json
```

Nếu chỉ có

```
images/
```

thì tự tạo annos.json rỗng.

---

# 5. Annotation Format

Một Job có thể dùng đồng thời nhiều tool: Image Caption, Bbox, Segment, và các thao tác OCR/Caption/Class trên bbox (xem mục 12). Tất cả các tool này cùng thao tác trên một cấu trúc dữ liệu duy nhất bên dưới, annos.json.

annos.json

```json
[
  {
    "id": 1,
    "path": "/dataset/task_1/job_1/images/000001.jpg",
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

Field cấp Image

- `id`: định danh duy nhất trong phạm vi Task.
- `path`: đường dẫn ảnh, lưu theo đường dẫn tuyệt đối trong container (theo cấu trúc mount ở mục 6), ví dụ `/dataset/task_1/job_1/images/000001.jpg`. Dùng path (thay vì chỉ filename) để tránh nhầm lẫn ảnh khi gộp annotation của nhiều Job vào Task, hoặc khi import/export. Khi export Job/Export Task, `path` trong annos.json được ghi lại đúng theo vị trí ảnh trong bộ export đó.
- `caption`: caption của ảnh, chỉ có 1 caption cho mỗi ảnh.
- `bboxes`: danh sách các đối tượng (vật thể) được annotate trên ảnh.

Field của mỗi phần tử trong `bboxes`

- `id`: định danh duy nhất trong phạm vi ảnh.
- `x, y, w, h`: tọa độ bounding box, normalized (0~1). Mọi vật thể đều có bbox; nếu vật thể được vẽ bằng tool Segment trước, `x,y,w,h` sẽ tự động được tính từ bounding box của `segment` (xem mục 12).
- `caption`: caption mô tả vật thể, gán qua thao tác "Caption" trên context menu của bbox. Có thể để trống nếu chưa nhập.
- `ocr`: text nhận dạng/nhập cho vật thể, gán qua thao tác "OCR" trên context menu của bbox. Có thể để trống nếu chưa nhập.
- `class`: nhãn (label) của vật thể, gán qua thao tác "Class" trên context menu của bbox (xem mục 12 về cơ chế chuẩn hóa nhãn). `null`/rỗng nếu chưa gán class.
- `segment`: danh sách điểm đa giác `[[x, y], ...]`, normalized (0~1) (dùng bởi tool "Segment"). Mảng rỗng nếu vật thể chỉ có bbox, không có segment.

Yêu cầu

- Một bbox có thể có đồng thời `caption`, `ocr`, `class`, `segment` — không bắt buộc phải đầy đủ tất cả, tất cả đều optional ngoại trừ tọa độ bbox.
- Tọa độ (bbox và segment) lưu theo normalized (0~1).
- `id` của image phải duy nhất trong Task; `id` của bbox phải duy nhất trong phạm vi ảnh.
- `class` được chuẩn hóa (normalize) theo danh sách nhãn đã tồn tại trong Task (xem mục 8 — bảng `Label`, và mục 12).

---

# 6. Mount Dataset

Docker phải hỗ trợ mount dữ liệu từ máy host.

Ví dụ

```
volumes:

- /mnt/dataset:/dataset
```

Thư mục mount cần quyền Read/Write.

---

# 7. User Roles

"User" là tên gọi chung cho tài khoản trong hệ thống, bao gồm cả Reviewer và Annotator. Có 3 role.

## Admin

Toàn quyền.

Có thể

- quản lý user (tạo/sửa/xóa Reviewer, Annotator)
- tạo task
- tạo job
- import/export
- mở mọi job
- override lock
- review
- annotation

---

## Reviewer

Mỗi Reviewer được Admin gán quản lý một vài Annotator (thông qua `supervisor_username` của Annotator).

Có thể

- annotation
- review
- save
- đổi action
- chỉ nhìn thấy Job của các Annotator mình quản lý

---

## Annotator

(Trước đây gọi là "User" — nay đổi tên để tránh trùng với tên gọi chung "user" ở trên)

Mỗi Annotator được Admin gán một vài Job.

Có thể

- annotation
- save
- đổi action
- chỉ nhìn thấy Job được giao

---

# 8. Database

Sử dụng PostgreSQL.

## User

Bảng `users` dùng chung cho cả 3 role (Admin, Reviewer, Annotator), phân biệt bằng field `role`.

```
username

password

role            # admin | reviewer | annotator

supervisor_username
```

supervisor_username

- Annotator → Reviewer
- Reviewer → Admin
- Admin → null

---

## Task

```
id

name

job_num

created_time

last_update
```

---

## Job

```
id

task_id

assignee_username

last_annotator_username

state

action

last_update
```

`assignee_username`: người đang thực sự cần xử lý Job ở State/Action hiện tại (Annotator khi ở Annotation, Reviewer khi ở Review, Admin khi ở Done).

`last_annotator_username`: Annotator gần nhất được gán vào Job này. Field này chỉ được cập nhật khi Job được gán (hoặc gán lại) cho một Annotator, **không** bị thay đổi khi Job chuyển sang Reviewer/Admin trong quá trình Review/Done. Dùng để xác định đúng người nhận lại Job khi Action là Completed/Rejected từ Review hoặc Done (xem mục 9 — Workflow). Field này không cần hiển thị trên dashboard, chỉ dùng nội bộ cho logic điều phối.

Annotation (bao gồm caption, ocr, class, segment của từng bbox) không lưu trong database.

Annotation chỉ lưu trong annos.json.

---

## Label

Danh sách nhãn (class) đã từng được tạo trong phạm vi một Task, dùng để chuẩn hóa việc gán `class` cho bbox (xem mục 12).

```
id

task_id

name
```

Khi Annotator gõ tên class cho một bbox, hệ thống so khớp `name.lower()` với các Label đã có trong cùng Task:

- Nếu trùng (không phân biệt hoa/thường) → gán bbox theo đúng `name` (canonical) của Label đã tồn tại, không tạo Label trùng lặp.
- Nếu không trùng → tạo Label mới trong Task với `name` vừa nhập, rồi gán cho bbox.

Label chỉ dùng để chuẩn hóa tên nhãn, không lưu tọa độ hay gắn trực tiếp với bbox trong database — giá trị `class` thực tế của từng bbox vẫn lưu trong annos.json.

---

# 9. Workflow

State gồm

```
Annotation

Review

Done
```

Action gồm

```
New

In Progress

Completed

Rejected
```

Workflow

| Current State | Assignee | Action | Next State | Next Assignee |
|----------------|----------|---------|------------|----------------|
| Annotation | Annotator | Completed | Review | Supervisor (Reviewer) của Annotator đó |
| Annotation | Annotator | Rejected | Annotation | Annotator (giữ nguyên) |
| Review | Reviewer | Completed | Done | Admin |
| Review | Reviewer | Rejected | Annotation | `last_annotator_username` của Job |
| Done | Admin | Completed | Done | Admin |
| Done | Admin | Rejected | Annotation | `last_annotator_username` của Job |

State và Assignee được hệ thống tự động cập nhật khi Action thay đổi.

Khi Next Assignee là `last_annotator_username`, hệ thống luôn trả Job về đúng Annotator gần nhất từng được gán vào Job đó — kể cả khi Admin đã đổi assignee hiển thị của Job nhiều lần trong lúc Review. Điều này tránh trường hợp Job bị "lạc" sang một Annotator không liên quan chỉ vì assignee bị đổi giữa chừng.

Nếu Admin chủ động gán lại Job cho một Annotator khác (kể cả khi Job đang ở State Review/Done), `last_annotator_username` được cập nhật theo Annotator mới ngay tại thời điểm gán.

---

# 10. Job Lock

Mỗi Job chỉ có 1 người thao tác tại một thời điểm.

Khi user (Annotator/Reviewer/Admin) mở Job

↓

Job bị Lock.

↓

Người khác không thể mở.

↓

Admin luôn có quyền override Lock.

---

# 11. UI Layout

UI tham khảo Label Studio.

```
-------------------------------------------------------

Task / Job List

-------------------------------------------------------

Image List

Canvas

Properties

Caption Editor

-------------------------------------------------------
```

Canvas nằm giữa.

Image List bên trái.

Properties bên phải.

Caption Editor bên dưới.

Toolbar chứa các tool annotation (Image Caption, Bbox, Segment — mục 12) là một floating panel, đặt giữa bên trái của Canvas, nổi trên Canvas (không chiếm layout cố định), cho phép chọn tool bằng click hoặc bằng phím tắt (mục 13). Thao tác OCR/Caption/Class cho từng bbox được thực hiện qua context menu chuột phải hoặc phím tắt khi bbox đang được chọn, không nằm trên floating toolbar.

---

# 12. Annotation Features

Mỗi Job luôn bật đồng thời các tool bên dưới. User có thể chuyển đổi tool đang active bất kỳ lúc nào qua floating toolbar hoặc phím tắt. Tất cả cùng thao tác trên chung một danh sách `bboxes` của ảnh (mục 5).

## 1. Image Caption

Mỗi ảnh có duy nhất một caption.

Shortcut: `N`

Nếu chưa có caption

↓

Tạo caption.

Nếu đã có

↓

Focus textbox.

---

## 2. Bbox

Vẽ một bounding box thuần cho vật thể (chưa có caption/ocr/class).

Shortcut: `B`

↓

Tạo bbox mới với `x, y, w, h`; các field `caption/ocr/class` để trống, `segment` rỗng.

---

## 3. Segment

Vẽ đa giác (polygon) bao quanh vật thể.

Shortcut: `S`

↓

Mỗi lần click chuột trái (hoặc nhấn `S`) tại một vị trí sẽ thêm một điểm vào đa giác đang vẽ.

↓

Nhấn `Enter` để hoàn tất: hệ thống tự động nối điểm cuối cùng với điểm đầu tiên để đóng kín đa giác.

↓

Mỗi lần vẽ Segment luôn tạo ra một bbox mới (không gộp vào bbox đang có sẵn nào, kể cả khi đang có bbox được chọn). Field `segment` của bbox mới này lưu danh sách điểm đa giác, đồng thời `x, y, w, h` được tự động tính theo bounding box bao quanh đa giác đó.

---

## 4. Thao tác bổ sung trên Bbox (Context Menu)

Chuột phải vào một bbox để mở context menu, hiển thị các lựa chọn cùng phím tắt tương ứng (phím tắt có tác dụng ngay khi bbox đang được chọn, không bắt buộc phải mở context menu bằng chuột):

| Lựa chọn | Shortcut | Hành động |
|----------|----------|-----------|
| OCR | `O` | Hiện textbox nhập text nhận dạng, lưu vào field `ocr` của bbox. |
| Caption | `R` | Hiện textbox nhập caption mô tả vật thể, lưu vào field `caption` của bbox. |
| Class | `C` | Hiện textbox nhập tên nhãn. Xem cơ chế chuẩn hóa bên dưới. |

### Chuẩn hóa Class

Khi nhập tên class cho bbox:

- Hệ thống so khớp không phân biệt hoa/thường (`class.lower()`) với danh sách Label đã có trong Task (bảng `Label`, mục 8).
- Nếu đã tồn tại nhãn trùng → tự động chuẩn hóa, gán bbox theo đúng tên (canonical) của Label đã có, tránh tạo 2 nhãn khác nhau chỉ vì khác hoa/thường.
- Nếu chưa tồn tại → tạo Label mới trong Task và gán cho bbox.

Caption và OCR của bbox chỉ hiển thị khi hover hoặc chọn bbox.

---

# 13. Keyboard Shortcuts

Phím tắt chung (khi Canvas đang Focus):

| Shortcut | Function |
|------------|----------|
| N | Tạo hoặc Focus Image Caption |
| B | Tạo Bbox thuần |
| S | Thêm điểm Segment tại vị trí con trỏ |
| Enter | Đóng đa giác Segment đang vẽ (nối điểm cuối về điểm đầu) |
| D | Ảnh trước |
| F | Ảnh sau |
| X | Xóa Bbox, Segment hoặc Caption đang được chọn |
| Ctrl + S | Save |
| Ctrl + Z | Undo |
| Ctrl + Y | Redo |
| Ctrl + Lăn chuột | Phóng to / Thu nhỏ Canvas |
| Esc | Bỏ chọn |

Phím tắt khi một Bbox đang được chọn (tương ứng context menu chuột phải, mục 12):

| Shortcut | Function |
|------------|----------|
| O | Thêm/sửa OCR cho Bbox |
| R | Thêm/sửa Caption cho Bbox |
| C | Thêm/sửa Class cho Bbox (tự chuẩn hóa theo danh sách nhãn của Task) |

Global Shortcut chỉ hoạt động khi Canvas đang được Focus.

Nếu đang Focus vào textbox thì Shortcut bị vô hiệu hóa (trừ Esc).

---

# 14. Autosave

Tự động lưu khi

- chuyển sang ảnh khác
- đổi Job

Undo/Redo vẫn hoạt động sau Autosave trong phiên làm việc hiện tại.

---

# 15. Undo / Redo

Hỗ trợ

```
Ctrl + Z

Ctrl + Y
```

Cho toàn bộ thao tác

- image caption
- bbox (tạo/caption/OCR/class)
- segment
- delete
- move
- resize

---

# 16. Task Management

Admin có thể

- tạo Task
- import dataset
- chia Job
- gán Job cho Annotator
- export Job
- export Task

Job Number là tổng số Job của Task.

---

# 17. Image Navigation

Cho phép

- Previous
- Next
- Thumbnail List

Chuyển ảnh bằng

```
D

F
```

---

# 18. Import / Export

## Import

Hỗ trợ

Folder

```
images/

annos.json
```

hoặc

ZIP

```
images/

annos.json
```

---

## Export Job

```
images/

annos.json
```

---

## Export Task

```
images/

annos.json
```

Tất cả annotation được gộp thành một annos.json.

---

# 19. Non-functional Requirements

- Self-host hoàn toàn.
- Docker Compose.
- PostgreSQL.
- Dữ liệu annotation lưu dưới dạng JSON.
- Có thể mount dataset từ máy host.
- Hỗ trợ hàng chục nghìn ảnh.
- Giao diện tối ưu cho thao tác bằng bàn phím.
- Mã nguồn rõ ràng, dễ bảo trì.
- Backend thiết kế REST API.
- Frontend và Backend tách biệt.
- Có README hướng dẫn cài đặt và chạy dự án.

# 20. Performance Requirements

Hệ thống phải được thiết kế để có khả năng mở rộng và chịu tải cao.

## Concurrent Users

- Mục tiêu: hỗ trợ tối thiểu **100 người dùng đồng thời (100 concurrent users)**.
- Kiến trúc nên cho phép mở rộng để đạt khoảng **10.000 người dùng đồng thời** bằng cách scale backend theo chiều ngang (horizontal scaling), không cần thay đổi kiến trúc ứng dụng.

## Response Time

Trong điều kiện tải thông thường:

- API thông thường: < 300 ms
- Chuyển ảnh: < 500 ms
- Lưu annotation: < 500 ms

## Backend

Backend phải:

- hỗ trợ xử lý bất đồng bộ (asynchronous)
- không block request khi đọc/ghi annotation
- hỗ trợ nhiều request đồng thời
- thread-safe

## Database

PostgreSQL phải sử dụng connection pooling.

## File Storage

Annotation được lưu dưới dạng JSON nhưng phải đảm bảo:

- ghi file an toàn (atomic write)
- không làm hỏng dữ liệu nếu nhiều request xảy ra gần như đồng thời
- không ảnh hưởng tới Job khác

## Scalability

Kiến trúc phải tách biệt Frontend và Backend.

Backend không được lưu session trong RAM của process.

Nếu cần, có thể scale nhiều Backend Container phía sau Load Balancer mà không cần sửa mã nguồn.

## Logging

Ghi log đầy đủ:

- Login
- Logout
- Import
- Export
- Save Annotation
- State Change
- Error

## Monitoring

Có endpoint:

```
GET /health
```

để kiểm tra trạng thái hệ thống.

```
200 OK
```

nếu Backend hoạt động bình thường.