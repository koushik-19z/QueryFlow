// One assistant turn of the Ask QueryFlow thread. The model output is a candidate only: every run goes
// through the server's policy gate again, and data-changing drafts are routed to the approval path.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, BookOpen, Bookmark, Code2, HelpCircle, Play, RefreshCw, RotateCcw, Send, ShieldAlert, Sparkles } from "lucide-react";
import { Badge, Button, CodeBlock, ErrorBanner, Input, ResultGrid, RiskBadge, SqlEditor, ValidationPanel, type SqlEditorMarker } from "@/components";
import type { ApiError } from "@/lib/api/client";
import { executeSql, explainSqlText, validateSql } from "@/lib/api/endpoints";
import type { DraftValidation, ExecuteResult, PolicyResult, SchemaSnapshot, SqlDraft, SqlExplanation } from "@/lib/api/types";
import { openInStudio } from "@/lib/handoff";
import { useDebouncedValue } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";
import { MutationPath } from "./MutationPath";
import { ExplainMorePanel, IntentSummary, LearningSteps, ModelFooter, SaveQueryModal } from "./TurnParts";

export interface DraftTurnProps {
  draft: SqlDraft;
  /** The newest turn: fully interactive by default and the one that answers clarifications. */
  latest: boolean;
  learningMode: boolean;
  snapshot?: SchemaSnapshot;
  /** A draft request (send / regenerate) is in flight for this thread. */
  busy: boolean;
  onReply(text: string): void;
  onRegenerate(draft: SqlDraft, feedback: string): void;
  onSqlChange(draftId: string, sql: string | null): void;
}

function Shell({ icon, tone, title, badges, children }: { icon: ReactNode; tone: string; title: string; badges?: ReactNode; children: ReactNode }) {
  return (
    <article className="rounded-lg border border-line bg-raised shadow-card">
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <span className={`inline-flex h-6 w-6 items-center justify-center rounded-full [&>svg]:h-3.5 [&>svg]:w-3.5 ${tone}`} aria-hidden="true">
          {icon}
        </span>
        <h2 className="mr-auto text-sm font-semibold">{title}</h2>
        {badges}
      </header>
      <div className="space-y-3 px-4 py-3">{children}</div>
    </article>
  );
}

function LanguageBadge({ language }: { language: string }) {
  if (!language || language === "en") return null;
  return <Badge tone="accent">{language === "bn" ? "বাংলা" : language}</Badge>;
}

function RegenerateBox({ draft, busy, onRegenerate, label = "Regenerate" }: { draft: SqlDraft; busy: boolean; onRegenerate: DraftTurnProps["onRegenerate"]; label?: string }) {
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  if (!open) {
    return (
      <Button icon={<RefreshCw />} disabled={busy} onClick={() => setOpen(true)}>
        {label}
      </Button>
    );
  }
  return (
    <form
      className="flex w-full flex-wrap items-center gap-2 rounded-md border border-line bg-surface p-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        onRegenerate(draft, feedback.trim());
        setOpen(false);
        setFeedback("");
      }}
    >
      <Input
        autoFocus
        aria-label="What should be different? (optional)"
        placeholder="What should be different? (optional), for example: also include the department name"
        className="min-w-[14rem] flex-1"
        maxLength={1000}
        value={feedback}
        onChange={(e) => setFeedback(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
        }}
      />
      <Button type="submit" variant="primary" icon={<RefreshCw />} disabled={busy}>
        Regenerate
      </Button>
      <Button variant="ghost" onClick={() => setOpen(false)}>
        Cancel
      </Button>
    </form>
  );
}

function parseMarkers(policy: PolicyResult | DraftValidation | null | undefined): SqlEditorMarker[] {
  if (!policy) return [];
  const markers: SqlEditorMarker[] = [];
  for (const violation of policy.violations) {
    const line = Number((violation.detail as { line?: unknown })?.line);
    const column = Number((violation.detail as { column?: unknown })?.column);
    if (Number.isFinite(line) && line >= 1) markers.push({ line, column: Number.isFinite(column) && column >= 1 ? column : 1, message: violation.message, severity: "error" });
  }
  return markers;
}

function editorHeight(sql: string): number {
  return Math.min(340, Math.max(96, sql.split("\n").length * 19 + 28));
}

// ---- ready draft ------------------------------------------------------------------------------------

