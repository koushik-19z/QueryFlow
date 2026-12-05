from __future__ import annotations

from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.time import utcnow
from app.db.base import Base, new_id


class SandboxTable(Base):
    """Which workspace created a table in the target's ``sandbox`` schema.

    The target database is shared by every workspace that uses the same
    preconfigured target, so ownership is recorded here and the schema snapshot
    of a connection only contains the sandbox tables of its own workspace. The
    policy gate resolves every table against that snapshot, which makes another
    workspace's sandbox tables unreachable."""

    __tablename__ = "sandbox_tables"
    __table_args__ = (
        UniqueConstraint("target_key", "table_name"),
        Index("ix_sandbox_tables_workspace_id", "workspace_id"),
        CheckConstraint("source IN ('image', 'import')", name="source"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    target_key: Mapped[str] = mapped_column(String(64), nullable=False)
    table_name: Mapped[str] = mapped_column(String(63), nullable=False)
    source: Mapped[str] = mapped_column(String(16), nullable=False)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
