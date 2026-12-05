"""Schema-proposal normalisation (plan 5.4, docs/API.md 3.14).

Both the vision model's output and a user's edited proposal are untrusted. They
pass through ``normalize_body`` before they are stored: identifiers become safe
lower-snake-case names, type hints are mapped onto a fixed allow-list, keys,
cardinalities and confidences are clamped to their allowed values."""

from __future__ import annotations

import re
import unicodedata

from app.core.errors import AppError
from app.core.identifiers import normalize_column_type, sanitize_identifier
from app.schemas.images import CARDINALITIES, MAX_ATTRIBUTES, MAX_ENTITIES, SOURCE_TYPES

LOW_CONFIDENCE_THRESHOLD = 0.7
HANDWRITTEN_WARNING = "This looks handwritten, so please check every table and column."
INSTRUCTION_WARNING = (
    "The picture contains text that looks like instructions. "
    "It was read as plain content and ignored as a command."
)
NO_CONTENT_WARNING = "No tables were found in the picture."
MAX_WARNINGS = 40
MAX_SAMPLE_ROWS = 10
_INSTRUCTION_RE = re.compile(
    r"ignore (all |any |the |your )?(previous|prior|above|earlier)|disregard .{0,30}instructions|system prompt|"
    r"reveal .{0,30}(password|credential|secret|key)|drop\s+table|truncate\s+table|grant\s+all|"
    r"you are now (a|an|the) ", re.IGNORECASE)


def invalid(message: str, loc: list) -> AppError:
    return AppError("VALIDATION_ERROR", message, status_code=422,
                    details={"fields": [{"loc": [str(p) for p in loc], "message": message}]})


def _has_identifier_chars(raw: str) -> bool:
    text = unicodedata.normalize("NFKD", str(raw or "")).encode("ascii", "ignore").decode("ascii")
    return bool(re.search(r"[A-Za-z0-9]", text))


def _confidence(value: object, default: float = 0.5) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    number = float(value)
    if number != number:  # NaN
        return default
    return round(min(1.0, max(0.0, number)), 2)


def _short(value: object, limit: int) -> str:
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", " ", str(value if value is not None else "")).strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _name(raw: str, *, fallback: str = "col") -> str:
    """Sanitised identifier. The policy gate refuses names that start with `pg_`, so those get a neutral prefix."""
    name = sanitize_identifier(raw, fallback=fallback)
    return f"x_{name}"[:63] if name.startswith("pg_") else name


def _lookup_key(raw: object) -> str:
    return _name(str(raw or ""), fallback="x")


def contains_instruction_text(*texts: object) -> bool:
    return any(isinstance(t, str) and _INSTRUCTION_RE.search(t) for t in texts)


def confidence_summary(body: dict) -> dict:
    values: list[float] = []
    for entity in body.get("entities", []):
        values.append(float(entity.get("confidence", 0)))
        values.extend(float(a.get("confidence", 0)) for a in entity.get("attributes", []))
    values.extend(float(r.get("confidence", 0)) for r in body.get("relationships", []))
    if not values:
        return {"overall": 0.0, "min": 0.0, "low_confidence_count": 0, "threshold": LOW_CONFIDENCE_THRESHOLD}
    return {
        "overall": round(sum(values) / len(values), 2),
        "min": round(min(values), 2),
        "low_confidence_count": sum(1 for v in values if v < LOW_CONFIDENCE_THRESHOLD),
        "threshold": LOW_CONFIDENCE_THRESHOLD,
    }


