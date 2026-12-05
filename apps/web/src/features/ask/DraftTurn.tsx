// One answer in the Ask QueryFlow thread. A suggested query is only a suggestion: every run goes through the
// server's safety checks again, and queries that change data are routed to the approval path.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, BookOpen, Bookmark, Code2, FileSearch, HelpCircle, History, Play, RefreshCw, RotateCcw, Send, ShieldAlert } from "lucide-react";
import { Badge, Button, cn, CodeBlock, ErrorBanner, Input, productVoice, ResultGrid, RiskBadge, SqlEditor, ValidationPanel, type SqlEditorMarker } from "@/components";
import type { ApiError } from "@/lib/api/client";
import { executeSql, explainSqlText, validateSql } from "@/lib/api/endpoints";
import type { DraftValidation, ExecuteResult, PolicyResult, SchemaSnapshot, SqlDraft, SqlExplanation } from "@/lib/api/types";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { openInStudio } from "@/lib/handoff";
import { useDebouncedValue } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";
import { MutationPath } from "./MutationPath";
import { ExplainMorePanel, IntentSummary, LearningSteps, NamePill, SafetyLine, SaveQueryModal, TurnHeading } from "./TurnParts";

export interface DraftTurnProps {
  draft: SqlDraft;
  /** The newest turn: fully interactive by default and the one that answers follow-up questions. */
  latest: boolean;
  learningMode: boolean;
  snapshot?: SchemaSnapshot;
  /** A request (send / try again) is in flight for this thread. */
  busy: boolean;
  onReply(text: string): void;
  onRegenerate(draft: SqlDraft, feedback: string): void;
  onSqlChange(draftId: string, sql: string | null): void;
}

function Shell({ icon, tone, title, subtitle, badges, children, muted = false }: { icon: ReactNode; tone: string; title: string; subtitle?: ReactNode; badges?: ReactNode; children: ReactNode; muted?: boolean }) {
  return (
    <article className={cn("rounded-2xl shadow-card ring-1 ring-line/70", muted ? "bg-surface/80" : "bg-surface")} aria-label={title}>
      <header className="flex flex-wrap items-start gap-3 px-5 pt-5">
        <span className={cn("inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full [&>svg]:h-4 [&>svg]:w-4", tone)} aria-hidden="true">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold leading-6">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
        </div>
        {badges && <div className="flex flex-wrap items-center gap-1.5">{badges}</div>}
      </header>
      <div className="space-y-4 px-5 pb-5 pt-4">{children}</div>
    </article>
  );
}

function LanguageBadge({ language }: { language: string }) {
  if (!language || language === "en") return null;
  return <Badge tone="accent">{language === "bn" ? "বাংলা" : language}</Badge>;
}

function When({ draft }: { draft: SqlDraft }) {
  return <span title={formatDateTime(draft.created_at)}>Answered {formatRelativeTime(draft.created_at)}</span>;
}

function TryAgainBox({ draft, busy, onRegenerate }: { draft: SqlDraft; busy: boolean; onRegenerate: DraftTurnProps["onRegenerate"] }) {
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  if (!open) {
    return (
      <Button icon={<RefreshCw />} disabled={busy} onClick={() => setOpen(true)}>
        Try again
      </Button>
    );
  }
  return (
    <form
      className="flex w-full flex-wrap items-center gap-2 rounded-2xl bg-sunken/70 p-2 ring-1 ring-line/70"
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
        placeholder="What should be different? For example: also show the department name"
        className="min-w-[14rem] flex-1"
        maxLength={1000}
        value={feedback}
        onChange={(e) => setFeedback(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
        }}
      />
      <Button variant="ghost" onClick={() => setOpen(false)}>
        Cancel
      </Button>
      <Button type="submit" variant="primary" icon={<RefreshCw />} disabled={busy}>
        Try again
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
    if (Number.isFinite(line) && line >= 1) markers.push({ line, column: Number.isFinite(column) && column >= 1 ? column : 1, message: productVoice(violation.message), severity: "error" });
  }
  return markers;
}

function editorHeight(sql: string): number {
  return Math.min(340, Math.max(96, sql.split("\n").length * 19 + 28));
}

