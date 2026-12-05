"""CSV / Excel import into the ``sandbox`` schema (plan F-019, docs/API.md 3.12).

Uploaded files are untrusted data: they are parsed with the csv module or
openpyxl (read-only, cached values, formulas never evaluated), every identifier
is sanitized and re-checked, the generated DDL goes through the policy gate
(``validate_ddl``), and rows are inserted with bound parameters in ONE owner-role
transaction that also creates the table. Any failure rolls everything back."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import time
import zipfile
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from datetime import time as dt_time
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from psycopg import errors as pg_errors
from psycopg import sql
from sqlalchemy import select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.api.v1.deps import ConnectionContext
from app.core.config import get_settings
from app.core.errors import AppError, BadRequestError, ConflictError, ForbiddenError, NotFoundError
from app.core.identifiers import SANDBOX_SCHEMA, is_safe_identifier, sanitize_identifier
from app.core.logging import get_logger
from app.core.time import iso, utcnow
from app.db.base import new_id
from app.db.session import normalize_db_url
from app.db.targets import apply_write_limits, target_connection
from app.models import UploadedAsset
from app.schemas.imports import IMPORT_TYPES, ImportCommitRequest
from app.services.audit import record_event, record_run, sql_hash
from app.services.execution import map_db_error
from app.services.schema import (
    get_snapshot,
    refresh_snapshot,
    register_sandbox_tables,
    sandbox_names_in_use,
    sandbox_names_taken,
)
from app.services.sql_policy import validate_ddl

log = get_logger("imports")

IMPORT_TTL = timedelta(hours=2)
MAX_COLUMNS = 100
SAMPLE_ROWS = 20
SAMPLE_VALUES = 3
MAX_CELL_CHARS = 10_000
MAX_XLSX_UNCOMPRESSED = 200 * 1024 * 1024
INSERT_TIMEOUT_MS = 60_000
DELIMITERS = (",", ";", "\t", "|")
_DELIMITER_ALIASES = {"\\t": "\t", "tab": "\t", "comma": ",", "semicolon": ";", "pipe": "|"}
_SQL_TYPES = {
    "text": "TEXT", "integer": "INTEGER", "bigint": "BIGINT", "numeric": "NUMERIC", "boolean": "BOOLEAN",
    "date": "DATE", "timestamp": "TIMESTAMP", "timestamptz": "TIMESTAMPTZ",
}
_INT_RE = re.compile(r"^[+-]?\d{1,19}$")
_NUM_RE = re.compile(r"^[+-]?(\d+\.\d*|\.\d+|\d+)$")
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_TS_RE = re.compile(r"^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?$")
_TSTZ_RE = re.compile(r"^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?\s?(Z|[+-]\d{2}(:?\d{2})?)$")
_TRUE = {"true", "t", "yes", "y"}
_FALSE = {"false", "f", "no", "n"}
_INT32 = (-(2 ** 31), 2 ** 31 - 1)
_INT64 = (-(2 ** 63), 2 ** 63 - 1)
_NAME_RE = re.compile(r"[^A-Za-z0-9._ -]+")


def _invalid_file(reason: str) -> AppError:
    settings = get_settings()
    return AppError(
        "INVALID_FILE", f"The file cannot be imported: {reason}", status_code=400,
        details={"reason": reason, "max_mb": settings.import_max_mb, "allowed_types": ["csv", "tsv", "xlsx"]},
    )


# --------------------------------------------------------------------------- #
# Parsing
# --------------------------------------------------------------------------- #

@dataclass
class Parsed:
    file_type: str
    headers: list[str]
    rows: list[list[str | None]]
    sheet_names: list[str] | None = None
    warnings: list[str] = field(default_factory=list)


def _clean(value: str | None) -> str | None:
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    if "\x00" in text:
        raise _invalid_file("it contains NUL characters.")
    if len(text) > MAX_CELL_CHARS:
        raise _invalid_file(f"a cell is longer than {MAX_CELL_CHARS} characters.")
    return text


def _decode(data: bytes, warnings: list[str]) -> str:
    if data.startswith(b"\xef\xbb\xbf"):
        encodings = ["utf-8-sig"]
    elif data.startswith((b"\xff\xfe", b"\xfe\xff")):
        encodings = ["utf-16"]
    else:
        encodings = ["utf-8", "cp1252"]
    for encoding in encodings:
        try:
            text = data.decode(encoding)
        except UnicodeDecodeError:
            continue
        if "\x00" in text:
            break
        if encoding == "cp1252":
            warnings.append("The file is not UTF-8; it was read as Windows-1252. Check accented characters.")
        return text
    raise _invalid_file("the text encoding could not be read (use UTF-8).")


def _detect_delimiter(text: str, file_type: str) -> str:
    if file_type == "tsv":
        return "\t"
    lines = [line for line in text.splitlines()[:20] if line.strip()]
    if not lines:
        return ","
    best, best_score = ",", 0
    for candidate in DELIMITERS:
        counts = []
        for line in lines:
            try:
                counts.append(len(next(csv.reader([line], delimiter=candidate))) - 1)
            except (csv.Error, StopIteration):
                counts.append(0)
        if counts[0] > 0 and min(counts) > 0:
            score = min(counts) * 1000 - (max(counts) - min(counts))
            if score > best_score:
                best, best_score = candidate, score
    return best


def _parse_csv(data: bytes, file_type: str, delimiter: str | None, warnings: list[str]) -> list[list[str | None]]:
    text = _decode(data, warnings)
    if delimiter:
        delimiter = _DELIMITER_ALIASES.get(delimiter.lower(), delimiter)
        if delimiter not in DELIMITERS:
            raise BadRequestError("delimiter must be one of: comma, semicolon, tab, pipe.")
    else:
        delimiter = _detect_delimiter(text, file_type)
    limit = get_settings().import_max_rows
    rows: list[list[str | None]] = []
    try:
        for record in csv.reader(io.StringIO(text, newline=""), delimiter=delimiter):
            if len(record) > MAX_COLUMNS:
                raise _invalid_file(f"it has more than {MAX_COLUMNS} columns.")
            row = [_clean(cell) for cell in record]
            if any(cell is not None for cell in row):
                rows.append(row)
                if len(rows) > limit + 1:
                    raise _invalid_file(f"it has more than {limit} rows.")
    except csv.Error as exc:
        raise _invalid_file(f"it is not valid CSV ({str(exc)[:100]}).") from None
    return rows


def _cell_text(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            return None
        return str(int(value)) if value.is_integer() and abs(value) < 1e15 else repr(value)
    if isinstance(value, datetime):
        if value.time() == dt_time(0, 0) and value.tzinfo is None:
            return value.date().isoformat()
        return value.isoformat(sep=" ")
    if isinstance(value, (date, dt_time)):
        return value.isoformat()
    if isinstance(value, timedelta):
        return str(value)
    return _clean(str(value))


def _parse_xlsx(data: bytes, sheet: str | None) -> tuple[list[list[str | None]], list[str]]:
    import openpyxl  # imported lazily: only needed for spreadsheet uploads

    limit = get_settings().import_max_rows
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if sum(info.file_size for info in archive.infolist()) > MAX_XLSX_UNCOMPRESSED:
                raise _invalid_file("the workbook is too large when unpacked.")
        workbook = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except AppError:
        raise
    except Exception:  # noqa: BLE001 - any failure to open means it is not a usable workbook
        raise _invalid_file("it is not a readable .xlsx workbook.") from None
    try:
        names = list(workbook.sheetnames)
        if not names:
            raise _invalid_file("the workbook has no sheets.")
        if sheet and sheet not in names:
            raise BadRequestError(f"Sheet {sheet[:60]} does not exist in the workbook.",
                                  details={"sheet_names": names[:50]})
        worksheet = workbook[sheet or names[0]]
        if not hasattr(worksheet, "iter_rows"):
            raise _invalid_file("the selected sheet is not a worksheet.")
        if hasattr(worksheet, "reset_dimensions"):
            worksheet.reset_dimensions()
        rows: list[list[str | None]] = []
        empty_run = 0
        for record in worksheet.iter_rows(values_only=True):
            cells = list(record)
            while cells and cells[-1] is None:
                cells.pop()
            if len(cells) > MAX_COLUMNS:
                raise _invalid_file(f"it has more than {MAX_COLUMNS} columns.")
            row = [_cell_text(cell) for cell in cells]
            if any(cell is not None for cell in row):
                empty_run = 0
                rows.append(row)
                if len(rows) > limit + 1:
                    raise _invalid_file(f"it has more than {limit} rows.")
            else:
                empty_run += 1
                if empty_run > 10_000:
                    break  # trailing formatted-but-empty rows
        return rows, names
    except AppError:
        raise
    except Exception:  # noqa: BLE001
        raise _invalid_file("the workbook could not be read.") from None
    finally:
        workbook.close()


def file_type_of(file_name: str) -> str:
    suffix = Path(file_name or "").suffix.lower()
    if suffix in (".csv", ".txt"):
        return "csv"
    if suffix == ".tsv":
        return "tsv"
    if suffix == ".xlsx":
        return "xlsx"
    raise _invalid_file("only .csv, .tsv and .xlsx files are supported.")


def parse_upload(data: bytes, file_name: str, *, has_header: bool = True, delimiter: str | None = None,
                 sheet: str | None = None) -> Parsed:
    file_type = file_type_of(file_name)
    if not data:
        raise _invalid_file("it is empty.")
    warnings: list[str] = []
    sheet_names: list[str] | None = None
    is_zip = data[:4] == b"PK\x03\x04"
    if file_type == "xlsx":
        if not is_zip:
            raise _invalid_file("it is not a real .xlsx workbook.")
        raw_rows, sheet_names = _parse_xlsx(data, sheet)
    else:
        if is_zip:
            raise _invalid_file("it looks like a spreadsheet or archive, not a text file. Upload it as .xlsx.")
        raw_rows = _parse_csv(data, file_type, delimiter, warnings)
    if not raw_rows:
        raise _invalid_file("it has no data.")
    width = max(len(row) for row in raw_rows)
    if width == 0:
        raise _invalid_file("it has no columns.")
    if has_header:
        header_row, body = raw_rows[0], raw_rows[1:]
        headers = [(header_row[i] if i < len(header_row) and header_row[i] else f"column_{i + 1}")[:300]
                   for i in range(width)]
    else:
        headers, body = [f"column_{i + 1}" for i in range(width)], raw_rows
    if not body:
        raise _invalid_file("it has a header row but no data rows.")
    if len(body) > get_settings().import_max_rows:
        raise _invalid_file(f"it has more than {get_settings().import_max_rows} rows.")
    rows = [row + [None] * (width - len(row)) for row in body]
    if any(len(row) != width for row in raw_rows):
        warnings.append("Some rows have fewer cells than others; missing cells are treated as empty.")
    return Parsed(file_type=file_type, headers=headers, rows=rows, sheet_names=sheet_names, warnings=warnings)


# --------------------------------------------------------------------------- #
# Type inference and conversion
# --------------------------------------------------------------------------- #

def _is_int(text: str) -> bool:
    if not _INT_RE.match(text):
        return False
    digits = text.lstrip("+-")
    return not (len(digits) > 1 and digits.startswith("0"))  # "007" is an identifier, not a number


def _is_date(text: str) -> bool:
    if not _DATE_RE.match(text):
        return False
    try:
        date.fromisoformat(text)
        return True
    except ValueError:
        return False


def _is_timestamp(text: str, pattern: re.Pattern) -> bool:
    if not pattern.match(text):
        return False
    try:
        _parse_datetime(text)
        return True
    except ValueError:
        return False


def _parse_datetime(text: str) -> datetime:
    # Python 3.11 reads "Z", "+HH", "+HHMM" and "+HH:MM"; only a space before the zone needs removing.
    return datetime.fromisoformat(re.sub(r"\s+(?=(Z|[+-]\d{2}(:?\d{2})?)$)", "", text.strip()))


def infer_type(values: list[str | None]) -> str:
    present = [v for v in values if v is not None]
    if not present:
        return "text"
    if all(v.lower() in _TRUE | _FALSE for v in present):
        return "boolean"
    if all(_is_int(v) for v in present):
        numbers = [int(v) for v in present]
        if all(_INT32[0] <= n <= _INT32[1] for n in numbers):
            return "integer"
        if all(_INT64[0] <= n <= _INT64[1] for n in numbers):
            return "bigint"
        return "numeric"
    if all(_NUM_RE.match(v) for v in present) and not any(
            len(v.lstrip("+-")) > 1 and v.lstrip("+-")[0] == "0" and v.lstrip("+-")[1].isdigit() for v in present):
        return "numeric"
    if all(_is_date(v) for v in present):
        return "date"
    if all(_is_date(v) or _is_timestamp(v, _TS_RE) for v in present):
        return "timestamp"
    if all(_is_timestamp(v, _TSTZ_RE) for v in present):
        return "timestamptz"
    return "text"


def convert(value: str | None, type_name: str) -> Any:
    """Text cell -> Python value of the chosen type. Raises ValueError with a
    user-facing message when the cell cannot be that type."""
    if value is None:
        return None
    if type_name == "text":
        return value
    if type_name in ("integer", "bigint"):
        if not _INT_RE.match(value):
            raise ValueError("is not a whole number")
        number = int(value)
        low, high = _INT32 if type_name == "integer" else _INT64
        if not low <= number <= high:
            raise ValueError(f"is outside the range of {type_name}")
        return number
    if type_name == "numeric":
        try:
            number = Decimal(value.replace(",", "")) if re.match(r"^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$", value) \
                else Decimal(value)
        except InvalidOperation:
            raise ValueError("is not a number") from None
        if not number.is_finite():
            raise ValueError("is not a finite number")
        return number
    if type_name == "boolean":
        lowered = value.lower()
        if lowered in _TRUE or lowered == "1":
            return True
        if lowered in _FALSE or lowered == "0":
            return False
        raise ValueError("is not true/false")
    if type_name == "date":
        try:
            return date.fromisoformat(value)
        except ValueError:
            raise ValueError("is not a date (YYYY-MM-DD)") from None
    if type_name in ("timestamp", "timestamptz"):
        try:
            parsed = _parse_datetime(value)
        except ValueError:
            raise ValueError("is not a date and time (YYYY-MM-DD HH:MM:SS)") from None
        if type_name == "timestamp":
            if parsed.tzinfo is not None:
                raise ValueError("has a time zone; choose timestamptz for this column")
            return parsed
        return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)
    raise ValueError("has an unsupported type")


def _column_names(headers: list[str]) -> list[str]:
    names: list[str] = []
    for index, header in enumerate(headers, start=1):
        base = sanitize_identifier(header, fallback="col")
        if not is_safe_identifier(base):
            base = f"col_{index}"
        name, suffix = base, 2
        while name in names:
            tail = f"_{suffix}"
            name = base[: 63 - len(tail)] + tail
            suffix += 1
        names.append(name)
    return names


# --------------------------------------------------------------------------- #
# Private storage of the parsed upload
# --------------------------------------------------------------------------- #

def _safe_file_name(name: str) -> str:
    cleaned = _NAME_RE.sub("_", Path(name or "upload").name).strip(" .") or "upload"
    return cleaned[:255]


def _path_for(object_key: str) -> Path:
    root = get_settings().upload_dir_path.resolve()
    path = (root / object_key).resolve()
    if not path.is_relative_to(root):
        raise NotFoundError("import")
    return path


def _delete_asset(db: Session, asset: UploadedAsset) -> None:
    try:
        _path_for(asset.object_key).unlink(missing_ok=True)
    except (OSError, AppError):
        log.warning("could not delete import file for asset %s", asset.id)
    db.delete(asset)


def purge_expired(db: Session, workspace_id: str) -> None:
    """Removes expired import uploads of the workspace (best effort)."""
    expired = db.execute(
        select(UploadedAsset).where(
            UploadedAsset.workspace_id == workspace_id, UploadedAsset.kind == "import",
            UploadedAsset.retention_until < utcnow(),
        ).limit(50)
    ).scalars().all()
    for asset in expired:
        _delete_asset(db, asset)
    if expired:
        db.flush()


def _load_stored(db: Session, ctx: ConnectionContext, import_id: str) -> tuple[UploadedAsset, dict]:
    asset = db.get(UploadedAsset, import_id) if 0 < len(import_id) <= 36 else None
    if (asset is None or asset.kind != "import" or asset.workspace_id != ctx.workspace_id
            or asset.created_at + IMPORT_TTL < utcnow()):
        raise NotFoundError("import", import_id, message="That import was not found or has expired. Upload the "
                                                         "file again.")
    try:
        try:
            raw = _path_for(asset.object_key).read_bytes()
        except OSError:
            # Handled by another server instance (serverless): use the database copy.
            if asset.content is None:
                raise
            raw = asset.content
        stored = json.loads(raw.decode("utf-8"))
        if not isinstance(stored.get("headers"), list) or not isinstance(stored.get("rows"), list):
            raise ValueError
    except (OSError, ValueError):
        raise NotFoundError("import", import_id, message="That import is no longer available. Upload the file "
                                                         "again.") from None
    return asset, stored


# --------------------------------------------------------------------------- #
# Preview
# --------------------------------------------------------------------------- #

def preview_import(db: Session, ctx: ConnectionContext, *, file_name: str, data: bytes, has_header: bool = True,
                   delimiter: str | None = None, sheet: str | None = None) -> dict:
    settings = get_settings()
    safe_name = _safe_file_name(file_name)
    if len(data) > settings.import_max_mb * 1024 * 1024:
        raise AppError("PAYLOAD_TOO_LARGE", f"The file is larger than {settings.import_max_mb} MB.",
                       status_code=413, details={"limit": settings.import_max_mb * 1024 * 1024})
    try:
        parsed = parse_upload(data, safe_name, has_header=has_header, delimiter=delimiter, sheet=sheet)
    except AppError as exc:
        if exc.code == "INVALID_FILE":
            record_event(
                db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type="import.previewed",
                outcome="denied", target_type="import", summary="Import file rejected",
                metadata={"file_name": safe_name, "size_bytes": len(data), "reason": exc.details.get("reason")},
            )
        raise
    purge_expired(db, ctx.workspace_id)

    names = _column_names(parsed.headers)
    columns = []
    warnings = list(parsed.warnings)
    for index, (source, name) in enumerate(zip(parsed.headers, names, strict=True)):
        values = [row[index] for row in parsed.rows]
        null_count = sum(1 for v in values if v is None)
        columns.append({
            "source_name": source, "name": name, "inferred_type": infer_type(values), "nullable": null_count > 0,
            "null_count": null_count, "sample_values": values[:SAMPLE_VALUES],
        })
        if null_count and len(warnings) < 12:
            warnings.append(f"{null_count} empty value{'s' if null_count != 1 else ''} in column {source[:60]} "
                            "will be imported as NULL.")
    snapshot = get_snapshot(db, ctx.connection)
    existing = {t.name for t in snapshot.tables() if t.schema_name == SANDBOX_SCHEMA}
    existing |= sandbox_names_in_use(db, ctx.connection)
    base = sanitize_identifier(Path(safe_name).stem, fallback="import")
    if not is_safe_identifier(base):
        base = "import_table"
    suggested, suffix = base, 2
    while suggested in existing:
        tail = f"_{suffix}"
        suggested = base[: 63 - len(tail)] + tail
        suffix += 1
    if suggested != base:
        warnings.append(f"The table name {base} is already in use in {SANDBOX_SCHEMA}; {suggested} is suggested.")

    asset_id = new_id()
    stored = json.dumps({"headers": parsed.headers, "rows": parsed.rows, "file_type": parsed.file_type},
                        ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    object_key = f"imports/{ctx.workspace_id}/{asset_id}.json"
    path = _path_for(object_key)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(stored)
    now = utcnow()
    asset = UploadedAsset(
        id=asset_id, workspace_id=ctx.workspace_id, uploaded_by=ctx.user.id, kind="import", object_key=object_key,
        file_name=safe_name, file_type=parsed.file_type, size_bytes=len(data),
        checksum="sha256:" + hashlib.sha256(stored).hexdigest(), retention_until=now + IMPORT_TTL, created_at=now,
        content=stored if settings.store_uploads_in_db else None,
    )
    db.add(asset)
    try:
        db.flush()
        record_event(
            db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type="import.previewed",
            target_type="import", target_id=asset_id,
            summary=f"Previewed import of {safe_name} ({len(parsed.rows)} rows, {len(columns)} columns)",
            metadata={"file_name": safe_name, "file_type": parsed.file_type, "size_bytes": len(data),
                      "row_count": len(parsed.rows), "column_count": len(columns)},
        )
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return {
        "import_id": asset_id,
        "file_name": safe_name,
        "file_type": parsed.file_type,
        "size_bytes": len(data),
        "sheet_names": parsed.sheet_names,
        "row_count": len(parsed.rows),
        "suggested_table_name": suggested,
        "columns": columns,
        "sample_rows": parsed.rows[:SAMPLE_ROWS],
        "allowed_types": list(IMPORT_TYPES),
        "warnings": warnings,
        "expires_at": iso(now + IMPORT_TTL),
    }


# --------------------------------------------------------------------------- #
# Commit
# --------------------------------------------------------------------------- #

def _role_name(url: str, fallback: str) -> str:
    try:
        return make_url(normalize_db_url(url)).username or fallback
    except Exception:  # noqa: BLE001 - configuration problems fall back to the documented role names
        return fallback


def _plan(request: ImportCommitRequest, stored: dict) -> tuple[list[dict], str]:
    """Validates the requested table shape. -> (included columns with source index, DDL text)."""
    if request.confirm is not True:
        raise BadRequestError("Set confirm to true to create the table and import the rows.")
    if not is_safe_identifier(request.table_name) or request.table_name.startswith("pg_"):
        raise BadRequestError(
            "The table name must be lower snake case (a-z, 0-9, _), start with a letter or underscore, be at most "
            "63 characters and not be a reserved word.", details={"table_name": request.table_name})
    headers: list[str] = stored["headers"]
    included: list[dict] = []
    seen_sources: set[int] = set()
    names: set[str] = set()
    for spec in request.columns:
        candidates = [i for i, h in enumerate(headers) if h == spec.source_name and i not in seen_sources]
        if not candidates:
            raise BadRequestError(f"Column {spec.source_name[:60]} is not a column of the uploaded file.",
                                  details={"source_name": spec.source_name[:300]})
        index = candidates[0]
        seen_sources.add(index)
        if not spec.include:
            continue
        if not is_safe_identifier(spec.name) or spec.name.startswith("pg_"):
            raise BadRequestError(f"Column name {spec.name[:40]} is not a valid identifier (lower snake case, "
                                  "not a reserved word).", details={"column": spec.name})
        if spec.type not in IMPORT_TYPES:
            raise BadRequestError(f"Type {spec.type[:30]} is not supported for imports.",
                                  details={"column": spec.name, "allowed_types": list(IMPORT_TYPES)})
        if spec.name in names:
            raise BadRequestError(f"Column name {spec.name} is used more than once.", details={"column": spec.name})
        names.add(spec.name)
        included.append({"index": index, "name": spec.name, "type": spec.type, "nullable": spec.nullable,
                         "source_name": spec.source_name})
    if not included:
        raise BadRequestError("Include at least one column.")
    if request.add_id_column and "id" in names:
        raise BadRequestError('A column is already named "id". Rename it or turn off the generated id column.',
                              details={"column": "id"})
    lines = []
    if request.add_id_column:
        lines.append("  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY")
    for column in included:
        lines.append(f"  {column['name']} {_SQL_TYPES[column['type']]}" + ("" if column["nullable"] else " NOT NULL"))
    ddl = f"CREATE TABLE {SANDBOX_SCHEMA}.{request.table_name} (\n" + ",\n".join(lines) + "\n)"
    return included, ddl


def _convert_rows(included: list[dict], rows: list[list]) -> list[tuple]:
    errors: list[dict] = []
    count = 0
    converted: list[tuple] = []
    for row_number, row in enumerate(rows, start=1):
        values = []
        for column in included:
            raw = row[column["index"]] if column["index"] < len(row) else None
            raw = raw if raw is None or isinstance(raw, str) else str(raw)
            try:
                value = convert(raw, column["type"])
                if value is None and not column["nullable"]:
                    raise ValueError("is empty but the column is NOT NULL")
            except ValueError as exc:
                count += 1
                if len(errors) < 20:
                    shown = raw if raw is None or len(raw) <= 80 else raw[:77] + "…"
                    errors.append({"row": row_number, "column": column["name"], "value": shown,
                                   "message": f"Row {row_number}, {column['name']}: "
                                              f"{'empty value' if raw is None else repr(shown)} {exc}."})
                value = None
            values.append(value)
        converted.append(tuple(values))
    if count:
        raise AppError(
            "IMPORT_VALIDATION_FAILED",
            f"{count} value{'s' if count != 1 else ''} cannot be converted to the chosen column types. "
            "Nothing was imported.",
            status_code=400, details={"errors": errors, "error_count": count, "rolled_back": False},
        )
    return converted


def commit_import(db: Session, ctx: ConnectionContext, request: ImportCommitRequest) -> dict:
    """Creates ``sandbox.<table>`` and loads every row in one owner-role
    transaction. Records a query run and audit event for success and failure."""
    settings = get_settings()
    asset, stored = _load_stored(db, ctx, request.import_id)
    included, ddl = _plan(request, stored)
    qualified_name = f"{SANDBOX_SCHEMA}.{request.table_name}"
    snapshot = get_snapshot(db, ctx.connection)
    taken = ConflictError(
        f"A table named {qualified_name} already exists. Choose another name.",
        code="TABLE_ALREADY_EXISTS", details={"tables": [qualified_name]},
    )
    if any(t.schema_name == SANDBOX_SCHEMA and t.name == request.table_name for t in snapshot.tables()) \
            or sandbox_names_taken(db, ctx.connection, [request.table_name]):
        raise taken
    decision = validate_ddl([ddl], snapshot, ctx.role)
    if decision.status != "passed":
        raise ForbiddenError(
            decision.violations[0].message if decision.violations else "The table definition is not allowed.",
            code="POLICY_DENIED", details={"policy": decision.to_dict()},
        )
    rows = _convert_rows(included, stored["rows"])

    target = sql.Identifier(SANDBOX_SCHEMA, request.table_name)
    insert = sql.SQL("INSERT INTO {} ({}) VALUES ({})").format(
        target, sql.SQL(", ").join(sql.Identifier(c["name"]) for c in included),
        sql.SQL(", ").join(sql.Placeholder() for _ in included),
    )
    reader = _role_name(settings.target_reader_url, "queryflow_reader")
    writer = _role_name(settings.target_writer_url, "queryflow_writer")
    common = {"table": qualified_name, "file_name": asset.file_name, "import_id": asset.id,
              "column_count": len(included), "query_hash": sql_hash(ddl)}

    def fail(error: AppError, rolled_back: bool | None, duration_ms: int) -> AppError:
        run = record_run(
            db, workspace_id=ctx.workspace_id, connection_id=ctx.connection.id, actor_id=ctx.user.id,
            run_type="import", source="import", status="rolled_back" if rolled_back else "failed",
            statement_type="create", sql_text=ddl, tables_used=[qualified_name], duration_ms=duration_ms,
            error_code=error.code, error_message=error.message, commit=False,
        )
        record_event(
            db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type="import.failed", outcome="error",
            target_type="import", target_id=asset.id,
            summary=f"Import into {qualified_name} failed"
                    + ("; everything was rolled back" if rolled_back else "; rollback could not be confirmed"),
            metadata={**common, "error_code": error.code, "pg_code": error.details.get("pg_code"),
                      "rolled_back": rolled_back, "run_id": run.id},
        )
        return error.with_details({"run_id": run.id, "rolled_back": rolled_back})

    started = time.perf_counter()

    def elapsed() -> int:
        return int((time.perf_counter() - started) * 1000)

    with target_connection(ctx.connection, "owner") as conn:
        transaction = conn.begin()
        raw = conn.connection.driver_connection
        phase = "statements"
        try:
            apply_write_limits(conn, statement_timeout_ms=INSERT_TIMEOUT_MS)
            with raw.cursor() as cursor:  # type: ignore[union-attr]
                cursor.execute(ddl)
                if rows:
                    cursor.executemany(insert, rows)
                cursor.execute(sql.SQL("GRANT SELECT ON {} TO {}").format(target, sql.Identifier(reader)))
                cursor.execute(sql.SQL("GRANT SELECT, INSERT, UPDATE, DELETE ON {} TO {}").format(
                    target, sql.Identifier(writer)))
            phase = "commit"
            transaction.commit()
        except Exception as exc:  # noqa: BLE001 - classified below; non-database errors are re-raised
            mapped = map_db_error(exc, timeout_ms=INSERT_TIMEOUT_MS)
            rolled_back: bool | None = None
            if phase != "commit":
                try:
                    transaction.rollback()
                    rolled_back = not bool(getattr(raw, "closed", False))
                except Exception:  # noqa: BLE001 - the rollback could not be confirmed
                    rolled_back = None
            if mapped is None:
                raise
            original = getattr(exc, "orig", None) or exc
            if isinstance(original, pg_errors.DuplicateTable) and rolled_back:
                raise fail(taken, True, elapsed()) from None
            raise fail(AppError(
                "DDL_EXECUTION_FAILED",
                "The import failed in the database" + (" and was rolled back; no table was created."
                                                       if rolled_back else "; the rollback could not be confirmed."),
                status_code=400, details={"db_message": mapped.message, "pg_code": mapped.details.get("pg_code")},
            ), rolled_back, elapsed()) from None
    duration_ms = elapsed()

    run = record_run(
        db, workspace_id=ctx.workspace_id, connection_id=ctx.connection.id, actor_id=ctx.user.id,
        run_type="import", source="import", status="succeeded", statement_type="create", sql_text=ddl,
        tables_used=[qualified_name], column_names=[c["name"] for c in included], row_count=len(rows),
        duration_ms=duration_ms, commit=False,
    )
    record_event(
        db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type="import.committed",
        target_type="import", target_id=asset.id,
        summary=f"Imported {len(rows)} rows from {asset.file_name} into {qualified_name}",
        metadata={**common, "rows_inserted": len(rows), "duration_ms": duration_ms, "run_id": run.id,
                  "add_id_column": request.add_id_column}, commit=False,
    )
    register_sandbox_tables(db, ctx.connection, [request.table_name], source="import", user_id=ctx.user.id)
    _delete_asset(db, asset)
    db.commit()
    schema_version = snapshot.version
    try:
        refreshed, _, _ = refresh_snapshot(db, ctx.connection, ctx.user)
        schema_version = refreshed.version
    except AppError:
        log.warning("schema refresh after import failed; the table exists and will appear on the next refresh")
    return {
        "run_id": run.id,
        "table": qualified_name,
        "rows_inserted": len(rows),
        "duration_ms": duration_ms,
        "rolled_back": False,
        "ddl_sql": ddl,
        "schema_version": schema_version,
    }


__all__ = [
    "Parsed", "parse_upload", "infer_type", "convert", "preview_import", "commit_import", "purge_expired",
    "file_type_of", "IMPORT_TTL",
]
