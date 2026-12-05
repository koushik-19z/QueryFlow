from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.time import utcnow
from app.db.base import Base, new_id


class Approval(Base):
    __tablename__ = "approvals"
    __table_args__ = (
        Index("ix_approvals_workspace_id_status_created_at", "workspace_id", "status", "created_at"),
        Index("ix_approvals_requested_by", "requested_by"),
        CheckConstraint(
            "status IN ('pending', 'executed', 'failed', 'rejected', 'cancelled', 'unknown')", name="status"
        ),
        CheckConstraint("decision IS NULL OR decision IN ('approved', 'rejected')", name="decision"),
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
    query_run_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("query_runs.id", ondelete="SET NULL"), nullable=True
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False, default="mutation", server_default="mutation")
    requested_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    purpose: Mapped[str] = mapped_column(Text, nullable=False, default="")
    statement_type: Mapped[str] = mapped_column(String(16), nullable=False)
    target_table: Mapped[str] = mapped_column(String(160), nullable=False)
    sql_text: Mapped[str] = mapped_column(Text, nullable=False)  # display SQL
    # {"mutation": MutationRequest, "parameterized_sql": str, "parameters": [...]}
    payload_json: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    mutation_hash: Mapped[str] = mapped_column(String(80), nullable=False)
    risk: Mapped[str] = mapped_column(String(16), nullable=False)
    risk_reasons: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    affected_rows_estimate: Mapped[int | None] = mapped_column(Integer, nullable=True)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending", server_default="pending")
    reviewer_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    decision: Mapped[str | None] = mapped_column(String(16), nullable=True)
    decision_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    executed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    affected_rows: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rolled_back: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
