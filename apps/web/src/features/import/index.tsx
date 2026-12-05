// CSV / Excel import into the sandbox schema (F-019). Mounted by the shell at /import/*.
//   1. Upload   POST /imports/csv/preview  (editor+)  the server parses the file and suggests a mapping
//   2. Map      rename columns, pick types from the server's allow-list, nullability, key, table name
//   3. Import   typed confirmation -> POST /imports/csv/commit (admin+) -> link to the new table
// Nothing is written to the target database before step 3 is confirmed.
import { useId, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, FileSpreadsheet, FileUp, Lock, RefreshCw, Table2, TerminalSquare, XCircle } from "lucide-react";
import {
  ApprovalModal,
  Badge,
  Button,
  Card,
  Checkbox,
  cn,
  CodeBlock,
  ErrorBanner,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  useToast,
} from "@/components";
import { isApiError } from "@/lib/api/client";
import { commitImport, previewImport } from "@/lib/api/endpoints";
import type { ImportCommitResult, ImportPreview } from "@/lib/api/types";
import { formatBytes, formatDateTime, formatDuration, formatNumber, pluralize } from "@/lib/format";
import { openInStudio } from "@/lib/handoff";
import { useDocumentTitle, useSchema, useSettings } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";
import { ConnectionGate, PermissionNote, tablePath } from "../data-browser/shared";
import { DropZone } from "./DropZone";
import { MappingTable } from "./MappingTable";
import {
  buildPreviewForm,
  checkFile,
  checkMapping,
  confirmationPhrase,
  DEFAULT_OPTIONS,
  DELIMITERS,
  fileExtension,
  mappingFromPreview,
  sketchDdl,
  TARGET_SCHEMA,
  toColumnSpecs,
  toIdentifier,
  type ColumnDraft,
  type DelimiterChoice,
  type Mapping,
  type ParseOptions,
} from "./model";

type Step = "upload" | "map" | "done";

const STEPS: { id: Step; label: string }[] = [
  { id: "upload", label: "Upload file" },
  { id: "map", label: "Map columns" },
  { id: "done", label: "Import" },
];

