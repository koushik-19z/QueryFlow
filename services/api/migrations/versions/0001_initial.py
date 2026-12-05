"""Initial platform schema: users, workspaces, members, connections, snapshots, drafts, runs,
approvals, assets, image proposals, audit events, saved queries (docs/API.md section 5).

Revision ID: 0001_initial
Revises: 
Create Date: 2026-12-05 01:30:16.162506
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = '0001_initial'
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table('users',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('email', sa.String(length=320), nullable=False),
    sa.Column('display_name', sa.String(length=120), nullable=False),
    sa.Column('password_hash', sa.String(length=255), nullable=False),
    sa.Column('status', sa.String(length=16), server_default='active', nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("status IN ('active', 'disabled')", name=op.f('ck_users_status')),
    sa.CheckConstraint('email = lower(email)', name=op.f('ck_users_email_lower')),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_users')),
    sa.UniqueConstraint('email', name=op.f('uq_users_email'))
    )
    op.create_table('workspaces',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('name', sa.String(length=80), nullable=False),
    sa.Column('owner_user_id', sa.String(length=36), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['owner_user_id'], ['users.id'], name=op.f('fk_workspaces_owner_user_id_users'), ondelete='RESTRICT'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_workspaces'))
    )
    op.create_index('ix_workspaces_owner_user_id', 'workspaces', ['owner_user_id'], unique=False)
    op.create_table('audit_events',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('workspace_id', sa.String(length=36), nullable=True),
    sa.Column('actor_id', sa.String(length=36), nullable=True),
    sa.Column('event_type', sa.String(length=64), nullable=False),
    sa.Column('outcome', sa.String(length=16), nullable=False),
    sa.Column('target_type', sa.String(length=32), nullable=True),
    sa.Column('target_id', sa.String(length=160), nullable=True),
    sa.Column('summary', sa.Text(), nullable=False),
    sa.Column('metadata_json', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('prev_hash', sa.String(length=80), nullable=True),
    sa.Column('event_hash', sa.String(length=80), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("outcome IN ('success', 'denied', 'error')", name=op.f('ck_audit_events_outcome')),
    sa.ForeignKeyConstraint(['actor_id'], ['users.id'], name=op.f('fk_audit_events_actor_id_users'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['workspace_id'], ['workspaces.id'], name=op.f('fk_audit_events_workspace_id_workspaces'), ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_audit_events'))
    )
    op.create_index('ix_audit_events_actor_id_created_at', 'audit_events', ['actor_id', 'created_at'], unique=False)
    op.create_index('ix_audit_events_event_type', 'audit_events', ['event_type'], unique=False)
    op.create_index('ix_audit_events_outcome', 'audit_events', ['outcome'], unique=False)
    op.create_index('ix_audit_events_workspace_id_created_at', 'audit_events', ['workspace_id', 'created_at'], unique=False)
    op.create_table('db_connections',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('workspace_id', sa.String(length=36), nullable=False),
    sa.Column('display_name', sa.String(length=120), nullable=False),
    sa.Column('dialect', sa.String(length=16), server_default='postgres', nullable=False),
    sa.Column('target_key', sa.String(length=64), nullable=False),
    sa.Column('encrypted_secret_ref', sa.Text(), nullable=False),
    sa.Column('status', sa.String(length=16), server_default='unknown', nullable=False),
    sa.Column('last_checked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("dialect = 'postgres'", name=op.f('ck_db_connections_dialect')),
    sa.CheckConstraint("status IN ('healthy', 'unreachable', 'unknown')", name=op.f('ck_db_connections_status')),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name=op.f('fk_db_connections_created_by_users'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['workspace_id'], ['workspaces.id'], name=op.f('fk_db_connections_workspace_id_workspaces'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_db_connections')),
    sa.UniqueConstraint('workspace_id', 'display_name', name=op.f('uq_db_connections_workspace_id_display_name'))
    )
    op.create_index('ix_db_connections_workspace_id', 'db_connections', ['workspace_id'], unique=False)
    op.create_table('uploaded_assets',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('workspace_id', sa.String(length=36), nullable=False),
    sa.Column('uploaded_by', sa.String(length=36), nullable=True),
    sa.Column('kind', sa.String(length=16), server_default='image', nullable=False),
    sa.Column('object_key', sa.String(length=512), nullable=False),
    sa.Column('file_name', sa.String(length=255), nullable=False),
    sa.Column('file_type', sa.String(length=64), nullable=False),
    sa.Column('size_bytes', sa.BigInteger(), nullable=False),
    sa.Column('width', sa.Integer(), nullable=True),
    sa.Column('height', sa.Integer(), nullable=True),
    sa.Column('checksum', sa.String(length=80), nullable=False),
    sa.Column('retention_until', sa.DateTime(timezone=True), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("kind IN ('image', 'import')", name=op.f('ck_uploaded_assets_kind')),
    sa.ForeignKeyConstraint(['uploaded_by'], ['users.id'], name=op.f('fk_uploaded_assets_uploaded_by_users'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['workspace_id'], ['workspaces.id'], name=op.f('fk_uploaded_assets_workspace_id_workspaces'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_uploaded_assets'))
    )
    op.create_index('ix_uploaded_assets_retention_until', 'uploaded_assets', ['retention_until'], unique=False)
    op.create_index('ix_uploaded_assets_workspace_id_created_at', 'uploaded_assets', ['workspace_id', 'created_at'], unique=False)
    op.create_table('workspace_members',
    sa.Column('workspace_id', sa.String(length=36), nullable=False),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('role', sa.String(length=16), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("role IN ('viewer', 'editor', 'admin', 'owner')", name=op.f('ck_workspace_members_role')),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], name=op.f('fk_workspace_members_user_id_users'), ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['workspace_id'], ['workspaces.id'], name=op.f('fk_workspace_members_workspace_id_workspaces'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('workspace_id', 'user_id', name=op.f('pk_workspace_members'))
    )
    op.create_index('ix_workspace_members_user_id', 'workspace_members', ['user_id'], unique=False)
    op.create_table('image_proposals',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('asset_id', sa.String(length=36), nullable=False),
    sa.Column('workspace_id', sa.String(length=36), nullable=False),
    sa.Column('connection_id', sa.String(length=36), nullable=True),
    sa.Column('created_by', sa.String(length=36), nullable=True),
    sa.Column('source_type', sa.String(length=32), nullable=False),
    sa.Column('proposal_json', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('original_proposal_json', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('confidence_summary', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('review_state', sa.String(length=16), server_default='draft', nullable=False),
    sa.Column('ddl_json', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    sa.Column('ddl_hash', sa.String(length=80), nullable=True),
    sa.Column('execution_json', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    sa.Column('model_json', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('decided_by', sa.String(length=36), nullable=True),
    sa.Column('decided_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('decision_reason', sa.Text(), nullable=True),
    sa.Column('run_id', sa.String(length=36), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("review_state IN ('draft', 'approved', 'rejected')", name=op.f('ck_image_proposals_review_state')),
    sa.ForeignKeyConstraint(['asset_id'], ['uploaded_assets.id'], name=op.f('fk_image_proposals_asset_id_uploaded_assets'), ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['connection_id'], ['db_connections.id'], name=op.f('fk_image_proposals_connection_id_db_connections'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name=op.f('fk_image_proposals_created_by_users'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['decided_by'], ['users.id'], name=op.f('fk_image_proposals_decided_by_users'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['workspace_id'], ['workspaces.id'], name=op.f('fk_image_proposals_workspace_id_workspaces'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_image_proposals'))
    )
    op.create_index('ix_image_proposals_asset_id', 'image_proposals', ['asset_id'], unique=False)
    op.create_index('ix_image_proposals_workspace_id_created_at', 'image_proposals', ['workspace_id', 'created_at'], unique=False)
    op.create_table('query_drafts',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('workspace_id', sa.String(length=36), nullable=False),
    sa.Column('connection_id', sa.String(length=36), nullable=True),
    sa.Column('user_id', sa.String(length=36), nullable=False),
    sa.Column('conversation_id', sa.String(length=36), nullable=False),
    sa.Column('parent_draft_id', sa.String(length=36), nullable=True),
    sa.Column('source', sa.String(length=16), server_default='ai', nullable=False),
    sa.Column('prompt', sa.Text(), nullable=False),
    sa.Column('sql_text', sa.Text(), nullable=True),
    sa.Column('candidate_sql', sa.Text(), nullable=True),
    sa.Column('dialect', sa.String(length=16), server_default='postgres', nullable=False),
    sa.Column('mode', sa.String(length=32), server_default='read_only', nullable=False),
    sa.Column('status', sa.String(length=32), nullable=False),
    sa.Column('validation_state', sa.String(length=32), nullable=False),
    sa.Column('response_json', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('model_name', sa.String(length=120), nullable=False),
    sa.Column('prompt_version', sa.String(length=64), nullable=False),
    sa.Column('latency_ms', sa.Integer(), nullable=False),
    sa.Column('input_tokens', sa.Integer(), nullable=True),
    sa.Column('output_tokens', sa.Integer(), nullable=True),
    sa.Column('schema_version', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['connection_id'], ['db_connections.id'], name=op.f('fk_query_drafts_connection_id_db_connections'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['parent_draft_id'], ['query_drafts.id'], name=op.f('fk_query_drafts_parent_draft_id_query_drafts'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], name=op.f('fk_query_drafts_user_id_users'), ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['workspace_id'], ['workspaces.id'], name=op.f('fk_query_drafts_workspace_id_workspaces'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_query_drafts'))
    )
    op.create_index('ix_query_drafts_conversation_id', 'query_drafts', ['conversation_id'], unique=False)
    op.create_index('ix_query_drafts_user_id_created_at', 'query_drafts', ['user_id', 'created_at'], unique=False)
    op.create_index('ix_query_drafts_workspace_id_created_at', 'query_drafts', ['workspace_id', 'created_at'], unique=False)
    op.create_table('saved_queries',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('workspace_id', sa.String(length=36), nullable=False),
    sa.Column('connection_id', sa.String(length=36), nullable=True),
    sa.Column('owner_id', sa.String(length=36), nullable=True),
    sa.Column('name', sa.String(length=120), nullable=False),
    sa.Column('description', sa.Text(), nullable=True),
    sa.Column('sql_text', sa.Text(), nullable=False),
    sa.Column('tags', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['connection_id'], ['db_connections.id'], name=op.f('fk_saved_queries_connection_id_db_connections'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['owner_id'], ['users.id'], name=op.f('fk_saved_queries_owner_id_users'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['workspace_id'], ['workspaces.id'], name=op.f('fk_saved_queries_workspace_id_workspaces'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_saved_queries')),
    sa.UniqueConstraint('workspace_id', 'name', name=op.f('uq_saved_queries_workspace_id_name'))
    )
    op.create_index('ix_saved_queries_workspace_id', 'saved_queries', ['workspace_id'], unique=False)
    op.create_table('schema_snapshots',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('connection_id', sa.String(length=36), nullable=False),
    sa.Column('version', sa.Integer(), nullable=False),
    sa.Column('captured_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('schema_json_hash', sa.String(length=80), nullable=False),
    sa.Column('schema_json', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('table_count', sa.Integer(), nullable=False),
    sa.Column('column_count', sa.Integer(), nullable=False),
    sa.ForeignKeyConstraint(['connection_id'], ['db_connections.id'], name=op.f('fk_schema_snapshots_connection_id_db_connections'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_schema_snapshots')),
    sa.UniqueConstraint('connection_id', 'version', name=op.f('uq_schema_snapshots_connection_id_version'))
    )
    op.create_index('ix_schema_snapshots_connection_id_captured_at', 'schema_snapshots', ['connection_id', 'captured_at'], unique=False)
    op.create_table('query_runs',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('workspace_id', sa.String(length=36), nullable=False),
    sa.Column('connection_id', sa.String(length=36), nullable=True),
    sa.Column('draft_id', sa.String(length=36), nullable=True),
    sa.Column('approval_id', sa.String(length=36), nullable=True),
    sa.Column('actor_id', sa.String(length=36), nullable=True),
    sa.Column('run_type', sa.String(length=16), nullable=False),
    sa.Column('source', sa.String(length=32), nullable=False),
    sa.Column('statement_type', sa.String(length=32), nullable=True),
    sa.Column('status', sa.String(length=16), nullable=False),
    sa.Column('sql_text', sa.Text(), nullable=True),
    sa.Column('query_hash', sa.String(length=80), nullable=False),
    sa.Column('prompt', sa.Text(), nullable=True),
    sa.Column('tables_used', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('column_names', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('row_count', sa.Integer(), nullable=True),
    sa.Column('truncated', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('truncation_reason', sa.String(length=32), nullable=True),
    sa.Column('duration_ms', sa.Integer(), nullable=True),
    sa.Column('error_code', sa.String(length=64), nullable=True),
    sa.Column('error_message', sa.Text(), nullable=True),
    sa.Column('policy_json', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['actor_id'], ['users.id'], name=op.f('fk_query_runs_actor_id_users'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['connection_id'], ['db_connections.id'], name=op.f('fk_query_runs_connection_id_db_connections'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['draft_id'], ['query_drafts.id'], name=op.f('fk_query_runs_draft_id_query_drafts'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['workspace_id'], ['workspaces.id'], name=op.f('fk_query_runs_workspace_id_workspaces'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_query_runs'))
    )
    op.create_index('ix_query_runs_actor_id_created_at', 'query_runs', ['actor_id', 'created_at'], unique=False)
    op.create_index('ix_query_runs_query_hash', 'query_runs', ['query_hash'], unique=False)
    op.create_index('ix_query_runs_status', 'query_runs', ['status'], unique=False)
    op.create_index('ix_query_runs_workspace_id_created_at', 'query_runs', ['workspace_id', 'created_at'], unique=False)
    op.create_table('approvals',
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('workspace_id', sa.String(length=36), nullable=False),
    sa.Column('connection_id', sa.String(length=36), nullable=True),
    sa.Column('draft_id', sa.String(length=36), nullable=True),
    sa.Column('query_run_id', sa.String(length=36), nullable=True),
    sa.Column('kind', sa.String(length=16), server_default='mutation', nullable=False),
    sa.Column('requested_by', sa.String(length=36), nullable=True),
    sa.Column('purpose', sa.Text(), nullable=False),
    sa.Column('statement_type', sa.String(length=16), nullable=False),
    sa.Column('target_table', sa.String(length=160), nullable=False),
    sa.Column('sql_text', sa.Text(), nullable=False),
    sa.Column('payload_json', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('mutation_hash', sa.String(length=80), nullable=False),
    sa.Column('risk', sa.String(length=16), nullable=False),
    sa.Column('risk_reasons', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('affected_rows_estimate', sa.Integer(), nullable=True),
    sa.Column('schema_version', sa.Integer(), nullable=False),
    sa.Column('status', sa.String(length=16), server_default='pending', nullable=False),
    sa.Column('reviewer_id', sa.String(length=36), nullable=True),
    sa.Column('decision', sa.String(length=16), nullable=True),
    sa.Column('decision_reason', sa.Text(), nullable=True),
    sa.Column('decided_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('executed_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('affected_rows', sa.Integer(), nullable=True),
    sa.Column('rolled_back', sa.Boolean(), nullable=True),
    sa.Column('error_message', sa.Text(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("decision IS NULL OR decision IN ('approved', 'rejected')", name=op.f('ck_approvals_decision')),
    sa.CheckConstraint("status IN ('pending', 'executed', 'failed', 'rejected', 'cancelled', 'unknown')", name=op.f('ck_approvals_status')),
    sa.ForeignKeyConstraint(['connection_id'], ['db_connections.id'], name=op.f('fk_approvals_connection_id_db_connections'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['draft_id'], ['query_drafts.id'], name=op.f('fk_approvals_draft_id_query_drafts'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['query_run_id'], ['query_runs.id'], name=op.f('fk_approvals_query_run_id_query_runs'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['requested_by'], ['users.id'], name=op.f('fk_approvals_requested_by_users'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['reviewer_id'], ['users.id'], name=op.f('fk_approvals_reviewer_id_users'), ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['workspace_id'], ['workspaces.id'], name=op.f('fk_approvals_workspace_id_workspaces'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_approvals'))
    )
    op.create_index('ix_approvals_requested_by', 'approvals', ['requested_by'], unique=False)
    op.create_index('ix_approvals_workspace_id_status_created_at', 'approvals', ['workspace_id', 'status', 'created_at'], unique=False)


def downgrade() -> None:
    op.drop_index('ix_approvals_workspace_id_status_created_at', table_name='approvals')
    op.drop_index('ix_approvals_requested_by', table_name='approvals')
    op.drop_table('approvals')
    op.drop_index('ix_query_runs_workspace_id_created_at', table_name='query_runs')
    op.drop_index('ix_query_runs_status', table_name='query_runs')
    op.drop_index('ix_query_runs_query_hash', table_name='query_runs')
    op.drop_index('ix_query_runs_actor_id_created_at', table_name='query_runs')
    op.drop_table('query_runs')
    op.drop_index('ix_schema_snapshots_connection_id_captured_at', table_name='schema_snapshots')
    op.drop_table('schema_snapshots')
    op.drop_index('ix_saved_queries_workspace_id', table_name='saved_queries')
    op.drop_table('saved_queries')
    op.drop_index('ix_query_drafts_workspace_id_created_at', table_name='query_drafts')
    op.drop_index('ix_query_drafts_user_id_created_at', table_name='query_drafts')
    op.drop_index('ix_query_drafts_conversation_id', table_name='query_drafts')
    op.drop_table('query_drafts')
    op.drop_index('ix_image_proposals_workspace_id_created_at', table_name='image_proposals')
    op.drop_index('ix_image_proposals_asset_id', table_name='image_proposals')
    op.drop_table('image_proposals')
    op.drop_index('ix_workspace_members_user_id', table_name='workspace_members')
    op.drop_table('workspace_members')
    op.drop_index('ix_uploaded_assets_workspace_id_created_at', table_name='uploaded_assets')
    op.drop_index('ix_uploaded_assets_retention_until', table_name='uploaded_assets')
    op.drop_table('uploaded_assets')
    op.drop_index('ix_db_connections_workspace_id', table_name='db_connections')
    op.drop_table('db_connections')
    op.drop_index('ix_audit_events_workspace_id_created_at', table_name='audit_events')
    op.drop_index('ix_audit_events_outcome', table_name='audit_events')
    op.drop_index('ix_audit_events_event_type', table_name='audit_events')
    op.drop_index('ix_audit_events_actor_id_created_at', table_name='audit_events')
    op.drop_table('audit_events')
    op.drop_index('ix_workspaces_owner_user_id', table_name='workspaces')
    op.drop_table('workspaces')
    op.drop_table('users')