function ReadyTurn({ draft, learningMode, snapshot, busy, onRegenerate, onSqlChange }: DraftTurnProps) {
  const original = draft.sql ?? "";
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { workspace, can } = useWorkspace();
  const connectionId = draft.connection_id;

  const [sql, setSql] = useState(original);
  const [serverVerdict, setServerVerdict] = useState<{ sql: string; policy: PolicyResult } | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const debouncedSql = useDebouncedValue(sql, 500);
  const edited = sql !== original;
  const blank = sql.trim() === "";
  // Plan 7.5: the schema changed since this draft was generated. Its stored verdict describes the old
  // schema, so the SQL is checked again against the current one and the user is told.
  const schemaChanged = !!snapshot && snapshot.connection_id === connectionId && snapshot.version !== draft.schema_version;
  const recheck = edited || schemaChanged;

  useEffect(() => {
    onSqlChange(draft.draft_id, edited ? sql : null);
    return () => onSqlChange(draft.draft_id, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sql, edited, draft.draft_id]);

  // Edited SQL is re-checked by the server as the user types. The browser never decides safety.
  const live = useQuery({
    queryKey: ["ask", "validate", connectionId, debouncedSql],
    queryFn: ({ signal }) => validateSql({ connection_id: connectionId, sql: debouncedSql, mode: "read_write" }, signal),
    enabled: (debouncedSql !== original || schemaChanged) && debouncedSql.trim() !== "",
    staleTime: 30_000,
    retry: false,
  });

  const settling = recheck && !blank && (debouncedSql !== sql || live.isFetching);
  const verdictForSql = serverVerdict && serverVerdict.sql === sql ? serverVerdict.policy : null;
  const livePolicy: PolicyResult | null = verdictForSql ?? (recheck && debouncedSql === sql ? (live.data ?? null) : null);
  const policy: PolicyResult | DraftValidation | null = recheck || verdictForSql ? livePolicy : draft.validation;
  const status = policy?.status ?? null;
  const runnable = !blank && !settling && (status === "allowed" || status === "passed");
  const needsApproval = !blank && status === "requires_approval";
  const denied = status === "denied" || status === "failed";

  const run = useMutation<ExecuteResult, ApiError, string>({
    mutationFn: (text) => executeSql({ connection_id: connectionId, sql: text, source: "ask", draft_id: draft.draft_id }),
    onSuccess: (result, text) => setServerVerdict({ sql: text, policy: result.policy }),
    onError: (error, text) => {
      const detail = error.details.policy;
      if ((error.code === "POLICY_DENIED" || error.code === "APPROVAL_REQUIRED") && detail && typeof detail === "object") {
        setServerVerdict({ sql: text, policy: detail as PolicyResult });
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["history", workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ["audit-events", workspace.id] });
    },
  });

  const explain = useMutation<SqlExplanation, ApiError, string>({
    mutationFn: (text) => explainSqlText({ connection_id: connectionId, sql: text, language: draft.language === "bn" ? "bn" : "en" }),
  });

  // A result or explanation describes one exact statement; hide it as soon as the text changes.
  const resultCurrent = run.data && run.variables === sql ? run.data : null;
  const runErrorCurrent = run.error && run.variables === sql && run.error.code !== "APPROVAL_REQUIRED" ? run.error : null;
  const explanationCurrent = explain.data && explain.variables === sql ? explain.data : null;

  const markers = useMemo(() => parseMarkers(recheck ? livePolicy : null), [recheck, livePolicy]);
  const tables = livePolicy?.tables_used ?? draft.tables_used;
  const risk = livePolicy?.risk ?? draft.risk;

  function execute() {
    if (!runnable || run.isPending) return;
    run.mutate(sql);
  }

  return (
    <Shell
      icon={<Sparkles />}
      tone="bg-accent-soft text-accent"
      title={needsApproval ? "Draft change (needs approval)" : "Draft query"}
      badges={
        <>
          <LanguageBadge language={draft.language} />
          <Badge>PostgreSQL</Badge>
          <RiskBadge risk={risk} />
        </>
      }
    >
      <IntentSummary intent={draft.intent} assumptions={draft.assumptions} />

      {schemaChanged && snapshot && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm text-fg">
          <p className="min-w-0 flex-1">
            <span className="font-medium">The schema changed since this draft was generated</span> (draft: schema v{draft.schema_version}, now: v{snapshot.version}). The SQL below has been checked again against
            the current schema; regenerate it if tables or columns it should use were added or changed.
          </p>
          <Button size="sm" icon={<RefreshCw />} disabled={busy} onClick={() => onRegenerate(draft, "")}>
            Regenerate with the current schema
          </Button>
        </div>
      )}

      <div>
        <div className="mb-1 flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-xs font-semibold uppercase tracking-wide text-muted">Generated SQL (editable)</h3>
          {edited && (
            <>
              <Badge tone="warning">Edited</Badge>
              <Button size="sm" variant="ghost" icon={<RotateCcw />} onClick={() => setSql(original)}>
                Reset to draft
              </Button>
            </>
          )}
        </div>
        <div className="overflow-hidden rounded-md border border-line">
          <SqlEditor value={sql} onChange={setSql} height={editorHeight(sql)} snapshot={snapshot} markers={markers} onRun={execute} ariaLabel="Generated SQL, editable" />
        </div>
        <p className="mt-1 text-2xs text-subtle">
          Candidate written by the model. <span className="qf-kbd">Ctrl</span> + <span className="qf-kbd">Enter</span> runs it after the server has validated it.
        </p>
      </div>

      <div>
        <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">What it does</h3>
        <p className="whitespace-pre-wrap break-words text-sm text-fg">{draft.explanation}</p>
        {edited && <p className="mt-1 text-xs text-warning">You edited the SQL, so this explanation may no longer match. Use "Explain more" for the current text.</p>}
      </div>

      {learningMode && <LearningSteps steps={draft.explanation_steps} />}

      {tables.length > 0 && (
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
          Tables used:
          {tables.map((table) => (
            <span key={table} className="rounded border border-line bg-sunken px-1.5 py-0.5 font-mono text-2xs text-fg">
              {table}
            </span>
          ))}
        </p>
      )}

      <ValidationPanel
        policy={policy}
        loading={settling}
        error={edited && debouncedSql === sql ? live.error : undefined}
        compact={!learningMode && !denied}
        title={edited ? "Server validation of your edit" : schemaChanged ? "Server validation against the current schema" : "Server validation"}
      />

      {blank ? (
        <p className="text-sm text-muted">The editor is empty. Reset to the draft or write a statement.</p>
      ) : needsApproval ? (
        <MutationPath sql={sql} draftId={draft.draft_id} connectionId={connectionId} disabled={settling} />
      ) : denied ? (
        <p role="alert" className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-fg">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
          The server does not allow this statement, so it cannot be run. Fix the issues above or reset to the draft.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {!needsApproval && (
          <Button
            variant="primary"
            icon={<Play />}
            loading={run.isPending}
            disabled={!runnable}
            onClick={execute}
            title={runnable ? "The server validates this exact text again, then runs it read-only" : settling ? "Waiting for server validation" : "Not runnable"}
          >
            Run
          </Button>
        )}
        <Button icon={<Code2 />} disabled={blank} onClick={() => openInStudio(navigate, { sql, title: draft.prompt.slice(0, 60), draftId: draft.draft_id, source: "ask" })}>
          Edit in SQL Studio
        </Button>
        <Button icon={<BookOpen />} loading={explain.isPending} disabled={blank} onClick={() => explain.mutate(sql)}>
          Explain more
        </Button>
        <Button
          icon={<Bookmark />}
          disabled={blank || !can.edit}
          title={can.edit ? "Save this SQL to the workspace" : "Saving queries needs the editor role"}
          onClick={() => setSaveOpen(true)}
        >
          Save query
        </Button>
        <RegenerateBox draft={draft} busy={busy} onRegenerate={onRegenerate} />
      </div>

      <ErrorBanner error={explain.error && explain.variables === sql ? explain.error : null} title="Could not explain this SQL" onRetry={() => explain.mutate(sql)} />
      {explanationCurrent && <ExplainMorePanel explanation={explanationCurrent} />}

      {runErrorCurrent && (
        <ErrorBanner
          error={runErrorCurrent}
          title={runErrorCurrent.code === "POLICY_DENIED" ? "Denied by the server at run time" : "The query did not complete"}
          onRetry={runErrorCurrent.code === "POLICY_DENIED" ? undefined : execute}
        />
      )}
      {(run.isPending || resultCurrent) && (
        <section aria-label="Result preview">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Result preview</h3>
          <ResultGrid
            columns={resultCurrent?.columns ?? []}
            rows={resultCurrent?.rows ?? []}
            rowCount={resultCurrent?.row_count}
            truncated={resultCurrent?.truncated}
            truncationReason={resultCurrent?.truncation_reason}
            durationMs={resultCurrent?.duration_ms}
            loading={run.isPending}
            exportFileName="ask-queryflow-result"
            maxHeight={320}
            emptyMessage="The query ran and returned no rows."
          />
        </section>
      )}

      <ModelFooter draft={draft} />

      <SaveQueryModal open={saveOpen} onClose={() => setSaveOpen(false)} sql={sql} defaultName={draft.prompt} description={draft.explanation} connectionId={connectionId} />
    </Shell>
  );
}

// ---- collapsed older draft -----------------------------------------------------------------------------

function CollapsedReady({ draft, onOpen }: { draft: SqlDraft; onOpen(): void }) {
  return (
    <Shell
      icon={<Sparkles />}
      tone="bg-sunken text-muted"
      title={draft.requires_approval ? "Earlier draft change" : "Earlier draft query"}
      badges={
        <>
          <LanguageBadge language={draft.language} />
          <RiskBadge risk={draft.risk} />
        </>
      }
    >
      <CodeBlock code={draft.sql ?? ""} language="sql" maxHeight={160} />
      <p className="whitespace-pre-wrap break-words text-sm text-fg">{draft.explanation}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" icon={<Play />} onClick={onOpen}>
          Work with this draft
        </Button>
        <ModelFooter draft={draft} />
      </div>
    </Shell>
  );
}

// ---- clarification ----------------------------------------------------------------------------------------

function ClarificationTurn({ draft, latest, busy, onReply }: DraftTurnProps) {
  const [answer, setAnswer] = useState("");
  return (
    <Shell icon={<HelpCircle />} tone="bg-info-soft text-info" title="I need one detail before writing SQL" badges={<LanguageBadge language={draft.language} />}>
      <p className="whitespace-pre-wrap break-words text-sm font-medium text-fg">{draft.clarification_question ?? draft.explanation}</p>
      {draft.assumptions.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">
          {draft.assumptions.map((assumption, i) => (
            <li key={i}>{assumption}</li>
          ))}
        </ul>
      )}
      {latest ? (
        <>
          {draft.clarification_options.length > 0 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Suggested answers">
              {draft.clarification_options.map((option) => (
                <Button key={option} size="sm" disabled={busy} onClick={() => onReply(option)} className="h-auto min-h-7 whitespace-normal py-1 text-left">
                  {option}
                </Button>
              ))}
            </div>
          )}
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const text = answer.trim();
              if (!text || busy) return;
              onReply(text);
              setAnswer("");
            }}
          >
            <Input
              aria-label="Your answer"
              placeholder="Type your answer…"
              className="min-w-[14rem] flex-1"
              maxLength={2000}
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
            />
            <Button type="submit" variant="primary" icon={<Send />} disabled={busy || answer.trim() === ""}>
              Answer
            </Button>
          </form>
          <p className="text-2xs text-subtle">Your original request and any earlier draft stay in this conversation; the answer is sent as a follow-up.</p>
        </>
      ) : (
        <p className="text-xs text-muted">Answered in the next message.</p>
      )}
      <ModelFooter draft={draft} />
    </Shell>
  );
}

