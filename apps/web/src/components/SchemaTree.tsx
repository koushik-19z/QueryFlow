import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Database, Eye, KeyRound, Link2, RefreshCw, Search, Table2, X } from "lucide-react";
import type { SchemaColumn, SchemaSnapshot, SchemaTable } from "@/lib/api/types";
import { formatNumber, formatRelativeTime, tableGroupName } from "@/lib/format";
import { sqlTableName } from "@/lib/schema";
import { IconButton } from "./Button";
import { ErrorBanner, SkeletonRows } from "./Feedback";
import { cn } from "./cn";

export interface SchemaTreeProps {
  snapshot: SchemaSnapshot | undefined;
  loading?: boolean;
  error?: unknown;
  /** Qualified name of the highlighted table ("public.students"). */
  selected?: string;
  onSelectTable?(table: SchemaTable): void;
  /** Double-click (or the Insert key / Enter on a column) on a table or column name. */
  onInsertText?(text: string): void;
  onRefresh?(): void;
  refreshing?: boolean;
  searchable?: boolean;
  className?: string;
}

function columnTitle(column: SchemaColumn): string {
  const parts = [column.type, column.nullable ? "nullable" : "not null"];
  if (column.is_primary_key) parts.push("primary key");
  if (column.is_foreign_key) parts.push("foreign key");
  if (column.is_unique && !column.is_primary_key) parts.push("unique");
  if (column.is_identity) parts.push("identity");
  if (column.default) parts.push(`default ${column.default}`);
  if (column.comment) parts.push(column.comment);
  return parts.join(" · ");
}

function fkTarget(table: SchemaTable, column: string): string | null {
  const fk = table.foreign_keys.find((f) => f.columns.includes(column));
  if (!fk) return null;
  const index = fk.columns.indexOf(column);
  return `${fk.ref_schema === "public" ? "" : `${fk.ref_schema}.`}${fk.ref_table}.${fk.ref_columns[index] ?? fk.ref_columns[0] ?? ""}`;
}

