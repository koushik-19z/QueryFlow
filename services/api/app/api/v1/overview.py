"""Home dashboard aggregates (docs/API.md 3.15). Read-only.

Everything is scoped to the caller's OWN activity in one workspace (the same
scope as ``GET /history`` with ``actor=me``), so any member, viewer included,
may call it. No SQL text, prompts or result rows are returned: only counts."""

from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone

from fastapi import APIRouter, Depends, Query
from sqlalchemy import Date, cast, exists, func, select
from sqlalchemy.orm import Session

from app.api.v1.deps import get_current_user, get_db, require_workspace_role
from app.core.time import iso, utcnow
from app.models import AuditEvent, QueryRun, User

router = APIRouter(tags=["overview"])

_COUNTED = ("succeeded", "failed", "denied")


def _window(days: int, offset: timedelta, now: datetime) -> tuple[date, datetime]:
    """First local date of the window and its start instant in UTC."""
    local_today = (now + offset).date()
    first = local_today - timedelta(days=days - 1)
    start = datetime.combine(first, time(), tzinfo=timezone.utc) - offset
    return first, start


def _totals(db: Session, conditions: list) -> dict:
    rows = db.execute(
        select(
            QueryRun.status, func.count(),
            func.coalesce(func.sum(QueryRun.row_count), 0), func.avg(QueryRun.duration_ms),
        )
        .where(*conditions)
        .group_by(QueryRun.status)
    ).all()
    out = {
        "total": 0, "succeeded": 0, "failed": 0, "denied": 0, "other": 0,
        "rows_returned": 0, "avg_duration_ms": None,
    }
    weighted = 0.0
    timed = 0
    for status, count, rows_sum, avg_ms in rows:
        out["total"] += int(count)
        out[status if status in _COUNTED else "other"] += int(count)
        if status == "succeeded":
            out["rows_returned"] += int(rows_sum or 0)
        if avg_ms is not None:
            weighted += float(avg_ms) * int(count)
            timed += int(count)
    out["avg_duration_ms"] = round(weighted / timed) if timed else None
    return out


def _event_count(
    db: Session, workspace_id: str, user_id: str, event_type: str, start: datetime, end: datetime | None,
) -> int:
    conditions = [
        AuditEvent.workspace_id == workspace_id,
        AuditEvent.actor_id == user_id,
        AuditEvent.event_type == event_type,
        AuditEvent.outcome == "success",
        AuditEvent.created_at >= start,
    ]
    if end is not None:
        conditions.append(AuditEvent.created_at < end)
    return int(db.execute(select(func.count()).select_from(AuditEvent).where(*conditions)).scalar_one())


def _has_event(db: Session, workspace_id: str, user_id: str, *event_types: str) -> bool:
    return bool(db.execute(select(exists().where(
        AuditEvent.workspace_id == workspace_id,
        AuditEvent.actor_id == user_id,
        AuditEvent.event_type.in_(event_types),
        AuditEvent.outcome == "success",
    ))).scalar())


def _has_run(db: Session, workspace_id: str, user_id: str, *sources: str) -> bool:
    return bool(db.execute(select(exists().where(
        QueryRun.workspace_id == workspace_id,
        QueryRun.actor_id == user_id,
        QueryRun.source.in_(sources),
    ))).scalar())


@router.get("/overview", summary="Counts for the home dashboard (caller's own activity)")
def get_overview(
    workspace_id: str = Query(..., min_length=1, max_length=64),
    days: int = Query(7, ge=1, le=90),
    tz_offset_minutes: int = Query(
        0, ge=-840, le=840, description="Minutes EAST of UTC used to cut days (UTC+6 = 360).",
    ),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    require_workspace_role(db, user, workspace_id, "viewer")
    offset = timedelta(minutes=tz_offset_minutes)
    now = utcnow()
    first_day, start = _window(days, offset, now)
    previous_start = start - timedelta(days=days)

    mine = [QueryRun.workspace_id == workspace_id, QueryRun.actor_id == user.id]
    current = _totals(db, [*mine, QueryRun.created_at >= start])
    previous = _totals(db, [*mine, QueryRun.created_at >= previous_start, QueryRun.created_at < start])

    local_day = cast(func.timezone("UTC", QueryRun.created_at) + offset, Date)
    per_day = db.execute(
        select(local_day.label("day"), QueryRun.status, func.count())
        .where(*mine, QueryRun.created_at >= start)
        .group_by("day", QueryRun.status)
    ).all()
    buckets: dict[date, dict] = {
        first_day + timedelta(days=i): {"total": 0, "succeeded": 0, "failed": 0, "denied": 0, "other": 0}
        for i in range(days)
    }
    for day, status, count in per_day:
        bucket = buckets.get(day)
        if bucket is None:  # a run written in the last instant past local midnight; never drop it silently
            continue
        bucket["total"] += int(count)
        bucket[status if status in _COUNTED else "other"] += int(count)

    by_source = {
        source: int(count)
        for source, count in db.execute(
            select(QueryRun.source, func.count()).where(*mine, QueryRun.created_at >= start).group_by(QueryRun.source)
        ).all()
    }

    return {
        "workspace_id": workspace_id,
        "days": days,
        "tz_offset_minutes": tz_offset_minutes,
        "from": iso(start),
        "to": iso(now),
        "runs": current,
        "previous_runs": previous,
        "by_day": [{"date": day.isoformat(), **counts} for day, counts in sorted(buckets.items())],
        "by_source": by_source,
        "tables_browsed": _event_count(db, workspace_id, user.id, "table.browsed", start, None),
        "previous_tables_browsed": _event_count(db, workspace_id, user.id, "table.browsed", previous_start, start),
        "getting_started": {
            "asked_question": _has_run(db, workspace_id, user.id, "ask")
            or _has_event(db, workspace_id, user.id, "ai.draft.created"),
            "analyzed_image": _has_event(db, workspace_id, user.id, "image.analyzed"),
            "browsed_table": _has_event(db, workspace_id, user.id, "table.browsed"),
            "ran_studio_query": _has_run(db, workspace_id, user.id, "studio"),
        },
    }
