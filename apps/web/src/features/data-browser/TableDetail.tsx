import { useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Blocks, ChevronRight, Columns3, KeyRound, Link2, Plus, RefreshCw, Rows3, TerminalSquare } from "lucide-react";
import {
  Button,
  ErrorBanner,
  ErrorState,
  Page,
  PageHeader,
  plainLanguage,
  Select,
  Skeleton,
  SkeletonRows,
  StatusPill,
  TabPanel,
  Tabs,
  useToast,
} from "@/components";
import { isApiError } from "@/lib/api/client";
import { getTableMeta } from "@/lib/api/endpoints";
import type { JsonValue, MutationPreview, MutationSpec, TableFilter } from "@/lib/api/types";
import { formatNumber, pluralize } from "@/lib/format";
import { openInStudio } from "@/lib/handoff";
import { useDocumentTitle, useRefreshSchema, useSchema } from "@/lib/hooks";
import { allTables, findTable, sqlTableName } from "@/lib/schema";
import { useWorkspace } from "@/lib/workspace";
import { MutationReview, usePreviewMutation, type MutationOutcome } from "./MutationReview";
import { RowDrawer } from "./RowDrawer";
import { RowForm } from "./RowForm";
import { RowsTab } from "./RowsTab";
import { StructureTab } from "./StructureTab";
import { PermissionNote, tablePath, type TableLinkState } from "./shared";

function readInitialFilters(state: unknown): TableFilter[] | undefined {
  if (!state || typeof state !== "object") return undefined;
  const filters = (state as TableLinkState).filters;
  if (!Array.isArray(filters)) return undefined;
  return filters.filter((f) => f && typeof f === "object" && typeof f.column === "string" && typeof f.op === "string");
}

/** One fact tile of the table header card: icon circle, label, value, muted hint. */
function Fact({ icon, label, value, hint }: { icon: ReactNode; label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-3 rounded-xl bg-sunken/70 px-3.5 py-3">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface text-fg shadow-soft ring-1 ring-line [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">
        {icon}
      </span>
      <div className="min-w-0">
        <p className="text-xs font-medium text-muted">{label}</p>
        <p className="truncate text-lg font-semibold tabular-nums leading-tight text-fg">{value}</p>
        {hint !== undefined && <p className="mt-0.5 flex min-w-0 text-2xs text-muted">{hint}</p>}
      </div>
    </div>
  );
}

type FormState ={ mode: "insert" } | { mode: "update"; row: Record<string, JsonValue> } | null;

