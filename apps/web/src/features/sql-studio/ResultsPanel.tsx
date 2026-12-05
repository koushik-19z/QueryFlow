import { lazy, Suspense, useMemo } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ArrowRight, BarChart3, BookOpen, CheckCircle2, GitBranch, Info, MessageSquare, Table2, Trash2, XCircle } from "lucide-react";
import { Button, CodeBlock, EmptyState, ErrorBanner, KeyHint, ResultGrid, Skeleton, SkeletonRows, Tabs, cn, type TabItem } from "@/components";
import type { ExecuteResult } from "@/lib/api/types";
import { formatBytes, formatDateTime, formatDuration, formatNumber, isNumericType, pluralize } from "@/lib/format";
import { ExplanationView } from "./ExplanationView";
import { guidanceFor, type MessageAction, type StudioMessage } from "./messages";
import { PlanView } from "./PlanView";
import type { StarterQuery } from "./starters";
import type { ResultPanel, TabRuntime } from "./state";

// Same chart the shared ResultGrid uses; loaded on demand so recharts stays out of the studio chunk.
const ResultChart = lazy(() => import("@/components/ResultChart"));

export interface ResultsPanelProps {
  runtime: TabRuntime;
  /** Current editor text, to flag output that belongs to an earlier version of the SQL. */
  currentSql: string;
  exportName: string;
  canRequestApproval: boolean;
  /** Example queries shown while there is nothing to show yet. */
  starters: StarterQuery[];
  onUseStarter(starter: StarterQuery): void;
  onPanelChange(panel: ResultPanel): void;
  onCancelRun(): void;
  onClearMessages(): void;
  onAction(action: MessageAction, sql?: string): void;
}

const ACTION_LABEL: Record<MessageAction, string> = {
  refresh_schema: "Refresh tables and check again",
  request_approval: "Preview and request approval",
  validation_details: "Show the safety check details",
};

function numericFlags(result: ExecuteResult): boolean[] {
  return result.columns.map((column, i) => {
    if (isNumericType(column.type)) return true;
    let seen = 0;
    for (const row of result.rows.slice(0, 50)) {
      const value = row[i];
      if (value === null || value === undefined) continue;
      if (typeof value !== "number") return false;
      seen += 1;
    }
    return seen > 0;
  });
}

function StaleNote({ what }: { what: string }) {
  return (
    <p role="status" className="mx-4 mt-3 flex items-center gap-1.5 rounded-full bg-sunken px-3 py-1 text-xs text-muted ring-1 ring-line/60">
      <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {what} for an earlier version of the SQL in this tab.
    </p>
  );
}

