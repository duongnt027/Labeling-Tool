from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel, ConfigDict, Field


class UserCreate(BaseModel):
    username: str
    password: str
    role: str = "annotator"
    supervisor_username: Optional[str] = None


class UserUpdate(BaseModel):
    password: Optional[str] = None
    role: Optional[str] = None
    supervisor_username: Optional[str] = None


class UserOut(BaseModel):
    username: str
    role: str
    supervisor_username: Optional[str]
    created_at: datetime

    class Config:
        from_attributes = True


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


class TaskCreate(BaseModel):
    name: str


class TaskUpdate(BaseModel):
    name: str


class TaskOut(BaseModel):
    id: int
    name: str
    job_num: int
    created_time: datetime
    last_update: datetime

    class Config:
        from_attributes = True


class JobOut(BaseModel):
    id: int
    task_id: int
    assignee_username: Optional[str]
    last_annotator_username: Optional[str]
    state: str
    action: str
    last_update: datetime
    is_locked: bool
    locked_by: Optional[str]

    class Config:
        from_attributes = True


class JobAssigneeUpdate(BaseModel):
    assignee_username: str


class BoxItem(BaseModel):
    """Một vật thể trong ảnh. Luôn có bbox (x,y,w,h); caption/ocr/class/segment
    đều optional và có thể tồn tại đồng thời (mục 5 offer.md)."""

    model_config = ConfigDict(populate_by_name=True)

    id: int
    x: float
    y: float
    w: float
    h: float
    caption: Optional[str] = ""
    ocr: Optional[str] = ""
    class_: Optional[str] = Field(default=None, alias="class")
    segment: List[List[float]] = Field(default_factory=list)
    visible: Optional[bool] = True


class AnnotationItem(BaseModel):
    id: int
    path: str
    caption: Optional[str] = None
    bboxes: List[BoxItem] = Field(default_factory=list)


class JobDetail(BaseModel):
    job: JobOut
    task: TaskOut
    images: List[str]
    annotations: List[AnnotationItem]


class MountDatasetOut(BaseModel):
    name: str
    relative_path: str
    image_count: int
    has_annos: bool


class MountDatasetsResponse(BaseModel):
    container_path: str
    host_path_hint: str
    datasets: List[MountDatasetOut]


class LabelOut(BaseModel):
    id: int
    task_id: int
    name: str

    class Config:
        from_attributes = True


class LabelResolveRequest(BaseModel):
    name: str


class LabelResolveResponse(BaseModel):
    name: str


class LabelUsageOut(BaseModel):
    filename: str
    job_id: int
    task_id: int
    task_name: str
