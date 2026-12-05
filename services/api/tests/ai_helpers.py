"""Helpers shared by the be-ai tests (not a test module)."""

from __future__ import annotations

import io
import struct
import uuid
import zlib
from collections.abc import Iterator

import pytest
from PIL import Image, ImageDraw

from app.core.errors import AppError
from app.services.ai import ModelResult, set_provider_override
from app.services.ai.mock import MockProvider


class ScriptedProvider:
    """Returns queued answers in order (the last one repeats) and records every call."""

    name = "scripted"

    def __init__(self, *answers: dict | Exception):
        self.answers = list(answers)
        self.calls: list[dict] = []

    def generate_json(self, *, system, user, response_schema, model=None, images=None, temperature=0.1,
                      timeout_s=None) -> ModelResult:
        self.calls.append({"system": system, "user": user, "images": images or [], "model": model,
                           "schema": response_schema, "temperature": temperature})
        index = min(len(self.calls) - 1, len(self.answers) - 1)
        answer = self.answers[index]
        if isinstance(answer, Exception):
            raise answer
        return ModelResult(data=answer, model=model or "scripted-1", provider=self.name, latency_ms=7,
                           input_tokens=100, output_tokens=40, attempts=1)


def draft_answer(sql: str | None, *, status: str = "ready", **extra) -> dict:
    base = {
        "language": "en", "status": status, "sql": sql, "explanation": "Scripted explanation.",
        "explanation_steps": [{"title": "Tables", "detail": "Scripted step."}],
        "intent": {"intent": "select", "entities": [], "fields": [], "filters": [], "aggregations": [],
                   "group_by": [], "order_by": [], "limit": None},
        "assumptions": [], "tables_used": [], "clarification_question": None, "clarification_options": [],
    }
    base.update(extra)
    return base


def model_failure(code: str = "MODEL_ERROR", status_code: int = 502) -> AppError:
    return AppError(code, "The AI model did not return a usable answer. Try again.", status_code=status_code,
                    details={"provider": "scripted", "attempts": 3})


@pytest.fixture()
def mock_provider() -> Iterator[MockProvider]:
    """Fresh deterministic provider injected for one test."""
    provider = MockProvider()
    set_provider_override(provider)
    try:
        yield provider
    finally:
        set_provider_override(None)


@pytest.fixture()
def use_provider():
    """use_provider(provider) injects any provider for the rest of the test."""
    def install(provider):
        set_provider_override(provider)
        return provider

    try:
        yield install
    finally:
        set_provider_override(None)


# --------------------------------------------------------------------------- #
# Image fixtures
# --------------------------------------------------------------------------- #

def png_bytes(width: int = 320, height: int = 200, color=(255, 255, 255), **save) -> bytes:
    image = Image.new("RGB", (width, height), color)
    draw = ImageDraw.Draw(image)
    draw.rectangle((10, 10, width - 10, height - 10), outline=(0, 0, 0), width=2)
    draw.text((20, 20), "Student", fill=(0, 0, 0))
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", **save)
    return buffer.getvalue()


def image_bytes(fmt: str, width: int = 320, height: int = 200, **save) -> bytes:
    image = Image.new("RGB", (width, height), (240, 240, 250))
    ImageDraw.Draw(image).rectangle((20, 20, width - 20, height - 20), outline=(10, 10, 10), width=3)
    buffer = io.BytesIO()
    image.save(buffer, format=fmt, **save)
    return buffer.getvalue()


def _chunk(kind: bytes, payload: bytes) -> bytes:
    return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)


def bomb_png(width: int = 30000, height: int = 30000) -> bytes:
    """A tiny, structurally valid PNG whose header claims enormous dimensions."""
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    data = zlib.compress(b"\x00" * 64)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", header) + _chunk(b"IDAT", data) + _chunk(b"IEND", b"")


