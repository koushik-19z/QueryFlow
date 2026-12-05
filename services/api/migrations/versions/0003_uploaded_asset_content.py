"""Optional copy of an upload's bytes in the platform database.

``uploaded_assets.content`` holds the stored file (diagram picture or parsed import)
when ``STORE_UPLOADS_IN_DB`` is on, which is the default on serverless hosts: each
request there may run on a different short-lived instance with its own temporary disk,
so a file written by one request is not guaranteed to exist for the next one.

Revision ID: 0003_upload_content
Revises: 0002_audit_seq_sandbox
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0003_upload_content"
down_revision = "0002_audit_seq_sandbox"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("uploaded_assets", sa.Column("content", sa.LargeBinary(), nullable=True))


def downgrade() -> None:
    op.drop_column("uploaded_assets", "content")
