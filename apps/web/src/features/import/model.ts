// Pure helpers for the import wizard (F-019). Everything here only shapes and pre-checks what the user
// typed; the server sanitises identifiers, converts every value and validates the whole file again.
import type { ImportColumnSpec, ImportColumnType, ImportPreview } from "@/lib/api/types";

export const ACCEPTED_EXTENSIONS = [".csv", ".tsv", ".xlsx"] as const;
export const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
export const TARGET_SCHEMA = "sandbox";
export const MAX_COLUMNS = 100;

export type DelimiterChoice = "auto" | "comma" | "semicolon" | "tab" | "pipe";

export const DELIMITERS: { id: DelimiterChoice; label: string; value: string | null }[] = [
  { id: "auto", label: "Work it out for me", value: null },
  { id: "comma", label: "Comma  ,", value: "," },
  { id: "semicolon", label: "Semicolon  ;", value: ";" },
  { id: "tab", label: "Tab", value: "\t" },
  { id: "pipe", label: "Pipe  |", value: "|" },
];

export interface ParseOptions {
  hasHeader: boolean;
  delimiter: DelimiterChoice;
  /** xlsx sheet name; null = first sheet. */
  sheet: string | null;
}

export const DEFAULT_OPTIONS: ParseOptions = { hasHeader: true, delimiter: "auto", sheet: null };

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot).toLowerCase();
}

/** Client-side pre-check of a chosen file. The server repeats every check. */
export function checkFile(file: File, maxMb: number): string | null {
  const ext = fileExtension(file.name);
  if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(ext)) {
    return `"${file.name}" is not a supported file. Choose a .csv, .tsv or .xlsx file.`;
  }
  if (file.size === 0) return `"${file.name}" is empty.`;
  if (file.size > maxMb * 1024 * 1024) return `"${file.name}" is larger than the ${maxMb} MB import limit.`;
  return null;
}

export function buildPreviewForm(file: File, workspaceId: string, connectionId: string, options: ParseOptions): FormData {
  const form = new FormData();
  form.append("file", file, file.name);
  form.append("workspace_id", workspaceId);
  form.append("connection_id", connectionId);
  form.append("has_header", options.hasHeader ? "true" : "false");
  const isSheet = fileExtension(file.name) === ".xlsx";
  if (!isSheet) {
    const delimiter = DELIMITERS.find((d) => d.id === options.delimiter)?.value;
    if (delimiter) form.append("delimiter", delimiter);
  } else if (options.sheet) {
    form.append("sheet", options.sheet);
  }
  return form;
}

// ---- column mapping -----------------------------------------------------------------------------------

export interface ColumnDraft {
  /** Position in the file; `sample_rows[n][index]` belongs to this column. */
  index: number;
  sourceName: string;
  name: string;
  type: ImportColumnType;
  nullable: boolean;
  include: boolean;
  inferredType: ImportColumnType;
  /** Name the server suggested; used by "reset". */
  suggestedName: string;
  suggestedNullable: boolean;
  nullCount: number;
  sampleValues: (string | null)[];
}

export interface Mapping {
  tableName: string;
  addIdColumn: boolean;
  columns: ColumnDraft[];
}

/** Starting mapping for a preview. `previous` carries edits over when the same file is uploaded again. */
export function mappingFromPreview(preview: ImportPreview, previous?: Mapping | null): Mapping {
  const old = new Map((previous?.columns ?? []).map((c) => [`${c.index}:${c.sourceName}`, c]));
  const columns = preview.columns.map((c, index): ColumnDraft => {
    const kept = old.get(`${index}:${c.source_name}`);
    const type = kept && preview.allowed_types.includes(kept.type) ? kept.type : c.inferred_type;
    return {
      index,
      sourceName: c.source_name,
      name: kept?.name ?? c.name,
      type,
      nullable: kept?.nullable ?? c.nullable,
      include: kept?.include ?? true,
      inferredType: c.inferred_type,
      suggestedName: c.name,
      suggestedNullable: c.nullable,
      nullCount: c.null_count,
      sampleValues: c.sample_values,
    };
  });
  const hasIdColumn = columns.some((c) => c.include && c.name === "id");
  return {
    tableName: previous?.tableName ?? preview.suggested_table_name,
    addIdColumn: previous?.addIdColumn ?? !hasIdColumn,
    columns,
  };
}

/** Lower snake case suggestion for whatever the user typed ("Student Name" -> "student_name"). */
export function toIdentifier(raw: string): string {
  let text = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (text && /^[0-9]/.test(text)) text = `_${text}`;
  return text.slice(0, 63);
}

export function identifierProblem(name: string, what: string): string | null {
  if (name === "") return `Enter a ${what}.`;
  if (IDENTIFIER.test(name)) return null;
  if (name.length > 63) return `A ${what} has at most 63 characters.`;
  if (/^[0-9]/.test(name)) return `A ${what} cannot start with a digit.`;
  return `Use lowercase letters, digits and underscores only.`;
}

const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const BOOLEANS = new Set(["true", "false", "t", "f", "yes", "no", "y", "n", "1", "0"]);

/** Whether a sample value looks convertible to the chosen type. A cautious hint only: the server decides. */
export function looksLike(type: ImportColumnType, value: string): boolean {
  const text = value.trim();
  switch (type) {
    case "integer":
    case "bigint":
      return INTEGER.test(text);
    case "numeric":
      return DECIMAL.test(text);
    case "boolean":
      return BOOLEANS.has(text.toLowerCase());
    case "date":
      return /^\d{4}-\d{1,2}-\d{1,2}$/.test(text) || (!INTEGER.test(text) && !DECIMAL.test(text) && !Number.isNaN(Date.parse(text)));
    case "timestamp":
    case "timestamptz":
      return !INTEGER.test(text) && !DECIMAL.test(text) && !Number.isNaN(Date.parse(text));
    default:
      return true;
  }
}

