import { lazy, Suspense, useMemo } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, BarChart3, CheckCircle2, GitBranch, Info, MessageSquare, Sparkles, Table2, Trash2, XCircle } from "lucide-react";
import { Button, CodeBlock, EmptyState, ErrorBanner, ResultGrid, Spinner, Tabs, cn, type TabItem } from "@/components";
import type { ExecuteResult } from "@/lib/api/types";
import { formatBytes, formatDateTime, formatNumber, isNumericType } from "@/lib/format";
import { ExplanationView } from "./ExplanationView";
import { guidanceFor, type MessageAction, type StudioMessage } from "./messages";
import { PlanView } from "./PlanView";
import type { ResultPanel, TabRuntime } from "./state";

// Same chart the shared ResultGrid uses; loaded on demand so recharts stays out of the studio chunk.
const ResultChart = lazy(() => import("@/components/ResultChart"));

export interface ResultsPanelProps {
  runtime: TabRuntime;
  /** Current editor text, to flag output that belongs to an earlier version of the SQL. */
  currentSql: string;
  exportName: string;
  canRequestApproval: boolean;
  onPanelChange(panel: ResultPanel): void;
  onCancelRun(): void;
  onClearMessages(): void;
  onAction(action: MessageAction, sql?: string): void;
}

const ACTION_LABEL: Record<MessageAction, string> = {
  refresh_schema: "Refresh schema and re-validate",
  request_approval: "Preview and request approval",
  validation_details: "Show validation details",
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
    <p role="status" className="flex items-center gap-1.5 border-b border-line bg-sunken px-3 py-1 text-xs text-muted">
      <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {what} for an earlier version of the SQL in this tab.
    </p>
  );
}

