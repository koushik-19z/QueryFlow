// Monaco bundled locally (no CDN): editor core + PostgreSQL grammar + the base web worker.
// Import this module only from lazily loaded code (SqlEditor does) so the shell bundle stays small.
import "monaco-editor/esm/vs/editor/edcore.main";
import "monaco-editor/esm/vs/basic-languages/pgsql/pgsql.contribution";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import { loader } from "@monaco-editor/react";
import type { SchemaSnapshot, SchemaTable } from "./api/types";

export const SQL_LANGUAGE_ID = "pgsql";
export const THEME_LIGHT = "qf-light";
export const THEME_DARK = "qf-dark";

declare global {
  interface Window {
    MonacoEnvironment?: monaco.Environment;
  }
}

const SQL_KEYWORDS = [
  "SELECT", "FROM", "WHERE", "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "OFFSET", "JOIN", "INNER JOIN", "LEFT JOIN",
  "RIGHT JOIN", "FULL JOIN", "CROSS JOIN", "ON", "USING", "AS", "DISTINCT", "AND", "OR", "NOT", "IN", "BETWEEN", "LIKE",
  "ILIKE", "IS NULL", "IS NOT NULL", "EXISTS", "CASE", "WHEN", "THEN", "ELSE", "END", "UNION", "UNION ALL", "INTERSECT",
  "EXCEPT", "WITH", "ASC", "DESC", "NULLS FIRST", "NULLS LAST", "INSERT INTO", "VALUES", "UPDATE", "SET", "DELETE FROM",
  "RETURNING", "EXPLAIN", "TRUE", "FALSE", "NULL", "OVER", "PARTITION BY", "FILTER",
];

const SQL_FUNCTIONS = [
  "COUNT", "SUM", "AVG", "MIN", "MAX", "ROUND", "COALESCE", "NULLIF", "LOWER", "UPPER", "LENGTH", "TRIM", "SUBSTRING",
  "CONCAT", "CAST", "DATE_TRUNC", "EXTRACT", "NOW", "CURRENT_DATE", "TO_CHAR", "STRING_AGG", "ARRAY_AGG", "ROW_NUMBER",
  "RANK", "DENSE_RANK", "GREATEST", "LEAST", "ABS",
];

// Snapshot per editor model, so each editor completes against its own connection's schema.
const snapshotsByModel = new Map<string, SchemaSnapshot>();

export function setModelSnapshot(model: monaco.editor.ITextModel, snapshot: SchemaSnapshot | undefined): void {
  const key = model.uri.toString();
  if (snapshot) snapshotsByModel.set(key, snapshot);
  else snapshotsByModel.delete(key);
}

export function clearModelSnapshot(model: monaco.editor.ITextModel): void {
  snapshotsByModel.delete(model.uri.toString());
}

