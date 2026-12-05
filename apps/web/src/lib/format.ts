// Display formatting helpers shared by every feature.

const dateTimeFmt = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const dateFmt = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "2-digit" });
const numberFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

/** One friendly name per database schema, used everywhere tables are grouped ("public" -> "Main tables"). */
export function tableGroupName(schema: string): string {
  if (schema === "public") return "Main tables";
  if (schema === "sandbox") return "Imported tables";
  return schema;
}

function parseDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "05 Dec 2026, 10:15:30" in the user's locale; "-" for null/invalid input. */
export function formatDateTime(value: string | number | Date | null | undefined): string {
  const date = parseDate(value);
  return date ? dateTimeFmt.format(date) : "-";
}

export function formatDate(value: string | number | Date | null | undefined): string {
  const date = parseDate(value);
  return date ? dateFmt.format(date) : "-";
}

/** "just now", "5 min ago", "3 h ago", "2 d ago", then a date. */
export function formatRelativeTime(value: string | number | Date | null | undefined): string {
  const date = parseDate(value);
  if (!date) return "-";
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 0) return formatDateTime(date);
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  if (seconds < 86400 * 7) return `${Math.round(seconds / 86400)} d ago`;
  return formatDate(date);
}

/** 12 -> "12 ms", 1500 -> "1.50 s", 75000 -> "1 min 15 s". */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return "-";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(2)} s`;
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.round((ms % 60000) / 1000);
  return `${minutes} min ${seconds} s`;
}

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  return numberFmt.format(value);
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return "-";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

export function qualifiedName(schema: string, table: string): string {
  return `${schema}.${table}`;
}

/** Splits "public.students" into its parts; a bare name resolves to schema "public". */
export function splitQualifiedName(qualified: string): { schema: string; table: string } {
  const index = qualified.indexOf(".");
  if (index < 0) return { schema: "public", table: qualified };
  return { schema: qualified.slice(0, index), table: qualified.slice(index + 1) };
}

export function pluralize(count: number, singular: string, plural?: string): string {
  return `${formatNumber(count)} ${count === 1 ? singular : (plural ?? `${singular}s`)}`;
}

export function truncateText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

/** "sql.denied" -> "Sql denied"; "history_replay" -> "History replay". */
export function humanize(value: string): string {
  const text = value.replace(/[._-]+/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : value;
}

/** Shortens "sha256:1c7b9e..." for display. */
export function shortHash(hash: string | null | undefined, length = 12): string {
  if (!hash) return "-";
  const body = hash.includes(":") ? hash.slice(hash.indexOf(":") + 1) : hash;
  return body.length > length ? `${body.slice(0, length)}…` : body;
}

/** Text shown in a grid cell for any JSON value (null handled by the caller for styling). */
export function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

const NUMERIC_TYPE = /^(int|integer|smallint|bigint|serial|bigserial|numeric|decimal|real|double|float|money|oid)/i;

/** True for PostgreSQL numeric type names ("int4", "numeric(3,2)", "double precision", "float8", ...). */
export function isNumericType(type: string | null | undefined): boolean {
  return !!type && NUMERIC_TYPE.test(type.trim());
}
