import { useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Blocks, ChevronRight, Plus, TerminalSquare } from "lucide-react";
import { Badge, Button, ErrorState, LoadingBlock, Page, Select, TabPanel, Tabs, Tooltip, useToast } from "@/components";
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

type FormState = { mode: "insert" } | { mode: "update"; row: Record<string, JsonValue> } | null;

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

  if (meta.isPending && !table) return <LoadingBlock label={`Loading ${qualified}…`} className="h-full" />;

  if (!table) {
    const notFound = isApiError(meta.error) && (meta.error.code === "TABLE_NOT_FOUND" || meta.error.code === "NOT_FOUND");
    return (
      <Page>
        <ErrorState
          error={meta.error ?? new Error(`Table ${qualified} is not in the schema snapshot.`)}
          title={notFound ? `Table ${qualified} was not found` : undefined}
          onRetry={() => void meta.refetch()}
        />
        <div className="flex flex-wrap justify-center gap-2">
          <Button onClick={() => navigate("/data")}>Back to all tables</Button>
          <Button
            loading={refreshSchema.isPending}
            onClick={() =>
              refreshSchema.mutate(connectionId, {
                onSuccess: () => void meta.refetch(),
                onError: (error) => toast.error(error),
              })
            }
          >
            Refresh schema
          </Button>
        </div>
      </Page>
    );
  }

  const permissions = meta.data?.permissions;
  const canRequest = can.edit && (permissions ? permissions.can_request_mutation : true);
  const notEditableReason = meta.data
    ? meta.data.editable
      ? null
      : (meta.data.editable_reason ?? "This table cannot be edited through the guided form.")
    : table.primary_key.length === 0
      ? "The table has no primary key."
      : null;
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
      <nav aria-label="Breadcrumb" className="mb-2 flex items-center gap-1 text-xs text-muted">
        <Link to="/data" className="qf-link">
          Data
        </Link>
        <ChevronRight className="h-3 w-3" aria-hidden="true" />
        <span>{table.schema}</span>
        <ChevronRight className="h-3 w-3" aria-hidden="true" />
        <span className="text-fg" aria-current="page">
          {table.name}
        </span>
      </nav>

      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="break-all font-mono text-xl leading-7">{table.qualified_name}</h1>
            <Badge>{table.kind}</Badge>
            {table.schema === "sandbox" && <Badge tone="info">sandbox</Badge>}
            {notEditableReason && (
              <Tooltip content={notEditableReason}>
                <Badge tone="warning">read-only</Badge>
              </Tooltip>
            )}
          </div>
          <p className="mt-1 text-sm text-muted">
            {rowCount !== null && rowCount !== undefined ? `${pluralize(rowCount, "row")}${meta.data ? "" : " (estimate)"}` : "Row count unknown"} ·{" "}
            {pluralize(table.columns.length, "column")}
            {table.primary_key.length > 0 ? ` · primary key (${table.primary_key.join(", ")})` : " · no primary key"}
            {table.comment ? ` · ${table.comment}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            wrapperClassName="w-52"
            aria-label="Switch table"
            value={table.qualified_name}
            onChange={(e) => navigate(tablePath(e.target.value))}
          >
            {tables.length === 0 && <option value={table.qualified_name}>{table.qualified_name}</option>}
            {tables.map((t) => (
              <option key={t.qualified_name} value={t.qualified_name}>
                {t.qualified_name}
                {t.row_estimate !== null ? ` (${formatNumber(t.row_estimate)})` : ""}
              </option>
            ))}
          </Select>
          <Button icon={<Blocks />} onClick={() => navigate(`/builder?table=${encodeURIComponent(table.qualified_name)}`)}>
            Build query
          </Button>
          <Button icon={<TerminalSquare />} onClick={() => openInStudio(navigate, { sql: selectSql, title: table.name })}>
            Query in SQL Studio
          </Button>
          <Button
            variant="primary"
            icon={<Plus />}
            disabled={!canRequest || !insertAvailable}
            title={!canRequest ? "Your role is read-only in this workspace." : !insertAvailable ? "Rows cannot be inserted into this object." : undefined}
            onClick={() => {
              formPreview.reset();
              setForm({ mode: "insert" });
            }}
          >
            Insert row
          </Button>
        </div>
      </div>

      {!can.edit && <PermissionNote className="mb-3" role={role} needs="editor" action="Inserting, editing or deleting rows" />}
      {meta.isError && (
        <div className="mb-3">
          <ErrorState error={meta.error} title="Could not load table details" onRetry={() => void meta.refetch()} className="rounded-lg border border-line bg-surface py-6" />
        </div>
      )}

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
