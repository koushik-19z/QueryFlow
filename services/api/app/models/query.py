from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.time import utcnow
from app.db.base import Base, new_id


class QueryDraft(Base):
    __tablename__ = "query_drafts"
    __table_args__ = (
        Index("ix_query_drafts_workspace_id_created_at", "workspace_id", "created_at"),
        Index("ix_query_drafts_user_id_created_at", "user_id", "created_at"),
        Index("ix_query_drafts_conversation_id", "conversation_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    connection_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("db_connections.id", ondelete="SET NULL"), nullable=True
    )
    user_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    conversation_id: Mapped[str] = mapped_column(String(36), nullable=False, default=new_id)
    parent_draft_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("query_drafts.id", ondelete="SET NULL"), nullable=True
    )
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="ai", server_default="ai")
    prompt: Mapped[str] = mapped_column(Text, nullable=False, default="")
    sql_text: Mapped[str | None] = mapped_column(Text, nullable=True)  # validated SQL only
    candidate_sql: Mapped[str | None] = mapped_column(Text, nullable=True)
    dialect: Mapped[str] = mapped_column(String(16), nullable=False, default="postgres", server_default="postgres")
    mode: Mapped[str] = mapped_column(String(32), nullable=False, default="read_only", server_default="read_only")
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="ready")
    validation_state: Mapped[str] = mapped_column(String(32), nullable=False, default="skipped")
    response_json: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    model_name: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    prompt_version: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    latency_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    input_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    output_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class QueryRun(Base):
    __tablename__ = "query_runs"
    __table_args__ = (
        Index("ix_query_runs_workspace_id_created_at", "workspace_id", "created_at"),
        Index("ix_query_runs_actor_id_created_at", "actor_id", "created_at"),
        Index("ix_query_runs_status", "status"),
        Index("ix_query_runs_query_hash", "query_hash"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    connection_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("db_connections.id", ondelete="SET NULL"), nullable=True
    )
    draft_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("query_drafts.id", ondelete="SET NULL"), nullable=True
    )
    approval_id: Mapped[str | None] = mapped_column(String(36), nullable=True)  # no FK (avoids a cycle)
    actor_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    run_type: Mapped[str] = mapped_column(String(16), nullable=False)
    source: Mapped[str] = mapped_column(String(32), nullable=False)
    statement_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    sql_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    query_hash: Mapped[str] = mapped_column(String(80), nullable=False)
    prompt: Mapped[str | None] = mapped_column(Text, nullable=True)
    tables_used: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    column_names: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    row_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    truncated: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    truncation_reason: Mapped[str | None] = mapped_column(String(32), nullable=True)
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    policy_json: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class SavedQuery(Base):
    __tablename__ = "saved_queries"
    __table_args__ = (
        UniqueConstraint("workspace_id", "name"),
        Index("ix_saved_queries_workspace_id", "workspace_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    connection_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("db_connections.id", ondelete="SET NULL"), nullable=True
    )
    owner_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    sql_text: Mapped[str] = mapped_column(Text, nullable=False)
    tags: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )
