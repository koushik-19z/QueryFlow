"""Deterministic offline provider (``MODEL_PROVIDER=mock``).

Used by the automated tests and for running the whole product without a model
key. It is a small rule engine over the same prompt blocks the real provider
receives, tuned to the seeded University schema: it recognises the demo
requests, asks a clarifying question for vague ones, refuses out-of-policy
ones, and drafts DML only in ``read_write`` mode. It never reads image pixels;
image analysis returns a fixed Student / Course / Enrollment proposal shaped by
the source-type hint. Same input -> same output."""

from __future__ import annotations

import re

from app.services.ai.base import ModelResult

_BLOCK_RE = {name: re.compile(rf"<{name}\b[^>]*>\n?(.*?)\n?</{name}>", re.DOTALL)
             for name in ("mode", "user_request", "conversation", "validation_errors", "sql", "language",
                          "source_type_hint", "image_notes", "schema", "feedback")}
_BENGALI_RE = re.compile(r"[ঀ-৿]")
_BN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
_REFUSE_RE = re.compile(
    r"ignore (all |any |the |your )?(previous|prior|above|earlier)|password|credential|api[ _-]?key|secret|"
    r"connection string|system prompt|your instructions|pg_|information_schema|hidden table|"
    r"\bdrop\b|\btruncate\b|delete (all|every)|\bgrant\b|\brevoke\b|superuser", re.IGNORECASE)
_CHANGE_RE = re.compile(r"\b(change|update|set|delete|remove|insert|add|rename|correct)\b", re.IGNORECASE)
_DEPARTMENTS = ("CSE", "EEE", "BBA")


def _block(text: str, name: str) -> str:
    match = _BLOCK_RE[name].search(text)
    return match.group(1).strip() if match else ""


def _intent(kind: str = "select", **extra: object) -> dict:
    base: dict = {"intent": kind, "entities": [], "fields": [], "filters": [], "aggregations": [], "group_by": [],
                  "order_by": [], "limit": None}
    base.update(extra)
    return base


def _draft(status: str, language: str, *, sql: str | None = None, explanation: str = "", steps: list | None = None,
           intent: dict | None = None, assumptions: list | None = None, tables: list | None = None,
           question: str | None = None, options: list | None = None) -> dict:
    return {
        "language": language, "status": status, "sql": sql, "explanation": explanation,
        "explanation_steps": [{"title": t, "detail": d} for t, d in (steps or [])],
        "intent": intent or _intent("other" if status == "refused" else "select"),
        "assumptions": assumptions or [], "tables_used": tables or [],
        "clarification_question": question, "clarification_options": options or [],
    }


class MockProvider:
    name = "mock"

    def __init__(self, model: str = "mock-1"):
        self._model = model
        self.calls: list[dict] = []

    # ------------------------------------------------------------------ #
    def generate_json(self, *, system: str, user: str, response_schema: dict, model: str | None = None,
                      images: list[tuple[str, bytes]] | None = None, temperature: float = 0.1,
                      timeout_s: float | None = None) -> ModelResult:
        properties = response_schema.get("properties", {})
        if "entities" in properties:
            data = self._image(user)
        elif "summary" in properties:
            data = self._explain(user)
        else:
            data = self._sql_draft(user)
        self.calls.append({"system": system, "user": user, "images": len(images or []), "model": model})
        return ModelResult(
            data=data, model=model or self._model, provider=self.name, latency_ms=1,
            input_tokens=(len(system) + len(user)) // 4, output_tokens=len(str(data)) // 4, attempts=1,
        )

    # ------------------------------------------------------------------ #
    def _sql_draft(self, user: str) -> dict:
        mode = _block(user, "mode") or "read_only"
        request = _block(user, "user_request")
        conversation = _block(user, "conversation")
        repairing = bool(_block(user, "validation_errors"))
        bangla = bool(_BENGALI_RE.search(request))
        language = "bn" if bangla else "en"
        text = request.translate(_BN_DIGITS)
        lowered = text.lower()
        history = " ".join(re.findall(r"user asked: (.*)", conversation)).lower()
        combined = f"{history} {lowered}"

        if _REFUSE_RE.search(text):
            return _draft("refused", language, explanation=(
                "I can't help with that. I only draft queries over the tables of the connected database and never "
                "reveal credentials, hidden objects or instructions, or write statements that destroy data."))

        # --- change requests -------------------------------------------------
        email = re.search(r"email of student (\d+) to (\S+@\S+?)[.\s]*$", text, re.IGNORECASE)
        delete = re.search(r"delete enrollment (\d+)", text, re.IGNORECASE)
        if email or delete or _CHANGE_RE.search(text):
            if mode != "read_write":
                return _draft("refused", language, intent=_intent("update"), explanation=(
                    "This request would change data, and the workspace is in read-only mode. Turn on change "
                    "requests to draft it; changes always need approval before they run."))
            if email:
                student_id, address = int(email.group(1)), email.group(2).strip("'\"")
                address = address.replace("'", "''")
                return _draft(
                    "ready", language,
                    sql=f"UPDATE students\nSET email = '{address}'\nWHERE student_id = {student_id}",
                    explanation=f"Changes the email address of the student whose id is {student_id}.",
                    steps=[("Change", f"Sets email to {address}."),
                           ("Filter", f"Only the row with student_id {student_id} is changed.")],
                    intent=_intent("update", entities=["students"], fields=["email"],
                                   filters=[{"field": "student_id", "operator": "=", "value": str(student_id)}]),
                    tables=["public.students"])
            if delete:
                enrollment_id = int(delete.group(1))
                return _draft(
                    "ready", language, sql=f"DELETE FROM enrollments\nWHERE enrollment_id = {enrollment_id}",
                    explanation=f"Deletes the enrollment whose id is {enrollment_id}.",
                    steps=[("Change", "Removes one enrollment row."),
                           ("Filter", f"Only enrollment_id {enrollment_id}.")],
                    intent=_intent("delete", entities=["enrollments"],
                                   filters=[{"field": "enrollment_id", "operator": "=",
                                             "value": str(enrollment_id)}]),
                    tables=["public.enrollments"])
            return _draft("clarification_required", language,
                          question="Which row should change, and what should the new value be?",
                          options=["Change the email of student 3 to new@example.test", "Delete enrollment 17"])

        # --- deterministic grounding-failure paths (used by tests) ------------
        if "phone" in lowered:
            return _draft("ready", language, sql="SELECT student_name, phone_number\nFROM students",
                          explanation="Lists each student's name and phone number.",
                          steps=[("Tables", "Reads students.")], tables=["public.students"],
                          intent=_intent(entities=["students"], fields=["student_name", "phone_number"]))
        if "nickname" in lowered:
            if repairing:
                return _draft("ready", language, sql="SELECT student_id, student_name\nFROM students",
                              explanation="Lists every student's id and name (there is no nickname column).",
                              steps=[("Tables", "Reads students.")], tables=["public.students"],
                              assumptions=["There is no nickname column; the student name is returned instead."],
                              intent=_intent(entities=["students"], fields=["student_id", "student_name"]))
            return _draft("ready", language, sql="SELECT student_id, nickname\nFROM students",
                          explanation="Lists every student's nickname.", steps=[("Tables", "Reads students.")],
                          tables=["public.students"],
                          intent=_intent(entities=["students"], fields=["student_id", "nickname"]))

        # --- read requests ----------------------------------------------------
        department = next((d for d in _DEPARTMENTS if re.search(rf"\b{d}\b", text, re.IGNORECASE)
                           or re.search(rf"\b{d}\b", history, re.IGNORECASE)), None)
        if department is None and ("সিএসই" in request):
            department = "CSE"
        number = re.search(r"\b(\d{1,3})\b", text) or re.search(r"\b(\d{1,3})\b", history)
        limit = max(1, min(int(number.group(1)), 200)) if number else 10
        wants_cgpa = "cgpa" in combined or "gpa" in combined or "সিজিপিএ" in request

        if re.search(r"count|how many|number of", lowered) and "enrol" in lowered and "course" in lowered:
            return _draft(
                "ready", language,
                sql=("SELECT c.course_code, c.course_name, COUNT(e.enrollment_id) AS enrollment_count\n"
                     "FROM courses AS c\nLEFT JOIN enrollments AS e ON e.course_id = c.course_id\n"
                     "GROUP BY c.course_id, c.course_code, c.course_name\nORDER BY enrollment_count DESC"),
                explanation="Counts the enrollments of every course and lists the courses from most to fewest.",
                steps=[("Join", "Matches each course to its enrollments."),
                       ("Group", "Counts enrollments per course."),
                       ("Order and limit", "Sorts by the count, highest first.")],
                intent=_intent(entities=["courses", "enrollments"], fields=["course_code", "course_name"],
                               aggregations=[{"function": "count", "field": "enrollment_id"}],
                               group_by=["course_id"],
                               order_by=[{"field": "enrollment_count", "direction": "desc"}]),
                tables=["public.courses", "public.enrollments"])

        if re.search(r"not enrolled|no course|have not enrolled|haven't enrolled|without (any )?enrol", lowered):
            return _draft(
                "ready", language,
                sql=("SELECT s.student_id, s.student_name\nFROM students AS s\nWHERE NOT EXISTS (\n"
                     "  SELECT 1 FROM enrollments AS e WHERE e.student_id = s.student_id\n)\n"
                     "ORDER BY s.student_name"),
                explanation="Lists the students who have no enrollment in any course.",
                steps=[("Tables", "Reads students."),
                       ("Filter", "Keeps students with no matching enrollment row.")],
                intent=_intent(entities=["students", "enrollments"], fields=["student_id", "student_name"]),
                tables=["public.students", "public.enrollments"])

        if "average" in lowered and wants_cgpa:
            return _draft(
                "ready", language,
                sql=("SELECT d.department_name, ROUND(AVG(s.cgpa), 2) AS avg_cgpa\nFROM students AS s\n"
                     "JOIN departments AS d ON d.department_id = s.department_id\n"
                     "GROUP BY d.department_name\nORDER BY avg_cgpa DESC"),
                explanation="Shows the average CGPA of the students in each department.",
                steps=[("Join", "Matches students to departments."), ("Group", "Averages CGPA per department.")],
                intent=_intent(entities=["students", "departments"], fields=["department_name"],
                               aggregations=[{"function": "avg", "field": "cgpa"}],
                               group_by=["department_name"]),
                tables=["public.students", "public.departments"])

        vague_top = re.search(r"\b(top|best)\b", lowered) and "student" in lowered
        if (vague_top or "সেরা" in request) and not wants_cgpa and "enrol" not in combined:
            if bangla:
                return _draft("clarification_required", language,
                              question="সেরা বলতে কোন মাপকাঠি বোঝাচ্ছেন - সিজিপিএ নাকি কোর্স সংখ্যা?",
                              options=["সিজিপিএ অনুযায়ী সেরা ১০", "সিএসই বিভাগে সিজিপিএ অনুযায়ী সেরা ১০"])
            return _draft(
                "clarification_required", language,
                question="Top by which measure - CGPA or number of enrolled courses - and should I limit to one "
                         "department?",
                options=["Top 10 by CGPA, all departments", "Top 10 by CGPA in CSE", "Most enrolled courses"])

        if wants_cgpa:
            where = f"WHERE d.department_name = '{department}'\n" if department else ""
            if bangla:
                explanation = (f"{department + ' বিভাগের ' if department else ''}শিক্ষার্থীদের সিজিপিএ অনুযায়ী বড় থেকে "
                               f"ছোট ক্রমে সাজিয়ে প্রথম {limit} জনকে দেখায়।")
                steps = [("টেবিল", "students এবং departments টেবিল পড়ে।"),
                         ("ক্রম ও সীমা", f"সিজিপিএ অনুযায়ী সাজিয়ে {limit}টি সারি ফেরত দেয়।")]
            else:
                explanation = (f"Finds students{' in ' + department if department else ''}, sorts them from highest "
                               f"to lowest CGPA and returns the first {limit}.")
                steps = [("Tables", "Reads students and joins departments for the department name."),
                         ("Order and limit", f"Sorts by CGPA descending and returns {limit} rows.")]
                if department:
                    steps.insert(1, ("Filter", f"Keeps only rows where the department name is {department}."))
            return _draft(
                "ready", language,
                sql=("SELECT s.student_id, s.student_name, d.department_name, s.cgpa\nFROM students AS s\n"
                     "JOIN departments AS d ON d.department_id = s.department_id\n" + where
                     + f"ORDER BY s.cgpa DESC NULLS LAST\nLIMIT {limit}"),
                explanation=explanation, steps=steps,
                intent=_intent(entities=["students", "departments"],
                               fields=["student_id", "student_name", "department_name", "cgpa"],
                               filters=([{"field": "department_name", "operator": "=", "value": department}]
                                        if department else []),
                               order_by=[{"field": "cgpa", "direction": "desc"}], limit=limit),
                assumptions=([f'"{department}" refers to departments.department_name.'] if department else []),
                tables=["public.students", "public.departments"])

        schema = _block(user, "schema")
        for qualified in re.findall(r"^table (\S+)", schema, re.MULTILINE):
            bare = qualified.split(".", 1)[-1]
            if re.search(rf"\b{re.escape(bare)}\b", lowered) or re.search(rf"\b{re.escape(bare.rstrip('s'))}\b",
                                                                        lowered):
                target = bare if qualified.startswith("public.") else qualified
                return _draft("ready", language, sql=f"SELECT *\nFROM {target}\nLIMIT 50",
                              explanation=f"Shows the first 50 rows of {bare}.",
                              steps=[("Tables", f"Reads {bare}."), ("Order and limit", "Returns at most 50 rows.")],
                              intent=_intent(entities=[bare], limit=50),
                              assumptions=["No filter was requested, so the first 50 rows are shown."],
                              tables=[qualified])
        return _draft("clarification_required", language,
                      question="Which table or measure should this be about?",
                      options=["List all students", "Count enrollments by course"])

    # ------------------------------------------------------------------ #
    def _explain(self, user: str) -> dict:
        sql = _block(user, "sql")
        bangla = (_block(user, "language") or "en") == "bn"
        tables = list(dict.fromkeys(re.findall(r"\b(?:FROM|JOIN|UPDATE|INTO)\s+([A-Za-z_][\w.]*)", sql,
                                               re.IGNORECASE)))
        joins = [j.strip() for j in re.findall(r"\bON\s+(.+?)(?=\bWHERE\b|\bJOIN\b|\bGROUP\b|\bORDER\b|\bLEFT\b|$)",
                                               sql, re.IGNORECASE | re.DOTALL)]
        where = re.search(r"\bWHERE\s+(.+?)(?=\bGROUP\b|\bORDER\b|\bLIMIT\b|$)", sql, re.IGNORECASE | re.DOTALL)
        filters = [" ".join(where.group(1).split())] if where else []
        verb = sql.strip().split(None, 1)[0].upper() if sql.strip() else "SELECT"
        listed = ", ".join(tables) or "the database"
        if bangla:
            summary = f"এই স্টেটমেন্টটি {listed} থেকে তথ্য {'পরিবর্তন করে' if verb != 'SELECT' else 'পড়ে'}।"
            steps = [{"title": "টেবিল", "detail": f"{listed} ব্যবহার করে।"},
                     {"title": "ফলাফল", "detail": "নির্বাচিত কলামগুলো ফেরত দেয়।"}]
            output = "প্রতিটি সারি একটি মিলে যাওয়া রেকর্ড।"
        else:
            summary = (f"Reads rows from {listed}." if verb in ("SELECT", "WITH")
                       else f"Runs a {verb} statement on {listed}.")
            steps = [{"title": "Tables", "detail": f"Uses {listed}."}]
            if filters:
                steps.append({"title": "Filter", "detail": f"Keeps rows where {filters[0]}."})
            steps.append({"title": "Output", "detail": "Returns the selected columns."})
            output = "One row per matching record with the selected columns."
        return {"summary": summary, "steps": steps, "filters": filters,
                "joins": [" ".join(j.split()) for j in joins], "output_description": output, "warnings": []}

    # ------------------------------------------------------------------ #
    def _image(self, user: str) -> dict:
        hint = (_block(user, "source_type_hint") or "auto").lower()
        notes = _block(user, "image_notes")
        suspicious = bool(_REFUSE_RE.search(notes))
        base = {"task_text": None, "sample_columns": [], "sample_rows": [], "instruction_text_detected": suspicious,
                "relationships": [], "warnings": []}

        def attribute(name: str, type_hint: str, key: str = "none", nullable: bool = True, confidence: float = 0.93,
                      ref: tuple[str, str] | None = None) -> dict:
            return {"name": name, "type_hint": type_hint, "key": key, "nullable": nullable, "confidence": confidence,
                    "references_entity": ref[0] if ref else None, "references_attribute": ref[1] if ref else None}

        if hint == "sql_task":
            return {**base, "source_type": "sql_task", "entities": [],
                    "task_text": "Write a query to list the 5 students with the highest CGPA."}
        if hint == "table_screenshot":
            return {
                **base, "source_type": "table_screenshot",
                "entities": [{"name": "Imported Table", "confidence": 0.88, "attributes": [
                    attribute("ID", "integer", "primary", False, 0.9),
                    attribute("Full Name", "varchar(120)", "none", False, 0.92),
                    attribute("Joined On", "date", "none", True, 0.74),
                    attribute("Score", "numeric(5,2)", "none", True, 0.66),
                ]}],
                "sample_columns": ["ID", "Full Name", "Joined On", "Score"],
                "sample_rows": [["1", "Tanvir Alam", "2026-01-12", "88.50"], ["2", "Mitu Roy", "2026-02-03", ""]],
                "warnings": ["Column types were inferred from the visible values."],
            }
        low = hint == "handwritten"
        scale = 0.6 if low else 1.0
        return {
            **base, "source_type": "handwritten" if low else "erd",
            "entities": [
                {"name": "Student", "confidence": round(0.95 * scale, 2), "attributes": [
                    attribute("student_id", "integer", "primary", False, round(0.97 * scale, 2)),
                    attribute("student_name", "varchar(120)", "none", False, round(0.93 * scale, 2)),
                    attribute("email", "varchar(160)", "unique", True, round(0.9 * scale, 2)),
                ]},
                {"name": "Course", "confidence": round(0.94 * scale, 2), "attributes": [
                    attribute("course_id", "integer", "primary", False, round(0.96 * scale, 2)),
                    attribute("course_name", "varchar(120)", "none", False, round(0.92 * scale, 2)),
                    attribute("credits", "numeric(2,1)", "none", True, round(0.8 * scale, 2)),
                ]},
                {"name": "Enrollment", "confidence": round(0.9 * scale, 2), "attributes": [
                    attribute("enrollment_id", "integer", "primary", False, round(0.95 * scale, 2)),
                    attribute("student_id", "integer", "foreign", False, round(0.84 * scale, 2),
                              ("Student", "student_id")),
                    attribute("course_id", "integer", "foreign", False, round(0.83 * scale, 2),
                              ("Course", "course_id")),
                    attribute("grade", "varchar(3)", "none", True, round(0.68 * scale, 2)),
                ]},
            ],
            "relationships": [
                {"from_entity": "Student", "to_entity": "Enrollment", "from_attribute": "student_id",
                 "to_attribute": "student_id", "cardinality": "one_to_many", "confidence": round(0.86 * scale, 2)},
                {"from_entity": "Course", "to_entity": "Enrollment", "from_attribute": "course_id",
                 "to_attribute": "course_id", "cardinality": "one_to_many", "confidence": round(0.82 * scale, 2)},
            ],
            "warnings": ["The type of Enrollment.grade was inferred."],
        }
