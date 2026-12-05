"""Fernet encryption for connection secret references.

A connection row never stores a password. It stores an encrypted *reference*
(for example ``env:TARGET_*`` for the preconfigured ``university`` target) that
the server resolves to credentials held only in server-side configuration."""

from __future__ import annotations

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from app.core.config import get_settings


def _fernet(secret_key: str | None = None) -> Fernet:
    key = secret_key if secret_key is not None else get_settings().app_secret_key
    digest = hashlib.sha256(("queryflow/secret-ref/v1:" + key).encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_secret_ref(reference: str) -> str:
    return _fernet().encrypt(reference.encode("utf-8")).decode("ascii")


def decrypt_secret_ref(token: str) -> str | None:
    """Returns the plaintext reference, or ``None`` when the token cannot be
    decrypted (for example after APP_SECRET_KEY was rotated)."""
    try:
        return _fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError):
        return None
