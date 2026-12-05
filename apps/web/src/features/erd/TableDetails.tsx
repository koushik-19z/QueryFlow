import { useNavigate } from "react-router-dom";
import { Code2, KeyRound, Link2, MessageSquareText, Table2, X } from "lucide-react";
import { Badge, Button, IconButton } from "@/components";
import type { SchemaSnapshot, SchemaTable } from "@/lib/api/types";
import { formatNumber } from "@/lib/format";
import { openInAsk, openInStudio } from "@/lib/handoff";
import { allTables, sqlTableName } from "@/lib/schema";

function quoteIdent(name: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

/** A plain SELECT of every column, ready to edit in SQL Studio (which validates it again before any run). */
export function selectStatement(table: SchemaTable): string {
  const name = table.schema === "public" ? quoteIdent(table.name) : `${quoteIdent(table.schema)}.${quoteIdent(table.name)}`;
  const columns = table.columns.map((c) => `  ${quoteIdent(c.name)}`).join(",\n");
  return `SELECT\n${columns || "  *"}\nFROM ${name}\nLIMIT 100`;
}

export function dataBrowserPath(table: Pick<SchemaTable, "schema" | "name">): string {
  return `/data/${encodeURIComponent(table.schema)}/${encodeURIComponent(table.name)}`;
}

export interface TableDetailsProps {
  table: SchemaTable;
  snapshot: SchemaSnapshot;
  onClose(): void;
  onFocusTable(qualifiedName: string): void;
}

export function TableDetails({ table, snapshot, onClose, onFocusTable }: TableDetailsProps) {
  const navigate = useNavigate();
  const referencedBy = allTables(snapshot).flatMap((other) =>
    other.foreign_keys
      .filter((fk) => fk.ref_schema === table.schema && fk.ref_table === table.name)
      .map((fk) => ({ table: other.qualified_name, columns: fk.columns, refColumns: fk.ref_columns, name: fk.name })),
  );
  const secondaryIndexes = table.indexes.filter((index) => !index.primary);

  return (
    <aside aria-label={`Details of ${table.qualified_name}`} className="flex h-full min-h-0 flex-col bg-surface">
      <header className="flex items-start gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-mono text-sm" title={table.qualified_name}>
            <span className="font-normal text-subtle">{table.schema}.</span>
            {table.name}
          </h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Badge tone={table.schema === "sandbox" ? "accent" : "neutral"}>{table.schema}</Badge>
            <Badge>{table.kind}</Badge>
            <Badge>{table.columns.length} columns</Badge>
            {table.row_estimate !== null && table.row_estimate >= 0 && <Badge>about {formatNumber(table.row_estimate)} rows</Badge>}
          </div>
        </div>
        <IconButton label="Close table details" size="sm" onClick={onClose}>
          <X />
        </IconButton>
      </header>

      <div className="flex flex-wrap gap-2 border-b border-line px-4 py-3">
        <Button size="sm" variant="primary" icon={<Table2 />} onClick={() => navigate(dataBrowserPath(table))}>
          Open in Data browser
        </Button>
        <Button size="sm" icon={<Code2 />} onClick={() => openInStudio(navigate, { sql: selectStatement(table), title: `Select from ${table.name}` })}>
          Insert SELECT into Studio
        </Button>
        <Button size="sm" variant="ghost" icon={<MessageSquareText />} onClick={() => openInAsk(navigate, { prompt: `Show the first 20 rows of ${sqlTableName(table)}` })}>
          Ask about this table
        </Button>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-3">
        {table.comment && <p className="text-sm text-muted">{table.comment}</p>}

        <section>
          <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Columns</h3>
          <ul className="divide-y divide-line rounded-md border border-line">
            {table.columns.map((column) => (
              <li key={column.name} className="px-2.5 py-1.5 text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex w-3.5 shrink-0 justify-center">
                    {column.is_primary_key ? (
                      <KeyRound className="h-3 w-3 text-warning" aria-label="Primary key" />
                    ) : column.is_foreign_key ? (
                      <Link2 className="h-3 w-3 text-info" aria-label="Foreign key" />
                    ) : null}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono font-medium text-fg">{column.name}</span>
                  <span className="shrink-0 font-mono text-muted">{column.type}</span>
                </div>
                <div className="ml-5 mt-0.5 flex flex-wrap gap-x-2 text-2xs text-subtle">
                  <span>{column.nullable ? "nullable" : "not null"}</span>
                  {column.is_unique && !column.is_primary_key && <span>unique</span>}
                  {column.is_identity && <span>identity</span>}
                  {column.default !== null && <span className="font-mono">default {column.default}</span>}
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">References ({table.foreign_keys.length})</h3>
          {table.foreign_keys.length === 0 ? (
            <p className="text-xs text-muted">This table has no foreign keys.</p>
          ) : (
            <ul className="space-y-1.5">
              {table.foreign_keys.map((fk) => {
                const target = `${fk.ref_schema}.${fk.ref_table}`;
                return (
                  <li key={fk.name} className="text-xs">
                    <span className="font-mono text-fg">{fk.columns.join(", ")}</span>
                    <span className="text-muted"> references </span>
                    <button type="button" className="qf-link font-mono" onClick={() => onFocusTable(target)}>
                      {target}
                    </button>
                    <span className="font-mono text-muted"> ({fk.ref_columns.join(", ")})</span>
                    <span className="block text-2xs text-subtle">
                      on delete {fk.on_delete.toLowerCase()}, on update {fk.on_update.toLowerCase()}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section>
          <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Referenced by ({referencedBy.length})</h3>
          {referencedBy.length === 0 ? (
            <p className="text-xs text-muted">No other table references this one.</p>
          ) : (
            <ul className="space-y-1.5">
              {referencedBy.map((ref) => (
                <li key={`${ref.table}:${ref.name}`} className="text-xs">
                  <button type="button" className="qf-link font-mono" onClick={() => onFocusTable(ref.table)}>
                    {ref.table}
                  </button>
                  <span className="font-mono text-muted"> ({ref.columns.join(", ")})</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {secondaryIndexes.length > 0 && (
          <section>
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Indexes ({secondaryIndexes.length})</h3>
            <ul className="space-y-1">
              {secondaryIndexes.map((index) => (
                <li key={index.name} className="text-xs" title={index.definition}>
                  <span className="font-mono text-fg">{index.name}</span>
                  <span className="font-mono text-muted"> ({index.columns.join(", ")})</span>
                  {index.unique && <span className="ml-1 text-subtle">unique</span>}
                </li>
              ))}
            </ul>
          </section>
        )}

        {table.check_constraints.length > 0 && (
          <section>
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Checks</h3>
            <ul className="space-y-1">
              {table.check_constraints.map((check) => (
                <li key={check.name} className="break-words font-mono text-2xs text-muted">
                  {check.definition}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </aside>
  );
}
