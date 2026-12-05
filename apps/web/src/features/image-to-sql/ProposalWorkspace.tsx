// Review screen for one set of suggested tables: the picture and a live diagram on the left, the editable
// tables, the SQL preview and the approve / reject decision on the right.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, FileCode2, Link2, MessageSquareText, RotateCcw, Save, ShieldAlert, Table2, Workflow, XCircle } from "lucide-react";
import {
  ApprovalModal,
  Badge,
  Button,
  cn,
  CodeBlock,
  ErrorBanner,
  Field,
  Modal,
  Page,
  PolicyChecks,
  RiskBadge,
  SectionCard,
  StatCard,
  Table,
  TabPanel,
  Tabs,
  TBody,
  TD,
  Textarea,
  TH,
  THead,
  useToast,
} from "@/components";
import type { ApiError } from "@/lib/api/client";
import { approveProposal, previewProposalDdl, rejectProposal, updateProposal } from "@/lib/api/endpoints";
import type { DdlPreview, Proposal, ProposalApproveResponse, ProposalBody } from "@/lib/api/types";
import { formatDateTime, formatDuration, pluralize, splitQualifiedName } from "@/lib/format";
import { openInAsk } from "@/lib/handoff";
import { useWorkspace } from "@/lib/workspace";
import { SchemaDiagram, type DiagramApi } from "../erd/Diagram";
import { dataBrowserPath } from "../erd/TableDetails";
import { AssetImage, ConfidenceChip, ReviewStateBadge, Stepper, WarningList } from "./parts";
import { ProposalEditor } from "./ProposalEditor";
import { countLowConfidence, findIssues, proposalToDiagram, SOURCE_TYPE_LABEL } from "./proposalModel";

const ASK_QUESTION_MAX = 2000;

function RejectModal({ open, busy, error, onClose, onReject }: { open: boolean; busy: boolean; error: unknown; onClose(): void; onReject(reason: string): void }) {
  const [reason, setReason] = useState("");
  const id = useId();
  useEffect(() => {
    if (open) setReason("");
  }, [open]);
  const trimmed = reason.trim();
  const valid = trimmed.length >= 3 && trimmed.length <= 500;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Reject these tables"
      description="Nothing is created, and this can't be reopened. Your reason is kept in the activity log."
      size="sm"
      dismissable={!busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" loading={busy} disabled={!valid} onClick={() => onReject(trimmed)}>
            Reject
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !busy) onReject(trimmed);
        }}
      >
        <Field label="Why?" htmlFor={id} required hint={`${trimmed.length} / 500 (at least 3 characters)`}>
          <Textarea id={id} autoFocus rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: this diagram is for a different project" />
        </Field>
      </form>
      <ErrorBanner className="mt-3" error={error} title="Couldn't reject this" />
    </Modal>
  );
}

