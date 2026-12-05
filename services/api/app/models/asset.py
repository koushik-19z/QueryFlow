from __future__ import annotations

from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, DateTime, ForeignKey, Index, Integer, LargeBinary, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.time import utcnow
from app.db.base import Base, new_id


class UploadedAsset(Base):
    __tablename__ = "uploaded_assets"
    __table_args__ = (
        Index("ix_uploaded_assets_workspace_id_created_at", "workspace_id", "created_at"),
        Index("ix_uploaded_assets_retention_until", "retention_until"),
        CheckConstraint("kind IN ('image', 'import')", name="kind"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    uploaded_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False, default="image", server_default="image")
    object_key: Mapped[str] = mapped_column(String(512), nullable=False)  # relative to UPLOAD_DIR
    file_name: Mapped[str] = mapped_column(String(255), nullable=False)
    file_type: Mapped[str] = mapped_column(String(64), nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    checksum: Mapped[str] = mapped_column(String(80), nullable=False)
    retention_until: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    # Copy of the stored file for hosts whose disk is per instance (STORE_UPLOADS_IN_DB).
    # Deferred: loaded only when a file is missing from disk.
    content: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True, deferred=True)


class ImageProposal(Base):
    __tablename__ = "image_proposals"
    __table_args__ = (
        Index("ix_image_proposals_workspace_id_created_at", "workspace_id", "created_at"),
        Index("ix_image_proposals_asset_id", "asset_id"),
        CheckConstraint("review_state IN ('draft', 'approved', 'rejected')", name="review_state"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    asset_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("uploaded_assets.id", ondelete="CASCADE"), nullable=False
    )
    workspace_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    connection_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("db_connections.id", ondelete="SET NULL"), nullable=True
    )
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    source_type: Mapped[str] = mapped_column(String(32), nullable=False, default="unknown")
    proposal_json: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    original_proposal_json: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    confidence_summary: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    review_state: Mapped[str] = mapped_column(String(16), nullable=False, default="draft", server_default="draft")
    ddl_json: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    ddl_hash: Mapped[str | None] = mapped_column(String(80), nullable=True)
    execution_json: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    model_json: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    decided_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    decision_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    run_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )
