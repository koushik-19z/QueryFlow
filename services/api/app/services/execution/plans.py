"""EXPLAIN plan helpers: a text rendering of the JSON plan, a summary, and
cautious, evidence-based hints. Hints are observations taken from the plan and the
schema snapshot; they are never phrased as guarantees."""

from __future__ import annotations

import re

from app.schemas.schema import SchemaSnapshotOut, TableInfo

LARGE_TABLE_ROWS = 1000
_DETAIL_KEYS = (
    "Sort Key", "Group Key", "Hash Cond", "Merge Cond", "Join Filter", "Index Cond", "Recheck Cond", "Filter",
    "Rows Removed by Filter", "Sort Method", "Heap Fetches",
)


def walk(node: dict):
    """Depth-first over plan nodes."""
    yield node
    for child in node.get("Plans") or []:
        if isinstance(child, dict):
            yield from walk(child)


def root_node(plan: object) -> dict:
    if isinstance(plan, list) and plan and isinstance(plan[0], dict) and isinstance(plan[0].get("Plan"), dict):
        return plan[0]["Plan"]
    return {}


def _number(value: object) -> float | int | None:
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _node_title(node: dict) -> str:
    title = str(node.get("Node Type", "Node"))
    if node.get("Join Type") and node.get("Node Type") in ("Hash Join", "Merge Join", "Nested Loop"):
        join = str(node["Join Type"])
        if join != "Inner":
            title = f"{title} ({join})" if title == "Nested Loop" else title.replace("Join", f"{join} Join")
    if node.get("Strategy") and node.get("Node Type") == "Aggregate":
        title = {"Hashed": "HashAggregate", "Sorted": "GroupAggregate", "Plain": "Aggregate",
                 "Mixed": "MixedAggregate"}.get(str(node["Strategy"]), title)
    if node.get("Index Name"):
        title += f" using {node['Index Name']}"
    if node.get("Relation Name"):
        title += f" on {node['Relation Name']}"
        alias = node.get("Alias")
        if alias and alias != node["Relation Name"]:
            title += f" {alias}"
    elif node.get("CTE Name"):
        title += f" on {node['CTE Name']}"
    elif node.get("Function Name"):
        title += f" on {node['Function Name']}"
    return title


def _fmt(value: object) -> str:
    if isinstance(value, float):
        return f"{value:.2f}"
    return str(value)


def render_text(plan: object) -> str:
    """Text plan in the familiar ``->`` tree layout, built from the JSON plan."""
    root = root_node(plan)
    if not root:
        return ""
    lines: list[str] = []

    def emit(node: dict, depth: int) -> None:
        indent = "" if depth == 0 else " " * (6 * depth - 4) + "->  "
        detail_indent = " " * (2 if depth == 0 else 6 * depth + 2)
        line = f"{indent}{_node_title(node)}"
        if _number(node.get("Total Cost")) is not None:
            line += (f"  (cost={_fmt(float(node.get('Startup Cost', 0)))}..{_fmt(float(node['Total Cost']))} "
                     f"rows={node.get('Plan Rows', '?')} width={node.get('Plan Width', '?')})")
        if _number(node.get("Actual Total Time")) is not None:
            line += (f" (actual time={_fmt(float(node.get('Actual Startup Time', 0)))}.."
                     f"{_fmt(float(node['Actual Total Time']))} rows={node.get('Actual Rows', '?')} "
                     f"loops={node.get('Actual Loops', 1)})")
        lines.append(line)
        for key in _DETAIL_KEYS:
            if key in node and node[key] not in (None, "", []):
                value = node[key]
                if isinstance(value, list):
                    value = ", ".join(str(v) for v in value)
                lines.append(f"{detail_indent}{key}: {value}")
        for child in node.get("Plans") or []:
            if isinstance(child, dict):
                emit(child, depth + 1)

    emit(root, 0)
    top = plan[0] if isinstance(plan, list) and plan and isinstance(plan[0], dict) else {}
    if _number(top.get("Planning Time")) is not None:
        lines.append(f"Planning Time: {float(top['Planning Time']):.3f} ms")
    if _number(top.get("Execution Time")) is not None:
        lines.append(f"Execution Time: {float(top['Execution Time']):.3f} ms")
    return "\n".join(lines)


def summarize(plan: object, analyzed: bool) -> dict:
    root = root_node(plan)
    top = plan[0] if isinstance(plan, list) and plan and isinstance(plan[0], dict) else {}
    node_types: list[str] = []
    relations: list[str] = []
    for node in walk(root) if root else []:
        kind = str(node.get("Node Type", ""))
        if kind and kind not in node_types:
            node_types.append(kind)
        relation = node.get("Relation Name")
        if relation and relation not in relations:
            relations.append(str(relation))
    return {
        "startup_cost": _number(root.get("Startup Cost")),
        "total_cost": _number(root.get("Total Cost")),
        "plan_rows": _number(root.get("Plan Rows")),
        "node_types": node_types,
        "relations": relations,
        "analyzed": bool(analyzed),
        "execution_time_ms": _number(top.get("Execution Time")) if analyzed else None,
        "planning_time_ms": _number(top.get("Planning Time")),
    }


def _table_for(node: dict, snapshot: SchemaSnapshotOut) -> TableInfo | None:
    name = node.get("Relation Name")
    if not name:
        return None
    return snapshot.find_table(str(name), str(node["Schema"]) if node.get("Schema") else None)


def _table_rows(node: dict, table: TableInfo | None) -> int | None:
    if table is not None and table.row_estimate is not None and table.row_estimate >= 0:
        return int(table.row_estimate)
    return None


