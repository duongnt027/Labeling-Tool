#!/usr/bin/env sh
# Tự tính số Uvicorn worker hợp lý theo số CPU khả dụng — mặc định thận trọng
# (tối thiểu 1, tối đa 4) để không chiếm hết tài nguyên máy khi host đang chạy
# chung nhiều app/dịch vụ khác. Muốn ép cứng số worker (vd cần scale nhiều hơn
# cho vài chục+ người dùng cùng lúc), set biến môi trường UVICORN_WORKERS.
set -e

if [ -n "$UVICORN_WORKERS" ]; then
  WORKERS="$UVICORN_WORKERS"
else
  WORKERS=$(python3 -c "import os; c = os.cpu_count() or 1; print(max(1, min(4, c // 2)))")
fi

echo "[entrypoint] CPU count: $(python3 -c 'import os; print(os.cpu_count())') -> starting with $WORKERS Uvicorn worker(s)"
exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers "$WORKERS"
