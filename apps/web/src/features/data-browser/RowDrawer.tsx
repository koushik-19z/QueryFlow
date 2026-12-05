import { useNavigate } from "react-router-dom";
import { ArrowRight, Copy, KeyRound, Link2, Pencil, Trash2 } from "lucide-react";
import { Badge, Button, Drawer, ErrorBanner, useToast } from "@/components";
import type { JsonValue, SchemaTable, TableFilter, TableMeta } from "@/lib/api/types";
import { copyText } from "@/lib/csv";
import { useWorkspace } from "@/lib/workspace";
import { fullValueText, PermissionNote, tablePath, type TableLinkState } from "./shared";
import { kindOfType, typeWord } from "./values";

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

  const pkText = table.primary_key.length > 0 ? table.primary_key.map((name) => `${name} ${fullValueText(row[name])}`).join(", ") : "This table has no row ID";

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
      title={`Row in ${table.name}`}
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
              if (ok) toast.success("Row copied.");
              else toast.error("Your browser didn't allow copying. Try again, or select the text by hand.");
            }}
          >
            Copy row
          </Button>
          <Button variant="outline" icon={<Trash2 />} disabled={!actionsAvailable} loading={deleteBusy} onClick={onDelete} className={actionsAvailable ? "text-danger" : undefined}>
            Delete…
          </Button>
          <Button variant="primary" icon={<Pencil />} disabled={!actionsAvailable || deleteBusy} onClick={onEdit}>
            Edit row
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={deleteError} title="Couldn't prepare the delete" />

        {!canRequest ? (
          <PermissionNote role={role} needs="editor" action="Changing this row" />
        ) : notEditableReason ? (
          <p role="note" className="rounded-xl bg-sunken px-4 py-3 text-xs text-muted">
            <span className="font-medium text-fg">This row can't be changed here.</span> {notEditableReason}
          </p>
        ) : null}

        <dl className="divide-y divide-line/70 overflow-hidden rounded-2xl bg-surface ring-1 ring-line/70">
          {table.columns.map((column) => {
            const value = row[column.name];
            const isNull = value === null || value === undefined;
            const fk = fkByColumn.get(column.name);
            return (
              <div key={column.name} className="grid grid-cols-1 gap-1 px-4 py-3 sm:grid-cols-[11rem_1fr] sm:gap-3">
                <dt className="min-w-0">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="break-all font-mono text-xs font-semibold text-fg">{column.name}</span>
                    {column.is_primary_key && (
                      <Badge tone="accent" icon={<KeyRound />}>
                        Row ID
                      </Badge>
                    )}
                    {column.is_foreign_key && <Badge icon={<Link2 />}>Link</Badge>}
                  </span>
                  <span className="text-2xs text-muted">{typeWord(kindOfType(column.type))}</span>
                </dt>
                <dd className="min-w-0">
                  {isNull ? (
                    <span className="text-xs italic text-subtle">Empty</span>
                  ) : value === "" ? (
                    <span className="text-xs italic text-subtle">Blank text</span>
                  ) : (
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-sans text-sm text-fg">{fullValueText(value)}</pre>
                  )}
                  {fk && !isNull && (
                    <button type="button" className="qf-link mt-1 inline-flex items-center gap-1 text-xs" onClick={() => openFiltered(fk.table, [{ column: fk.column, op: "eq", value }])}>
                      See the linked row in {fk.table.replace(/^public\./, "")} <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>

        {incoming.length > 0 && (
          <section>
            <h3 className="mb-2 text-sm font-semibold text-fg">Related rows in other tables</h3>
            <ul className="space-y-1.5">
              {incoming.map((ref) => (
                <li key={ref.constraint}>
                  <button
                    type="button"
                    className="group flex w-full items-center gap-2 rounded-xl bg-sunken/70 px-3.5 py-2.5 text-left text-sm transition-colors hover:bg-accent-soft"
                    onClick={() =>
                      openFiltered(
                        `${ref.schema}.${ref.table}`,
                        ref.columns.map((column, i) => ({ column, op: "eq" as const, value: row[ref.ref_columns[i] as string] ?? null })),
                      )
                    }
                  >
                    <span className="font-mono text-xs font-semibold text-fg">{ref.schema === "public" ? ref.table : `${ref.schema}.${ref.table}`}</span>
                    <span className="text-xs font-normal text-muted">rows whose {ref.columns.join(", ")} points here</span>
                    <ArrowRight className="ml-auto h-3.5 w-3.5 text-subtle group-hover:text-accent" aria-hidden="true" />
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