def _has_leading_index(table: TableInfo, column: str) -> bool:
    return any(index.columns and index.columns[0] == column for index in table.indexes)


def _columns_in(text: str, table: TableInfo) -> list[str]:
    words = set(re.findall(r"[A-Za-z_][A-Za-z_0-9]*", text or ""))
    return [column.name for column in table.columns if column.name in words]


def build_hints(plan: object, snapshot: SchemaSnapshotOut, warnings: list[str], analyzed: bool) -> list[dict]:
    hints: list[dict] = []
    seen: set[str] = set()

    def add(severity: str, title: str, detail: str, evidence: str) -> None:
        if title not in seen and len(hints) < 12:
            seen.add(title)
            hints.append({"severity": severity, "title": title, "detail": detail, "evidence": evidence})

    root = root_node(plan)
    nodes = list(walk(root)) if root else []
    for node in nodes:
        kind = str(node.get("Node Type", ""))
        table = _table_for(node, snapshot)
        relation = str(node.get("Relation Name") or "")
        if kind == "Seq Scan" and relation:
            rows = _table_rows(node, table)
            shown = rows if rows is not None else node.get("Plan Rows")
            filter_text = str(node.get("Filter") or "")
            if filter_text and rows is not None and rows >= LARGE_TABLE_ROWS:
                filtered = _columns_in(filter_text, table) if table else []
                unindexed = [c for c in filtered if table is not None and not _has_leading_index(table, c)]
                target = f" on {', '.join(unindexed)}" if unindexed else ""
                add("warning", f"Sequential scan with a filter on {relation}",
                    f"The planner reads all of {relation} (about {rows} rows) and then applies the filter. "
                    f"If this query runs often, an index{target} may reduce the work; check the plan again "
                    "after any change, because the planner can still prefer a scan when most rows match.",
                    f"Seq Scan on {relation}, Filter: {filter_text[:160]}, table rows about {rows}")
            else:
                reason = "and applies the filter afterwards" if filter_text else "because no filter narrows it"
                add("info", f"Sequential scan on {relation}",
                    f"The planner reads the whole table (about {shown} rows) {reason}. For a table this small "
                    "that is normally the cheapest plan; an index would only help if the table grows substantially.",
                    f"Seq Scan on {relation}, plan rows {node.get('Plan Rows')}"
                    + (f", Filter: {filter_text[:120]}" if filter_text else ""))
        if kind == "Sort":
            keys = node.get("Sort Key") or []
            key_text = ", ".join(str(k) for k in keys) if isinstance(keys, list) else str(keys)
            input_rows = max((child.get("Plan Rows") or 0) for child in node.get("Plans") or [{}])
            method = str(node.get("Sort Method") or "")
            if "external" in method.lower():
                add("warning", "Sort spilled to disk",
                    "The sort did not fit in memory for this run and used temporary files, which is usually slower. "
                    "Returning fewer rows or columns before sorting may avoid it.",
                    f"Sort Method: {method}, Sort Key: {key_text[:120]}")
            elif input_rows >= LARGE_TABLE_ROWS:
                add("info", "Explicit sort step",
                    f"About {input_rows} rows are sorted by {key_text[:120]}. No index supplied this order in the "
                    "chosen plan. An index on the sort columns can sometimes remove the sort, mainly when combined "
                    "with LIMIT.",
                    f"Sort node, input rows about {input_rows}, Sort Key: {key_text[:120]}")
        if kind in ("Hash Join", "Merge Join", "Nested Loop"):
            condition = str(node.get("Hash Cond") or node.get("Merge Cond") or node.get("Join Filter") or "")
            for child in walk(node):
                child_table = _table_for(child, snapshot)
                if child.get("Node Type") != "Seq Scan" or child_table is None or not condition:
                    continue
                rows = _table_rows(child, child_table) or 0
                for foreign_key in child_table.foreign_keys:
                    if len(foreign_key.columns) != 1:
                        continue
                    column = foreign_key.columns[0]
                    if column in _columns_in(condition, child_table) and not _has_leading_index(child_table, column) \
                            and rows >= LARGE_TABLE_ROWS:
                        add("info", f"Join column {child_table.name}.{column} has no index",
                            f"The join uses the foreign key column {column} of {child_table.name} "
                            f"(about {rows} rows), which has no index starting with that column. An index there may "
                            "help joins and lookups on this relationship as the table grows.",
                            f"{kind}, condition {condition[:140]}; Seq Scan on {child_table.name}")
        if analyzed:
            planned, actual = _number(node.get("Plan Rows")), _number(node.get("Actual Rows"))
            if planned is not None and actual is not None and max(planned, actual) >= 100:
                ratio = max(planned, actual) / max(1.0, float(min(planned, actual)))
                if ratio >= 10:
                    add("info", f"Row estimate differs from actual rows at {kind}",
                        f"The planner expected about {planned} rows but the step produced {actual}. Large gaps can "
                        "lead to a poor plan choice; table statistics may be out of date.",
                        f"{_node_title(node)}: plan rows {planned}, actual rows {actual}")
    for warning in warnings:
        if warning.startswith("No LIMIT"):
            add("info", "No LIMIT clause",
                "The query does not limit its result. QueryFlow returns at most the configured row cap; adding "
                "LIMIT makes the intent explicit and can let the database stop early.",
                warning)
        elif warning.startswith("SELECT *"):
            add("info", "SELECT * returns every column",
                "Listing only the columns you need reduces the data that has to be read and transferred.",
                warning)
    return hints
