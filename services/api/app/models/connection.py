from __future__ import annotations

from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.time import utcnow
from app.db.base import Base, new_id


class DbConnection(Base):
    __tablename__ = "db_connections"
    __table_args__ = (
        UniqueConstraint("workspace_id", "display_name"),
        Index("ix_db_connections_workspace_id", "workspace_id"),
        CheckConstraint("status IN ('healthy', 'unreachable', 'unknown')", name="status"),
        CheckConstraint("dialect = 'postgres'", name="dialect"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    display_name: Mapped[str] = mapped_column(String(120), nullable=False)
    dialect: Mapped[str] = mapped_column(String(16), nullable=False, default="postgres", server_default="postgres")
    target_key: Mapped[str] = mapped_column(String(64), nullable=False)
    # Fernet-encrypted *reference* (for example "env:TARGET_*"); never a password.
    encrypted_secret_ref: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="unknown", server_default="unknown")
    last_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class SchemaSnapshot(Base):
    __tablename__ = "schema_snapshots"
    __table_args__ = (
        UniqueConstraint("connection_id", "version"),
        Index("ix_schema_snapshots_connection_id_captured_at", "connection_id", "captured_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    connection_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("db_connections.id", ondelete="CASCADE"), nullable=False
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    captured_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    schema_json_hash: Mapped[str] = mapped_column(String(80), nullable=False)
    schema_json: Mapped[list] = mapped_column(JSONB, nullable=False)
    table_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    column_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
