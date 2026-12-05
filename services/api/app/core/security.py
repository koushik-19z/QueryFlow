"""Password hashing (bcrypt) and JWT access tokens (HS256)."""

from __future__ import annotations

import base64
import hashlib
from datetime import timedelta
from typing import TYPE_CHECKING

import bcrypt
import jwt

from app.core.config import get_settings
from app.core.errors import UnauthenticatedError
from app.core.time import utcnow

if TYPE_CHECKING:  # pragma: no cover
    from app.models import User

JWT_ALGORITHM = "HS256"


def _prehash(password: str) -> bytes:
    # bcrypt only reads the first 72 bytes; pre-hashing keeps long passphrases
    # fully significant and avoids the hard length error in bcrypt >= 5.
    return base64.b64encode(hashlib.sha256(password.encode("utf-8")).digest())


def hash_password(password: str) -> str:
    return bcrypt.hashpw(_prehash(password), bcrypt.gensalt(rounds=12)).decode("ascii")


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(_prehash(password), password_hash.encode("ascii"))
    except (ValueError, TypeError):
        return False


def create_access_token(user: "User") -> tuple[str, int]:
    """-> (jwt, expires_in_seconds)."""
    settings = get_settings()
    now = utcnow()
    expires_in = int(settings.jwt_access_ttl_min) * 60
    payload = {
        "sub": user.id,
        "email": user.email,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=expires_in)).timestamp()),
    }
    token = jwt.encode(payload, settings.app_secret_key, algorithm=JWT_ALGORITHM)
    return token, expires_in


def decode_access_token(token: str) -> dict:
    settings = get_settings()
    try:
        claims = jwt.decode(
            token,
            settings.app_secret_key,
            algorithms=[JWT_ALGORITHM],
            options={"require": ["sub", "exp", "iat"]},
        )
    except jwt.ExpiredSignatureError as exc:
        raise UnauthenticatedError("Your session has expired. Sign in again.") from exc
    except jwt.PyJWTError as exc:
        raise UnauthenticatedError("Invalid access token.") from exc
    if not isinstance(claims.get("sub"), str) or not claims["sub"]:
        raise UnauthenticatedError("Invalid access token.")
    return claims