// ---- ready answer -----------------------------------------------------------------------------------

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
  // The tables changed since this answer was written. Its stored check describes the old structure, so the
  // SQL is checked again against the current one and the user is told.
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
      void queryClient.invalidateQueries({ queryKey: ["overview", workspace.id] });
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
      icon={needsApproval ? <ShieldAlert /> : <FileSearch />}
      tone={needsApproval ? "bg-warning-soft text-warning" : "bg-accent-soft text-accent"}
      title={needsApproval ? "Suggested change (needs approval)" : "Suggested query"}
      subtitle={<When draft={draft} />}
      badges={
        <>
          <LanguageBadge language={draft.language} />
          {risk !== "low" && <RiskBadge risk={risk} />}
        </>
      }
    >
      <IntentSummary intent={draft.intent} assumptions={draft.assumptions} />

      {schemaChanged && snapshot && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-warning-soft px-4 py-3 text-sm text-fg">
          <p className="min-w-0 flex-1">
            <span className="font-medium">Your tables changed since this answer was written.</span> The query below was checked again against the current tables. Try again if it
            should use new or renamed columns.
          </p>
          <Button size="sm" icon={<RefreshCw />} disabled={busy} onClick={() => onRegenerate(draft, "")}>
            Try again with current tables
          </Button>
        </div>
      )}

      <div>
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <TurnHeading className="mb-0 mr-auto">Suggested SQL (you can edit it)</TurnHeading>
          {edited && (
            <>
              <Badge tone="warning" dot>
                Edited
              </Badge>
              <Button size="sm" variant="ghost" icon={<RotateCcw />} onClick={() => setSql(original)}>
                Undo my edits
              </Button>
            </>
          )}
        </div>
        <div className="overflow-hidden rounded-xl ring-1 ring-line">
          <SqlEditor value={sql} onChange={setSql} height={editorHeight(sql)} snapshot={snapshot} markers={markers} onRun={execute} ariaLabel="Suggested SQL, editable" />
        </div>
        <p className="mt-1.5 text-2xs text-subtle">
          It runs only after the server checks it. <span className="qf-kbd">Ctrl</span> + <span className="qf-kbd">Enter</span> runs it.
        </p>
      </div>

      <div>
        <TurnHeading>What it does</TurnHeading>
        <p className="whitespace-pre-wrap break-words text-sm text-fg">{productVoice(draft.explanation)}</p>
        {edited && <p className="mt-1 text-xs text-warning">You changed the SQL, so this may no longer match. Use "Explain more" for the current text.</p>}
      </div>

      {learningMode && <LearningSteps steps={draft.explanation_steps} />}

      {tables.length > 0 && (
        <div>
          <TurnHeading>Tables used</TurnHeading>
          <div className="flex flex-wrap gap-1.5">
            {tables.map((table) => (
              <NamePill key={table}>{table}</NamePill>
            ))}
          </div>
        </div>
      )}

      <SafetyLine
        policy={policy}
        checking={settling}
        error={recheck && debouncedSql === sql ? live.error : undefined}
        defaultOpen={learningMode || denied}
        detailsTitle={edited ? "Safety check of your edit" : schemaChanged ? "Safety check against the current tables" : "Safety check"}
      />

      {blank ? (
        <p className="text-sm text-muted">The editor is empty. Undo your edits or write a query.</p>
      ) : needsApproval ? (
        <MutationPath sql={sql} draftId={draft.draft_id} connectionId={connectionId} disabled={settling} />
      ) : denied ? (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-danger-soft px-4 py-3 text-sm text-fg">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
          The server doesn't allow this query, so it can't run. Fix what the details above point out, or undo your edits.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button icon={<Code2 />} disabled={blank} onClick={() => openInStudio(navigate, { sql, title: draft.prompt.slice(0, 60), draftId: draft.draft_id, source: "ask" })}>
          Edit in SQL Studio
        </Button>
        <Button icon={<BookOpen />} loading={explain.isPending} disabled={blank} onClick={() => explain.mutate(sql)}>
          Explain more
        </Button>
        <Button icon={<Bookmark />} disabled={blank || !can.edit} title={can.edit ? "Save this query to the workspace" : "Saving queries needs the editor role"} onClick={() => setSaveOpen(true)}>
          Save
        </Button>
        <TryAgainBox draft={draft} busy={busy} onRegenerate={onRegenerate} />
        {!needsApproval && (
          <Button
            variant="primary"
            className="ml-auto"
            icon={<Play />}
            loading={run.isPending}
            disabled={!runnable}
            onClick={execute}
          >
            Run
          </Button>
        )}
      </div>

      <ErrorBanner error={explain.error && explain.variables === sql ? explain.error : null} title="Couldn't explain this query" onRetry={() => explain.mutate(sql)} />
      {explanationCurrent && <ExplainMorePanel explanation={explanationCurrent} />}

      {runErrorCurrent && (
        <ErrorBanner
          error={runErrorCurrent}
          title={runErrorCurrent.code === "POLICY_DENIED" ? "Blocked by the server when it tried to run" : "The query didn't finish"}
          onRetry={runErrorCurrent.code === "POLICY_DENIED" ? undefined : execute}
        />
      )}
      {(run.isPending || resultCurrent) && (
        <section aria-label="Results">
          <TurnHeading>Results</TurnHeading>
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
            emptyMessage="The query ran and found no matching rows."
          />
        </section>
      )}

      <SaveQueryModal open={saveOpen} onClose={() => setSaveOpen(false)} sql={sql} defaultName={draft.prompt} description={productVoice(draft.explanation)} connectionId={connectionId} />
    </Shell>
  );
}

