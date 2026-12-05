import { useNavigate } from "react-router-dom";
import { ArrowRight, Copy, KeyRound, Link2, Pencil, Trash2 } from "lucide-react";
import { Badge, Button, Drawer, ErrorBanner, useToast } from "@/components";
import type { JsonValue, SchemaTable, TableFilter, TableMeta } from "@/lib/api/types";
import { copyText } from "@/lib/csv";
import { useWorkspace } from "@/lib/workspace";
import { fullValueText, PermissionNote, tablePath, type TableLinkState } from "./shared";

export interface RowDrawerProps {
  open: boolean;
  table: SchemaTable;
  meta?: TableMeta;
  row: Record<string, JsonValue> | null;
  canRequest: boolean;
  /** Why editing is unavailable for this table (no primary key, view, ...), when it is. */
  notEditableReason: string | null;
  deleteBusy: boolean;
  deleteError: unknown;
  onClose(): void;
  onEdit(): void;
  onDelete(): void;
}

/** Every field of one row at full length, links along foreign keys, and the entry points to the gated edit / delete flow. */
export function RowDrawer({ open, table, meta, row, canRequest, notEditableReason, deleteBusy, deleteError, onClose, onEdit, onDelete }: RowDrawerProps) {
  const navigate = useNavigate();
  const toast = useToast();
  const { role } = useWorkspace();

  if (!row) return null;

  const pkText = table.primary_key.length > 0 ? table.primary_key.map((name) => `${name} = ${fullValueText(row[name])}`).join(", ") : "No primary key";

  const fkByColumn = new Map<string, { table: string; column: string }>();
  for (const fk of table.foreign_keys) {
    if (fk.columns.length !== 1) continue;
    fkByColumn.set(fk.columns[0] as string, { table: `${fk.ref_schema}.${fk.ref_table}`, column: fk.ref_columns[0] ?? "" });
  }

  function openFiltered(target: string, filters: TableFilter[]) {
    const state: TableLinkState = { filters };
    onClose();
    navigate(tablePath(target), { state });
  }

  const incoming = (meta?.referenced_by ?? []).filter((ref) => ref.ref_columns.every((name) => row[name] !== null && row[name] !== undefined));
  const actionsAvailable = canRequest && !notEditableReason;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={`Row in ${table.qualified_name}`}
      description={<span className="break-all font-mono text-xs">{pkText}</span>}
      widthClassName="max-w-xl"
      footer={
        <>
          <Button
            variant="ghost"
            icon={<Copy />}
            className="mr-auto"
            onClick={async () => {
              const ok = await copyText(JSON.stringify(row, null, 2));
              if (ok) toast.success("Row copied as JSON.");
              else toast.error("The browser refused clipboard access.");
            }}
          >
            Copy as JSON
          </Button>
          <Button variant="secondary" icon={<Trash2 />} disabled={!actionsAvailable} loading={deleteBusy} onClick={onDelete} className={actionsAvailable ? "text-danger" : undefined}>
            Delete row…
          </Button>
          <Button variant="primary" icon={<Pencil />} disabled={!actionsAvailable || deleteBusy} onClick={onEdit}>
            Edit row…
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={deleteError} title="Could not preview the delete" />

        {!canRequest ? (
          <PermissionNote role={role} needs="editor" action="Requesting a row change" />
        ) : notEditableReason ? (
          <p role="note" className="rounded-md border border-line bg-sunken px-3 py-2 text-xs text-muted">
            Guided editing is not available for this table: {notEditableReason}
          </p>
        ) : null}

        <dl className="divide-y divide-line rounded-md border border-line">
          {table.columns.map((column) => {
            const value = row[column.name];
            const isNull = value === null || value === undefined;
            const fk = fkByColumn.get(column.name);
            return (
              <div key={column.name} className="grid grid-cols-1 gap-1 px-3 py-2 sm:grid-cols-[11rem_1fr] sm:gap-3">
                <dt className="min-w-0">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="break-all font-mono text-xs font-medium text-fg">{column.name}</span>
                    {column.is_primary_key && (
                      <Badge tone="accent" icon={<KeyRound />}>
                        PK
                      </Badge>
                    )}
                    {column.is_foreign_key && (
                      <Badge tone="info" icon={<Link2 />}>
                        FK
                      </Badge>
                    )}
                  </span>
                  <span className="text-2xs text-subtle">{column.type}</span>
                </dt>
                <dd className="min-w-0">
                  {isNull ? (
                    <span className="font-mono text-2xs uppercase tracking-wide text-subtle">NULL</span>
                  ) : value === "" ? (
                    <span className="text-2xs italic text-subtle">empty string</span>
                  ) : (
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-sans text-sm text-fg">{fullValueText(value)}</pre>
                  )}
                  {fk && !isNull && (
                    <button type="button" className="qf-link mt-1 inline-flex items-center gap-1 text-xs" onClick={() => openFiltered(fk.table, [{ column: fk.column, op: "eq", value }])}>
                      Open in {fk.table} <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>

        {incoming.length > 0 && (
          <section>
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Rows that reference this one</h3>
            <ul className="space-y-1">
              {incoming.map((ref) => (
                <li key={ref.constraint}>
                  <button
                    type="button"
                    className="qf-link inline-flex items-center gap-1 text-sm"
                    onClick={() =>
                      openFiltered(
                        `${ref.schema}.${ref.table}`,
                        ref.columns.map((column, i) => ({ column, op: "eq" as const, value: row[ref.ref_columns[i] as string] ?? null })),
                      )
                    }
                  >
                    <span className="font-mono text-xs">
                      {ref.schema}.{ref.table}
                    </span>
                    <span className="text-xs font-normal text-muted">where {ref.columns.join(", ")} matches</span>
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Drawer>
  );
}
