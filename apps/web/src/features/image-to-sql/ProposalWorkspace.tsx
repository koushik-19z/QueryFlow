// Review workspace for one schema proposal: source image and live diagram on the left, the editable
// proposal, DDL preview and the approve / reject decision on the right.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, CheckCircle2, FileCode2, MessageSquareText, RotateCcw, Save, ShieldAlert, Table2, Workflow, XCircle } from "lucide-react";
import {
  ApprovalModal,
  Badge,
  Button,
  cn,
  CodeBlock,
  ErrorBanner,
  Field,
  Modal,
  PolicyChecks,
  RiskBadge,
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
import { AssetImage, ReviewStateBadge, WarningList } from "./parts";
import { ProposalEditor } from "./ProposalEditor";
import { countLowConfidence, findIssues, percent, proposalToDiagram, SOURCE_TYPE_LABEL } from "./proposalModel";

const ASK_PROMPT_MAX = 2000;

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
      title="Reject this proposal"
      description="The proposal is closed and nothing is created. The reason is recorded in the audit log."
      size="sm"
      dismissable={!busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" loading={busy} disabled={!valid} onClick={() => onReject(trimmed)}>
            Reject proposal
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
        <Field label="Reason" htmlFor={id} required hint={`${trimmed.length} / 500 (at least 3 characters)`}>
          <Textarea id={id} autoFocus rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: the diagram is for a different project" />
        </Field>
      </form>
      <ErrorBanner className="mt-3" error={error} title="Could not reject the proposal" />
    </Modal>
  );
}

function SampleRows({ sample }: { sample: NonNullable<ProposalBody["sample_rows"]> }) {
  if (sample.columns.length === 0) return null;
  return (
    <section aria-labelledby="qf-proposal-sample">
      <h2 id="qf-proposal-sample" className="mb-1 text-sm font-semibold">
        Rows read from the screenshot <span className="font-normal text-muted">({sample.rows.length})</span>
      </h2>
      <p className="mb-2 text-xs text-muted">Shown so you can check the column types. These rows are never inserted; approval creates empty tables.</p>
      <div className="max-h-56 overflow-auto rounded-lg border border-line">
        <Table>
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
                    {row[c] === null || row[c] === undefined ? <span className="italic text-subtle">NULL</span> : row[c]}
                  </TD>
                ))}
              </tr>
            ))}
          </TBody>
        </Table>
      </div>
    </section>
  );
}