/** Schemas > tables > columns with types and key icons, search, select and click-to-insert. */
export function SchemaTree({
  snapshot,
  loading = false,
  error,
  selected,
  onSelectTable,
  onInsertText,
  onRefresh,
  refreshing = false,
  searchable = true,
  className,
}: SchemaTreeProps) {
  const [query, setQuery] = useState("");
  const [collapsedSchemas, setCollapsedSchemas] = useState<Set<string>>(new Set());
  const [expandedTables, setExpandedTables] = useState<Set<string>>(new Set());

  // Reveal the selected table's columns when the selection changes from outside.
  useEffect(() => {
    if (!selected) return;
    setExpandedTables((prev) => (prev.has(selected) ? prev : new Set(prev).add(selected)));
  }, [selected]);

  const needle = query.trim().toLowerCase();

  const filtered = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.schemas.map((ns) => {
      if (!needle) return { name: ns.name, tables: ns.tables.map((table) => ({ table, columns: table.columns, forced: false })) };
      const tables = ns.tables
        .map((table) => {
          const tableHit = table.name.toLowerCase().includes(needle) || table.qualified_name.toLowerCase().includes(needle);
          const columnHits = table.columns.filter((c) => c.name.toLowerCase().includes(needle) || c.type.toLowerCase().includes(needle));
          if (!tableHit && columnHits.length === 0) return null;
          return { table, columns: tableHit && columnHits.length === 0 ? table.columns : columnHits, forced: columnHits.length > 0 };
        })
        .filter((entry): entry is { table: SchemaTable; columns: SchemaColumn[]; forced: boolean } => entry !== null);
      return { name: ns.name, tables };
    });
  }, [snapshot, needle]);

  const matchCount = filtered.reduce((sum, ns) => sum + ns.tables.length, 0);

  function toggleSchema(name: string) {
    setCollapsedSchemas((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  function toggleTable(qualified: string) {
    setExpandedTables((prev) => {
      const next = new Set(prev);
      if (next.has(qualified)) next.delete(qualified);
      else next.add(qualified);
      return next;
    });
  }

  return (
    <div className={cn("flex h-full min-h-0 flex-col text-sm", className)}>
      <div className="flex items-center gap-1.5 border-b border-line px-2.5 py-2.5">
        {searchable ? (
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search tables and columns"
              aria-label="Search tables and columns"
              className="qf-field h-9 rounded-full pl-8 pr-8 text-xs [&::-webkit-search-cancel-button]:hidden"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery("")}
                className="absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-subtle hover:bg-sunken hover:text-fg"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        ) : (
          <span className="flex-1 px-1 text-xs font-semibold uppercase tracking-wide text-muted">Tables</span>
        )}
        {onRefresh && (
          <IconButton label={refreshing ? "Refreshing the table list…" : "Refresh the table list from the database"} size="sm" disabled={refreshing} onClick={onRefresh}>
            <RefreshCw className={cn(refreshing && "animate-spin")} aria-hidden="true" />
          </IconButton>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-1 py-1.5">
        {error ? (
          <ErrorBanner error={error} title="Could not load your tables" onRetry={onRefresh} className="m-1" />
        ) : loading && !snapshot ? (
          <SkeletonRows rows={6} className="p-2" />
        ) : !snapshot ? (
          <p className="px-2 py-3 text-xs text-muted">Pick a database in the top bar to see its tables.</p>
        ) : (
          <>
            {needle && matchCount === 0 && <p className="px-2 py-3 text-xs text-muted">No tables or columns match "{query.trim()}".</p>}
            <ul role="tree" aria-label="Your tables" className="space-y-0.5">
              {filtered.map((ns) => {
                const open = needle ? true : !collapsedSchemas.has(ns.name);
                if (needle && ns.tables.length === 0) return null;
                return (
                  <li key={ns.name} role="treeitem" aria-expanded={open} aria-selected={false}>
                    <button
                      type="button"
                      onClick={() => toggleSchema(ns.name)}
                      className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs font-semibold text-muted hover:bg-sunken hover:text-fg"
                    >
                      {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                      <Database className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate" title={ns.name}>{tableGroupName(ns.name)}</span>
                      <span className="ml-auto font-normal text-subtle">{ns.tables.length}</span>
                    </button>
                    {open && (
                      <ul role="group" className="ml-2 border-l border-line pl-1">
                        {ns.tables.length === 0 && (
                          <li className="px-2 py-1 text-xs text-subtle">
                            {ns.name === "sandbox" ? "No tables yet. Approved imports and diagrams create tables here." : "No tables."}
                          </li>
                        )}
                        {ns.tables.map(({ table, columns, forced }) => {
                          const expanded = forced || expandedTables.has(table.qualified_name);
                          const isSelected = selected === table.qualified_name;
                          return (
                            <li key={table.qualified_name} role="treeitem" aria-expanded={expanded} aria-selected={isSelected}>
                              <div className={cn("group flex items-center rounded-lg", isSelected ? "bg-accent-soft text-fg ring-1 ring-accent/15" : "hover:bg-sunken")}>
                                <button
                                  type="button"
                                  aria-label={`${expanded ? "Collapse" : "Expand"} columns of ${table.name}`}
                                  onClick={() => toggleTable(table.qualified_name)}
                                  className="inline-flex h-7 w-5 shrink-0 items-center justify-center text-subtle hover:text-fg"
                                >
                                  {expanded ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
                                </button>
                                <button
                                  type="button"
                                  title={`${table.qualified_name}${table.comment ? ` - ${table.comment}` : ""}${onInsertText ? "\nDouble-click to insert" : ""}`}
                                  onClick={() => {
                                    if (onSelectTable) onSelectTable(table);
                                    else toggleTable(table.qualified_name);
                                  }}
                                  onDoubleClick={() => onInsertText?.(sqlTableName(table))}
                                  onKeyDown={(event) => {
                                    if (event.key === "Insert" && onInsertText) {
                                      event.preventDefault();
                                      onInsertText(sqlTableName(table));
                                    }
                                  }}
                                  className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-2 text-left"
                                >
                                  {table.kind === "view" ? (
                                    <Eye className="h-3.5 w-3.5 shrink-0 text-info" aria-hidden="true" />
                                  ) : (
                                    <Table2 className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
                                  )}
                                  <span className="truncate font-medium">{table.name}</span>
                                  {table.row_estimate !== null && table.row_estimate >= 0 && (
                                    <span className="ml-auto shrink-0 text-2xs text-subtle" title="Approximate row count">
                                      {formatNumber(table.row_estimate)}
                                    </span>
                                  )}
                                </button>
                              </div>
                              {expanded && (
                                <ul role="group" className="ml-5 border-l border-line pl-1">
                                  {columns.map((column) => {
                                    const target = column.is_foreign_key ? fkTarget(table, column.name) : null;
                                    return (
                                      <li key={column.name} role="treeitem" aria-selected={false}>
                                        <button
                                          type="button"
                                          title={`${columnTitle(column)}${target ? ` -> ${target}` : ""}${onInsertText ? "\nDouble-click to insert" : ""}`}
                                          onDoubleClick={() => onInsertText?.(column.name)}
                                          onKeyDown={(event) => {
                                            if ((event.key === "Enter" || event.key === "Insert") && onInsertText) {
                                              event.preventDefault();
                                              onInsertText(column.name);
                                            }
                                          }}
                                          className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs hover:bg-sunken"
                                        >
                                          <span className="inline-flex w-3.5 shrink-0 justify-center">
                                            {column.is_primary_key ? (
                                              <KeyRound className="h-3 w-3 text-warning" aria-label="Primary key" />
                                            ) : column.is_foreign_key ? (
                                              <Link2 className="h-3 w-3 text-info" aria-label="Foreign key" />
                                            ) : (
                                              <span className="h-1 w-1 rounded-full bg-line-strong" aria-hidden="true" />
                                            )}
                                          </span>
                                          <span className={cn("truncate", column.is_primary_key && "font-semibold")}>{column.name}</span>
                                          {!column.nullable && !column.is_primary_key && (
                                            <span className="text-2xs text-subtle" title="NOT NULL" aria-label="not null">
                                              *
                                            </span>
                                          )}
                                          <span className="ml-auto shrink-0 truncate pl-2 font-mono text-2xs text-subtle">{column.type}</span>
                                        </button>
                                      </li>
                                    );
                                  })}
                                </ul>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>

      {snapshot && (
        <div className="border-t border-line px-3 py-2 text-2xs text-subtle" title={`Structure version ${snapshot.version}`}>
          {formatNumber(snapshot.table_count)} tables · {formatNumber(snapshot.column_count)} columns · updated {formatRelativeTime(snapshot.captured_at)}
        </div>
      )}
    </div>
  );
}