export interface ColumnIssues {
  /** Blocks the import. */
  errors: string[];
  /** True when one of the errors is about the column name itself. */
  nameInvalid: boolean;
  /** Worth a look; the server has the final say. */
  warnings: string[];
}

export interface MappingCheck {
  tableError: string | null;
  tableWarning: string | null;
  /** Keyed by column index. */
  columns: Map<number, ColumnIssues>;
  general: string[];
  includedCount: number;
  errorCount: number;
  warningCount: number;
  valid: boolean;
}

export function checkMapping(mapping: Mapping, existingSandboxTables: ReadonlySet<string>): MappingCheck {
  const tableError = identifierProblem(mapping.tableName, "table name") ?? (existingSandboxTables.has(mapping.tableName) ? `${TARGET_SCHEMA}.${mapping.tableName} already exists. Choose another name.` : null);
  const tableWarning = !tableError && mapping.tableName.startsWith("pg_") ? "Names starting with pg_ are reserved by PostgreSQL and may be rejected." : null;

  const included = mapping.columns.filter((c) => c.include);
  const counts = new Map<string, number>();
  for (const c of included) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);

  const columns = new Map<number, ColumnIssues>();
  let errorCount = tableError ? 1 : 0;
  let warningCount = tableWarning ? 1 : 0;
  for (const c of mapping.columns) {
    const issues: ColumnIssues = { errors: [], nameInvalid: false, warnings: [] };
    if (c.include) {
      const problem = identifierProblem(c.name, "column name");
      if (problem) issues.errors.push(problem);
      else if ((counts.get(c.name) ?? 0) > 1) issues.errors.push(`Another included column is also named ${c.name}.`);
      else if (c.name === "id" && mapping.addIdColumn) issues.errors.push("The automatic row ID is also called id. Rename this column, or turn the automatic row ID off.");
      issues.nameInvalid = issues.errors.length > 0;

      if (!c.nullable && c.nullCount > 0) {
        issues.errors.push(`${c.nullCount} empty ${c.nullCount === 1 ? "cell" : "cells"} in the file. Tick "Can be empty", or the import will stop.`);
      }
      if (c.type !== "text") {
        const samples = c.sampleValues.filter((v): v is string => v !== null && v.trim() !== "");
        const bad = samples.filter((v) => !looksLike(c.type, v));
        if (bad.length > 0) {
          issues.warnings.push(
            `${bad.length} of ${samples.length} sample values (for example "${bad[0]}") don't look like ${typeLabel(c.type).toLowerCase()}. If any row doesn't fit, the import stops and nothing is saved. "Text" always works.`,
          );
        }
      }
    }
    errorCount += issues.errors.length;
    warningCount += issues.warnings.length;
    columns.set(c.index, issues);
  }

  const general: string[] = [];
  if (included.length === 0) {
    general.push("Include at least one column.");
    errorCount += 1;
  }
  return { tableError, tableWarning, columns, general, includedCount: included.length, errorCount, warningCount, valid: errorCount === 0 };
}

export function toColumnSpecs(mapping: Mapping): ImportColumnSpec[] {
  return mapping.columns.map((c) => ({ source_name: c.sourceName, name: c.name, type: c.type, nullable: c.nullable, include: c.include }));
}

/** Plain-language name and one-line explanation of each column type, for the mapping dropdown. */
export const TYPE_WORDS: Record<ImportColumnType, { label: string; help: string }> = {
  text: { label: "Text", help: "Any words or characters. Safe choice when unsure." },
  integer: { label: "Whole number", help: "Numbers without decimals, like 42." },
  bigint: { label: "Large whole number", help: "Whole numbers above about 2 billion." },
  numeric: { label: "Decimal number", help: "Numbers with decimals, like 3.75." },
  boolean: { label: "Yes / no", help: "true/false, yes/no or 1/0." },
  date: { label: "Date", help: "A calendar day, like 2026-12-05." },
  timestamp: { label: "Date and time", help: "A day and a time, like 2026-12-05 14:30." },
  timestamptz: { label: "Date and time (with time zone)", help: "Date and time stored with its time zone." },
};

export function typeLabel(type: ImportColumnType): string {
  return TYPE_WORDS[type]?.label ?? type;
}

const SQL_TYPES: Record<ImportColumnType, string> = {
  text: "TEXT",
  integer: "INTEGER",
  bigint: "BIGINT",
  numeric: "NUMERIC",
  boolean: "BOOLEAN",
  date: "DATE",
  timestamp: "TIMESTAMP",
  timestamptz: "TIMESTAMPTZ",
};

/**
 * Display-only sketch of the table the mapping describes. It is never sent anywhere: the server builds the
 * real DDL from the validated mapping and returns it after the import.
 */
export function sketchDdl(mapping: Mapping): string {
  const lines: string[] = [];
  if (mapping.addIdColumn) lines.push("  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY");
  for (const c of mapping.columns) {
    if (!c.include) continue;
    lines.push(`  ${c.name} ${SQL_TYPES[c.type]}${c.nullable ? "" : " NOT NULL"}`);
  }
  return `CREATE TABLE ${TARGET_SCHEMA}.${mapping.tableName} (\n${lines.join(",\n")}\n)`;
}

export function confirmationPhrase(mapping: Mapping, rowCount: number): string {
  return `import ${rowCount} rows into ${TARGET_SCHEMA}.${mapping.tableName}`;
}