// ---- collapsed older answer -----------------------------------------------------------------------------

function CollapsedReady({ draft, onOpen }: { draft: SqlDraft; onOpen(): void }) {
  return (
    <Shell
      muted
      icon={<History />}
      tone="bg-sunken text-muted"
      title={draft.requires_approval ? "Earlier suggested change" : "Earlier answer"}
      subtitle={<When draft={draft} />}
      badges={
        <>
          <LanguageBadge language={draft.language} />
          {draft.risk !== "low" && <RiskBadge risk={draft.risk} />}
        </>
      }
    >
      <p className="whitespace-pre-wrap break-words text-sm text-fg">{productVoice(draft.explanation)}</p>
      <CodeBlock code={draft.sql ?? ""} language="sql" maxHeight={160} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" icon={<Play />} onClick={onOpen}>
          Open this answer
        </Button>
      </div>
    </Shell>
  );
}

// ---- follow-up question ----------------------------------------------------------------------------------------

function ClarificationTurn({ draft, latest, busy, onReply }: DraftTurnProps) {
  const [answer, setAnswer] = useState("");
  return (
    <Shell icon={<HelpCircle />} tone="bg-info-soft text-info" title="One quick question first" subtitle={<When draft={draft} />} badges={<LanguageBadge language={draft.language} />}>
      <p className="whitespace-pre-wrap break-words text-[15px] font-medium text-fg">{productVoice(draft.clarification_question ?? draft.explanation)}</p>
      {draft.assumptions.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">
          {draft.assumptions.map((assumption, i) => (
            <li key={i}>{productVoice(assumption)}</li>
          ))}
        </ul>
      )}
      {latest ? (
        <>
          {draft.clarification_options.length > 0 && (
            <div>
              <p className="mb-1.5 text-xs text-muted">Pick one, or type your own answer:</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Quick replies">
                {draft.clarification_options.map((option) => (
                  <button
                    key={option}
                    type="button"
                    disabled={busy}
                    onClick={() => onReply(option)}
                    className="rounded-full bg-surface px-3.5 py-1.5 text-left text-sm text-fg ring-1 ring-line-strong transition-colors hover:bg-accent-soft hover:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {productVoice(option)}
                  </button>
                ))}
              </div>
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
            <Input aria-label="Your answer" placeholder="Type your answer…" className="min-w-[14rem] flex-1" maxLength={2000} value={answer} onChange={(e) => setAnswer(e.target.value)} />
            <Button type="submit" variant="primary" icon={<Send />} disabled={busy || answer.trim() === ""}>
              Answer
            </Button>
          </form>
        </>
      ) : (
        <p className="text-xs text-muted">Answered below.</p>
      )}
    </Shell>
  );
}

// ---- could not answer / declined -------------------------------------------------------------------------------------

function RejectedTurn({ draft, busy, onRegenerate }: DraftTurnProps) {
  return (
    <Shell icon={<ShieldAlert />} tone="bg-danger-soft text-danger" title="No safe query for this request" subtitle={<When draft={draft} />} badges={<LanguageBadge language={draft.language} />}>
      <p className="text-sm text-fg">The suggested query didn't pass the safety checks, even after a second attempt. It's shown below for reference and can't be run.</p>
      {draft.explanation && <p className="whitespace-pre-wrap break-words text-sm text-muted">{productVoice(draft.explanation)}</p>}
      {draft.candidate_sql && (
        <div>
          <TurnHeading>Suggested query (can't be run)</TurnHeading>
          <CodeBlock code={draft.candidate_sql} language="sql" maxHeight={220} />
        </div>
      )}
      <ValidationPanel policy={draft.validation} title="Why it was blocked" />
      <div className="flex flex-wrap items-center gap-2">
        <TryAgainBox draft={draft} busy={busy} onRegenerate={onRegenerate} />
        <span className="text-xs text-muted">Or ask again below, naming the tables or columns you mean.</span>
      </div>
    </Shell>
  );
}

function RefusedTurn({ draft }: DraftTurnProps) {
  return (
    <Shell icon={<Ban />} tone="bg-danger-soft text-danger" title="This is outside what QueryFlow can do" subtitle={<When draft={draft} />} badges={<LanguageBadge language={draft.language} />}>
      <p className="whitespace-pre-wrap break-words text-sm text-fg">{draft.explanation ? productVoice(draft.explanation) : "This request isn't allowed by the workspace's safety rules."}</p>
      <p className="text-xs text-muted">Nothing was run. Try a question about the data in your tables instead.</p>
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