function Stepper({ current }: { current: Step }) {
  const currentIndex = STEPS.findIndex((s) => s.id === current);
  return (
    <ol className="mb-5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm" aria-label="Import steps">
      {STEPS.map((step, index) => {
        const state = index < currentIndex ? "done" : index === currentIndex ? "current" : "todo";
        return (
          <li key={step.id} className="flex items-center gap-2" aria-current={state === "current" ? "step" : undefined}>
            <span
              className={cn(
                "flex h-6 w-6 items-center justify-center rounded-full border text-xs font-semibold tabular-nums",
                state === "done" && "border-success/40 bg-success-soft text-success",
                state === "current" && "border-accent bg-accent text-accent-fg",
                state === "todo" && "border-line bg-sunken text-subtle",
              )}
            >
              {state === "done" ? <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" /> : index + 1}
            </span>
            <span className={cn(state === "current" ? "font-medium text-fg" : "text-muted")}>
              {step.label}
              {state === "done" && <span className="sr-only"> (completed)</span>}
            </span>
            {index < STEPS.length - 1 && <span className="mx-1 hidden h-px w-8 bg-line-strong sm:block" aria-hidden="true" />}
          </li>
        );
      })}
    </ol>
  );
}

function limitNumber(value: number | string[] | undefined, fallback: number): number {
  return typeof value === "number" && value > 0 ? value : fallback;
}

function SampleRows({ preview, columns }: { preview: ImportPreview; columns: ColumnDraft[] }) {
  const shown = columns.filter((c) => c.include);
  if (preview.sample_rows.length === 0) return <p className="px-4 py-6 text-center text-sm text-muted">The file has no data rows.</p>;
  if (shown.length === 0) return <p className="px-4 py-6 text-center text-sm text-muted">Include at least one column to see the sample rows.</p>;
  return (
    <div className="max-h-80 overflow-auto" tabIndex={0} role="region" aria-label="Sample rows, scrollable">
      <table className="w-full border-collapse text-left text-xs">
        <thead className="sticky top-0 bg-sunken text-muted shadow-[inset_0_-1px_0_rgb(var(--qf-line))]">
          <tr>
            <th scope="col" className="w-10 px-3 py-2 text-right font-medium">
              #
            </th>
            {shown.map((c) => (
              <th key={c.index} scope="col" className="whitespace-nowrap px-3 py-2 font-medium">
                <span className="font-mono text-fg">{c.name || "?"}</span> <span className="text-subtle">{c.type}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {preview.sample_rows.map((row, r) => (
            <tr key={r}>
              <td className="px-3 py-1.5 text-right tabular-nums text-subtle">{r + 1}</td>
              {shown.map((c) => {
                const value = row[c.index];
                return (
                  <td key={c.index} className="max-w-[18rem] truncate px-3 py-1.5" title={value ?? undefined}>
                    {value === null || value === undefined ? <span className="select-none font-mono text-2xs uppercase tracking-wide text-subtle">NULL</span> : value}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ImportDone({ result, onRestart }: { result: ImportCommitResult; onRestart(): void }) {
  const navigate = useNavigate();
  const failed = result.rolled_back;
  return (
    <Card>
      <div className="flex flex-col items-center px-2 py-4 text-center">
        <span className={cn("flex h-12 w-12 items-center justify-center rounded-full", failed ? "bg-danger-soft text-danger" : "bg-success-soft text-success")}>
          {failed ? <XCircle className="h-6 w-6" aria-hidden="true" /> : <CheckCircle2 className="h-6 w-6" aria-hidden="true" />}
        </span>
        <h2 className="mt-3 text-lg font-semibold" role="status">
          {failed ? "Import rolled back" : "Import complete"}
        </h2>
        <p className="mt-1 max-w-xl text-sm text-muted">
          {failed ? (
            "The server reported that the transaction was rolled back. No table was created and no rows were stored."
          ) : (
            <>
              {pluralize(result.rows_inserted, "row")} stored in <span className="font-mono text-fg">{result.table}</span> in {formatDuration(result.duration_ms)}. The schema
              snapshot is now version {result.schema_version}, so the table is available in the Data browser, SQL Studio and Ask.
            </>
          )}
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {!failed && (
            <>
              <Button variant="primary" icon={<Table2 />} onClick={() => navigate(tablePath(result.table))}>
                Open {result.table} in the Data browser
              </Button>
              <Button icon={<TerminalSquare />} onClick={() => openInStudio(navigate, { sql: `SELECT *\nFROM ${result.table}\nLIMIT 100`, title: result.table })}>
                Query in SQL Studio
              </Button>
            </>
          )}
          <Button icon={<FileUp />} onClick={onRestart}>
            Import another file
          </Button>
        </div>
        <Link to={`/history/${encodeURIComponent(result.run_id)}`} className="qf-link mt-3 inline-flex items-center gap-1 text-sm">
          Open the import run in history <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>
      <div className="mt-2 border-t border-line pt-4">
        <p className="mb-1 text-xs font-medium text-muted">Statement the server executed to create the table</p>
        <CodeBlock code={result.ddl_sql} language="sql" maxHeight={260} />
      </div>
    </Card>
  );
}

function ImportWizard({ connectionId }: { connectionId: string }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { workspace, role, can, connection } = useWorkspace();
  const settings = useSettings();
  const schema = useSchema(connectionId);
  const tableNameId = useId();
  const delimiterId = useId();
  const sheetId = useId();
  const keyGroupId = useId();

  const maxMb = limitNumber(settings.data?.limits.import_max_mb, 5);
  const maxRows = settings.data ? limitNumber(settings.data.limits.import_max_rows, 5000) : null;

  const [file, setFile] = useState<File | null>(null);
  const [options, setOptions] = useState<ParseOptions>(DEFAULT_OPTIONS);
  const [fileError, setFileError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [expired, setExpired] = useState(false);
  const [result, setResult] = useState<ImportCommitResult | null>(null);

  const previewMutation = useMutation<ImportPreview, unknown, { file: File; options: ParseOptions }>({
    mutationFn: (input) => previewImport(buildPreviewForm(input.file, workspace.id, connectionId, input.options)),
  });
  const commitMutation = useMutation({ mutationFn: commitImport });

  const existingSandboxTables = useMemo(() => {
    const names = new Set<string>();
    for (const ns of schema.data?.schemas ?? []) {
      if (ns.name === TARGET_SCHEMA) for (const t of ns.tables) names.add(t.name);
    }
    return names;
  }, [schema.data]);

  const check = useMemo(() => (mapping ? checkMapping(mapping, existingSandboxTables) : null), [mapping, existingSandboxTables]);

  /** Sends the file to the server for parsing. `keepMapping` carries the user's edits over (same file, new upload). */
  function readFile(nextFile: File, nextOptions: ParseOptions, keepMapping: boolean) {
    const previous = keepMapping ? mapping : null;
    previewMutation.mutate(
      { file: nextFile, options: nextOptions },
      {
        onSuccess: (data) => {
          setPreview(data);
          setMapping(mappingFromPreview(data, previous));
          setExpired(false);
          commitMutation.reset();
        },
      },
    );
  }

  function chooseFile(next: File) {
    const problem = checkFile(next, maxMb);
    setFileError(problem);
    if (problem) return;
    setFile(next);
    setOptions(DEFAULT_OPTIONS);
    setPreview(null);
    setMapping(null);
    setExpired(false);
    readFile(next, DEFAULT_OPTIONS, false);
  }

  function changeOptions(patch: Partial<ParseOptions>) {
    if (!file) return;
    const next = { ...options, ...patch };
    setOptions(next);
    // Different parsing means different columns, so the mapping starts over.
    readFile(file, next, false);
  }

  function restart() {
    setFile(null);
    setOptions(DEFAULT_OPTIONS);
    setFileError(null);
    setPreview(null);
    setMapping(null);
    setConfirmOpen(false);
    setExpired(false);
    setResult(null);
    previewMutation.reset();
    commitMutation.reset();
  }

  function patchColumn(index: number, patch: Partial<Pick<ColumnDraft, "name" | "type" | "nullable" | "include">>) {
    setMapping((current) => (current ? { ...current, columns: current.columns.map((c) => (c.index === index ? { ...c, ...patch } : c)) } : current));
  }

  function commit() {
    if (!preview || !mapping) return;
    commitMutation.mutate(
      {
        import_id: preview.import_id,
        connection_id: connectionId,
        table_name: mapping.tableName,
        columns: toColumnSpecs(mapping),
        add_id_column: mapping.addIdColumn,
        confirm: true,
      },
      {
        onSuccess: (data) => {
          setConfirmOpen(false);
          setResult(data);
          void queryClient.invalidateQueries({ queryKey: ["schema", connectionId] });
          void queryClient.invalidateQueries({ queryKey: ["history"] });
          void queryClient.invalidateQueries({ queryKey: ["audit-events"] });
          if (!data.rolled_back) toast.success(`Imported ${pluralize(data.rows_inserted, "row")} into ${data.table}.`);
        },
        onError: (error) => {
          // The stored upload is gone (expired or cleaned up): the mapping is still here, only the file must be sent again.
          if (isApiError(error) && error.code === "NOT_FOUND") {
            setConfirmOpen(false);
            setExpired(true);
          }
        },
      },
    );
  }

  const step: Step = result ? "done" : preview && mapping ? "map" : "upload";
  const isSheet = file ? fileExtension(file.name) === ".xlsx" : false;
  const reading = previewMutation.isPending;
  const qualifiedTarget = mapping ? `${TARGET_SCHEMA}.${mapping.tableName || "…"}` : "";

  return (
    <Page wide={step === "map"}>
      <PageHeader
        title="Import"
        description={
          <>
            Load a CSV or Excel file into a new table in the <span className="font-mono text-fg">{TARGET_SCHEMA}</span> schema of{" "}
            <span className="font-medium text-fg">{connection?.display_name ?? "the active connection"}</span>. Existing tables are never changed.
          </>
        }
        actions={
          step !== "upload" ? (
            <Button icon={<FileUp />} onClick={restart} disabled={commitMutation.isPending}>
              {step === "done" ? "Import another file" : "Start over"}
            </Button>
          ) : undefined
        }
      />

      <Stepper current={step} />

      {/* ---- step 1: upload ---- */}
      {step === "upload" && (
        <div className="space-y-4">
          {!can.edit && <PermissionNote role={role} needs="editor" action="Uploading a file for import" />}
          {can.edit && !can.approve && (
            <PermissionNote role={role} needs="admin" action="Creating the table (the last step)" className="border-info/30 bg-info-soft" />
          )}
          <Card>
            <DropZone
              onFile={chooseFile}
              onReject={setFileError}
              busy={reading}
              busyLabel={file?.name}
              disabled={!can.edit}
              maxMb={maxMb}
              maxRows={maxRows}
            />
            {fileError && (
              <p role="alert" className="mt-3 flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-fg">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
                {fileError}
              </p>
            )}
            {previewMutation.isError && !reading && (
              <ErrorBanner
                className="mt-3"
                error={previewMutation.error}
                title={file ? `Could not read ${file.name}` : "Could not read the file"}
                onRetry={file ? () => readFile(file, options, false) : undefined}
              />
            )}
          </Card>
          <Card title="How import works">
            <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted">
              <li>The server parses the file and suggests a column name and type for every column. Spreadsheet formulas are read as their stored values and never evaluated.</li>
              <li>You adjust names, types and nullability, choose the table name and decide whether the table gets a generated primary key.</li>
              <li>
                After a typed confirmation by an admin or owner, the server validates every row, then creates <span className="font-mono">{TARGET_SCHEMA}.&lt;table&gt;</span> and
                inserts the rows in one transaction. If anything fails, nothing is kept.
              </li>
            </ol>
          </Card>
        </div>
      )}

      {/* ---- step 2: mapping ---- */}
      {step === "map" && preview && mapping && check && (
        <div className="space-y-4">
          <Card bodyClassName="p-0">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
                  <FileSpreadsheet className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium" title={preview.file_name}>
                    {preview.file_name}
                  </p>
                  <p className="text-xs text-muted">
                    <Badge className="mr-1.5 uppercase">{preview.file_type}</Badge>
                    {formatBytes(preview.size_bytes)} · {pluralize(preview.row_count, "row")} · {pluralize(preview.columns.length, "column")} · upload kept until{" "}
                    {formatDateTime(preview.expires_at)}
                  </p>
                </div>
              </div>
              <div className="ml-auto flex flex-wrap items-end gap-3">
                <div className="pb-2">
                  <Checkbox checked={options.hasHeader} disabled={reading} onChange={(e) => changeOptions({ hasHeader: e.target.checked })} label="First row is a header" />
                </div>
                {isSheet ? (
                  preview.sheet_names &&
                  preview.sheet_names.length > 1 && (
                    <Field label="Sheet" htmlFor={sheetId} className="w-44">
                      <Select id={sheetId} value={options.sheet ?? preview.sheet_names[0] ?? ""} disabled={reading} onChange={(e) => changeOptions({ sheet: e.target.value })}>
                        {preview.sheet_names.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  )
                ) : (
                  <Field label="Delimiter" htmlFor={delimiterId} className="w-48">
                    <Select id={delimiterId} value={options.delimiter} disabled={reading} onChange={(e) => changeOptions({ delimiter: e.target.value as DelimiterChoice })}>
                      {DELIMITERS.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
              </div>
            </div>
            {reading && (
              <p className="border-t border-line px-4 py-2 text-xs text-muted" role="status">
                Reading the file again with the new options…
              </p>
            )}
            {previewMutation.isError && !reading && (
              <div className="border-t border-line p-3">
                <ErrorBanner
                  error={previewMutation.error}
                  title="Could not read the file with these options"
                  onRetry={file ? () => readFile(file, options, false) : undefined}
                >
                  The mapping below still belongs to the previous successful read.
                </ErrorBanner>
              </div>
            )}
          </Card>

          {expired && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning/30 bg-warning-soft px-3 py-2.5 text-sm">
              <p className="flex items-start gap-2 text-fg">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                The uploaded file is no longer stored on the server (uploads are kept for a limited time). Nothing was imported. Send it again to continue; your mapping is
                kept.
              </p>
              <Button size="sm" icon={<RefreshCw />} loading={reading} disabled={!file} onClick={() => file && readFile(file, options, true)}>
                Upload again
              </Button>
            </div>
          )}

          {preview.warnings.length > 0 && (
            <ul className="space-y-1 rounded-md border border-warning/30 bg-warning-soft px-3 py-2.5 text-sm text-fg" aria-label="Warnings from the server">
              {preview.warnings.map((warning, i) => (
                <li key={i} className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                  {warning}
                </li>
              ))}
            </ul>
          )}

          <Card title="Target table" description={`The table is created in the ${TARGET_SCHEMA} schema. The read-only role can query it as soon as the import finishes.`}>
            <div className="grid gap-5 md:grid-cols-2">
              <Field
                label="Table name"
                htmlFor={tableNameId}
                required
                error={check.tableError}
                hint={check.tableWarning ?? "Lowercase letters, digits and underscores; up to 63 characters."}
              >
                <div className="flex items-stretch">
                  <span className="inline-flex items-center rounded-l-md border border-r-0 border-line bg-sunken px-2.5 font-mono text-xs text-muted">{TARGET_SCHEMA}.</span>
                  <Input
                    id={tableNameId}
                    className="rounded-l-none font-mono"
                    value={mapping.tableName}
                    invalid={!!check.tableError}
                    spellCheck={false}
                    autoComplete="off"
                    maxLength={63}
                    disabled={commitMutation.isPending}
                    onChange={(e) => setMapping({ ...mapping, tableName: e.target.value })}
                    onBlur={(e) => {
                      const cleaned = toIdentifier(e.target.value);
                      if (cleaned !== mapping.tableName) setMapping({ ...mapping, tableName: cleaned });
                    }}
                  />
                </div>
              </Field>
              <fieldset aria-describedby={`${keyGroupId}-hint`}>
                <legend className="mb-1 block text-xs font-medium text-muted">Primary key</legend>
                <div className="space-y-1.5">
                  <label className="flex cursor-pointer items-start gap-2 text-sm">
                    <input
                      type="radio"
                      name={keyGroupId}
                      className="mt-0.5 h-4 w-4 accent-[rgb(var(--qf-accent))]"
                      checked={mapping.addIdColumn}
                      disabled={commitMutation.isPending}
                      onChange={() => setMapping({ ...mapping, addIdColumn: true })}
                    />
                    <span>
                      Add a generated <span className="font-mono text-xs">id</span> column <Badge tone="accent">recommended</Badge>
                      <span className="block text-xs text-muted">id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY. Rows can then be edited and deleted from the Data browser.</span>
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2 text-sm">
                    <input
                      type="radio"
                      name={keyGroupId}
                      className="mt-0.5 h-4 w-4 accent-[rgb(var(--qf-accent))]"
                      checked={!mapping.addIdColumn}
                      disabled={commitMutation.isPending}
                      onChange={() => setMapping({ ...mapping, addIdColumn: false })}
                    />
                    <span>
                      No primary key
                      <span className="block text-xs text-muted">Only the file's columns are created. The table can be queried, but its rows cannot be edited through the guided form.</span>
                    </span>
                  </label>
                </div>
                <p id={`${keyGroupId}-hint`} className="sr-only">
                  Choose whether the new table gets a generated primary key column.
                </p>
                {mapping.columns.some((c) => c.include && c.name === "id") && (
                  <p className="mt-2 flex items-start gap-1.5 text-xs text-muted">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
                    The file has its own column named id. A generated key needs that name, so rename or exclude the file's column to use it. A column from the file
                    cannot be made the primary key during import.
                  </p>
                )}
              </fieldset>
            </div>
          </Card>

          <Card
            title="Columns"
            description={`${check.includedCount} of ${pluralize(mapping.columns.length, "column")} included. Types come from the server's allow-list; the detected type is marked.`}
            bodyClassName="p-0"
          >
            <MappingTable
              columns={mapping.columns}
              allowedTypes={preview.allowed_types}
              check={check}
              disabled={commitMutation.isPending}
              onChange={patchColumn}
              onToggleAll={(include) => setMapping({ ...mapping, columns: mapping.columns.map((c) => ({ ...c, include })) })}
            />
          </Card>

          <Card
            title="Sample rows"
            description={`First ${pluralize(preview.sample_rows.length, "row")} of ${formatNumber(preview.row_count)}, as read from the file, under the column names and types chosen above.`}
            bodyClassName="p-0"
          >
            <SampleRows preview={preview} columns={mapping.columns} />
          </Card>

          <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3 shadow-card">
            <div className="min-w-0 text-sm">
              <p className="truncate">
                {pluralize(preview.row_count, "row")} · {pluralize(check.includedCount + (mapping.addIdColumn ? 1 : 0), "column")} <ArrowRight className="mx-1 inline h-3.5 w-3.5 text-subtle" aria-hidden="true" />
                <span className="font-mono text-fg">{qualifiedTarget}</span>
              </p>
              <p className={cn("mt-0.5 text-xs", check.valid ? "text-muted" : "text-danger")} role="status">
                {check.valid
                  ? check.warningCount > 0
                    ? `${pluralize(check.warningCount, "warning")} to review. The server validates every row before it creates anything.`
                    : "Ready. The server validates every row before it creates anything."
                  : [...check.general, `${pluralize(check.errorCount, "problem")} to fix before importing.`].join(" ")}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {!can.approve && (
                <p className="flex max-w-xs items-start gap-1.5 text-xs text-muted" role="note">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  Your role is {role}. Creating a table needs the admin role; ask an admin or owner to run this import.
                </p>
              )}
              <Button
                variant="primary"
                icon={<FileUp />}
                disabled={!can.approve || !check.valid || reading || expired || preview.row_count === 0}
                title={preview.row_count === 0 ? "The file has no data rows." : expired ? "Upload the file again first." : undefined}
                onClick={() => {
                  commitMutation.reset();
                  setConfirmOpen(true);
                }}
              >
                Review and import
              </Button>
            </div>
          </div>

          <ApprovalModal
            open={confirmOpen}
            onClose={() => {
              setConfirmOpen(false);
              commitMutation.reset();
            }}
            title="Create table and import rows"
            sql={check.valid ? sketchDdl(mapping) : ""}
            targetObjects={[`${TARGET_SCHEMA}.${mapping.tableName}`]}
            affectedRows={preview.row_count}
            risk="high"
            riskReasons={[
              `Creates the new table ${TARGET_SCHEMA}.${mapping.tableName}. Schema changes are always treated as high risk; existing tables are not touched.`,
              `Inserts ${pluralize(preview.row_count, "row")} with bound parameters in the same transaction. If any row fails, the table and all rows are rolled back.`,
              "Runs with the owner database role, which is used only for approved schema changes in the sandbox schema.",
            ]}
            confirmationPhrase={confirmationPhrase(mapping, preview.row_count)}
            confirmLabel="Create table and import"
            confirmTone="primary"
            busy={commitMutation.isPending}
            error={commitMutation.error}
            onConfirm={commit}
          >
            <p className="rounded-md border border-line bg-sunken px-3 py-2 text-xs text-muted">
              The statement above is a preview assembled from your mapping of <span className="font-medium text-fg">{preview.file_name}</span>. The server builds the real
              statement from the validated mapping and shows it after the import.
            </p>
          </ApprovalModal>
        </div>
      )}

      {/* ---- step 3: result ---- */}
      {step === "done" && result && <ImportDone result={result} onRestart={restart} />}
    </Page>
  );
}

export default function ImportPage() {
  useDocumentTitle("Import");
  return <ConnectionGate>{(connectionId) => <ImportWizard key={connectionId} connectionId={connectionId} />}</ConnectionGate>;
}
