import { useNavigate } from "react-router-dom";
import { Code2, KeyRound, Link2, MessageSquareText, Table2, X } from "lucide-react";
import { Badge, Button, IconButton, cn } from "@/components";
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
      <header className="flex items-start gap-2 px-5 pb-3 pt-4">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold" title={table.qualified_name}>
            <span className="font-normal text-muted">{table.schema}.</span>
            {table.name}
          </h2>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Badge size="md" tone={table.schema === "sandbox" ? "accent" : "neutral"}>
              {table.schema}
            </Badge>
            <Badge size="md">{table.kind}</Badge>
            <Badge size="md">{table.columns.length} columns</Badge>
            {table.row_estimate !== null && table.row_estimate >= 0 && <Badge size="md">about {formatNumber(table.row_estimate)} rows</Badge>}
          </div>
        </div>
        <IconButton label="Close table details" size="sm" variant="circle" onClick={onClose}>
          <X />
        </IconButton>
      </header>

      <div className="flex flex-wrap gap-2 border-b border-line px-5 pb-4">
        <Button size="sm" variant="ghost" icon={<MessageSquareText />} onClick={() => openInAsk(navigate, { prompt: `Show the first 20 rows of ${sqlTableName(table)}` })}>
          Ask about it
        </Button>
        <Button size="sm" variant="outline" icon={<Code2 />} onClick={() => openInStudio(navigate, { sql: selectStatement(table), title: `Select from ${table.name}` })}>
          Open in SQL Studio
        </Button>
        <Button size="sm" variant="primary" icon={<Table2 />} onClick={() => navigate(dataBrowserPath(table))}>
          Browse rows
        </Button>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        {table.comment && <p className="text-sm text-muted">{table.comment}</p>}

        <section>
          <h3 className="mb-2 text-xs font-semibold text-muted">Columns</h3>
          <ul className="divide-y divide-line overflow-hidden rounded-xl ring-1 ring-line">
            {table.columns.map((column) => (
              <li key={column.name} className={cn("px-3 py-2 text-xs", column.is_primary_key && "bg-accent-soft/50")}>
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex w-3.5 shrink-0 justify-center">
                    {column.is_primary_key ? (
                      <KeyRound className="h-3 w-3 text-brand" role="img" aria-label="Primary key" />
                    ) : column.is_foreign_key ? (
                      <Link2 className="h-3 w-3 text-muted" role="img" aria-label="Links to another table" />
                    ) : null}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono font-medium text-fg">{column.name}</span>
                  <span className="shrink-0 font-mono text-muted">{column.type}</span>
                </div>
                <div className="ml-5 mt-0.5 flex flex-wrap gap-x-2 text-2xs text-muted">
                  <span>{column.nullable ? "can be empty" : "required"}</span>
                  {column.is_unique && !column.is_primary_key && <span>unique</span>}
                  {column.is_identity && <span>auto-numbered</span>}
                  {column.default !== null && <span className="font-mono">default {column.default}</span>}
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h3 className="mb-2 text-xs font-semibold text-muted">Links to ({table.foreign_keys.length})</h3>
          {table.foreign_keys.length === 0 ? (
            <p className="text-xs text-muted">This table doesn't point to any other table.</p>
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
                    <span className="block text-2xs text-muted">
                      on delete {fk.on_delete.toLowerCase()}, on update {fk.on_update.toLowerCase()}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-xs font-semibold text-muted">Linked from ({referencedBy.length})</h3>
          {referencedBy.length === 0 ? (
            <p className="text-xs text-muted">No other table points to this one.</p>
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
            <h3 className="mb-2 text-xs font-semibold text-muted">Indexes ({secondaryIndexes.length})</h3>
            <ul className="space-y-1">
              {secondaryIndexes.map((index) => (
                <li key={index.name} className="text-xs" title={index.definition}>
                  <span className="font-mono text-fg">{index.name}</span>
                  <span className="font-mono text-muted"> ({index.columns.join(", ")})</span>
                  {index.unique && <span className="ml-1 text-muted">unique</span>}
                </li>
              ))}
            </ul>
          </section>
        )}

        {table.check_constraints.length > 0 && (
          <section>
            <h3 className="mb-2 text-xs font-semibold text-muted">Rules on values</h3>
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
