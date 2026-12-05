"""Audit trail: append-only, hash-chained events plus query-run records.

Result rows are never stored. Runs keep counts, column names, timing, hashes,
status and (when RETAIN_SQL_TEXT=1) the SQL text."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime
from typing import Any, Literal

from sqlalchemy import String, cast, func, or_, select, text
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.logging import get_logger, redact
from app.core.time import iso, utcnow
from app.db.base import new_id
from app.models import AuditEvent, QueryRun, User

log = get_logger("audit")

REDACTED = "[redacted]"
_SENSITIVE_KEY_RE = re.compile(
    r"(password|passwd|secret|api[_-]?key|authorization|credential|(^|[_\-.])tokens?$|(^|[_\-.])token([_\-.]|$)"
    r"|(^|[_\-.])(url|uri|dsn)([_\-.]|$))",
    re.IGNORECASE,
)
# Token *counts* are not secrets.
_SAFE_KEYS = {"input_tokens", "output_tokens", "total_tokens", "prompt_tokens"}
_MAX_STRING = 4000
_MAX_DEPTH = 8
_WS_RE = re.compile(r"\s+")

Outcome = Literal["success", "denied", "error"]
RunType = Literal["select", "explain", "mutation", "ddl", "import"]
RunStatus = Literal["succeeded", "failed", "denied", "timeout", "rolled_back", "unknown"]


def sql_hash(sql: str) -> str:
    """``sha256:<hex>`` over whitespace-normalized SQL."""
    normalized = _WS_RE.sub(" ", sql or "").strip()
    return "sha256:" + hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def _is_sensitive_key(key: str) -> bool:
    return key.lower() not in _SAFE_KEYS and bool(_SENSITIVE_KEY_RE.search(key))


def redact_metadata(value: Any, _depth: int = 0) -> Any:
    """JSON-safe copy with values under sensitive keys replaced and strings scrubbed."""
    if _depth > _MAX_DEPTH:
        return "[truncated]"
    if isinstance(value, dict):
        out: dict = {}
        for key, item in value.items():
            key_s = str(key)
            out[key_s] = REDACTED if _is_sensitive_key(key_s) else redact_metadata(item, _depth + 1)
        return out
    if isinstance(value, (list, tuple, set, frozenset)):
        return [redact_metadata(item, _depth + 1) for item in list(value)[:200]]
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, float):
        return value if value == value and value not in (float("inf"), float("-inf")) else None
    if isinstance(value, datetime):
        return iso(value)
    text_value = redact(str(value))
    return text_value if len(text_value) <= _MAX_STRING else text_value[:_MAX_STRING] + "…"


def _canonical(data: dict) -> str:
    return json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)


def _chain_key(workspace_id: str | None) -> str:
    return f"qf-audit:{workspace_id or 'global'}"


def record_event(
    db: Session,
    *,
    workspace_id: str | None,
    actor_id: str | None,
    event_type: str,
    outcome: Outcome = "success",
    target_type: str | None = None,
    target_id: str | None = None,
    summary: str = "",
    metadata: dict | None = None,
    commit: bool = True,
) -> AuditEvent:
    """Appends one audit event to the workspace's hash chain.

    ``event_hash = sha256(prev_hash + canonical_json(event))``. With
    ``commit=True`` (default) the session is committed, which also persists any
    other pending changes of the caller's unit of work.

    The chain order is the ``seq`` identity column. It is assigned while the
    per-chain advisory lock is held, so it is strictly increasing within a chain
    (timestamps can tie and are never used to order the chain)."""
    if outcome not in ("success", "denied", "error"):
        raise ValueError(f"Invalid audit outcome: {outcome!r}")
    meta = redact_metadata(metadata or {})
    summary_text = redact(summary or "")[:2000]
    # Serialise appends per chain so prev_hash is consistent under concurrency.
    db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"), {"k": _chain_key(workspace_id)})
    chain_filter = (
        AuditEvent.workspace_id.is_(None) if workspace_id is None else AuditEvent.workspace_id == workspace_id
    )
    prev_hash = db.execute(
        select(AuditEvent.event_hash).where(chain_filter).order_by(AuditEvent.seq.desc()).limit(1)
    ).scalar_one_or_none()

    event_id = new_id()
    created_at = utcnow()
    payload = {
        "id": event_id,
        "workspace_id": workspace_id,
        "actor_id": actor_id,
        "event_type": event_type,
        "outcome": outcome,
        "target_type": target_type,
        "target_id": str(target_id) if target_id is not None else None,
        "summary": summary_text,
        "metadata": meta,
        "created_at": iso(created_at),
    }
    event_hash = "sha256:" + hashlib.sha256(((prev_hash or "") + _canonical(payload)).encode("utf-8")).hexdigest()
    event = AuditEvent(
        id=event_id,
        workspace_id=workspace_id,
        actor_id=actor_id,
        event_type=event_type,
        outcome=outcome,
        target_type=target_type,
        target_id=payload["target_id"],
        summary=summary_text,
        metadata_json=meta,
        prev_hash=prev_hash,
        event_hash=event_hash,
        created_at=created_at,
    )
    db.add(event)
    if commit:
        db.commit()
    else:
        db.flush()
    return event


def record_run(
    db: Session,
    *,
    workspace_id: str,
    connection_id: str | None,
    actor_id: str,
    run_type: RunType,
    source: str,
    status: RunStatus,
    statement_type: str | None = None,
    sql_text: str | None = None,
    query_hash: str | None = None,
    prompt: str | None = None,
    draft_id: str | None = None,
    approval_id: str | None = None,
    tables_used: list[str] | None = None,
    column_names: list[str] | None = None,
    row_count: int | None = None,
    truncated: bool = False,
    truncation_reason: str | None = None,
    duration_ms: int | None = None,
    error_code: str | None = None,
    error_message: str | None = None,
    policy: dict | None = None,
    commit: bool = True,
) -> QueryRun:
    """Stores one execution attempt. SQL text / prompt are kept only when the
    retention settings allow it; the hash is always kept."""
    settings = get_settings()
    run = QueryRun(
        id=new_id(),
        workspace_id=workspace_id,
        connection_id=connection_id,
        actor_id=actor_id,
        run_type=run_type,
        source=source,
        status=status,
        statement_type=statement_type,
        sql_text=sql_text if (settings.retain_sql_text and sql_text is not None) else None,
        query_hash=query_hash or sql_hash(sql_text or ""),
        prompt=prompt if (settings.retain_prompts and prompt) else None,
        draft_id=draft_id,
        approval_id=approval_id,
        tables_used=list(tables_used or []),
        column_names=[str(c) for c in (column_names or [])],
        row_count=row_count,
        truncated=bool(truncated),
        truncation_reason=truncation_reason,
        duration_ms=int(duration_ms) if duration_ms is not None else None,
        error_code=error_code,
        error_message=redact(error_message)[:2000] if error_message else None,
        policy_json=policy,
        created_at=utcnow(),
    )
    db.add(run)
    if commit:
        db.commit()
    else:
        db.flush()
    return run


# --------------------------------------------------------------------------- #
# Query / serialization helpers (used by history and audit routes)
# --------------------------------------------------------------------------- #

def user_refs(db: Session, user_ids: set[str | None] | list[str | None]) -> dict[str, dict]:
    """Batch lookup -> {user_id: {"id", "email", "display_name"}}."""
    ids = {uid for uid in user_ids if uid}
    if not ids:
        return {}
    rows = db.execute(select(User.id, User.email, User.display_name).where(User.id.in_(ids))).all()
    return {row.id: {"id": row.id, "email": row.email, "display_name": row.display_name} for row in rows}


def event_to_dict(event: AuditEvent, actors: dict[str, dict] | None = None) -> dict:
    """AuditEvent JSON (docs/API.md 3.10)."""
    return {
        "id": event.id,
        "workspace_id": event.workspace_id,
        "actor": (actors or {}).get(event.actor_id) if event.actor_id else None,
        "event_type": event.event_type,
        "outcome": event.outcome,
        "target_type": event.target_type,
        "target_id": event.target_id,
        "summary": event.summary,
        "metadata": event.metadata_json or {},
        "created_at": iso(event.created_at),
    }


def events_to_dicts(db: Session, events: list[AuditEvent]) -> list[dict]:
    actors = user_refs(db, {e.actor_id for e in events})
    return [event_to_dict(e, actors) for e in events]


def list_events(
    db: Session,
    *,
    workspace_id: str,
    event_type: str | None = None,
    outcome: str | None = None,
    actor_id: str | None = None,
    search: str | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    target_type: str | None = None,
    target_id: str | None = None,
    offset: int = 0,
    limit: int = 25,
) -> tuple[list[AuditEvent], int]:
    """Newest first. ``event_type`` is exact, or a prefix when it ends with ``.``."""
    conditions = [AuditEvent.workspace_id == workspace_id]
    if event_type:
        if event_type.endswith("."):
            conditions.append(AuditEvent.event_type.startswith(event_type, autoescape=True))
        else:
            conditions.append(AuditEvent.event_type == event_type)
    if outcome:
        conditions.append(AuditEvent.outcome == outcome)
    if actor_id:
        conditions.append(AuditEvent.actor_id == actor_id)
    if target_type:
        conditions.append(AuditEvent.target_type == target_type)
    if target_id:
        conditions.append(AuditEvent.target_id == target_id)
    if created_from:
        conditions.append(AuditEvent.created_at >= created_from)
    if created_to:
        conditions.append(AuditEvent.created_at <= created_to)
    if search and search.strip():
        needle = search.strip()
        conditions.append(
            or_(
                AuditEvent.summary.icontains(needle, autoescape=True),
                AuditEvent.event_type.icontains(needle, autoescape=True),
                cast(AuditEvent.metadata_json, String).icontains(needle, autoescape=True),
            )
        )
    total = db.execute(select(func.count()).select_from(AuditEvent).where(*conditions)).scalar_one()
    rows = db.execute(
        select(AuditEvent)
        .where(*conditions)
        .order_by(AuditEvent.seq.desc())
        .offset(max(0, offset))
        .limit(max(1, limit))
    ).scalars().all()
    return list(rows), int(total)


def events_for_target(
    db: Session, *, workspace_id: str, target_type: str, target_id: str, limit: int = 50
) -> list[AuditEvent]:
    """Events about one object (for example a query run), oldest first."""
    rows = db.execute(
        select(AuditEvent)
        .where(
            AuditEvent.workspace_id == workspace_id,
            AuditEvent.target_type == target_type,
            AuditEvent.target_id == target_id,
        )
        .order_by(AuditEvent.seq.asc())
        .limit(limit)
    ).scalars().all()
    return list(rows)


def verify_chain(db: Session, workspace_id: str | None) -> dict:
    """Recomputes the workspace's hash chain. -> {"ok", "checked", "broken_at"}."""
    chain_filter = (
        AuditEvent.workspace_id.is_(None) if workspace_id is None else AuditEvent.workspace_id == workspace_id
    )
    events = db.execute(
        select(AuditEvent).where(chain_filter).order_by(AuditEvent.seq.asc())
    ).scalars().all()
    prev: str | None = None
    for index, event in enumerate(events):
        payload = {
            "id": event.id,
            "workspace_id": event.workspace_id,
            "actor_id": event.actor_id,
            "event_type": event.event_type,
            "outcome": event.outcome,
            "target_type": event.target_type,
            "target_id": event.target_id,
            "summary": event.summary,
            "metadata": event.metadata_json or {},
            "created_at": iso(event.created_at),
        }
        expected = "sha256:" + hashlib.sha256(((prev or "") + _canonical(payload)).encode("utf-8")).hexdigest()
        if event.prev_hash != prev or event.event_hash != expected:
            return {"ok": False, "checked": index, "broken_at": event.id}
        prev = event.event_hash
    return {"ok": True, "checked": len(events), "broken_at": None}


__all__ = [
    "record_event",
    "record_run",
    "sql_hash",
    "redact_metadata",
    "user_refs",
    "event_to_dict",
    "events_to_dicts",
    "list_events",
    "events_for_target",
    "verify_chain",
]
