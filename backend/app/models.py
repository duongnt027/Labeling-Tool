import datetime

from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import declarative_base, relationship

Base = declarative_base()


class User(Base):
    """Bảng dùng chung cho cả 3 role: admin, reviewer, annotator."""

    __tablename__ = "users"

    username = Column(String, primary_key=True, index=True)
    password_hash = Column(String, nullable=False)
    role = Column(String, default="annotator", nullable=False)
    supervisor_username = Column(String, nullable=True)
    created_at = Column(DateTime, default=datetime.datetime.utcnow)

    tasks = relationship("Task", back_populates="creator")


class Task(Base):
    __tablename__ = "tasks"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    job_num = Column(Integer, default=0, nullable=False)
    created_time = Column(DateTime, default=datetime.datetime.utcnow)
    last_update = Column(DateTime, default=datetime.datetime.utcnow, onupdate=datetime.datetime.utcnow)
    creator_username = Column(String, ForeignKey("users.username"), nullable=True)

    creator = relationship("User", back_populates="tasks")
    jobs = relationship("Job", back_populates="task", cascade="all, delete-orphan")
    labels = relationship("Label", back_populates="task", cascade="all, delete-orphan")


class Job(Base):
    __tablename__ = "jobs"

    id = Column(Integer, primary_key=True, index=True)
    task_id = Column(Integer, ForeignKey("tasks.id"), nullable=False)
    assignee_username = Column(String, nullable=True)
    # Annotator gần nhất được gán vào Job này. Không đổi khi Job chuyển cho
    # Reviewer/Admin trong lúc Review/Done — dùng để trả Job về đúng người
    # khi Action là Completed/Rejected (xem mục 9 offer.md).
    last_annotator_username = Column(String, nullable=True)
    state = Column(String, default="Annotation", nullable=False)
    action = Column(String, default="New", nullable=False)
    last_update = Column(DateTime, default=datetime.datetime.utcnow, onupdate=datetime.datetime.utcnow)
    locked_by = Column(String, nullable=True)
    lock_acquired_at = Column(DateTime, nullable=True)
    is_locked = Column(Boolean, default=False, nullable=False)

    task = relationship("Task", back_populates="jobs")


class Label(Base):
    """Danh sách nhãn (class) đã từng được tạo trong phạm vi một Task,
    dùng để chuẩn hóa việc gán `class` cho bbox."""

    __tablename__ = "labels"

    id = Column(Integer, primary_key=True, index=True)
    task_id = Column(Integer, ForeignKey("tasks.id"), nullable=False)
    name = Column(String, nullable=False)

    task = relationship("Task", back_populates="labels")