function ErrorWithGuidance({ error, canRequestApproval, onAction, sql }: { error: unknown; canRequestApproval: boolean; onAction(action: MessageAction, sql?: string): void; sql?: string }) {
  const extra = guidanceFor(error);
  const showAction = extra.action && (extra.action !== "request_approval" || canRequestApproval);
  return (
    <div className="p-3">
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

const LEVEL_ICON = {
  info: <Info className="h-4 w-4 text-info" aria-hidden="true" />,
  success: <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />,
  warning: <AlertTriangle className="h-4 w-4 text-warning" aria-hidden="true" />,
  error: <XCircle className="h-4 w-4 text-danger" aria-hidden="true" />,
} as const;

function MessageRow({ message, canRequestApproval, onAction }: { message: StudioMessage; canRequestApproval: boolean; onAction(action: MessageAction, sql?: string): void }) {
  const showAction = message.action && (message.action !== "request_approval" || canRequestApproval);
  return (
    <li className={cn("border-b border-line px-3 py-2.5 last:border-b-0", message.level === "error" && "bg-danger-soft/40")}>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 shrink-0">{LEVEL_ICON[message.level]}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <p className="text-sm font-medium text-fg">
              <span className="sr-only">{message.level}: </span>
              {message.title}
            </p>
            {message.code && <span className="font-mono text-2xs text-muted">{message.code}</span>}
            <time className="ml-auto shrink-0 text-2xs text-subtle" dateTime={new Date(message.at).toISOString()}>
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
              <summary className="cursor-pointer text-xs text-muted hover:text-fg">Statement</summary>
              <CodeBlock className="mt-1" code={message.sql} language="sql" maxHeight={160} />
            </details>
          )}
          {(showAction || message.runId) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-3">
              {showAction && message.action && (
                <Button size="sm" onClick={() => onAction(message.action as MessageAction, message.sql)}>
                  {ACTION_LABEL[message.action]}
                </Button>
              )}
              {message.runId && (
                <Link to={`/history/${encodeURIComponent(message.runId)}`} className="qf-link text-xs">
                  Open run in History
                </Link>
              )}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

export function ResultsPanel({ runtime: rt, currentSql, exportName, canRequestApproval, onPanelChange, onCancelRun, onClearMessages, onAction }: ResultsPanelProps) {
  const numeric = useMemo(() => (rt.result ? numericFlags(rt.result) : []), [rt.result]);
  const chartable = !!rt.result && rt.result.rows.length > 0 && numeric.some(Boolean);

  const tabs: TabItem[] = [
    { id: "results", label: <span className="inline-flex items-center gap-1.5"><Table2 className="h-3.5 w-3.5" aria-hidden="true" />Results</span>, badge: rt.result ? formatNumber(rt.result.row_count) : undefined },
    { id: "chart", label: <span className="inline-flex items-center gap-1.5"><BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />Chart</span> },
    { id: "plan", label: <span className="inline-flex items-center gap-1.5"><GitBranch className="h-3.5 w-3.5" aria-hidden="true" />Plan</span>, badge: rt.plan && rt.plan.hints.length > 0 ? rt.plan.hints.length : undefined },
    { id: "explanation", label: <span className="inline-flex items-center gap-1.5"><Sparkles className="h-3.5 w-3.5" aria-hidden="true" />Explanation</span> },
    { id: "messages", label: <span className="inline-flex items-center gap-1.5"><MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />Messages</span>, badge: rt.unread > 0 ? rt.unread : undefined },
  ];

  const result = rt.result;

  return (
    <section className="flex h-full min-h-0 flex-col bg-canvas" aria-label="Query output">
      <Tabs tabs={tabs} value={rt.panel} onChange={(id) => onPanelChange(id as ResultPanel)} label="Query output" className="shrink-0 bg-surface px-2" />
      <div role="tabpanel" id={`tabpanel-${rt.panel}`} aria-labelledby={`tab-${rt.panel}`} className="min-h-0 flex-1 overflow-auto">
        {rt.panel === "results" &&
          (rt.running ? (
            <div className="flex h-full min-h-[140px] flex-col items-center justify-center gap-3">
              <Spinner label="Running on the read-only connection…" />
              <Button size="sm" variant="ghost" onClick={onCancelRun} title="Stops waiting for the answer. The server ends the statement itself at its timeout.">
                Stop waiting
              </Button>
            </div>
          ) : rt.runError ? (
            <ErrorWithGuidance error={rt.runError} canRequestApproval={canRequestApproval} onAction={onAction} sql={rt.resultSql ?? undefined} />
          ) : result ? (
            <div className="flex h-full min-h-0 flex-col">
              {rt.resultSql !== null && rt.resultSql !== currentSql && <StaleNote what="These rows are" />}
              <div className="min-h-0 flex-1 p-2">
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
              <p className="shrink-0 border-t border-line bg-surface px-3 py-1 text-2xs text-muted">
                Executed {formatDateTime(result.executed_at)} · read-only role · limits: {formatNumber(result.limits.max_rows)} rows, {formatBytes(result.limits.max_bytes)},{" "}
                {formatNumber(result.limits.statement_timeout_ms / 1000)} s timeout ·{" "}
                <Link to={`/history/${encodeURIComponent(result.run_id)}`} className="qf-link">
                  run details
                </Link>
              </p>
            </div>
          ) : (
            <EmptyState
              icon={<Table2 />}
              title="No results yet"
              description={
                <>
                  Write a SELECT and press <kbd className="qf-kbd">Ctrl</kbd> + <kbd className="qf-kbd">Enter</kbd>. The server validates every statement first, and reads run with a read-only database role.
                </>
              }
            />
          ))}

        {rt.panel === "chart" &&
          (rt.running ? (
            <div className="flex h-full min-h-[140px] items-center justify-center">
              <Spinner label="Running…" />
            </div>
          ) : result && chartable ? (
            <div>
              {rt.resultSql !== null && rt.resultSql !== currentSql && <StaleNote what="This chart is" />}
              <div className="p-3">
                <Suspense fallback={<div className="flex h-64 items-center justify-center"><Spinner label="Loading chart…" /></div>}>
                  <ResultChart columns={result.columns} rows={result.rows} numericColumns={numeric} />
                </Suspense>
                {result.truncated && <p className="mt-2 text-xs text-warning">The result was truncated by the server, so the chart shows only part of the data.</p>}
              </div>
            </div>
          ) : (
            <EmptyState
              icon={<BarChart3 />}
              title={result ? "Nothing to chart" : "No results yet"}
              description={result ? "A chart needs at least one row and one numeric column. Try an aggregate such as COUNT(*) or AVG(cgpa) grouped by a label column." : "Run a query first; its result can be charted here."}
            />
          ))}

        {rt.panel === "plan" &&
          (rt.explaining ? (
            <div className="flex h-full min-h-[140px] items-center justify-center">
              <Spinner label="Asking the database for the plan…" />
            </div>
          ) : rt.planError ? (
            <ErrorWithGuidance error={rt.planError} canRequestApproval={false} onAction={onAction} />
          ) : rt.plan ? (
            <div>
              {rt.planSql !== null && rt.planSql !== currentSql && <StaleNote what="This plan is" />}
              <PlanView explain={rt.plan} />
            </div>
          ) : (
            <EmptyState icon={<GitBranch />} title="No plan yet" description="Use Explain plan on a SELECT to see how PostgreSQL would run it, with cautious, evidence-based hints. Plain EXPLAIN does not execute the query." />
          ))}

        {rt.panel === "explanation" &&
          (rt.aiLoading ? (
            <div className="flex h-full min-h-[140px] items-center justify-center">
              <Spinner label="Writing a plain-language explanation…" />
            </div>
          ) : rt.aiError ? (
            <ErrorWithGuidance error={rt.aiError} canRequestApproval={false} onAction={onAction} />
          ) : rt.explanation ? (
            <ExplanationView explanation={rt.explanation} stale={rt.explanationSql !== null && rt.explanationSql !== currentSql} />
          ) : (
            <EmptyState icon={<Sparkles />} title="No explanation yet" description="Use Explain with AI to get a plain-language description of what the statement reads, filters, joins and returns. Available in English and Bangla." />
          ))}

        {rt.panel === "messages" &&
          (rt.messages.length === 0 ? (
            <EmptyState icon={<MessageSquare />} title="No messages" description="Runs, denials, errors and approval requests for this tab are listed here with an explanation of what happened." />
          ) : (
            <div>
              <div className="flex items-center justify-between border-b border-line bg-surface px-3 py-1">
                <span className="text-xs text-muted">{rt.messages.length} {rt.messages.length === 1 ? "message" : "messages"}, newest first. Kept for this session only.</span>
                <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={onClearMessages}>
                  Clear
                </Button>
              </div>
              <ul aria-label="Messages" aria-live="polite">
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