function ErrorWithGuidance({ error, canRequestApproval, onAction, sql }: { error: unknown; canRequestApproval: boolean; onAction(action: MessageAction, sql?: string): void; sql?: string }) {
  const extra = guidanceFor(error);
  const showAction = extra.action && (extra.action !== "request_approval" || canRequestApproval);
  return (
    <div className="p-4">
      <ErrorBanner error={error}>
        {extra.guidance && <p className="mt-2 text-sm text-fg">{extra.guidance}</p>}
        {extra.lines && extra.lines.length > 0 && (
          <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs text-muted">
            {extra.lines.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        )}
        {showAction && extra.action && (
          <Button size="sm" className="mt-2" onClick={() => onAction(extra.action as MessageAction, sql)}>
            {ACTION_LABEL[extra.action]}
          </Button>
        )}
      </ErrorBanner>
    </div>
  );
}

function PanelLoading({ label }: { label: string }) {
  return (
    <div className="space-y-3 p-4" aria-busy="true">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-8 w-1/3 rounded-full" />
      <SkeletonRows rows={4} />
    </div>
  );
}

const LEVEL_ICON = {
  info: <Info className="h-4 w-4 text-info" aria-hidden="true" />,
  success: <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />,
  warning: <AlertTriangle className="h-4 w-4 text-warning" aria-hidden="true" />,
  error: <XCircle className="h-4 w-4 text-danger" aria-hidden="true" />,
} as const;

const LEVEL_WORD = { info: "Note", success: "Done", warning: "Heads up", error: "Problem" } as const;

function MessageRow({ message, canRequestApproval, onAction }: { message: StudioMessage; canRequestApproval: boolean; onAction(action: MessageAction, sql?: string): void }) {
  const showAction = message.action && (message.action !== "request_approval" || canRequestApproval);
  return (
    <li className={cn("rounded-xl px-3.5 py-3 ring-1", message.level === "error" ? "bg-danger-soft/50 ring-danger/15" : "bg-surface ring-line/70")}>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 shrink-0">{LEVEL_ICON[message.level]}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <p className="text-sm font-semibold text-fg">
              <span className="sr-only">{LEVEL_WORD[message.level]}: </span>
              {message.title}
            </p>
            <time className="ml-auto shrink-0 text-2xs text-muted" dateTime={new Date(message.at).toISOString()}>
              {formatDateTime(message.at)}
            </time>
          </div>
          {message.body && <p className="mt-0.5 break-words text-sm text-fg/90">{message.body}</p>}
          {message.guidance && <p className="mt-1 break-words text-sm text-muted">{message.guidance}</p>}
          {message.lines && message.lines.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-muted">
              {message.lines.map((line, i) => (
                <li key={i} className="break-words">
                  {line}
                </li>
              ))}
            </ul>
          )}
          {message.sql && (
            <details className="mt-1.5">
              <summary className="cursor-pointer text-xs text-muted hover:text-fg">Show the SQL</summary>
              <CodeBlock className="mt-1" code={message.sql} language="sql" maxHeight={160} />
            </details>
          )}
          {message.code && (
            <details className="mt-1.5 text-2xs text-subtle">
              <summary className="cursor-pointer select-none hover:text-muted">Details for support</summary>
              <p className="mt-1">
                Error code: <span className="font-mono">{message.code}</span>
              </p>
            </details>
          )}
          {(showAction || message.runId) && (
            <div className="mt-2 flex flex-wrap items-center gap-3">
              {showAction && message.action && (
                <Button size="sm" onClick={() => onAction(message.action as MessageAction, message.sql)}>
                  {ACTION_LABEL[message.action]}
                </Button>
              )}
              {message.runId && (
                <Link to={`/history/${encodeURIComponent(message.runId)}`} className="qf-link text-xs">
                  Open in History
                </Link>
              )}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

function Starters({ starters, onUse }: { starters: StarterQuery[]; onUse(starter: StarterQuery): void }) {
  return (
    <div className="flex min-h-full flex-col justify-[safe_center] gap-4 p-5">
      <div className="text-center">
        <span className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
          <Table2 className="h-5 w-5" />
        </span>
        <h3 className="text-base font-semibold text-fg">No results yet</h3>
        <p className="mx-auto mt-1 max-w-lg text-sm text-muted">
          Write a query and press <KeyHint keys={["Mod", "Enter"]} />, or start from one of these examples. Every query is checked first, and reading data never changes it.
        </p>
      </div>
      {starters.length > 0 && (
        <ul className="mx-auto grid w-full max-w-3xl gap-3 sm:grid-cols-3" aria-label="Example queries">
          {starters.map((starter) => (
            <li key={starter.id}>
              <button
                type="button"
                onClick={() => onUse(starter)}
                className="group flex h-full w-full flex-col rounded-xl bg-surface p-3.5 text-left shadow-soft ring-1 ring-line transition-shadow hover:shadow-card hover:ring-brand/40"
              >
                <span className="text-sm font-semibold text-fg">{starter.title}</span>
                <span className="mt-0.5 text-xs text-muted">{starter.description}</span>
                <code className="mt-2 line-clamp-2 block whitespace-pre-wrap break-words rounded-lg bg-sunken px-2 py-1.5 font-mono text-2xs leading-4 text-muted">{starter.sql}</code>
                <span className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-accent">
                  Use this query <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ResultsPanel({ runtime: rt, currentSql, exportName, canRequestApproval, starters, onUseStarter, onPanelChange, onCancelRun, onClearMessages, onAction }: ResultsPanelProps) {
  const numeric = useMemo(() => (rt.result ? numericFlags(rt.result) : []), [rt.result]);
  const chartable = !!rt.result && rt.result.rows.length > 0 && numeric.some(Boolean);

  const tabs: TabItem[] = [
    { id: "results", label: <span className="inline-flex items-center gap-1.5"><Table2 className="hidden h-3.5 w-3.5 xl:inline" aria-hidden="true" />Results</span>, badge: rt.result ? formatNumber(rt.result.row_count) : undefined },
    { id: "chart", label: <span className="inline-flex items-center gap-1.5"><BarChart3 className="hidden h-3.5 w-3.5 xl:inline" aria-hidden="true" />Chart</span> },
    { id: "plan", label: <span className="inline-flex items-center gap-1.5"><GitBranch className="hidden h-3.5 w-3.5 xl:inline" aria-hidden="true" />Plan</span>, badge: rt.plan && rt.plan.hints.length > 0 ? rt.plan.hints.length : undefined },
    { id: "explanation", label: <span className="inline-flex items-center gap-1.5"><BookOpen className="hidden h-3.5 w-3.5 xl:inline" aria-hidden="true" />Explanation</span> },
    { id: "messages", label: <span className="inline-flex items-center gap-1.5"><MessageSquare className="hidden h-3.5 w-3.5 xl:inline" aria-hidden="true" />Messages</span>, badge: rt.unread > 0 ? rt.unread : undefined },
  ];

  const result = rt.result;

  return (
    <section className="qf-card flex h-full min-h-0 flex-col overflow-hidden" aria-label="Query output">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 pt-3">
        <Tabs tabs={tabs} value={rt.panel} onChange={(id) => onPanelChange(id as ResultPanel)} label="Query output" />
        {result && rt.panel === "results" && !rt.running && (
          <span className="pr-1 text-xs text-muted">
            {pluralize(result.row_count, "row")} in {formatDuration(result.duration_ms)}
          </span>
        )}
      </div>
      <div role="tabpanel" id={`tabpanel-${rt.panel}`} aria-labelledby={`tab-${rt.panel}`} className="min-h-0 flex-1 overflow-auto">
        {rt.panel === "results" &&
          (rt.running ? (
            <div className="flex h-full min-h-[140px] flex-col">
              <PanelLoading label="Running your query…" />
              <div className="flex items-center justify-center gap-3 pb-4">
                <span className="text-sm text-muted" aria-hidden="true">
                  Running your query…
                </span>
                <Button size="sm" variant="ghost" onClick={onCancelRun} title="Stop waiting for the answer. The server ends the query itself when it reaches its time limit.">
                  Stop waiting
                </Button>
              </div>
            </div>
          ) : rt.runError ? (
            <ErrorWithGuidance error={rt.runError} canRequestApproval={canRequestApproval} onAction={onAction} sql={rt.resultSql ?? undefined} />
          ) : result ? (
            <div className="flex h-full min-h-0 flex-col">
              {rt.resultSql !== null && rt.resultSql !== currentSql && <StaleNote what="These rows are" />}
              <div className="min-h-0 flex-1 p-3">
                <ResultGrid
                  className="h-full"
                  columns={result.columns}
                  rows={result.rows}
                  rowCount={result.row_count}
                  truncated={result.truncated}
                  truncationReason={result.truncation_reason}
                  durationMs={result.duration_ms}
                  exportFileName={exportName}
                  showChart={false}
                  maxHeight="100%"
                />
              </div>
              <p className="shrink-0 border-t border-line px-4 py-1.5 text-2xs text-muted">
                Ran {formatDateTime(result.executed_at)} · read-only · limits: {formatNumber(result.limits.max_rows)} rows, {formatBytes(result.limits.max_bytes)},{" "}
                {formatNumber(result.limits.statement_timeout_ms / 1000)} s ·{" "}
                <Link to={`/history/${encodeURIComponent(result.run_id)}`} className="qf-link">
                  details in History
                </Link>
              </p>
            </div>
          ) : (
            <Starters starters={starters} onUse={onUseStarter} />
          ))}

        {rt.panel === "chart" &&
          (rt.running ? (
            <PanelLoading label="Running your query…" />
          ) : result && chartable ? (
            <div>
              {rt.resultSql !== null && rt.resultSql !== currentSql && <StaleNote what="This chart is" />}
              <div className="p-4">
                <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
                  <ResultChart columns={result.columns} rows={result.rows} numericColumns={numeric} />
                </Suspense>
                {result.truncated && <p className="mt-2 text-xs text-warning">Only part of the result came back (it hit a size limit), so the chart shows part of the data.</p>}
              </div>
            </div>
          ) : (
            <EmptyState
              icon={<BarChart3 />}
              title={result ? "Nothing to chart" : "No results yet"}
              description={
                result
                  ? "A chart needs at least one row and one number column. Try a count or an average grouped by a label, for example COUNT(*) per department."
                  : "Run a query first. If its result has numbers, you can chart it here."
              }
              action={
                !result ? (
                  <Button size="sm" onClick={() => onPanelChange("results")}>
                    See example queries
                  </Button>
                ) : undefined
              }
            />
          ))}

        {rt.panel === "plan" &&
          (rt.explaining ? (
            <PanelLoading label="Asking the database for its plan…" />
          ) : rt.planError ? (
            <ErrorWithGuidance error={rt.planError} canRequestApproval={false} onAction={onAction} />
          ) : rt.plan ? (
            <div>
              {rt.planSql !== null && rt.planSql !== currentSql && <StaleNote what="This plan is" />}
              <PlanView explain={rt.plan} />
            </div>
          ) : (
            <EmptyState
              icon={<GitBranch />}
              title="No plan yet"
              description="Choose Explain plan on a SELECT to see how the database would find your rows, with tips for making it faster. The plain version doesn't run the query."
            />
          ))}

        {rt.panel === "explanation" &&
          (rt.aiLoading ? (
            <PanelLoading label="Writing a plain-English explanation…" />
          ) : rt.aiError ? (
            <ErrorWithGuidance error={rt.aiError} canRequestApproval={false} onAction={onAction} />
          ) : rt.explanation ? (
            <ExplanationView explanation={rt.explanation} stale={rt.explanationSql !== null && rt.explanationSql !== currentSql} />
          ) : (
            <EmptyState
              icon={<BookOpen />}
              title="No explanation yet"
              description='Choose "Explain this query" in the toolbar to get a plain-English walk-through of what the SQL reads, filters, joins and returns. Available in English and Bangla.'
            />
          ))}

        {rt.panel === "messages" &&
          (rt.messages.length === 0 ? (
            <EmptyState icon={<MessageSquare />} title="No messages" description="Runs, blocked queries, errors and approval requests for this tab show up here, with what happened and what you can do next." />
          ) : (
            <div className="space-y-2 p-3">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs text-muted">
                  {rt.messages.length} {rt.messages.length === 1 ? "message" : "messages"}, newest first. Kept until you close the page.
                </span>
                <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={onClearMessages}>
                  Clear
                </Button>
              </div>
              <ul aria-label="Messages" aria-live="polite" className="space-y-2">
                {rt.messages.map((message) => (
                  <MessageRow key={message.id} message={message} canRequestApproval={canRequestApproval} onAction={onAction} />
                ))}
              </ul>
            </div>
          ))}
      </div>
    </section>
  );
}
