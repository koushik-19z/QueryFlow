// CSV / Excel import into the sandbox schema (F-019). Mounted by the shell at /import/*.
//   1. Upload   POST /imports/csv/preview  (editor+)  the server parses the file and suggests a mapping
//   2. Map      rename columns, pick types from the server's allow-list, nullability, key, table name
//   3. Import   typed confirmation -> POST /imports/csv/commit (admin+) -> link to the new table
// Nothing is written to the target database before step 3 is confirmed.
import { useId, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Check, CheckCircle2, Columns3, FileSpreadsheet, FileUp, KeyRound, Lock, RefreshCw, RotateCcw, Rows3, Table2, TerminalSquare, XCircle } from "lucide-react";
import {
  ApprovalModal,
  Badge,
  Button,
  Checkbox,
  cn,
  CodeBlock,
  ErrorBanner,
  Field,
  Input,
  Page,
  PageHeader,
  plainLanguage,
  SectionCard,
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
import { ConnectionGate, PermissionNote, roleName, tablePath } from "../data-browser/shared";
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

const STEPS: { id: Step; label: string; hint: string }[] = [
  { id: "upload", label: "Choose a file", hint: "CSV or Excel" },
  { id: "map", label: "Check the columns", hint: "Names and kinds of data" },
  { id: "done", label: "Create the table", hint: "Confirm and import" },
];

/** Three pill steps. The current one is orange, finished ones show a check. */
function Stepper({ current }: { current: Step }) {
  const currentIndex = STEPS.findIndex((s) => s.id === current);
  return (
    <ol className="mb-6 flex flex-wrap items-center gap-2" aria-label="Import steps">
      {STEPS.map((step, index) => {
        const state = index < currentIndex || current === "done" ? "done" : index === currentIndex ? "current" : "todo";
        return (
          <li key={step.id} className="flex items-center gap-2" aria-current={state === "current" ? "step" : undefined}>
            <span
              className={cn(
                "inline-flex items-center gap-2.5 rounded-full py-1.5 pl-1.5 pr-4 text-sm transition-colors",
                state === "current" && "bg-surface font-semibold text-fg shadow-soft ring-1 ring-brand/40",
                state === "done" && "bg-surface text-fg ring-1 ring-line/70",
                state === "todo" && "bg-sunken text-muted ring-1 ring-line/60",
              )}
            >
              <span
                className={cn(
                  "flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold tabular-nums",
                  state === "current" && "bg-brand-solid text-brand-fg",
                  state === "done" && "bg-success-soft text-success",
                  state === "todo" && "bg-surface text-muted ring-1 ring-line",
                )}
                aria-hidden="true"
              >
                {state === "done" ? <Check className="h-3.5 w-3.5" /> : index + 1}
              </span>
              <span>
                {step.label}
                <span className="sr-only">{state === "done" ? " (done)" : state === "current" ? " (current step)" : ""}</span>
              </span>
            </span>
            {index < STEPS.length - 1 && <span className="hidden h-px w-6 bg-line-strong sm:block" aria-hidden="true" />}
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
  if (preview.sample_rows.length === 0) return <p className="px-5 py-8 text-center text-sm text-muted">The file has no data rows, only headings.</p>;
  if (shown.length === 0) return <p className="px-5 py-8 text-center text-sm text-muted">Include at least one column above to see a preview.</p>;
  return (
    <div className="max-h-80 overflow-auto" tabIndex={0} role="region" aria-label="Preview of the first rows, scrollable">
      <table className="w-full border-collapse text-left text-xs">
        <thead className="sticky top-0 bg-surface text-muted shadow-[inset_0_-1px_0_rgb(var(--qf-line))]">
          <tr>
            <th scope="col" className="w-12 py-3 pl-5 pr-3 text-right font-medium">
              #
            </th>
            {shown.map((c) => (
              <th key={c.index} scope="col" className="whitespace-nowrap px-3 py-3 font-medium">
                <span className="font-mono font-semibold text-fg">{c.name || "?"}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line/70">
          {preview.sample_rows.map((row, r) => (
            <tr key={r}>
              <td className="py-2 pl-5 pr-3 text-right tabular-nums text-subtle">{r + 1}</td>
              {shown.map((c) => {
                const value = row[c.index];
                return (
                  <td key={c.index} className="max-w-[18rem] truncate px-3 py-2" title={value ?? undefined}>
                    {value === null || value === undefined ? <span className="select-none italic text-subtle">empty</span> : value}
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
  const shortTable = result.table.replace(new RegExp(`^${TARGET_SCHEMA}\\.`), "");
  return (
    <div className="space-y-5">
      <section className={cn("rounded-2xl p-6 sm:p-8", failed ? "qf-card" : "qf-feature shadow-card")}>
        <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
          <span className={cn("flex h-14 w-14 shrink-0 items-center justify-center rounded-full", failed ? "bg-danger-soft text-danger" : "bg-white/10 text-feature-fg")}>
            {failed ? <XCircle className="h-7 w-7" aria-hidden="true" /> : <CheckCircle2 className="h-7 w-7" aria-hidden="true" />}
          </span>
          <div className="min-w-0 flex-1">
            <h2 className={cn("text-2xl font-semibold tracking-tight", failed ? "text-fg" : "text-feature-fg")} role="status">
              {failed ? "The import was undone" : `Your table "${shortTable}" is ready`}
            </h2>
            <p className={cn("mt-1 max-w-2xl text-sm", failed ? "text-muted" : "text-feature-muted")}>
              {failed
                ? "Something went wrong partway through, so we undid everything. No table was created and nothing was saved."
                : `${pluralize(result.rows_inserted, "row")} saved in ${formatDuration(result.duration_ms)}. You can browse it in Tables, query it in SQL Studio, or ask questions about it.`}
            </p>
          </div>
        </div>
        {!failed && (
          <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="rounded-xl bg-white/10 px-4 py-3">
              <dt className="text-xs text-feature-muted">Rows saved</dt>
              <dd className="text-2xl font-semibold tabular-nums text-feature-fg">{formatNumber(result.rows_inserted)}</dd>
            </div>
            <div className="rounded-xl bg-white/10 px-4 py-3">
              <dt className="text-xs text-feature-muted">Table</dt>
              <dd className="truncate font-mono text-base font-semibold text-feature-fg">{result.table}</dd>
            </div>
            <div className="col-span-2 rounded-xl bg-white/10 px-4 py-3 sm:col-span-1">
              <dt className="text-xs text-feature-muted">Time taken</dt>
              <dd className="text-2xl font-semibold tabular-nums text-feature-fg">{formatDuration(result.duration_ms)}</dd>
            </div>
          </dl>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <Button icon={<FileUp />} onClick={onRestart}>
          Import another file
        </Button>
        {!failed && (
          <>
            <Button icon={<TerminalSquare />} onClick={() => openInStudio(navigate, { sql: `SELECT *\nFROM ${result.table}\nLIMIT 100`, title: result.table })}>
              Open in SQL Studio
            </Button>
            <Button variant="primary" icon={<Table2 />} onClick={() => navigate(tablePath(result.table))}>
              Open the table
            </Button>
          </>
        )}
        <Link to={`/history/${encodeURIComponent(result.run_id)}`} className="qf-link ml-auto inline-flex items-center gap-1 text-sm">
          See this import in History <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>

      <details className="qf-card px-5 py-3">
        <summary className="cursor-pointer select-none text-xs font-medium text-muted hover:text-fg">See the SQL that created the table (for people who know SQL)</summary>
        <div className="mt-3">
          <CodeBlock code={result.ddl_sql} language="sql" maxHeight={260} />
        </div>
      </details>
    </div>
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
  const dbName = connection?.display_name ?? "this database";

  return (
    <Page wide={step === "map"}>
      <PageHeader
        title="Import a file"
        description={
          <>
            Turn a CSV or Excel spreadsheet into a new table in <span className="font-medium text-fg">{dbName}</span>. Your existing tables are never changed.
          </>
        }
        actions={
          step === "map" ? (
            <Button icon={<RotateCcw />} onClick={restart} disabled={commitMutation.isPending}>
              Start over
            </Button>
          ) : undefined
        }
      />

      <Stepper current={step} />

      {/* ---- step 1: upload ---- */}
      {step === "upload" && (
        <div className="grid gap-5 lg:grid-cols-5">
          <div className="space-y-4 lg:col-span-3">
            {!can.edit && <PermissionNote role={role} needs="editor" action="Uploading a file" />}
            {can.edit && !can.approve && <PermissionNote role={role} needs="admin" action="Creating the table (the last step)" />}
            <SectionCard title="Choose your file" subtitle="The first row should hold the column headings. You can change that on the next step.">
              <DropZone onFile={chooseFile} onReject={setFileError} busy={reading} busyLabel={file?.name} disabled={!can.edit} maxMb={maxMb} maxRows={maxRows} />
              {fileError && (
                <p role="alert" className="mt-3 flex items-start gap-2 rounded-xl bg-danger-soft px-4 py-3 text-sm text-fg ring-1 ring-danger/20">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
                  {fileError}
                </p>
              )}
              {previewMutation.isError && !reading && (
                <ErrorBanner
                  className="mt-3"
                  error={previewMutation.error}
                  title={file ? `We couldn't read ${file.name}` : "We couldn't read the file"}
                  onRetry={file ? () => readFile(file, options, false) : undefined}
                />
              )}
            </SectionCard>
          </div>
          <SectionCard tone="muted" title="How it works" subtitle="Three short steps. Nothing is saved until the last one." className="lg:col-span-2">
            <ol className="space-y-3">
              {[
                { title: "Choose a file", text: "We read the columns and suggest a name and a kind of data for each. Spreadsheet formulas are read as their values." },
                { title: "Check the columns", text: "Rename columns, leave some out, and pick the table name. Nothing is saved yet." },
                {
                  title: "Create the table",
                  text: `An admin or owner confirms. Every row is checked; if one doesn't fit, nothing is kept. The table lands in the "${TARGET_SCHEMA}" area, away from your main tables.`,
                },
              ].map((item, i) => (
                <li key={item.title} className="flex gap-3 rounded-2xl bg-surface p-3.5 shadow-soft ring-1 ring-line/70">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-fg">{item.title}</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted">{item.text}</span>
                  </span>
                </li>
              ))}
            </ol>
          </SectionCard>
        </div>
      )}

      {/* ---- step 2: mapping ---- */}
      {step === "map" && preview && mapping && check && (
        <div className="space-y-5">
          <SectionCard bodyClassName="p-0">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
                  <FileSpreadsheet className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold" title={preview.file_name}>
                    {preview.file_name}
                  </p>
                  <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    <Badge className="uppercase">{preview.file_type}</Badge>
                    {formatBytes(preview.size_bytes)} · {pluralize(preview.row_count, "row")} · {pluralize(preview.columns.length, "column")}
                    <span title={`Kept until ${formatDateTime(preview.expires_at)}`}>· ready until {formatDateTime(preview.expires_at)}</span>
                  </p>
                </div>
              </div>
              <div className="ml-auto flex flex-wrap items-end gap-3">
                <div className="pb-2.5">
                  <Checkbox checked={options.hasHeader} disabled={reading} onChange={(e) => changeOptions({ hasHeader: e.target.checked })} label="First row has the column headings" />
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
                  <Field label="Values are separated by" htmlFor={delimiterId} className="w-52">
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
              <p className="border-t border-line/70 px-5 py-2.5 text-xs text-muted" role="status">
                Reading the file again with your new settings…
              </p>
            )}
            {previewMutation.isError && !reading && (
              <div className="border-t border-line/70 p-4">
                <ErrorBanner error={previewMutation.error} title="We couldn't read the file with these settings" onRetry={file ? () => readFile(file, options, false) : undefined}>
                  The columns below still come from the last time it worked.
                </ErrorBanner>
              </div>
            )}
          </SectionCard>

          {expired && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-warning-soft px-4 py-3 text-sm ring-1 ring-warning/25">
              <p className="flex items-start gap-2 text-fg">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                Your upload timed out on the server (we only keep files for a while). Nothing was imported. Send it again to continue; your column choices are kept.
              </p>
              <Button size="sm" icon={<RefreshCw />} loading={reading} disabled={!file} onClick={() => file && readFile(file, options, true)}>
                Upload again
              </Button>
            </div>
          )}

          {preview.warnings.length > 0 && (
            <ul className="space-y-1 rounded-2xl bg-warning-soft px-4 py-3 text-sm text-fg ring-1 ring-warning/25" aria-label="Things we noticed in your file">
              {preview.warnings.map((warning, i) => (
                <li key={i} className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                  {plainLanguage(warning)}
                </li>
              ))}
            </ul>
          )}

          <SectionCard icon={<Table2 />} title="Your new table" subtitle={`It goes in the "${TARGET_SCHEMA}" area, next to other imported tables. Anyone in the workspace can look at it once it's created.`}>
            <div className="grid gap-6 md:grid-cols-2">
              <Field label="Table name" htmlFor={tableNameId} required error={check.tableError} hint={check.tableWarning ?? "Lowercase letters, numbers and _ only. Spaces turn into _ when you leave the box."}>
                <div className="flex items-stretch">
                  <span className="inline-flex items-center rounded-l-xl border border-r-0 border-line bg-sunken px-3 font-mono text-xs text-muted">{TARGET_SCHEMA}.</span>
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
                <legend className="mb-1.5 block text-xs font-medium text-muted">Row ID</legend>
                <div className="space-y-2">
                  <label className={cn("flex cursor-pointer items-start gap-3 rounded-xl px-3.5 py-3 text-sm ring-1 transition-colors", mapping.addIdColumn ? "bg-accent-soft ring-brand/40" : "bg-surface ring-line hover:bg-sunken")}>
                    <input
                      type="radio"
                      name={keyGroupId}
                      className="mt-0.5 h-4 w-4 accent-[rgb(var(--qf-brand))]"
                      checked={mapping.addIdColumn}
                      disabled={commitMutation.isPending}
                      onChange={() => setMapping({ ...mapping, addIdColumn: true })}
                    />
                    <span>
                      <span className="font-medium">Add an automatic row number</span> <Badge tone="accent">Recommended</Badge>
                      <span className="mt-0.5 block text-xs text-muted">
                        Adds an <span className="font-mono">id</span> column numbered 1, 2, 3… so you can edit and delete single rows later.
                      </span>
                    </span>
                  </label>
                  <label className={cn("flex cursor-pointer items-start gap-3 rounded-xl px-3.5 py-3 text-sm ring-1 transition-colors", !mapping.addIdColumn ? "bg-accent-soft ring-brand/40" : "bg-surface ring-line hover:bg-sunken")}>
                    <input
                      type="radio"
                      name={keyGroupId}
                      className="mt-0.5 h-4 w-4 accent-[rgb(var(--qf-brand))]"
                      checked={!mapping.addIdColumn}
                      disabled={commitMutation.isPending}
                      onChange={() => setMapping({ ...mapping, addIdColumn: false })}
                    />
                    <span>
                      <span className="font-medium">No row ID</span>
                      <span className="mt-0.5 block text-xs text-muted">Only your file's columns. You can look at and query the rows, but not edit them one by one.</span>
                    </span>
                  </label>
                </div>
                <p id={`${keyGroupId}-hint`} className="sr-only">
                  Choose whether the new table gets an automatic row number.
                </p>
                {mapping.columns.some((c) => c.include && c.name === "id") && (
                  <p className="mt-2 flex items-start gap-1.5 text-xs text-muted">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
                    Your file already has a column called id. To use the automatic row number, rename or leave out that column. A column from your file can't be used as the row ID.
                  </p>
                )}
              </fieldset>
            </div>
          </SectionCard>

          <SectionCard
            icon={<Columns3 />}
            title="Columns"
            subtitle={`${check.includedCount} of ${pluralize(mapping.columns.length, "column")} will be imported. We suggested a kind of data for each; change it if it looks wrong. When unsure, "Text" always works.`}
            bodyClassName="px-0 pb-2 pt-3"
          >
            <MappingTable
              columns={mapping.columns}
              allowedTypes={preview.allowed_types}
              check={check}
              disabled={commitMutation.isPending}
              onChange={patchColumn}
              onToggleAll={(include) => setMapping({ ...mapping, columns: mapping.columns.map((c) => ({ ...c, include })) })}
            />
          </SectionCard>

          <SectionCard
            icon={<Rows3 />}
            title="Preview"
            subtitle={`The first ${pluralize(preview.sample_rows.length, "row")} of ${formatNumber(preview.row_count)}, with the column names you chose.`}
            bodyClassName="px-0 pb-2 pt-3"
          >
            <SampleRows preview={preview} columns={mapping.columns} />
          </SectionCard>

          {/* Final confirmation card */}
          <section aria-label="Ready to import" className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-surface px-5 py-4 shadow-pop ring-1 ring-line/70">
            <div className="flex min-w-0 items-center gap-3">
              <span
                className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-full", check.valid ? "bg-success-soft text-success" : "bg-danger-soft text-danger")}
                aria-hidden="true"
              >
                {check.valid ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5" />}
              </span>
              <div className="min-w-0 text-sm">
                <p className="truncate font-semibold text-fg">
                  {pluralize(preview.row_count, "row")} · {pluralize(check.includedCount + (mapping.addIdColumn ? 1 : 0), "column")}
                  <ArrowRight className="mx-1.5 inline h-3.5 w-3.5 text-subtle" aria-hidden="true" />
                  <span className="font-mono">{qualifiedTarget}</span>
                </p>
                <p className={cn("mt-0.5 text-xs", check.valid ? "text-muted" : "text-danger")} role="status">
                  {check.valid
                    ? check.warningCount > 0
                      ? `Ready, with ${pluralize(check.warningCount, "thing")} worth a look above. Every row is checked before anything is saved.`
                      : "Ready to import. Every row is checked before anything is saved."
                    : [...check.general, `Fix ${pluralize(check.errorCount, "problem")} above to continue.`].join(" ")}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {!can.approve && (
                <p className="flex max-w-xs items-start gap-1.5 text-xs text-muted" role="note">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  As {roleName(role)} you can prepare this, but an admin or owner has to create the table.
                </p>
              )}
              <Button
                variant="primary"
                size="lg"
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
          </section>

          <ApprovalModal
            open={confirmOpen}
            onClose={() => {
              setConfirmOpen(false);
              commitMutation.reset();
            }}
            title="Create the table and import your rows"
            sql={check.valid ? sketchDdl(mapping) : ""}
            targetObjects={[`${TARGET_SCHEMA}.${mapping.tableName}`]}
            affectedRows={preview.row_count}
            risk="high"
            riskReasons={[
              `Creates a brand-new table, ${TARGET_SCHEMA}.${mapping.tableName}. Creating tables is always treated as a big step, but your existing tables are not touched.`,
              `Saves ${pluralize(preview.row_count, "row")} all at once. If any row doesn't fit, everything is undone and no table is left behind.`,
            ]}
            confirmationPhrase={confirmationPhrase(mapping, preview.row_count)}
            confirmLabel="Create table and import"
            confirmTone="primary"
            busy={commitMutation.isPending}
            error={commitMutation.error}
            onConfirm={commit}
          >
            <div className="flex items-start gap-3 rounded-2xl bg-surface px-4 py-3.5 shadow-soft ring-1 ring-line/70">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
                <KeyRound className="h-4 w-4" />
              </span>
              <div className="min-w-0 text-sm">
                <p className="font-semibold text-fg">
                  This will create <span className="font-mono">{mapping.tableName}</span> with {pluralize(preview.row_count, "row")} from {preview.file_name}.
                </p>
                <p className="mt-0.5 text-xs text-muted">
                  {mapping.addIdColumn ? "Each row gets an automatic row number. " : "The table has no row ID. "}The SQL above is a sketch of the table; the server builds the final version
                  from your choices and shows it afterwards.
                </p>
              </div>
            </div>
          </ApprovalModal>
        </div>
      )}

      {/* ---- step 3: result ---- */}
      {step === "done" && result && <ImportDone result={result} onRestart={restart} />}
    </Page>
  );
}

export default function ImportPage() {
  useDocumentTitle("Import a file");
  return <ConnectionGate>{(connectionId) => <ImportWizard key={connectionId} connectionId={connectionId} />}</ConnectionGate>;
}