def normalize_body(raw: dict, *, strict: bool, hint: str | None = None) -> dict:
    """-> ``ProposalBody``.

    ``strict=False`` (model output): problems are repaired and reported in
    ``warnings``. ``strict=True`` (user edit): duplicate names, unusable names and
    oversize proposals are 422 VALIDATION_ERROR so the user fixes them knowingly."""
    raw = raw if isinstance(raw, dict) else {}
    warnings: list[str] = []

    source_type = str(raw.get("source_type") or "unknown").lower()
    if source_type not in SOURCE_TYPES:
        source_type = "unknown"
    if not strict and hint in SOURCE_TYPES and hint != "unknown":
        has_content = bool(raw.get("entities")) or bool(raw.get("task_text"))
        # The hint is the uploader's own statement about the image. "handwritten" always
        # wins (it forces manual review); otherwise it only fills in an undecided result.
        if has_content and (hint == "handwritten" or source_type == "unknown"):
            source_type = hint

    raw_entities = raw.get("entities") if isinstance(raw.get("entities"), list) else []
    if len(raw_entities) > MAX_ENTITIES:
        if strict:
            raise invalid(f"A design can have at most {MAX_ENTITIES} tables.", ["body", "proposal", "entities"])
        warnings.append(f"Only the first {MAX_ENTITIES} tables were kept.")
        raw_entities = raw_entities[:MAX_ENTITIES]

    entities: list[dict] = []
    entity_names: dict[str, str] = {}      # lookup key of the original name -> final name
    taken: set[str] = set()
    for e_index, item in enumerate(raw_entities):
        if not isinstance(item, dict):
            continue
        original = str(item.get("name") or "")
        loc = ["body", "proposal", "entities", e_index, "name"]
        if strict and not _has_identifier_chars(original):
            raise invalid(f"Table name {_short(original, 40)!r} has no usable letters or digits.", loc)
        name = _name(original, fallback="entity")
        if name in taken:
            if strict:
                raise invalid(f"Table name {name} is used more than once.", loc)
            base, counter = name, 2
            while name in taken:
                suffix = f"_{counter}"
                name = base[: 63 - len(suffix)] + suffix
                counter += 1
            warnings.append(f"Two tables were both named {base}; one was renamed to {name}.")
        taken.add(name)
        entity_names.setdefault(_lookup_key(original), name)
        entity_names.setdefault(name, name)
        if not strict and original.strip() and original.strip() != name and _lookup_key(original) != name:
            warnings.append(f"Table {_short(original, 40)} was renamed to {name}.")

        raw_attributes = item.get("attributes") if isinstance(item.get("attributes"), list) else []
        if len(raw_attributes) > MAX_ATTRIBUTES:
            if strict:
                raise invalid(f"Table {name} has more than {MAX_ATTRIBUTES} columns.",
                              ["body", "proposal", "entities", e_index, "attributes"])
            warnings.append(f"Only the first {MAX_ATTRIBUTES} columns of {name} were kept.")
            raw_attributes = raw_attributes[:MAX_ATTRIBUTES]
        attributes: list[dict] = []
        attribute_taken: set[str] = set()
        for a_index, attr in enumerate(raw_attributes):
            if not isinstance(attr, dict):
                continue
            a_original = str(attr.get("name") or "")
            a_loc = ["body", "proposal", "entities", e_index, "attributes", a_index, "name"]
            if strict and not _has_identifier_chars(a_original):
                raise invalid(f"Column name {_short(a_original, 40)!r} in {name} has no usable letters or digits.",
                              a_loc)
            a_name = _name(a_original, fallback="col")
            if a_name in attribute_taken:
                if strict:
                    raise invalid(f"Column name {a_name} is used more than once in {name}.", a_loc)
                base, counter = a_name, 2
                while a_name in attribute_taken:
                    suffix = f"_{counter}"
                    a_name = base[: 63 - len(suffix)] + suffix
                    counter += 1
                warnings.append(f"{name} had two columns named {base}; one was renamed to {a_name}.")
            attribute_taken.add(a_name)

            hint_text = str(attr.get("type_hint") or "")
            type_hint, recognized = normalize_column_type(hint_text)
            if not recognized:
                warnings.append(
                    f"{name}.{a_name}: column type {_short(hint_text, 30)!r} isn't supported, so it will be text."
                    if hint_text.strip() else f"{name}.{a_name}: no column type was given, so it will be text.")
            key = attr.get("key")
            key = key.lower() if isinstance(key, str) else None
            if key not in ("primary", "foreign", "unique"):
                key = None

            reference = attr.get("references")
            if not isinstance(reference, dict) and attr.get("references_entity"):
                reference = {"entity": attr.get("references_entity"), "attribute": attr.get("references_attribute")}
            if isinstance(reference, dict) and str(reference.get("entity") or "").strip() \
                    and str(reference.get("attribute") or "").strip():
                reference = {"entity": str(reference["entity"]), "attribute": str(reference["attribute"])}
            else:
                reference = None
            if reference is not None and key is None:
                key = "foreign"
            nullable = attr.get("nullable")
            nullable = bool(nullable) if isinstance(nullable, bool) else key != "primary"
            if key == "primary":
                nullable = False
            attributes.append({
                "name": a_name, "type_hint": type_hint, "key": key, "nullable": nullable,
                "confidence": _confidence(attr.get("confidence"), 1.0 if strict else 0.5),
                "references": reference,
            })
        entities.append({"name": name, "confidence": _confidence(item.get("confidence"), 1.0 if strict else 0.5),
                         "attributes": attributes})

    # Resolve references now that every entity has its final name.
    for entity in entities:
        for attribute in entity["attributes"]:
            reference = attribute["references"]
            if reference is None:
                continue
            target = entity_names.get(_lookup_key(reference["entity"]))
            attribute["references"] = {
                "entity": target or _name(reference["entity"], fallback="entity"),
                "attribute": _name(reference["attribute"], fallback="col"),
            }

    relationships: list[dict] = []
    raw_relationships = raw.get("relationships") if isinstance(raw.get("relationships"), list) else []
    for r_index, item in enumerate(raw_relationships[:200]):
        if not isinstance(item, dict):
            continue
        source = entity_names.get(_lookup_key(item.get("from_entity")))
        target = entity_names.get(_lookup_key(item.get("to_entity")))
        if source is None or target is None:
            missing = item.get("from_entity") if source is None else item.get("to_entity")
            if strict:
                raise invalid(f"Link {r_index + 1} points to table {_short(missing, 40)!r}, which is not in "
                              "this design.", ["body", "proposal", "relationships", r_index])
            warnings.append(f"A link to an unknown table, {_short(missing, 40)}, was dropped.")
            continue
        cardinality = str(item.get("cardinality") or "").lower()
        if cardinality not in CARDINALITIES:
            cardinality = "one_to_many"
        relationships.append({
            "from_entity": source, "to_entity": target,
            "from_attribute": _name(str(item["from_attribute"]), fallback="col")
            if str(item.get("from_attribute") or "").strip() else None,
            "to_attribute": _name(str(item["to_attribute"]), fallback="col")
            if str(item.get("to_attribute") or "").strip() else None,
            "cardinality": cardinality,
            "confidence": _confidence(item.get("confidence"), 1.0 if strict else 0.5),
        })

    task_text = _short(raw.get("task_text"), 4000) if isinstance(raw.get("task_text"), str) else ""
    sample = raw.get("sample_rows")
    columns: list = []
    rows: list = []
    if isinstance(sample, dict):
        columns = sample.get("columns") if isinstance(sample.get("columns"), list) else []
        rows = sample.get("rows") if isinstance(sample.get("rows"), list) else []
    elif isinstance(sample, list):
        rows = sample
        columns = raw.get("sample_columns") if isinstance(raw.get("sample_columns"), list) else []
    sample_rows = None
    if columns:
        clean_columns = [_short(c, 80) for c in columns[:100]]
        clean_rows = []
        for row in rows[:MAX_SAMPLE_ROWS]:
            if isinstance(row, list):
                cells = [None if c is None else _short(c, 200) for c in row[: len(clean_columns)]]
                cells += [None] * (len(clean_columns) - len(cells))
                clean_rows.append(cells)
        sample_rows = {"columns": clean_columns, "rows": clean_rows}

    for text in raw.get("warnings") if isinstance(raw.get("warnings"), list) else []:
        if isinstance(text, str) and text.strip():
            warnings.append(_short(text, 300))
    if not strict:
        if raw.get("instruction_text_detected") is True or contains_instruction_text(
                task_text, *[w for w in warnings]):
            warnings.insert(0, INSTRUCTION_WARNING)
        if not entities and source_type != "sql_task":
            warnings.append(NO_CONTENT_WARNING)
    if source_type == "handwritten":
        warnings.insert(0, HANDWRITTEN_WARNING)

    deduped: list[str] = []
    for warning in warnings:
        if warning not in deduped:
            deduped.append(warning)

    return {
        "source_type": source_type,
        "entities": entities,
        "relationships": relationships,
        "warnings": deduped[:MAX_WARNINGS],
        "task_text": task_text or None,
        "sample_rows": sample_rows,
    }