export function TableDetail({ connectionId, qualified }: { connectionId: string; qualified: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { can, role } = useWorkspace();
  const schema = useSchema(connectionId);
  const refreshSchema = useRefreshSchema();
  useDocumentTitle(qualified);

  const [tab, setTab] = useState<"rows" | "structure">("rows");
  const [selected, setSelected] = useState<{ row: Record<string, JsonValue>; key: string } | null>(null);
  const [form, setForm] = useState<FormState>(null);
  const [review, setReview] = useState<{ spec: MutationSpec; preview: MutationPreview } | null>(null);
  const [initialFilters] = useState(() => readInitialFilters(location.state));

  const meta = useQuery({
    queryKey: ["table-meta", connectionId, qualified],
    queryFn: () => getTableMeta(qualified, connectionId),
  });

  const formPreview = usePreviewMutation(connectionId);
  const deletePreview = usePreviewMutation(connectionId);

  const tables = useMemo(() => allTables(schema.data), [schema.data]);
  const table = meta.data?.table ?? findTable(schema.data, qualified);

  if (meta.isPending && !table) {
    return (
      <Page wide>
        <Skeleton className="mb-3 h-4 w-40" />
        <Skeleton className="mb-6 h-9 w-72" />
        <div className="qf-card mb-5 grid gap-3 p-5 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-16" />
          ))}
        </div>
        <div className="qf-card p-5">
          <SkeletonRows rows={8} />
        </div>
      </Page>
    );
  }

  if (!table) {
    const notFound = isApiError(meta.error) && (meta.error.code === "TABLE_NOT_FOUND" || meta.error.code === "NOT_FOUND");
    return (
      <Page>
        <div className="qf-card mx-auto max-w-xl pb-6">
          <ErrorState
            error={meta.error ?? new Error(`We couldn't find a table called ${qualified}.`)}
            title={notFound ? `We couldn't find "${qualified}"` : "This table isn't available"}
            onRetry={() => void meta.refetch()}
          />
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              icon={<RefreshCw />}
              loading={refreshSchema.isPending}
              onClick={() =>
                refreshSchema.mutate(connectionId, {
                  onSuccess: () => void meta.refetch(),
                  onError: (error) => toast.error(error),
                })
              }
            >
              Refresh table list
            </Button>
            <Button variant="primary" icon={<ArrowLeft />} onClick={() => navigate("/data")}>
              Back to all tables
            </Button>
          </div>
        </div>
      </Page>
    );
  }

  const permissions = meta.data?.permissions;
  const canRequest = can.edit && (permissions ? permissions.can_request_mutation : true);
  const notEditableReason = meta.data
    ? meta.data.editable
      ? null
      : plainLanguage(meta.data.editable_reason ?? "Rows in this table can't be changed from here.")
    : table.primary_key.length === 0
      ? "This table has no row ID column, so single rows can't be picked out to edit."
      : null;
  const links = Array.from(new Set(table.foreign_keys.map((fk) => `${fk.ref_schema}.${fk.ref_table}`)));
  const incoming = meta.data?.referenced_by.length ?? null;
  const insertAvailable = table.kind === "table" && !!meta.data;
  const rowCount = meta.data?.row_count ?? table.row_estimate;
  const selectSql = `SELECT *\nFROM ${sqlTableName(table)}\nLIMIT 100`;

  function previewFromForm(spec: MutationSpec) {
    formPreview.mutate(spec, { onSuccess: (preview) => setReview({ spec, preview }) });
  }

  function previewDelete() {
    if (!selected) return;
    const primaryKey: Record<string, JsonValue> = {};
    for (const name of table?.primary_key ?? []) primaryKey[name] = selected.row[name] ?? null;
    const spec: MutationSpec = { kind: "row_delete", table: qualified, primary_key: primaryKey };
    deletePreview.mutate(spec, { onSuccess: (preview) => setReview({ spec, preview }) });
  }

  function finish(outcome: MutationOutcome) {
    setReview(null);
    formPreview.reset();
    deletePreview.reset();
    if (outcome.kind === "executed" && outcome.execution.status === "succeeded") {
      setForm(null);
      setSelected(null);
      void queryClient.invalidateQueries({ queryKey: ["table-rows", connectionId] });
      void queryClient.invalidateQueries({ queryKey: ["table-meta", connectionId] });
    } else if (outcome.kind !== "executed") {
      // A pending request now exists; keeping the form open would invite a duplicate.
      setForm(null);
    }
    // A failed or unknown execution leaves the form open so the values can be corrected and previewed again.
  }

  return (
    <Page wide>
      <nav aria-label="Breadcrumb" className="mb-3 flex items-center gap-1.5 text-xs text-muted">
        <Link to="/data" className="inline-flex items-center gap-1 rounded-full font-medium hover:text-fg">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Tables
        </Link>
        <ChevronRight className="h-3 w-3" aria-hidden="true" />
        <span className="font-mono text-fg" aria-current="page">
          {table.name}
        </span>
      </nav>

      <PageHeader
        className="mb-5"
        title={<span className="break-all font-mono">{table.name}</span>}
        description={table.comment ? plainLanguage(table.comment) : table.kind === "view" ? "A saved view. You can look through it, but its rows can't be changed." : `Every row in the ${table.name} table. Select a row to see all of it.`}
        actions={
          <>
            <Select wrapperClassName="w-48" className="rounded-full" aria-label="Switch to another table" value={table.qualified_name} onChange={(e) => navigate(tablePath(e.target.value))}>
              {tables.length === 0 && <option value={table.qualified_name}>{table.name}</option>}
              {tables.map((t) => (
                <option key={t.qualified_name} value={t.qualified_name}>
                  {t.schema === "public" ? t.name : t.qualified_name}
                </option>
              ))}
            </Select>
            <Button icon={<Blocks />} onClick={() => navigate(`/builder?table=${encodeURIComponent(table.qualified_name)}`)}>
              Build a query
            </Button>
            <Button icon={<TerminalSquare />} onClick={() => openInStudio(navigate, { sql: selectSql, title: table.name })}>
              Open in SQL Studio
            </Button>
            <Button
              variant="primary"
              icon={<Plus />}
              disabled={!canRequest || !insertAvailable}
              title={!canRequest ? "Read-only: your role can look but not change data." : !insertAvailable ? "New rows can't be added to this table from here." : undefined}
              onClick={() => {
                formPreview.reset();
                setForm({ mode: "insert" });
              }}
            >
              Add row
            </Button>
          </>
        }
      />

      <section aria-label="About this table" className="qf-card mb-5 grid grid-cols-2 gap-3 p-4 sm:p-5 xl:grid-cols-4">
        <Fact icon={<Rows3 />} label="Rows" value={rowCount !== null && rowCount !== undefined ? formatNumber(rowCount) : "Not counted"} hint={meta.data ? "Exact count" : "Approximate"} />
        <Fact icon={<Columns3 />} label="Columns" value={formatNumber(table.columns.length)} hint={pluralize(table.columns.filter((c) => !c.nullable).length, "required field")} />
        <Fact
          icon={<KeyRound />}
          label="Row ID"
          value={table.primary_key.length > 0 ? <span className="font-mono text-base">{table.primary_key.join(", ")}</span> : "None"}
          hint={table.primary_key.length > 0 ? "Picks out each row" : "Rows can't be edited one by one"}
        />
        <Fact
          icon={<Link2 />}
          label="Links"
          value={formatNumber(links.length + (incoming ?? 0))}
          hint={
            links.length > 0 ? (
              <span className="truncate">
                Points at <span className="font-mono">{links.map((l) => l.replace(/^public\./, "")).join(", ")}</span>
              </span>
            ) : incoming ? (
              `${pluralize(incoming, "table")} point here`
            ) : (
              "Not linked to other tables"
            )
          }
        />
        <div className="col-span-2 flex flex-wrap items-center gap-2 border-t border-line/70 pt-3 xl:col-span-4">
          {table.kind === "view" && <StatusPill tone="neutral">Saved view</StatusPill>}
          {table.schema === "sandbox" && <StatusPill tone="info">Imported table</StatusPill>}
          {notEditableReason ? (
            <StatusPill tone="warning" title={notEditableReason}>
              Read-only here
            </StatusPill>
          ) : canRequest ? (
            <StatusPill tone="success">You can request changes</StatusPill>
          ) : (
            <StatusPill tone="neutral">Read-only for your role</StatusPill>
          )}
          <span className="text-xs text-muted">
            {notEditableReason
              ? notEditableReason
              : canRequest
                ? can.approve
                  ? "Every change shows you a before-and-after check first. Nothing is saved until you confirm."
                  : "Every change shows a before-and-after check, then waits for an admin to approve it."
                : "You can browse, search, filter and export."}
          </span>
        </div>
      </section>

      {!can.edit && <PermissionNote className="mb-4" role={role} needs="editor" action="Adding, editing or deleting rows" />}
      {meta.isError && <ErrorBanner className="mb-4" error={meta.error} title="Some table details didn't load" onRetry={() => void meta.refetch()} />}

      <Tabs
        label="Table views"
        className="mb-4"
        value={tab}
        onChange={(id) => setTab(id === "structure" ? "structure" : "rows")}
        tabs={[
          { id: "rows", label: "Rows", badge: rowCount !== null && rowCount !== undefined ? formatNumber(rowCount) : undefined },
          { id: "structure", label: "Structure", badge: table.columns.length },
        ]}
      />

      {tab === "rows" ? (
        <TabPanel id="rows">
          <RowsTab
            connectionId={connectionId}
            table={qualified}
            schemaTable={table}
            initialFilters={initialFilters}
            selectedRowKey={selected?.key ?? null}
            onOpenRow={(row, key) => {
              deletePreview.reset();
              setSelected({ row, key });
            }}
          />
        </TabPanel>
      ) : (
        <TabPanel id="structure">
          <StructureTab table={table} meta={meta.data} />
        </TabPanel>
      )}

      <RowDrawer
        open={!!selected}
        table={table}
        meta={meta.data}
        row={selected?.row ?? null}
        canRequest={canRequest && !!meta.data}
        notEditableReason={notEditableReason}
        deleteBusy={deletePreview.isPending}
        deleteError={deletePreview.error}
        onClose={() => setSelected(null)}
        onEdit={() => {
          if (!selected) return;
          formPreview.reset();
          setForm({ mode: "update", row: selected.row });
        }}
        onDelete={previewDelete}
      />

      {meta.data && (
        <RowForm
          open={!!form}
          mode={form?.mode ?? "insert"}
          meta={meta.data}
          row={form?.mode === "update" ? form.row : undefined}
          busy={formPreview.isPending}
          error={formPreview.error}
          onClose={() => {
            setForm(null);
            formPreview.reset();
          }}
          onPreview={previewFromForm}
        />
      )}

      <MutationReview
        review={review}
        connectionId={connectionId}
        onCancel={() => setReview(null)}
        onFinished={finish}
        onPreviewRefreshed={(preview) => setReview((current) => (current ? { ...current, preview } : current))}
      />
    </Page>
  );
}
