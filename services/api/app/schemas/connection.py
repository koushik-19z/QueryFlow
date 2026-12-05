from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import Field

from app.schemas.common import ApiModel, Dialect, StrictModel

ConnectionStatus = Literal["healthy", "unreachable", "unknown"]


class TargetInfoOut(ApiModel):
    target_key: str
    display_name: str
    dialect: Dialect
    database_name: str
    description: str


class ConnectionOut(ApiModel):
    id: str
    workspace_id: str
    display_name: str
    dialect: Dialect
    target_key: str
    database_name: str
    status: ConnectionStatus
    read_only_default: bool
    last_checked_at: datetime | None
    last_schema_sync_at: datetime | None
    schema_version: int | None
    created_by: str | None
    created_at: datetime


class ConnectionTestRequest(StrictModel):
    """No host, port, user, password or URL is accepted: any extra field is a 422."""

    workspace_id: str = Field(min_length=1, max_length=64)
    target_key: str = Field(min_length=1, max_length=255)


class ConnectionCreate(StrictModel):
    workspace_id: str = Field(min_length=1, max_length=64)
    target_key: str = Field(min_length=1, max_length=255)
    display_name: str = Field(min_length=1, max_length=120)


class ConnectionUpdate(StrictModel):
    display_name: str = Field(min_length=1, max_length=120)


class RoleCheck(ApiModel):
    ok: bool
    read_only: bool
    message: str | None


class RoleChecks(ApiModel):
    reader: RoleCheck
    writer: RoleCheck
    owner: RoleCheck


class ConnectionTestResult(ApiModel):
    ok: bool
    target_key: str
    database_name: str
    server_version: str | None
    latency_ms: int | None
    roles: RoleChecks
    message: str


class ConnectionHealth(ApiModel):
    connection_id: str
    status: ConnectionStatus
    latency_ms: int | None
    server_version: str | None
    reader_read_only: bool | None
    checked_at: datetime
    message: str | None