def erd_png() -> bytes:
    """Student / Course / Enrollment boxes with attribute lists and connector lines."""
    image = Image.new("RGB", (1100, 560), (255, 255, 255))
    draw = ImageDraw.Draw(image)

    def box(x: int, y: int, title: str, rows: list[str]) -> tuple[int, int, int, int]:
        width, row_h = 300, 30
        height = row_h * (len(rows) + 1) + 10
        draw.rectangle((x, y, x + width, y + height), outline=(0, 0, 0), width=3)
        draw.rectangle((x, y, x + width, y + row_h + 4), fill=(220, 230, 250), outline=(0, 0, 0), width=3)
        draw.text((x + 12, y + 8), title, fill=(0, 0, 0), font_size=20)
        for index, row in enumerate(rows):
            draw.text((x + 12, y + row_h * (index + 1) + 12), row, fill=(0, 0, 0), font_size=17)
        return x, y, x + width, y + height

    student = box(40, 60, "Student", ["PK student_id : integer", "student_name : varchar(120)",
                                      "email : varchar(160)"])
    enrollment = box(400, 300, "Enrollment", ["PK enrollment_id : integer", "FK student_id : integer",
                                              "FK course_id : integer", "semester : varchar(20)",
                                              "grade : varchar(3)"])
    course = box(760, 60, "Course", ["PK course_id : integer", "course_code : varchar(20)",
                                     "course_name : varchar(120)", "credits : numeric(2,1)"])
    draw.line((student[2] - 150, student[3], enrollment[0], enrollment[1] + 60), fill=(0, 0, 0), width=3)
    draw.text((student[2] - 140, student[3] + 6), "1", fill=(0, 0, 0), font_size=18)
    draw.text((enrollment[0] - 24, enrollment[1] + 30), "N", fill=(0, 0, 0), font_size=18)
    draw.line((course[0] + 150, course[3], enrollment[2], enrollment[1] + 60), fill=(0, 0, 0), width=3)
    draw.text((course[0] + 160, course[3] + 6), "1", fill=(0, 0, 0), font_size=18)
    draw.text((enrollment[2] + 10, enrollment[1] + 30), "N", fill=(0, 0, 0), font_size=18)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def analyze(client, data: bytes, file_name: str = "diagram.png", content_type: str = "image/png", **form):
    fields = {"workspace_id": client.context["workspace_id"], "connection_id": client.context["connection_id"]}
    fields.update({k: str(v) for k, v in form.items()})
    return client.post("/images/analyze", data=fields, files={"file": (file_name, io.BytesIO(data), content_type)})


def suffix() -> str:
    return uuid.uuid4().hex[:8]


def renamed_body(body: dict, tag: str) -> dict:
    """The proposal body with every entity renamed ``<name>_<tag>`` (references and relationships follow)."""
    def rename(name: str) -> str:
        return f"{name}_{tag}"

    entities = []
    for entity in body["entities"]:
        attributes = []
        for attribute in entity["attributes"]:
            reference = attribute.get("references")
            attributes.append({**attribute, "references": (
                {"entity": rename(reference["entity"]), "attribute": reference["attribute"]} if reference else None)})
        entities.append({**entity, "name": rename(entity["name"]), "attributes": attributes})
    relationships = [{**r, "from_entity": rename(r["from_entity"]), "to_entity": rename(r["to_entity"])}
                     for r in body["relationships"]]
    return {**body, "entities": entities, "relationships": relationships}


def drop_sandbox_tables(names: list[str]) -> None:
    """Test cleanup only: the application itself never drops tables."""
    from app.db.targets import get_target_engine

    with get_target_engine("university", "owner").begin() as conn:
        for name in names:
            bare = name.split(".", 1)[-1]
            conn.exec_driver_sql(f'DROP TABLE IF EXISTS sandbox."{bare}" CASCADE')


def sandbox_table_exists(name: str) -> bool:
    from app.db.targets import get_target_engine

    bare = name.split(".", 1)[-1]
    with get_target_engine("university", "owner").connect() as conn:
        return conn.exec_driver_sql("SELECT to_regclass(%s) IS NOT NULL", (f'sandbox."{bare}"',)).scalar_one()
