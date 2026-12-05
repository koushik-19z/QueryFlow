from __future__ import annotations

import re
from datetime import datetime
from typing import Literal

from pydantic import Field, field_validator

from app.schemas.common import ApiModel, StrictModel
from app.schemas.workspace import WorkspaceOut

# Deliberately lenient: reserved test domains such as "queryflow.test" and
# "example.test" must be accepted (strict deliverability validators reject them).
_EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s.]+(\.[^@\s.]+)+$")


def normalize_email(value: str) -> str:
    email = (value or "").strip().lower()
    if len(email) > 320 or not _EMAIL_RE.match(email):
        raise ValueError("Enter a valid email address.")
    return email


class RegisterRequest(StrictModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=8, max_length=128)
    display_name: str | None = Field(default=None, max_length=120)
    workspace_name: str | None = Field(default=None, max_length=80)

    # Passwords are never whitespace-stripped.
    model_config = StrictModel.model_config | {"str_strip_whitespace": False}

    @field_validator("email")
    @classmethod
    def _email(cls, value: str) -> str:
        return normalize_email(value)

    @field_validator("display_name", "workspace_name")
    @classmethod
    def _blank_to_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None


class LoginRequest(StrictModel):
    email: str = Field(min_length=1, max_length=320)
    password: str = Field(min_length=1, max_length=128)

    model_config = StrictModel.model_config | {"str_strip_whitespace": False}

    @field_validator("email")
    @classmethod
    def _email(cls, value: str) -> str:
        return (value or "").strip().lower()


class UserOut(ApiModel):
    id: str
    email: str
    display_name: str
    status: Literal["active", "disabled"]
    created_at: datetime


class MeResponse(ApiModel):
    user: UserOut
    workspaces: list[WorkspaceOut]
    default_workspace_id: str | None


class AuthResponse(MeResponse):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int
