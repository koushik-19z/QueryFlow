// Type-aware value helpers shared by the data browser, the query builder and the import wizard.
// These only shape what the user typed into JSON; the server casts and validates every value again.
import type { FilterOp, JsonValue } from "@/lib/api/types";

export type ValueKind = "integer" | "number" | "boolean" | "date" | "datetime" | "time" | "json" | "uuid" | "text";

/** Classifies a PostgreSQL type string ("character varying(120)", "numeric(3,2)", "int4", "timestamptz", ...). */
export function kindOfType(type: string | null | undefined): ValueKind {
  const t = (type ?? "").trim().toLowerCase();
  if (!t) return "text";
  if (t.endsWith("[]")) return "json";
  if (/^(smallint|integer|bigint|int2|int4|int8|int|serial|bigserial|smallserial|oid)\b/.test(t)) return "integer";
  if (/^(numeric|decimal|real|double precision|float4|float8|float|money)\b/.test(t)) return "number";
  if (/^bool/.test(t)) return "boolean";
  if (/^timestamp/.test(t)) return "datetime";
  if (/^date\b/.test(t)) return "date";
  if (/^time\b|^timetz\b/.test(t)) return "time";
  if (/^jsonb?\b/.test(t)) return "json";
  if (/^uuid\b/.test(t)) return "uuid";
  return "text";
}

/** Plain word for a kind of value ("number", "date", "yes / no"). */
export function typeWord(kind: ValueKind): string {
  switch (kind) {
    case "integer":
      return "whole number";
    case "number":
      return "number";
    case "boolean":
      return "yes / no";
    case "date":
      return "date";
    case "datetime":
      return "date and time";
    case "time":
      return "time of day";
    case "json":
      return "structured data";
    case "uuid":
      return "unique ID";
    default:
      return "text";
  }
}

export type ParseResult = { ok: true; value: JsonValue } | { ok: false; message: string };

const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Turns the text of an input into the JSON value sent to the API. Empty text is the caller's concern for non-text kinds. */
export function parseValue(kind: ValueKind, raw: string): ParseResult {
  const text = kind === "text" ? raw : raw.trim();
  switch (kind) {
    case "integer": {
      if (!INTEGER.test(text)) return { ok: false, message: "Enter a whole number." };
      const n = Number(text);
      // Beyond 2^53 a JS number loses digits; send the digits as text and let the server cast.
      return { ok: true, value: Number.isSafeInteger(n) ? n : text };
    }
    case "number": {
      if (!DECIMAL.test(text)) return { ok: false, message: "Enter a number." };
      const n = Number(text);
      if (!Number.isFinite(n)) return { ok: false, message: "Enter a finite number." };
      // Keep long decimals exact by sending them as text.
      return { ok: true, value: text.replace(/[^0-9]/g, "").length > 15 ? text : n };
    }
    case "boolean": {
      const lower = text.toLowerCase();
      if (["true", "t", "yes", "y", "1"].includes(lower)) return { ok: true, value: true };
      if (["false", "f", "no", "n", "0"].includes(lower)) return { ok: true, value: false };
      return { ok: false, message: "Choose true or false." };
    }
    case "date":
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return { ok: false, message: "Use the format YYYY-MM-DD." };
      return { ok: true, value: text };
    case "datetime":
      if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?\s*(Z|[+-]\d{2}(:?\d{2})?)?$/i.test(text)) {
        return { ok: false, message: "Use YYYY-MM-DD HH:MM:SS, optionally followed by a UTC offset such as +00:00." };
      }
      return { ok: true, value: text };
    case "time":
      if (!/^\d{2}:\d{2}(:\d{2}(\.\d+)?)?\s*(Z|[+-]\d{2}(:?\d{2})?)?$/i.test(text)) return { ok: false, message: "Use HH:MM or HH:MM:SS." };
      return { ok: true, value: text };
    case "uuid":
      if (!UUID.test(text)) return { ok: false, message: "Enter a UUID such as 123e4567-e89b-12d3-a456-426614174000." };
      return { ok: true, value: text };
    case "json":
      try {
        return { ok: true, value: JSON.parse(text) as JsonValue };
      } catch {
        return { ok: false, message: "Enter valid JSON." };
      }
    default:
      return { ok: true, value: raw };
  }
}