function tablesOf(snapshot: SchemaSnapshot): SchemaTable[] {
  return snapshot.schemas.flatMap((ns) => ns.tables);
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
function quoteIfNeeded(name: string): string {
  return IDENT.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

/** Maps aliases and table names used in FROM/JOIN/UPDATE/INTO clauses of `text` to snapshot tables. */
function resolveSources(text: string, tables: SchemaTable[]): Map<string, SchemaTable> {
  const byName = new Map<string, SchemaTable>();
  for (const table of tables) {
    byName.set(table.qualified_name.toLowerCase(), table);
    if (!byName.has(table.name.toLowerCase()) || table.schema === "public") byName.set(table.name.toLowerCase(), table);
  }
  const sources = new Map<string, SchemaTable>();
  const pattern = /\b(?:from|join|update|into)\s+((?:"[^"]+"|[\w$]+)(?:\.(?:"[^"]+"|[\w$]+))?)(?:\s+(?:as\s+)?("[^"]+"|[\w$]+))?/gi;
  const reserved = new Set(["where", "on", "using", "join", "inner", "left", "right", "full", "cross", "group", "order", "limit", "set", "values", "as", "union", "having", "natural", "offset", "returning"]);
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const rawName = (match[1] ?? "").replace(/"/g, "").toLowerCase();
    const table = byName.get(rawName);
    if (!table) continue;
    sources.set(table.name.toLowerCase(), table);
    const alias = (match[2] ?? "").replace(/"/g, "").toLowerCase();
    if (alias && !reserved.has(alias)) sources.set(alias, table);
  }
  return sources;
}

let configured = false;

/** Idempotent: wires the worker, the loader, themes and schema-aware completion. Returns the monaco namespace. */
export function setupMonaco(): typeof monaco {
  if (configured) return monaco;
  configured = true;

  window.MonacoEnvironment = {
    getWorker: () => new EditorWorker(),
  };
  loader.config({ monaco });

  monaco.editor.defineTheme(THEME_LIGHT, {
    base: "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#ffffff",
      "editorLineNumber.foreground": "#9aa2b1",
      "editorLineNumber.activeForeground": "#4f46e5",
      "editor.lineHighlightBackground": "#f6f7f9",
      "editorGutter.background": "#ffffff",
    },
  });
  monaco.editor.defineTheme(THEME_DARK, {
    base: "vs-dark",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#151922",
      "editorLineNumber.foreground": "#5b6478",
      "editorLineNumber.activeForeground": "#a5acfc",
      "editor.lineHighlightBackground": "#1c212c",
      "editorGutter.background": "#151922",
    },
  });

  monaco.languages.registerCompletionItemProvider(SQL_LANGUAGE_ID, {
    triggerCharacters: ["."],
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const Kind = monaco.languages.CompletionItemKind;
      const suggestions: monaco.languages.CompletionItem[] = [];
      const snapshot = snapshotsByModel.get(model.uri.toString());
      const tables = snapshot ? tablesOf(snapshot) : [];
      const linePrefix = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);
      const qualifier = /((?:"[^"]+"|[\w$]+))\.$/.exec(linePrefix)?.[1]?.replace(/"/g, "").toLowerCase();

      if (qualifier) {
        // "schema." -> tables of that schema; "table." / "alias." -> its columns.
        const namespace = snapshot?.schemas.find((ns) => ns.name.toLowerCase() === qualifier);
        if (namespace) {
          for (const table of namespace.tables) {
            suggestions.push({
              label: table.name,
              kind: Kind.Struct,
              insertText: quoteIfNeeded(table.name),
              detail: `${table.kind} in ${table.schema}`,
              range,
            });
          }
          return { suggestions };
        }
        const source = resolveSources(model.getValue(), tables).get(qualifier) ?? tables.find((t) => t.name.toLowerCase() === qualifier);
        if (source) {
          for (const column of source.columns) {
            suggestions.push({
              label: column.name,
              kind: Kind.Field,
              insertText: quoteIfNeeded(column.name),
              detail: `${column.type}${column.is_primary_key ? " · PK" : ""}${column.is_foreign_key ? " · FK" : ""}`,
              sortText: `0${String(column.ordinal).padStart(4, "0")}`,
              range,
            });
          }
        }
        return { suggestions };
      }

      const sources = resolveSources(model.getValue(), tables);
      const seenColumns = new Set<string>();
      for (const table of new Set(sources.values())) {
        for (const column of table.columns) {
          if (seenColumns.has(column.name)) continue;
          seenColumns.add(column.name);
          suggestions.push({
            label: column.name,
            kind: Kind.Field,
            insertText: quoteIfNeeded(column.name),
            detail: `${table.name} · ${column.type}`,
            sortText: `1${column.name}`,
            range,
          });
        }
      }
      for (const table of tables) {
        const insertText = table.schema === "public" ? quoteIfNeeded(table.name) : `${quoteIfNeeded(table.schema)}.${quoteIfNeeded(table.name)}`;
        suggestions.push({
          label: table.schema === "public" ? table.name : table.qualified_name,
          kind: Kind.Struct,
          insertText,
          detail: `${table.kind} · ${table.columns.length} columns`,
          documentation: table.columns.map((c) => `${c.name} ${c.type}`).join("\n"),
          sortText: `2${table.name}`,
          range,
        });
      }
      if (snapshot) {
        for (const namespace of snapshot.schemas) {
          suggestions.push({ label: namespace.name, kind: Kind.Module, insertText: namespace.name, detail: "schema", sortText: `3${namespace.name}`, range });
        }
      }
      for (const keyword of SQL_KEYWORDS) {
        suggestions.push({ label: keyword, kind: Kind.Keyword, insertText: keyword, sortText: `4${keyword}`, range });
      }
      for (const fn of SQL_FUNCTIONS) {
        const noArgs = fn === "CURRENT_DATE";
        suggestions.push({
          label: fn,
          kind: Kind.Function,
          insertText: noArgs ? fn : `${fn}($0)`,
          insertTextRules: noArgs ? undefined : monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          detail: "function",
          sortText: `5${fn}`,
          range,
        });
      }
      return { suggestions };
    },
  });

  return monaco;
}

export { monaco };
