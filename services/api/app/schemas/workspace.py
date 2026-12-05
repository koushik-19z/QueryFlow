from __future__ import annotations

from datetime import datetime

from pydantic import Field

from app.schemas.common import ApiModel, AssignableRole, StrictModel, WorkspaceRole


class WorkspaceOut(ApiModel):
    id: str
    name: str
    owner_user_id: str
    role: WorkspaceRole
    member_count: int
    created_at: datetime


class WorkspaceCreate(StrictModel):
    name: str = Field(min_length=1, max_length=80)


class WorkspaceMemberOut(ApiModel):
    user_id: str
    email: str
    display_name: str
    role: WorkspaceRole
    joined_at: datetime


class MemberAdd(StrictModel):
    email: str = Field(min_length=3, max_length=320)
    role: AssignableRole


class MemberUpdate(StrictModel):
    role: AssignableRole