export function ProposalWorkspace({ proposal, fileName, onBack }: { proposal: Proposal; fileName: string; onBack(): void }) {
  const { workspace, can } = useWorkspace();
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
      setApproveOpen(false);
      if (response.execution.status === "succeeded") toast.success(`Created ${pluralize(response.execution.created_tables.length, "table")} in sandbox.`);
      else toast.error(response.execution.error?.message ?? "DDL execution failed.");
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
      toast.success("Proposal rejected. Nothing was created.");
    },
  });

  const working = save.isPending || preview.isPending;

  async function saveEdits() {
    if (!dirty || issues.messages.length > 0 || working) return;
    try {
      await save.mutateAsync(body);
      toast.success("Edits saved. Generate a new DDL preview before approving.");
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
    if (dirty && !window.confirm("You have unsaved edits to this proposal. Leave without saving?")) return;
    onBack();
  }

  const ddl = proposal.ddl;
  const execution = proposal.execution;
  const taskText = body.task_text?.trim() ?? "";
  const createdTables = execution?.status === "succeeded" ? execution.created_tables : [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-4 py-2.5">
        <Button size="sm" variant="ghost" icon={<ArrowLeft />} onClick={back}>
          All proposals
        </Button>
        <div className="mr-auto min-w-0">
          <h1 className="truncate text-base" title={fileName}>
            {fileName}
          </h1>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <ReviewStateBadge state={proposal.review_state} />
            <Badge tone="info">{SOURCE_TYPE_LABEL[body.source_type] ?? body.source_type}</Badge>
            <Badge>Target schema: {proposal.target_schema}</Badge>
            {body.entities.length > 0 && (
              <Badge tone={lowCount > 0 ? "warning" : "success"}>
                Confidence {percent(proposal.confidence_summary.overall)}
                {lowCount > 0 ? ` · ${lowCount} low` : ""}
              </Badge>
            )}
            {dirty && <Badge tone="warning">Unsaved edits</Badge>}
          </p>
        </div>
        {!readOnly && (
          <>
            <Button size="sm" variant="ghost" icon={<RotateCcw />} disabled={!dirty || working} onClick={() => setBody(proposal.proposal)}>
              Discard edits
            </Button>
            <Button size="sm" icon={<Save />} loading={save.isPending} disabled={!dirty || issues.messages.length > 0 || working} onClick={() => void saveEdits()}>
              Save edits
            </Button>
          </>
        )}
        {draft && (
          <Button
            size="sm"
            variant="primary"
            icon={<FileCode2 />}
            loading={preview.isPending}
            disabled={issues.messages.length > 0 || working || body.entities.length === 0}
            title="Builds the CREATE TABLE statements from the saved proposal. Nothing is executed."
            onClick={() => void generatePreview()}
          >
            {dirty ? "Save and generate DDL preview" : ddl ? "Regenerate DDL preview" : "Generate DDL preview"}
          </Button>
        )}
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="flex h-80 shrink-0 flex-col border-b border-line bg-canvas lg:h-auto lg:w-[36%] lg:border-b-0 xl:w-[42%] lg:border-r">
          <Tabs
            className="bg-surface px-3"
            label="Source image and diagram"
            value={leftTab}
            onChange={(id) => setLeftTab(id as "image" | "diagram")}
            tabs={[
              { id: "image", label: "Image" },
              { id: "diagram", label: "Diagram", badge: body.entities.length },
            ]}
          />
          <TabPanel id={leftTab} className="relative min-h-0 flex-1">
            {leftTab === "image" ? (
              <AssetImage assetId={proposal.asset_id} fileName={fileName} className="h-full p-3" />
            ) : diagram.tables.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted">
                <Workflow className="h-6 w-6 text-subtle" aria-hidden="true" />
                The diagram appears as soon as the proposal has a table.
              </div>
            ) : (
              <SchemaDiagram tables={diagram.tables} links={diagram.links} apiRef={diagramApi} showMiniMap={false} ariaLabel="Diagram of the proposed tables">
                <div className="absolute right-2 top-2 flex gap-1.5">
                  <Button size="sm" onClick={() => diagramApi.current?.relayout()}>
                    Auto layout
                  </Button>
                </div>
                <p className="pointer-events-none absolute left-2 top-2 max-w-[55%] text-2xs text-subtle">{readOnly ? "" : "Follows your edits. "}Amber or dashed means low confidence.</p>
              </SchemaDiagram>
            )}
          </TabPanel>
        </div>

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-4xl space-y-5 px-4 py-4">
            {execution && (
              <div
                role={execution.status === "failed" ? "alert" : "status"}
                className={cn("flex items-start gap-2 rounded-lg border px-3 py-3 text-sm", execution.status === "succeeded" ? "border-success/30 bg-success-soft" : "border-danger/30 bg-danger-soft")}
              >
                {execution.status === "succeeded" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />}
                <div className="min-w-0 flex-1 text-fg">
                  {execution.status === "succeeded" ? (
                    <>
                      <p className="font-medium">
                        {pluralize(createdTables.length, "table")} created in the sandbox schema ({pluralize(execution.statements_executed, "statement")}
                        {execution.duration_ms !== null ? `, ${formatDuration(execution.duration_ms)}` : ""}). The schema is now version {execution.schema_version ?? "?"}.
                      </p>
                      <ul className="mt-2 flex flex-wrap gap-2" aria-label="Created tables">
                        {createdTables.map((qualified) => {
                          const { schema, table } = splitQualifiedName(qualified);
                          return (
                            <li key={qualified}>
                              <Link
                                to={dataBrowserPath({ schema, name: table })}
                                className="inline-flex items-center gap-1.5 rounded-md border border-success/30 bg-surface px-2 py-1 font-mono text-xs font-medium text-fg hover:border-accent hover:text-accent"
                              >
                                <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                                {qualified}
                                <span className="sr-only">: open in the Data browser</span>
                              </Link>
                            </li>
                          );
                        })}
                      </ul>
                      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                        <Link to="/erd" className="qf-link inline-flex items-center gap-1">
                          See them in the Schema ERD <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </Link>
                        {execution.run_id && (
                          <Link to={`/history/${execution.run_id}`} className="qf-link inline-flex items-center gap-1">
                            Open the DDL run in History <ArrowRight className="h-3 w-3" aria-hidden="true" />
                          </Link>
                        )}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="font-medium">The last attempt to create the tables failed.</p>
                      {execution.error && <p className="mt-0.5 break-words">{execution.error.message}</p>}
                      <p className="mt-1 text-xs text-muted">
                        {execution.rolled_back === true ? "Everything was rolled back; no tables were created. Fix the proposal and try again." : "Rollback was not confirmed. Check the sandbox schema before retrying."}
                      </p>
                    </>
                  )}
                </div>
              </div>
            )}

            {proposal.review_state === "rejected" && (
              <div role="status" className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-3 text-sm text-fg">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="font-medium">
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
              <p className="rounded-md border border-line bg-sunken/60 px-3 py-2 text-sm text-muted">Your role is viewer: you can inspect this proposal and its DDL preview, but not edit, reject or approve it.</p>
            )}

            {body.warnings.length > 0 && (
              <section aria-labelledby="qf-proposal-warnings" className="rounded-lg border border-warning/40 bg-warning-soft/60 px-3 py-2.5">
                <h2 id="qf-proposal-warnings" className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
                  Analysis warnings ({body.warnings.length})
                </h2>
                <WarningList warnings={body.warnings} />
              </section>
            )}

            {taskText !== "" && (
              <section aria-labelledby="qf-proposal-task" className="rounded-lg border border-line bg-surface p-3 shadow-card">
                <h2 id="qf-proposal-task" className="text-sm font-semibold">
                  Task text read from the image
                </h2>
                <p className="mt-0.5 text-xs text-muted">Extracted as plain content. Sending it to Ask QueryFlow drafts SQL against the connected schema, with the usual validation.</p>
                <blockquote className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md border-l-2 border-accent bg-sunken/60 px-3 py-2 text-sm text-fg">{taskText}</blockquote>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button variant="primary" size="sm" icon={<MessageSquareText />} onClick={() => openInAsk(navigate, { prompt: taskText.slice(0, ASK_PROMPT_MAX) })}>
                    Send to Ask QueryFlow
                  </Button>
                  {taskText.length > ASK_PROMPT_MAX && <span className="text-xs text-warning">Only the first {ASK_PROMPT_MAX} characters fit in one prompt.</span>}
                  <span className="text-xs text-subtle">The prompt is pre-filled; you review it before sending.</span>
                </div>
              </section>
            )}

            {body.sample_rows && <SampleRows sample={body.sample_rows} />}

            {issues.messages.length > 0 && !readOnly && (
              <ul role="alert" className="space-y-0.5 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-fg">
                {issues.messages.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            )}
            <ErrorBanner error={save.error} title="Could not save your edits" />

            <ProposalEditor body={body} threshold={threshold} readOnly={readOnly} issues={issues} onChange={setBody} />

            <section id="qf-proposal-ddl" aria-labelledby="qf-proposal-ddl-title" className="scroll-mt-4 rounded-lg border border-line bg-surface shadow-card">
              <header className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2.5">
                <FileCode2 className="h-4 w-4 text-accent" aria-hidden="true" />
                <h2 id="qf-proposal-ddl-title" className="mr-auto text-sm font-semibold">
                  DDL preview
                </h2>
                {ddl &&
                  (draft ? (
                    <>
                      <RiskBadge risk={ddl.risk} />
                      <Badge tone={ddl.executable ? "success" : "danger"}>{ddl.executable ? "Executable after approval" : "Not executable"}</Badge>
                    </>
                  ) : proposal.review_state === "approved" ? (
                    <Badge tone="success">Executed</Badge>
                  ) : (
                    <Badge>Rejected - not executed</Badge>
                  ))}
              </header>
              <div className="space-y-3 px-3 py-3">
                <ErrorBanner error={preview.error} title="Could not generate the DDL preview" onRetry={draft ? () => void generatePreview() : undefined} />
                {!ddl ? (
                  <p className="text-sm text-muted">
                    {draft
                      ? body.entities.length === 0
                        ? "There are no tables to create. Add a table first."
                        : "No preview yet. Generate one to see the exact statements that approval would run. Previewing executes nothing."
                      : "No DDL preview is stored for this proposal."}
                  </p>
                ) : (
                  <>
                    {dirty && (
                      <p role="status" className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm text-fg">
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                        This preview was built from the last saved version and does not include your unsaved edits. Regenerate it before approving.
                      </p>
                    )}
                    <p className="text-sm text-fg">{ddl.summary}</p>
                    {draft && (
                      <div className="text-xs text-muted">
                        <p>
                          Risk assessed by the server: <span className="font-medium text-fg">{ddl.risk}</span>.
                        </p>
                        <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
                          {ddl.risk_reasons.map((reason) => (
                            <li key={reason}>{reason}</li>
                          ))}
                          <li>
                            Whatever the level, DDL changes the database structure, so it always needs an admin or owner and a typed confirmation ({pluralize(ddl.statements.length, "statement")}).
                          </li>
                        </ul>
                      </div>
                    )}
                    <CodeBlock code={ddl.ddl_sql} language="sql" maxHeight={340} wrap={false} />
                    {ddl.conflicts.length > 0 && (
                      <div role="alert" className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-fg">
                        <p className="font-medium">Conflicts with existing objects</p>
                        <ul className="mt-1 space-y-0.5">
                          {ddl.conflicts.map((conflict) => (
                            <li key={conflict.table}>
                              <span className="font-mono text-xs font-semibold">{conflict.table}</span>: {conflict.reason}
                            </li>
                          ))}
                        </ul>
                        {!readOnly && <p className="mt-1 text-xs text-muted">Rename the table above, then regenerate the preview.</p>}
                      </div>
                    )}
                    <WarningList warnings={ddl.warnings} />
                    <PolicyChecks policy={ddl.validation} compact={ddl.validation.status === "passed"} />
                    <p className="text-2xs text-subtle">
                      Generated {formatDateTime(ddl.generated_at)}.{" "}
                      {draft
                        ? execution?.status === "failed"
                          ? "The last execution attempt failed; see the result above."
                          : "Nothing has been executed."
                        : proposal.review_state === "approved"
                          ? `These statements were executed${proposal.decided_at ? ` on ${formatDateTime(proposal.decided_at)}` : ""}.`
                          : "The proposal was rejected; these statements were never executed."}
                    </p>
                  </>
                )}
              </div>

              {draft && can.edit && (
                <footer className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2.5">
                  {can.approve ? (
                    <Button
                      variant="primary"
                      disabled={!ddl || !ddl.executable || dirty || working}
                      onClick={() => {
                        approve.reset();
                        reject.reset();
                        setApproveOpen(true);
                      }}
                    >
                      Approve and create tables…
                    </Button>
                  ) : (
                    <p className="text-sm text-muted">Creating tables needs an admin or owner. They will find this proposal under Approvals.</p>
                  )}
                  <Button
                    variant="secondary"
                    disabled={working}
                    onClick={() => {
                      reject.reset();
                      setRejectOpen(true);
                    }}
                  >
                    Reject…
                  </Button>
                  {can.approve && (
                    <span className="text-xs text-muted">
                      {!ddl ? "Generate the DDL preview first." : dirty ? "Save your edits and regenerate the preview first." : !ddl.executable ? "This DDL cannot run: resolve the conflicts or validation failures above." : `You will type "${ddl.confirmation_phrase}" to confirm.`}
                    </span>
                  )}
                </footer>
              )}
            </section>

            <p className="pb-2 text-2xs text-subtle">
              Analyzed by {proposal.model.provider} / {proposal.model.model}
              {proposal.model.latency_ms != null ? ` in ${formatDuration(proposal.model.latency_ms)}` : ""} · prompt {proposal.model.prompt_version}
              {proposal.created_by ? ` · uploaded by ${proposal.created_by.display_name}` : ""} on {formatDateTime(proposal.created_at)}
            </p>
          </div>
        </div>
      </div>

      {ddl && (
        <ApprovalModal
          open={approveOpen}
          onClose={() => setApproveOpen(false)}
          title="Approve DDL"
          sql={ddl.ddl_sql}
          targetObjects={ddl.tables}
          risk={ddl.risk}
          riskReasons={[ddl.summary, ...ddl.risk_reasons, "DDL always requires typed confirmation, whatever the risk level."]}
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
    </div>
  );
}
