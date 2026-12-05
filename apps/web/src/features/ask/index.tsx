// Ask QueryFlow (F-004..F-006, F-022): a question in plain language -> a checked SQL suggestion -> run or approval.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ChevronDown, Database, GraduationCap, History, KeyRound, Link2, MessagesSquare, Plus, RefreshCw, SendHorizontal, ShieldCheck, TerminalSquare } from "lucide-react";
import { Badge, Button, cn, Dropdown, EmptyState, ErrorBanner, ErrorState, LoadingBlock, PageHeader, SegmentedControl, Skeleton, useToast } from "@/components";
import { isApiError, type ApiError } from "@/lib/api/client";
import { createSqlDraft, listSqlDrafts, regenerateSqlDraft } from "@/lib/api/endpoints";
import type { SqlDraft } from "@/lib/api/types";
import { formatNumber, formatRelativeTime, truncateText } from "@/lib/format";
import { useAuth } from "@/lib/auth";
import { useAskHandoff } from "@/lib/handoff";
import { useDocumentTitle, useSchema, useSettings } from "@/lib/hooks";
import { allTables } from "@/lib/schema";
import { useWorkspace } from "@/lib/workspace";
import { DraftTurn } from "./DraftTurn";
import { EXAMPLE_PROMPTS, loadConversationId, loadLearningMode, storeConversationId, storeLearningMode, type ExamplePrompt } from "./storage";

const QUESTION_MAX = 2000;

type Action = { kind: "send"; prompt: string } | { kind: "regenerate"; draft: SqlDraft; feedback: string };
type Mode = "read_only" | "read_write";

const KIND_LABEL: Record<ExamplePrompt["kind"], string> = { read: "Look up", clarify: "Needs a detail", change: "Change (needs approval)", bangla: "Bangla" };
const KIND_TONE = { read: "success", clarify: "info", change: "warning", bangla: "accent" } as const;

function UserBubble({ text, pending = false }: { text: string; pending?: boolean }) {
  return (
    <div className="flex justify-end">
      <div className={cn("max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-ink px-4 py-2.5 text-[15px] text-ink-fg shadow-soft", pending && "opacity-80")}>
        <span className="sr-only">You asked: </span>
        {text}
      </div>
    </div>
  );
}