/** Text shown in an input for an existing value. */
export function valueToText(value: JsonValue | undefined, kind: ValueKind): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") {
    if (kind === "date") return value.slice(0, 10);
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** Loose equality for "did the user change this field" (numbers arriving as text, key order in JSON). */
export function sameValue(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
  if (typeof a === "object" || typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
  if ((typeof a === "number" || typeof b === "number") && String(a).trim() !== "" && String(b).trim() !== "") return Number(a) === Number(b);
  return String(a) === String(b);
}

// ---- filter operators (API.md 3.7: the server's allow-list) -----------------------------------------

export const FILTER_OPS: FilterOp[] = ["eq", "neq", "gt", "gte", "lt", "lte", "contains", "starts_with", "ends_with", "in", "is_null", "is_not_null"];

export const OP_LABELS: Record<FilterOp, string> = {
  eq: "equals",
  neq: "does not equal",
  gt: "greater than",
  gte: "greater than or equal",
  lt: "less than",
  lte: "less than or equal",
  contains: "contains",
  starts_with: "starts with",
  ends_with: "ends with",
  in: "is one of",
  is_null: "is empty",
  is_not_null: "is not empty",
};

export const OP_SYMBOLS: Record<FilterOp, string> = {
  eq: "=",
  neq: "≠",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  contains: "contains",
  starts_with: "starts with",
  ends_with: "ends with",
  in: "is one of",
  is_null: "is empty",
  is_not_null: "is not empty",
};

const TEXT_OPS: FilterOp[] = ["contains", "starts_with", "ends_with"];
const ORDER_OPS: FilterOp[] = ["gt", "gte", "lt", "lte"];

/** Operators that make sense for a column type (a subset of the server allow-list). */
export function opsForKind(kind: ValueKind): FilterOp[] {
  switch (kind) {
    case "integer":
    case "number":
    case "date":
    case "datetime":
    case "time":
      return ["eq", "neq", ...ORDER_OPS, "in", "is_null", "is_not_null"];
    case "boolean":
      return ["eq", "neq", "is_null", "is_not_null"];
    case "json":
      return ["is_null", "is_not_null"];
    case "uuid":
      return ["eq", "neq", "in", "is_null", "is_not_null"];
    default:
      return ["eq", "neq", ...TEXT_OPS, ...ORDER_OPS, "in", "is_null", "is_not_null"];
  }
}

export function opNeedsValue(op: FilterOp): boolean {
  return op !== "is_null" && op !== "is_not_null";
}

export const MAX_FILTERS = 20;
export const MAX_IN_VALUES = 100;

/** Parses the value box of a filter. Text-match operators always send text; `in` sends an array. */
export function parseFilterValue(kind: ValueKind, op: FilterOp, raw: string): ParseResult {
  if (!opNeedsValue(op)) return { ok: true, value: null };
  if (TEXT_OPS.includes(op)) {
    if (raw === "") return { ok: false, message: "Enter the text to match." };
    return { ok: true, value: raw };
  }
  if (op === "in") {
    const parts = raw
      .split(/[,\n]/)
      .map((p) => p.trim())
      .filter((p) => p !== "");
    if (parts.length === 0) return { ok: false, message: "Enter one or more values separated by commas." };
    if (parts.length > MAX_IN_VALUES) return { ok: false, message: `At most ${MAX_IN_VALUES} values.` };
    const values: JsonValue[] = [];
    for (const part of parts) {
      const parsed = parseValue(kind, part);
      if (!parsed.ok) return { ok: false, message: `"${part}": ${parsed.message}` };
      values.push(parsed.value);
    }
    return { ok: true, value: values };
  }
  if (kind !== "text" && raw.trim() === "") return { ok: false, message: "Enter a value." };
  return parseValue(kind, raw);
}

/** Short text for a filter chip value. */
export function filterValueText(value: JsonValue | undefined): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return `(${value.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(", ")})`;
  if (typeof value === "string") return `"${value}"`;
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