function SampleRows({ sample }: { sample: NonNullable<ProposalBody["sample_rows"]> }) {
  if (sample.columns.length === 0) return null;
  return (
    <SectionCard title={`Rows we read from the screenshot (${sample.rows.length})`} subtitle="Shown so you can check the column types. These rows are not copied; approving creates empty tables." bodyClassName="px-0 pb-2 pt-3">
      <div className="max-h-56 overflow-auto">
        <Table aria-label="Rows read from the screenshot">
          <THead>
            <tr>
              {sample.columns.map((column, i) => (
                <TH key={i}>{column}</TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {sample.rows.map((row, r) => (
              <tr key={r}>
                {sample.columns.map((_, c) => (
                  <TD key={c} className="whitespace-nowrap font-mono text-xs">
                    {row[c] === null || row[c] === undefined ? <span className="italic text-muted">empty</span> : row[c]}
                  </TD>
                ))}
              </tr>
            ))}
          </TBody>
        </Table>
      </div>
    </SectionCard>
  );
}

export function ProposalWorkspace({ proposal, fileName, onBack }: { proposal: Proposal; fileName: string; onBack(): void }) {
  const { workspace, connection, can } = useWorkspace();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const diagramApi = useRef<DiagramApi | null>(null);

  const [body, setBody] = useState<ProposalBody>(proposal.proposal);
  const [leftTab, setLeftTab] = useState<"image" | "diagram">("image");
  const [approveOpen, setApproveOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);

  const draft = proposal.review_state === "draft";
  const readOnly = !draft || !can.edit;
  const threshold = proposal.confidence_summary.threshold;
  const savedJson = useMemo(() => JSON.stringify(proposal.proposal), [proposal.proposal]);
  const dirty = !readOnly && JSON.stringify(body) !== savedJson;
  const issues = useMemo(() => findIssues(body), [body]);
  const lowCount = useMemo(() => countLowConfidence(body, threshold), [body, threshold]);
  const diagram = useMemo(() => proposalToDiagram(body, threshold), [body, threshold]);
  const databaseName = connection && connection.id === proposal.connection_id ? connection.display_name : "the connected database";

  // Adopt the server's version whenever it changes underneath us (saved, decided elsewhere) and we have no local edits.
  const adopted = useRef(savedJson);
  useEffect(() => {
    if (adopted.current === savedJson) return;
    const hadEdits = JSON.stringify(body) !== adopted.current;
    adopted.current = savedJson;
    if (!hadEdits || readOnly) setBody(proposal.proposal);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedJson, readOnly]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function store(updated: Proposal) {
    queryClient.setQueryData(["proposals", "detail", proposal.id], updated);
  }
  function refreshLists() {
    void queryClient.invalidateQueries({ queryKey: ["proposals", workspace.id] });
    void queryClient.invalidateQueries({ queryKey: ["audit-events", workspace.id] });
  }

  const save = useMutation<Proposal, ApiError, ProposalBody>({
    mutationFn: (next) => updateProposal(proposal.id, next),
    onSuccess: (updated) => {
      adopted.current = JSON.stringify(updated.proposal);
      setBody(updated.proposal);
      store(updated);
      refreshLists();
    },
  });

  const preview = useMutation<DdlPreview, ApiError, string>({
    mutationFn: (id) => previewProposalDdl(id),
    onSuccess: (result) => {
      const current = queryClient.getQueryData<Proposal>(["proposals", "detail", proposal.id]) ?? proposal;
      store({ ...current, ddl: result });
      void queryClient.invalidateQueries({ queryKey: ["audit-events", workspace.id] });
    },
  });

  const approve = useMutation<ProposalApproveResponse, ApiError, { reason: string; confirmationText: string }>({
    mutationFn: ({ reason, confirmationText }) =>
      approveProposal(proposal.id, { confirmation_text: confirmationText, ddl_hash: proposal.ddl?.ddl_hash ?? "", reason: reason || undefined }),
    onSuccess: (response) => {
      store(response.proposal);
      refreshLists();
      void queryClient.invalidateQueries({ queryKey: ["history", workspace.id] });
      // New sandbox tables: every schema snapshot and connection summary is now stale.
      void queryClient.invalidateQueries({ queryKey: ["schema"] });
      void queryClient.invalidateQueries({ queryKey: ["connections"] });
      void queryClient.invalidateQueries({ queryKey: ["overview", workspace.id] });
      setApproveOpen(false);
      if (response.execution.status === "succeeded") toast.success(`Created ${pluralize(response.execution.created_tables.length, "table")} in Imported tables.`);
      else toast.error(response.execution.error?.message ?? "The tables couldn't be created.");
    },
    onError: () => {
      // The stored proposal may now carry a failed execution or a cleared preview.
      void queryClient.invalidateQueries({ queryKey: ["proposals", "detail", proposal.id] });
      void queryClient.invalidateQueries({ queryKey: ["audit-events", workspace.id] });
    },
  });

  const reject = useMutation<Proposal, ApiError, string>({
    mutationFn: (reason) => rejectProposal(proposal.id, reason),
    onSuccess: (updated) => {
      store(updated);
      refreshLists();
      setRejectOpen(false);
      setApproveOpen(false);
      toast.success("Rejected. Nothing was created.");
    },
  });

  const working = save.isPending || preview.isPending;

  async function saveEdits() {
    if (!dirty || issues.messages.length > 0 || working) return;
    try {
      await save.mutateAsync(body);
      toast.success("Changes saved. Preview the SQL again before approving.");
    } catch {
      // shown in the banner
    }
  }

  async function generatePreview() {
    if (issues.messages.length > 0 || working) return;
    preview.reset();
    try {
      if (dirty) await save.mutateAsync(body);
      await preview.mutateAsync(proposal.id);
      document.getElementById("qf-proposal-ddl")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch {
      // shown in the banners
    }
  }

  function back() {
    if (dirty && !window.confirm("You have unsaved changes. Leave without saving them?")) return;
    onBack();
  }

  const ddl = proposal.ddl;
  const execution = proposal.execution;
  const taskText = body.task_text?.trim() ?? "";
  const createdTables = execution?.status === "succeeded" ? execution.created_tables : [];
  const step = proposal.review_state === "approved" ? 4 : dirty || !ddl ? 1 : 3;
  const tableWord = ddl ? pluralize(ddl.tables.length, "table") : pluralize(body.entities.length, "table");

  return (
    <Page wide>
      <div className="mb-5">
        <Button size="sm" variant="ghost" icon={<ArrowLeft />} onClick={back}>
          All pictures
        </Button>
      </div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="truncate text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]" title={fileName}>
            {fileName}
          </h1>
          <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm text-muted">
            <ReviewStateBadge state={proposal.review_state} />
            <Badge>{SOURCE_TYPE_LABEL[body.source_type] ?? body.source_type}</Badge>
            {body.entities.length > 0 && <ConfidenceChip value={proposal.confidence_summary.overall} threshold={threshold} />}
            {dirty && (
              <Badge tone="warning" dot>
                Unsaved changes
              </Badge>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!readOnly && (
            <>
              <Button variant="ghost" icon={<RotateCcw />} disabled={!dirty || working} onClick={() => setBody(proposal.proposal)}>
                Undo changes
              </Button>
              <Button icon={<Save />} loading={save.isPending} disabled={!dirty || issues.messages.length > 0 || working} onClick={() => void saveEdits()}>
                Save changes
              </Button>
            </>
          )}
          {draft && (
            <Button
              variant="primary"
              icon={<FileCode2 />}
              loading={preview.isPending}
              disabled={issues.messages.length > 0 || working || body.entities.length === 0}
              onClick={() => void generatePreview()}
            >
              {dirty ? "Save and preview SQL" : ddl ? "Refresh SQL preview" : "Preview SQL"}
            </Button>
          )}
        </div>
      </div>

      <Stepper current={step} finished={proposal.review_state === "approved"} stopped={proposal.review_state === "rejected"} className="mb-6" />

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <section aria-label="Picture and diagram" className="qf-card flex h-[440px] min-w-0 flex-col overflow-hidden xl:sticky xl:top-2 xl:h-[calc(100vh-9rem)]">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4">
            <Tabs
              label="Picture or diagram"
              value={leftTab}
              onChange={(id) => setLeftTab(id as "image" | "diagram")}
              tabs={[
                { id: "image", label: "Your picture" },
                { id: "diagram", label: "Diagram", badge: body.entities.length },
              ]}
            />
            {leftTab === "diagram" && diagram.tables.length > 0 && (
              <Button size="sm" onClick={() => diagramApi.current?.relayout()}>
                Tidy layout
              </Button>
            )}
          </div>
          <TabPanel id={leftTab} className="relative m-4 mt-3 min-h-0 flex-1 overflow-hidden rounded-xl bg-canvas ring-1 ring-line/70">
            {leftTab === "image" ? (
              <AssetImage assetId={proposal.asset_id} fileName={fileName} className="h-full p-3" />
            ) : diagram.tables.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted">
                <Workflow className="h-6 w-6 text-subtle" aria-hidden="true" />
                The diagram appears as soon as there's a table.
              </div>
            ) : (
              <SchemaDiagram tables={diagram.tables} links={diagram.links} apiRef={diagramApi} showMiniMap={false} ariaLabel="Diagram of the suggested tables">
                <p className="pointer-events-none absolute left-3 top-3 max-w-[60%] rounded-full bg-surface/90 px-3 py-1 text-2xs text-muted shadow-soft">
                  {readOnly ? "" : "Updates as you edit. "}Amber or dashed means we're not sure.
                </p>
              </SchemaDiagram>
            )}
          </TabPanel>
        </section>

        <div className="min-w-0 space-y-5">
          {execution && (
            <div
              role={execution.status === "failed" ? "alert" : "status"}
              className={cn("flex items-start gap-3 rounded-2xl px-5 py-4 text-sm ring-1", execution.status === "succeeded" ? "bg-success-soft ring-success/20" : "bg-danger-soft ring-danger/20")}
            >
              {execution.status === "succeeded" ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" /> : <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-danger" aria-hidden="true" />}
              <div className="min-w-0 flex-1 text-fg">
                {execution.status === "succeeded" ? (
                  <>
                    <p className="font-semibold">
                      Done! {pluralize(createdTables.length, "table")} created in the Imported tables area
                      {execution.duration_ms !== null ? ` in ${formatDuration(execution.duration_ms)}` : ""}.
                    </p>
                    <ul className="mt-2.5 flex flex-wrap gap-2" aria-label="Created tables">
                      {createdTables.map((qualified) => {
                        const { schema, table } = splitQualifiedName(qualified);
                        return (
                          <li key={qualified}>
                            <Link
                              to={dataBrowserPath({ schema, name: table })}
                              className="inline-flex items-center gap-1.5 rounded-full bg-surface px-3 py-1 font-mono text-xs font-medium text-fg ring-1 ring-success/30 hover:text-accent hover:ring-brand/40"
                            >
                              <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                              {qualified}
                              <span className="sr-only">: open in Tables</span>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                    <p className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                      <Link to="/erd" className="qf-link inline-flex items-center gap-1">
                        See them in the Schema diagram <ArrowRight className="h-3 w-3" aria-hidden="true" />
                      </Link>
                      {execution.run_id && (
                        <Link to={`/history/${execution.run_id}`} className="qf-link inline-flex items-center gap-1">
                          See this in History <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </Link>
                      )}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="font-semibold">The last try to create the tables didn't work.</p>
                    {execution.error && <p className="mt-0.5 break-words">{execution.error.message}</p>}
                    <p className="mt-1 text-xs text-muted">
                      {execution.rolled_back === true ? "Everything was undone, so no tables were created. Fix the tables below and try again." : "We couldn't confirm everything was undone. Check the Imported tables area before trying again."}
                    </p>
                  </>
                )}
              </div>
            </div>
          )}

          {proposal.review_state === "rejected" && (
            <div role="status" className="flex items-start gap-3 rounded-2xl bg-danger-soft px-5 py-4 text-sm text-fg ring-1 ring-danger/20">
              <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-danger" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-semibold">
                  Rejected{proposal.decided_by ? ` by ${proposal.decided_by.display_name}` : ""}
                  {proposal.decided_at ? ` on ${formatDateTime(proposal.decided_at)}` : ""}. Nothing was created.
                </p>
                {proposal.decision_reason && <p className="mt-0.5 whitespace-pre-wrap break-words">{proposal.decision_reason}</p>}
              </div>
            </div>
          )}
          {proposal.review_state === "approved" && proposal.decided_by && (
            <p className="text-xs text-muted">
              Approved by {proposal.decided_by.display_name} on {formatDateTime(proposal.decided_at)}
              {proposal.decision_reason ? `: ${proposal.decision_reason}` : "."}
            </p>
          )}

          {draft && !can.edit && (
            <p className="rounded-2xl bg-surface px-5 py-3 text-sm text-muted ring-1 ring-line/70">Read-only: you can look at these tables and their SQL, but not change, reject or approve them.</p>
          )}

          <SectionCard tone="muted" title="What we found" subtitle={draft && !readOnly ? "Check it against your picture and fix anything that's off." : undefined}>
            <div className="grid gap-3 sm:grid-cols-3">
              <StatCard icon={<Table2 />} label="Tables" value={body.entities.length} hint={`${body.entities.reduce((sum, entity) => sum + entity.attributes.length, 0)} columns in total`} />
              <StatCard icon={<Link2 />} label="Links" value={body.relationships.length} hint="Connections between tables" />
              <StatCard
                variant={lowCount > 0 ? "feature" : "default"}
                icon={<AlertTriangle />}
                label="To check"
                value={lowCount}
                hint={lowCount > 0 ? "Things we're not sure about" : "Nothing flagged"}
              />
            </div>
          </SectionCard>

          {body.warnings.length > 0 && (
            <SectionCard title={`Things to check (${body.warnings.length})`} icon={<AlertTriangle />}>
              <WarningList warnings={body.warnings} />
            </SectionCard>
          )}

          {taskText !== "" && (
            <SectionCard title="Text we read from the picture" subtitle="You can send it to Ask QueryFlow as a question about your connected database." icon={<MessageSquareText />}>
              <blockquote className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border-l-4 border-brand bg-sunken/60 px-4 py-3 text-sm text-fg">{taskText}</blockquote>
              <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                {taskText.length > ASK_QUESTION_MAX && <span className="mr-auto text-xs text-warning">Only the first {ASK_QUESTION_MAX} characters fit in one question.</span>}
                <span className="text-xs text-muted">The question is filled in for you to review before sending.</span>
                <Button variant="primary" size="sm" icon={<MessageSquareText />} onClick={() => openInAsk(navigate, { prompt: taskText.slice(0, ASK_QUESTION_MAX) })}>
                  Ask QueryFlow
                </Button>
              </div>
            </SectionCard>
          )}

          {body.sample_rows && <SampleRows sample={body.sample_rows} />}

          {issues.messages.length > 0 && !readOnly && (
            <ul role="alert" className="space-y-0.5 rounded-2xl bg-danger-soft px-5 py-3 text-sm text-fg ring-1 ring-danger/20">
              {issues.messages.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
          <ErrorBanner error={save.error} title="Couldn't save your changes" />

          <ProposalEditor body={body} threshold={threshold} readOnly={readOnly} issues={issues} onChange={setBody} />

          <section id="qf-proposal-ddl" aria-labelledby="qf-proposal-ddl-title" className="qf-card scroll-mt-4">
            <header className="flex flex-wrap items-start gap-3 px-5 pt-5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
                <FileCode2 className="h-4 w-4" />
              </span>
              <div className="mr-auto min-w-0">
                <h2 id="qf-proposal-ddl-title" className="text-base font-semibold leading-6">
                  Preview SQL
                </h2>
                <p className="mt-0.5 text-xs text-muted">The exact statements approval would run. Previewing runs nothing.</p>
              </div>
              {ddl &&
                (draft ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ddl.risk !== "low" && <RiskBadge risk={ddl.risk} />}
                    <Badge tone={ddl.executable ? "success" : "danger"} dot>
                      {ddl.executable ? "Ready to approve" : "Can't run yet"}
                    </Badge>
                  </div>
                ) : proposal.review_state === "approved" ? (
                  <Badge tone="success" dot>
                    Created
                  </Badge>
                ) : (
                  <Badge dot>Not created</Badge>
                ))}
            </header>
            <div className="space-y-4 px-5 pb-5 pt-4">
              <ErrorBanner error={preview.error} title="Couldn't build the SQL preview" onRetry={draft ? () => void generatePreview() : undefined} />
              {!ddl ? (
                <div className="flex flex-wrap items-center gap-3 rounded-xl bg-sunken/60 px-4 py-4 text-sm text-muted">
                  <p className="min-w-0 flex-1">
                    {draft
                      ? body.entities.length === 0
                        ? "There are no tables to create yet. Add a table first."
                        : "No preview yet. When the tables above look right, preview the SQL to see exactly what would be created."
                      : "No SQL preview was saved for this one."}
                  </p>
                  {draft && body.entities.length > 0 && (
                    <Button variant="primary" size="sm" icon={<FileCode2 />} loading={preview.isPending} disabled={issues.messages.length > 0 || working} onClick={() => void generatePreview()}>
                      Preview SQL
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  {dirty && (
                    <p role="status" className="flex items-start gap-2 rounded-xl bg-warning-soft px-4 py-3 text-sm text-fg">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                      This preview doesn't include your unsaved changes. Preview the SQL again before approving.
                    </p>
                  )}
                  {draft && (
                    <p className="rounded-xl bg-accent-soft/70 px-4 py-3 text-sm text-fg ring-1 ring-accent/15">
                      Approving creates {tableWord} ({ddl.tables.join(", ")}) in the <span className="font-semibold">Imported tables</span> area of {databaseName}. Nothing changes until it's
                      approved.
                    </p>
                  )}
                  <p className="text-sm text-fg">{ddl.summary}</p>
                  {draft && ddl.risk_reasons.length > 0 && (
                    <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">
                      {ddl.risk_reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  )}
                  <CodeBlock code={ddl.ddl_sql} language="sql" maxHeight={340} wrap={false} />
                  {ddl.conflicts.length > 0 && (
                    <div role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-fg">
                      <p className="font-medium">Some names are already taken</p>
                      <ul className="mt-1 space-y-0.5">
                        {ddl.conflicts.map((conflict) => (
                          <li key={conflict.table}>
                            <span className="font-mono text-xs font-semibold">{conflict.table}</span>: {conflict.reason}
                          </li>
                        ))}
                      </ul>
                      {!readOnly && <p className="mt-1 text-xs text-muted">Rename the table above, then preview the SQL again.</p>}
                    </div>
                  )}
                  <WarningList warnings={ddl.warnings} />
                  <PolicyChecks policy={ddl.validation} compact={ddl.validation.status === "passed"} />
                  <p className="text-2xs text-muted">
                    Prepared {formatDateTime(ddl.generated_at)}.{" "}
                    {draft
                      ? execution?.status === "failed"
                        ? "The last try didn't work; see above."
                        : "Nothing has run yet."
                      : proposal.review_state === "approved"
                        ? `This SQL ran${proposal.decided_at ? ` on ${formatDateTime(proposal.decided_at)}` : ""}.`
                        : "This was rejected, so this SQL never ran."}
                  </p>
                </>
              )}
            </div>

            {draft && can.edit && (
              <footer className="flex flex-wrap items-center gap-2 border-t border-line/70 px-5 py-4">
                <Button
                  disabled={working}
                  onClick={() => {
                    reject.reset();
                    setRejectOpen(true);
                  }}
                >
                  Reject…
                </Button>
                <span className="min-w-0 flex-1 text-xs text-muted">
                  {!can.approve
                    ? "Creating tables needs an admin or owner. They'll find this under Approvals."
                    : !ddl
                      ? "Preview the SQL first."
                      : dirty
                        ? "Save your changes and preview the SQL again first."
                        : !ddl.executable
                          ? "This SQL can't run yet: fix the problems shown above."
                          : `You'll type "${ddl.confirmation_phrase}" to confirm.`}
                </span>
                {can.approve && (
                  <Button
                    variant="primary"
                    icon={<CheckCircle2 />}
                    disabled={!ddl || !ddl.executable || dirty || working}
                    onClick={() => {
                      approve.reset();
                      reject.reset();
                      setApproveOpen(true);
                    }}
                  >
                    Approve and create tables…
                  </Button>
                )}
              </footer>
            )}
          </section>

          <p className="pb-2 text-2xs text-muted">
            {proposal.created_by ? `Uploaded by ${proposal.created_by.display_name}` : "Uploaded"} on {formatDateTime(proposal.created_at)}.
          </p>
        </div>
      </div>

      {ddl && (
        <ApprovalModal
          open={approveOpen}
          onClose={() => setApproveOpen(false)}
          title="Approve and create tables"
          sql={ddl.ddl_sql}
          targetObjects={ddl.tables}
          risk={ddl.risk}
          riskReasons={[
            `This creates ${tableWord} in the Imported tables area of ${databaseName}. Nothing else in the database changes.`,
            ...ddl.risk_reasons,
            "Changing the database structure always needs a typed confirmation.",
          ]}
          confirmationPhrase={ddl.confirmation_phrase}
          confirmLabel="Approve and create tables"
          confirmTone="danger"
          busy={approve.isPending || reject.isPending}
          error={approve.error ?? reject.error}
          onConfirm={(input) => approve.mutate(input)}
          onReject={(input) => reject.mutate(input.reason)}
        />
      )}
      <RejectModal open={rejectOpen} busy={reject.isPending} error={reject.error} onClose={() => setRejectOpen(false)} onReject={(reason) => reject.mutate(reason)} />
    </Page>
  );
}