function TablesCard({ connectionId }: { connectionId: string }) {
  const schema = useSchema(connectionId);
  const tables = allTables(schema.data);
  return (
    <details className="group mb-5 rounded-2xl bg-surface shadow-card ring-1 ring-line/70">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl px-5 py-3.5 text-sm hover:bg-sunken/50 [&::-webkit-details-marker]:hidden">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sunken text-muted ring-1 ring-line" aria-hidden="true">
          <Database className="h-4 w-4" />
        </span>
        <span className="font-medium text-fg">Tables this answer can use</span>
        {schema.data && (
          <span className="text-xs text-muted">
            {formatNumber(schema.data.table_count)} tables · {formatNumber(schema.data.column_count)} columns
          </span>
        )}
        <span className="ml-auto hidden items-center gap-1.5 text-xs text-muted sm:inline-flex">
          <ShieldCheck className="h-3.5 w-3.5 text-success" aria-hidden="true" />
          Only names and types are used, never your rows or passwords.
        </span>
        <ChevronDown className="h-4 w-4 text-muted transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="max-h-72 overflow-y-auto px-5 pb-5 pt-1">
        {schema.isLoading ? (
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3" aria-label="Loading tables">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
        ) : schema.error ? (
          <ErrorBanner error={schema.error} title="Couldn't load your tables" onRetry={() => void schema.refetch()} />
        ) : tables.length === 0 ? (
          <p className="text-sm text-muted">This database has no tables yet.</p>
        ) : (
          <>
            <p className="mb-3 text-xs text-muted">Answers can use these tables and columns. Every name in a suggested query is checked against this list by the server.</p>
            <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {tables.map((table) => (
                <li key={table.qualified_name} className="rounded-xl bg-sunken/70 px-3 py-2 ring-1 ring-line/60">
                  <p className="font-mono text-xs font-semibold text-fg">{table.qualified_name}</p>
                  <ul className="mt-1 space-y-0.5">
                    {table.columns.map((column) => (
                      <li key={column.name} className="flex items-center gap-1.5 font-mono text-2xs">
                        <span className="inline-flex w-3 justify-center">
                          {column.is_primary_key ? <KeyRound className="h-2.5 w-2.5 text-warning" aria-label="Primary key" /> : column.is_foreign_key ? <Link2 className="h-2.5 w-2.5 text-info" aria-label="Linked to another table" /> : null}
                        </span>
                        <span className="truncate text-fg">{column.name}</span>
                        <span className="ml-auto shrink-0 text-muted">{column.type}</span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </details>
  );
}

function TeachMeToggle({ on, onChange }: { on: boolean; onChange(next: boolean): void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      title="Explains every answer step by step and shows all safety checks"
      className={cn(
        "inline-flex h-10 items-center gap-2 rounded-full px-4 text-sm font-medium shadow-soft ring-1 transition-colors",
        on ? "bg-accent-soft text-accent ring-accent/30" : "bg-surface text-fg ring-line-strong hover:bg-sunken",
      )}
    >
      <GraduationCap className="h-4 w-4" aria-hidden="true" />
      Teach me
      <span className={cn("relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors", on ? "bg-brand" : "bg-line-strong")} aria-hidden="true">
        <span className={cn("absolute h-4 w-4 rounded-full bg-white shadow transition-transform", on ? "translate-x-[18px]" : "translate-x-0.5")} />
      </span>
    </button>
  );
}

function PendingCard({ kind }: { kind: Action["kind"] }) {
  return (
    <div role="status" aria-live="polite" className="rounded-2xl bg-surface px-5 py-5 shadow-card ring-1 ring-line/70">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 animate-pulse items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
          <TerminalSquare className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-base font-semibold">{kind === "regenerate" ? "Trying a different approach…" : "Working on your question…"}</p>
          <p className="mt-0.5 text-xs text-muted">Writing a query and checking it for safety. Nothing runs yet.</p>
        </div>
      </div>
      <div className="mt-4 space-y-2.5" aria-hidden="true">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    </div>
  );
}

export default function AskPage() {
  useDocumentTitle("Ask QueryFlow");
  const { workspace, connection, connectionId, connectionsLoading, connectionsError, can } = useWorkspace();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const handoff = useAskHandoff();
  const settings = useSettings();
  const schema = useSchema(connectionId);
  const { user } = useAuth();
  // Conversations belong to one account: the stored thread is kept per user, workspace and database.
  const storeScope = `${user?.id ?? "anon"}:${workspace.id}`;

  const scope = `${storeScope}:${connectionId ?? ""}`;
  const [conversation, setConversation] = useState<{ scope: string; id: string | null }>(() => ({
    scope,
    id: connectionId && !handoff ? loadConversationId(storeScope, connectionId) : null,
  }));
  // Switching workspace or connection switches to that scope's own thread.
  if (conversation.scope !== scope) {
    setConversation({ scope, id: connectionId ? loadConversationId(storeScope, connectionId) : null });
  }
  const conversationId = conversation.scope === scope ? conversation.id : null;

  const [question, setQuestion] = useState(handoff?.prompt ?? "");
  const [mode, setMode] = useState<Mode>("read_only");
  const [learningMode, setLearningMode] = useState(loadLearningMode);
  const editedSql = useRef(new Map<string, string>());
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const effectiveMode: Mode = can.edit ? mode : "read_only";

  const threadKey = useMemo(() => ["ask", "thread", workspace.id, connectionId, conversationId], [workspace.id, connectionId, conversationId]);
  const thread = useQuery({
    queryKey: threadKey,
    queryFn: async () => (await listSqlDrafts({ workspace_id: workspace.id, conversation_id: conversationId as string, page_size: 100 })).items,
    enabled: !!conversationId && !!connectionId,
    staleTime: 60_000,
    retry: (count, error) => !(isApiError(error) && error.status === 404) && count < 2,
  });
  const drafts = useMemo(() => thread.data ?? [], [thread.data]);
  const lastDraft = drafts.length > 0 ? drafts[drafts.length - 1] : null;

  const recent = useQuery({
    queryKey: ["ask", "recent", workspace.id, connectionId],
    queryFn: async () => (await listSqlDrafts({ workspace_id: workspace.id, page_size: 100 })).items,
    enabled: !!connectionId,
    staleTime: 30_000,
  });
  const recentConversations = useMemo(() => {
    const groups = new Map<string, { id: string; first: SqlDraft; count: number; latestAt: string }>();
    for (const draft of recent.data ?? []) {
      if (draft.connection_id !== connectionId) continue;
      const group = groups.get(draft.conversation_id);
      // The list is newest first, so the last one seen per conversation is its opening question.
      if (group) {
        group.first = draft;
        group.count += 1;
      } else groups.set(draft.conversation_id, { id: draft.conversation_id, first: draft, count: 1, latestAt: draft.created_at });
    }
    return [...groups.values()].slice(0, 12);
  }, [recent.data, connectionId]);

  const selectConversation = useCallback(
    (id: string | null) => {
      if (!connectionId) return;
      storeConversationId(storeScope, connectionId, id);
      editedSql.current.clear();
      setConversation({ scope, id });
    },
    [connectionId, scope, storeScope],
  );

  // A stored conversation that no longer exists (deleted, or another account on this browser): start fresh.
  useEffect(() => {
    if (thread.error && isApiError(thread.error) && thread.error.status === 404) selectConversation(null);
  }, [thread.error, selectConversation]);

  const request = useMutation<SqlDraft, ApiError, Action>({
    mutationFn: (action) => {
      if (action.kind === "regenerate") return regenerateSqlDraft(action.draft.draft_id, action.feedback || undefined);
      const current = lastDraft ? editedSql.current.get(lastDraft.draft_id) : undefined;
      return createSqlDraft({
        workspace_id: workspace.id,
        connection_id: connectionId as string,
        prompt: action.prompt,
        dialect: "postgres",
        mode: effectiveMode,
        conversation_id: conversationId,
        parent_draft_id: lastDraft?.draft_id ?? null,
        current_sql: current ?? null,
      });
    },
    onSuccess: (draft) => {
      const key = ["ask", "thread", workspace.id, connectionId, draft.conversation_id];
      queryClient.setQueryData<SqlDraft[]>(key, (existing) => [...(existing ?? drafts).filter((d) => d.draft_id !== draft.draft_id), draft]);
      if (draft.conversation_id !== conversationId) selectConversation(draft.conversation_id);
      void queryClient.invalidateQueries({ queryKey: ["ask", "recent", workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ["audit-events", workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ["overview", workspace.id] });
    },
    onError: (error, action) => {
      // The thread was removed or belongs to someone else: start a fresh one so "Try again" works.
      if (action.kind === "send" && error.status === 404 && conversationId) selectConversation(null);
      // Give the text back so nothing the user typed is lost.
      if (action.kind === "send") setQuestion((currentText) => (currentText.trim() === "" ? action.prompt : currentText));
    },
  });
  const busy = request.isPending;
  const pendingAction = busy ? request.variables : undefined;

  function send(text: string) {
    const clean = text.trim();
    if (!clean || busy || !connectionId) return;
    if (clean.length > QUESTION_MAX) {
      toast.error(`Questions can be at most ${QUESTION_MAX} characters.`);
      return;
    }
    request.mutate({ kind: "send", prompt: clean });
  }

  function submitComposer() {
    if (!question.trim() || busy) return;
    send(question);
    setQuestion("");
  }

  function applyExample(example: ExamplePrompt) {
    if (example.needsWrite && can.edit) setMode("read_write");
    setQuestion(example.prompt);
    inputRef.current?.focus();
  }

  const onSqlChange = useCallback((draftId: string, sql: string | null) => {
    if (sql === null) editedSql.current.delete(draftId);
    else editedSql.current.set(draftId, sql);
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [drafts.length, busy, request.isError]);

  // Grow the composer with its content (up to about eight lines).
  useEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(200, Math.max(52, element.scrollHeight + 2))}px`;
  }, [question]);

  useEffect(() => {
    if (handoff) inputRef.current?.focus();
  }, [handoff]);

  if (!connectionId) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        {connectionsLoading ? (
          <LoadingBlock label="Loading your databases…" />
        ) : connectionsError ? (
          <ErrorState error={connectionsError} title="Couldn't load your databases" />
        ) : (
          <div className="qf-card max-w-lg">
            <EmptyState
              icon={<Database />}
              title="Connect a database first"
              description="Ask QueryFlow answers questions about the tables in a connected database. Add or pick one to get started."
              action={
                <Button variant="primary" onClick={() => navigate("/connections")}>
                  Open Databases
                </Button>
              }
            />
          </div>
        )}
      </div>
    );
  }

  const assistantReady = settings.data?.model.configured;
  const examples = EXAMPLE_PROMPTS.filter((example) => !example.needsWrite || can.edit);
  const showEmpty = drafts.length === 0 && !busy && !thread.isLoading && !(thread.error && !(isApiError(thread.error) && thread.error.status === 404));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={busy}>
        <div className="mx-auto w-full max-w-4xl px-4 pb-6 pt-6 sm:px-6">
          <PageHeader
            title="Ask QueryFlow"
            description="Ask a question about your data in plain English or Bangla. You see the query and what it does before anything runs."
            actions={
              <>
                <TeachMeToggle
                  on={learningMode}
                  onChange={(next) => {
                    setLearningMode(next);
                    storeLearningMode(next);
                  }}
                />
                <Dropdown
                  align="right"
                  label="Recent conversations"
                  trigger={
                    <>
                      <History className="h-4 w-4 text-muted" aria-hidden="true" />
                      Recent
                      <ChevronDown className="h-4 w-4 text-muted" aria-hidden="true" />
                    </>
                  }
                  header={
                    recentConversations.length === 0 ? (
                      <p className="px-3 py-2 text-xs text-muted">{recent.isLoading ? "Loading…" : recent.error ? "Couldn't load recent conversations." : "No earlier conversations for this database yet."}</p>
                    ) : undefined
                  }
                  menuClassName="w-80"
                  items={recentConversations.map((group) => ({
                    id: group.id,
                    label: <span className="block max-w-[17rem] truncate">{truncateText(group.first.prompt || "Earlier question", 70)}</span>,
                    description: `${group.count} ${group.count === 1 ? "answer" : "answers"} · ${formatRelativeTime(group.latestAt)}`,
                    selected: group.id === conversationId,
                    onSelect: () => selectConversation(group.id),
                  }))}
                />
                <Button variant="primary" icon={<Plus />} disabled={busy || (!conversationId && drafts.length === 0)} onClick={() => selectConversation(null)}>
                  New conversation
                </Button>
              </>
            }
          />

          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-surface px-3 py-1.5 font-medium text-fg shadow-soft ring-1 ring-line/70">
              <Database className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
              {connection?.display_name ?? "Database"}
            </span>
            {can.edit ? (
              <span>Answers only read data unless you switch to "Allow changes" below.</span>
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <Badge tone="info" dot>
                  Read-only
                </Badge>
                You can look at data but not change it.
              </span>
            )}
          </div>

          <TablesCard connectionId={connectionId} />

          <div className="space-y-5">
            {assistantReady === false && (
              <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-warning-soft px-5 py-4 text-sm text-fg ring-1 ring-warning/25">
                <p className="min-w-0 flex-1">
                  <span className="font-semibold">The query assistant isn't set up on this server yet, so questions can't be answered.</span> You can still write SQL yourself in SQL Studio, or ask an
                  administrator to turn this on.
                </p>
                <Button size="sm" icon={<TerminalSquare />} onClick={() => navigate("/studio")}>
                  Open SQL Studio
                </Button>
              </div>
            )}

            {thread.isLoading && (
              <div className="space-y-3" role="status" aria-label="Loading conversation">
                <Skeleton className="ml-auto h-11 w-2/3 rounded-2xl" />
                <Skeleton className="h-64 w-full rounded-2xl" />
              </div>
            )}
            {thread.error && !(isApiError(thread.error) && thread.error.status === 404) ? (
              <ErrorState error={thread.error} title="Couldn't load this conversation" onRetry={() => void thread.refetch()} />
            ) : null}

            {showEmpty && (
              <section aria-labelledby="qf-ask-empty" className="rounded-2xl bg-surface px-6 py-8 text-center shadow-card ring-1 ring-line/70">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
                  <MessagesSquare className="h-5 w-5" />
                </div>
                <h2 id="qf-ask-empty" className="text-xl font-semibold">
                  What would you like to know?
                </h2>
                <p className="mx-auto mt-1.5 max-w-xl text-sm text-muted">
                  Type a question below, or start with one of these. QueryFlow shows you the query, explains it in plain words, and the server checks it before anything runs.
                </p>
                <ul className="mx-auto mt-6 grid max-w-3xl gap-2.5 text-left sm:grid-cols-2" aria-label="Example questions">
                  {examples.map((example) => (
                    <li key={example.prompt}>
                      <button
                        type="button"
                        onClick={() => applyExample(example)}
                        className="group flex h-full w-full items-start gap-3 rounded-2xl bg-sunken/60 px-4 py-3 text-left ring-1 ring-line/70 transition-colors hover:bg-accent-soft hover:ring-brand/30"
                      >
                        <span className="min-w-0 flex-1">
                          <Badge tone={KIND_TONE[example.kind]} dot>
                            {KIND_LABEL[example.kind]}
                          </Badge>
                          <span className="mt-1.5 block text-sm text-fg">{example.prompt}</span>
                        </span>
                        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface text-muted ring-1 ring-line transition-colors group-hover:bg-brand-solid group-hover:text-brand-fg" aria-hidden="true">
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {drafts.map((draft, index) => {
              const parent = draft.parent_draft_id ? drafts.find((d) => d.draft_id === draft.parent_draft_id) : undefined;
              const regenerated = !!parent && parent.prompt === draft.prompt && index > 0;
              return (
                <div key={draft.draft_id} className="space-y-3">
                  {regenerated ? (
                    <p className="flex items-center gap-2 text-xs font-medium text-muted">
                      <span className="h-px flex-1 bg-line" aria-hidden="true" />
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      Another try
                      <span className="h-px flex-1 bg-line" aria-hidden="true" />
                    </p>
                  ) : (
                    <UserBubble text={draft.prompt || "(question not kept)"} />
                  )}
                  <DraftTurn
                    draft={draft}
                    latest={index === drafts.length - 1}
                    learningMode={learningMode}
                    snapshot={schema.data}
                    busy={busy}
                    onReply={send}
                    onRegenerate={(target, feedback) => request.mutate({ kind: "regenerate", draft: target, feedback })}
                    onSqlChange={onSqlChange}
                  />
                </div>
              );
            })}

            {pendingAction && (
              <div className="space-y-3">
                {pendingAction.kind === "send" && <UserBubble text={pendingAction.prompt} pending />}
                <PendingCard kind={pendingAction.kind} />
              </div>
            )}

            {request.isError && !busy && (
              <ErrorBanner
                error={request.error}
                title={request.variables?.kind === "regenerate" ? "Couldn't try again" : "Couldn't answer that"}
                onRetry={request.variables ? () => request.mutate(request.variables as Action) : undefined}
              />
            )}
            <div ref={bottomRef} />
          </div>
        </div>
      </div>

      <div className="bg-canvas px-4 pb-4 pt-2 sm:px-6">
        <form
          className="mx-auto w-full max-w-4xl"
          onSubmit={(e) => {
            e.preventDefault();
            submitComposer();
          }}
        >
          {drafts.length > 0 && (
            <div className="mb-2 flex gap-1.5 overflow-x-auto pb-0.5" role="group" aria-label="Example questions">
              {examples.map((example) => (
                <button
                  key={example.prompt}
                  type="button"
                  onClick={() => applyExample(example)}
                  title={example.prompt}
                  className="shrink-0 rounded-full bg-surface px-3 py-1.5 text-xs font-medium text-muted ring-1 ring-line transition-colors hover:bg-accent-soft hover:text-fg hover:ring-brand/30"
                >
                  {example.label}
                </button>
              ))}
            </div>
          )}
          <div className="rounded-2xl bg-surface p-2 shadow-card ring-1 ring-line/80 transition-shadow focus-within:ring-2 focus-within:ring-brand">
            <textarea
              ref={inputRef}
              rows={1}
              aria-label={lastDraft?.status === "clarification_required" ? "Answer the question or ask something else" : "Ask a question about your data"}
              placeholder={
                lastDraft?.status === "clarification_required"
                  ? "Answer the question above, or ask something else…"
                  : drafts.length > 0
                    ? "Ask a follow-up, for example: only for the EEE department"
                    : "Ask anything, for example: Show the 10 students with the highest CGPA in CSE"
              }
              className="block max-h-[200px] min-h-[52px] w-full resize-none bg-transparent px-3 py-2.5 text-[15px] text-fg outline-none placeholder:text-subtle"
              value={question}
              maxLength={QUESTION_MAX}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                // Enter sends; Shift+Enter adds a line. Never send while an IME (for example Bangla) is composing.
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submitComposer();
                }
              }}
            />
            <div className="flex flex-wrap items-center gap-2 px-1 pt-1">
              {can.edit ? (
                <SegmentedControl<Mode>
                  size="sm"
                  label="What answers may do"
                  value={mode}
                  onChange={setMode}
                  options={[
                    { value: "read_only", label: "Read only" },
                    { value: "read_write", label: "Allow changes" },
                  ]}
                />
              ) : (
                <Badge tone="info" dot>
                  Read-only
                </Badge>
              )}
              <span className="hidden text-2xs text-muted md:inline">
                {effectiveMode === "read_write" ? (
                  <span className="text-warning">Changes are prepared for approval and never run on their own.</span>
                ) : (
                  <>
                    <span className="qf-kbd">Enter</span> to send · <span className="qf-kbd">Shift</span> + <span className="qf-kbd">Enter</span> for a new line
                  </>
                )}
              </span>
              {question.length > QUESTION_MAX - 200 && (
                <span className={cn("tabular-nums text-2xs text-muted", question.length >= QUESTION_MAX && "text-danger")}>
                  {question.length} / {QUESTION_MAX}
                </span>
              )}
              <Button type="submit" variant="primary" className="ml-auto" icon={<SendHorizontal />} loading={busy} disabled={question.trim() === "" || assistantReady === false}>
                Ask
              </Button>
            </div>
          </div>
          {effectiveMode === "read_write" && <p className="mt-1.5 text-2xs text-warning md:hidden">Changes are prepared for approval and never run on their own.</p>}
        </form>
      </div>
    </div>
  );
}