// ---- rejected / refused -------------------------------------------------------------------------------------

function RejectedTurn({ draft, busy, onRegenerate }: DraftTurnProps) {
  return (
    <Shell icon={<ShieldAlert />} tone="bg-danger-soft text-danger" title="The draft failed server validation" badges={<LanguageBadge language={draft.language} />}>
      <p className="text-sm text-fg">
        The model produced SQL that the policy gate rejected, even after one repair attempt. It is shown for reference only and cannot be run from here.
      </p>
      {draft.explanation && <p className="whitespace-pre-wrap break-words text-sm text-muted">{draft.explanation}</p>}
      {draft.candidate_sql && (
        <div>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Rejected candidate (not executable)</h3>
          <CodeBlock code={draft.candidate_sql} language="sql" maxHeight={220} />
        </div>
      )}
      <ValidationPanel policy={draft.validation} title="Why it was rejected" />
      <div className="flex flex-wrap items-center gap-2">
        <RegenerateBox draft={draft} busy={busy} onRegenerate={onRegenerate} label="Try again" />
        <span className="text-xs text-muted">Or rephrase the request below, naming the tables or columns you mean.</span>
      </div>
      <ModelFooter draft={draft} />
    </Shell>
  );
}

function RefusedTurn({ draft }: DraftTurnProps) {
  return (
    <Shell icon={<Ban />} tone="bg-danger-soft text-danger" title="This request is outside what QueryFlow will do" badges={<LanguageBadge language={draft.language} />}>
      <p className="whitespace-pre-wrap break-words text-sm text-fg">{draft.explanation || "The request asks for something that policy does not allow."}</p>
      <p className="text-xs text-muted">No SQL was produced and nothing was run. Ask a question about the data in the connected schema instead.</p>
      <ModelFooter draft={draft} />
    </Shell>
  );
}

export function DraftTurn(props: DraftTurnProps) {
  const { draft, latest } = props;
  const [opened, setOpened] = useState(false);
  if (draft.status === "clarification_required") return <ClarificationTurn {...props} />;
  if (draft.status === "refused") return <RefusedTurn {...props} />;
  if (draft.status === "rejected" || draft.sql === null) return <RejectedTurn {...props} />;
  if (!latest && !opened) return <CollapsedReady draft={draft} onOpen={() => setOpened(true)} />;
  return <ReadyTurn {...props} />;
}
