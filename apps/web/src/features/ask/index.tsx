// Ask QueryFlow (F-004..F-006, F-022): natural language -> validated SQL draft -> run or approval.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Database, GraduationCap, History, KeyRound, Link2, MessageSquarePlus, RefreshCw, SendHorizontal, ShieldCheck, Sparkles } from "lucide-react";
import { Badge, Button, cn, Dropdown, EmptyState, ErrorBanner, ErrorState, LoadingBlock, Select, Spinner, Textarea, useToast } from "@/components";
import { isApiError, type ApiError } from "@/lib/api/client";
import { createSqlDraft, listSqlDrafts, regenerateSqlDraft } from "@/lib/api/endpoints";
import type { SqlDraft } from "@/lib/api/types";
import { formatRelativeTime, truncateText } from "@/lib/format";
import { useAskHandoff } from "@/lib/handoff";
import { useDocumentTitle, useSchema, useSettings } from "@/lib/hooks";
import { allTables } from "@/lib/schema";
import { useWorkspace } from "@/lib/workspace";
import { DraftTurn } from "./DraftTurn";
import { EXAMPLE_PROMPTS, loadConversationId, loadLearningMode, storeConversationId, storeLearningMode, type ExamplePrompt } from "./storage";

const PROMPT_MAX = 2000;

type Action = { kind: "send"; prompt: string } | { kind: "regenerate"; draft: SqlDraft; feedback: string };
type Mode = "read_only" | "read_write";

function UserBubble({ text, pending = false }: { text: string; pending?: boolean }) {
  return (
    <div className="flex justify-end">
      <div className={cn("max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-accent px-3.5 py-2 text-sm text-accent-fg shadow-card", pending && "opacity-80")}>
        <span className="sr-only">You asked: </span>
        {text}
      </div>
    </div>
  );
}

function SchemaContext({ connectionId }: { connectionId: string }) {
  const schema = useSchema(connectionId);
  const tables = allTables(schema.data);
  return (
    <details className="group border-b border-line bg-surface">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2 text-xs text-muted hover:text-fg [&::-webkit-details-marker]:hidden">
        <ChevronDown className="h-3.5 w-3.5 -rotate-90 transition-transform group-open:rotate-0" aria-hidden="true" />
        <span className="font-medium">Schema context used</span>
        {schema.data && (
          <span className="text-subtle">
            {schema.data.table_count} tables · {schema.data.column_count} columns · version {schema.data.version}
          </span>
        )}
        <span className="ml-auto hidden items-center gap-1 text-subtle sm:inline-flex">
          <ShieldCheck className="h-3.5 w-3.5 text-success" aria-hidden="true" />
          Metadata only. No row data, no credentials.
        </span>
      </summary>
      <div className="max-h-64 overflow-y-auto border-t border-line px-4 py-3">
        {schema.isLoading ? (
          <LoadingBlock label="Loading schema…" />
        ) : schema.error ? (
          <ErrorBanner error={schema.error} title="Could not load the schema" onRetry={() => void schema.refetch()} />
        ) : tables.length === 0 ? (
          <p className="text-xs text-muted">The connected database has no tables in the visible schemas.</p>
        ) : (
          <>
            <p className="mb-2 text-xs text-muted">
              The model is given exactly this: table and column names, types, keys and foreign keys of the current snapshot. Every table and column it writes is checked against the same snapshot by the server.
            </p>
            <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {tables.map((table) => (
                <li key={table.qualified_name} className="rounded-md border border-line bg-canvas px-2.5 py-1.5">
                  <p className="font-mono text-xs font-semibold text-fg">{table.qualified_name}</p>
                  <ul className="mt-1 space-y-0.5">
                    {table.columns.map((column) => (
                      <li key={column.name} className="flex items-center gap-1.5 font-mono text-2xs">
                        <span className="inline-flex w-3 justify-center">
                          {column.is_primary_key ? <KeyRound className="h-2.5 w-2.5 text-warning" aria-label="Primary key" /> : column.is_foreign_key ? <Link2 className="h-2.5 w-2.5 text-info" aria-label="Foreign key" /> : null}
                        </span>
                        <span className="truncate text-fg">{column.name}</span>
                        <span className="ml-auto shrink-0 text-subtle">{column.type}</span>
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

export default function AskPage() {
  useDocumentTitle("Ask QueryFlow");
  const { workspace, connection, connectionId, connectionsLoading, connectionsError, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const handoff = useAskHandoff();
  const settings = useSettings();
  const schema = useSchema(connectionId);

  const scope = `${workspace.id}:${connectionId ?? ""}`;
  const [conversation, setConversation] = useState<{ scope: string; id: string | null }>(() => ({
    scope,
    id: connectionId && !handoff ? loadConversationId(workspace.id, connectionId) : null,
  }));
  // Switching workspace or connection switches to that scope's own thread.
  if (conversation.scope !== scope) {
    setConversation({ scope, id: connectionId ? loadConversationId(workspace.id, connectionId) : null });
  }
  const conversationId = conversation.scope === scope ? conversation.id : null;

  const [prompt, setPrompt] = useState(handoff?.prompt ?? "");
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
      // The list is newest first, so the last one seen per conversation is its opening prompt.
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
      storeConversationId(workspace.id, connectionId, id);
      editedSql.current.clear();
      setConversation({ scope, id });
    },
    [connectionId, scope, workspace.id],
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
    },
    onError: (_error, action) => {
      // Give the text back so nothing the user typed is lost.
      if (action.kind === "send") setPrompt((currentText) => (currentText.trim() === "" ? action.prompt : currentText));
    },
  });
  const busy = request.isPending;
  const pendingAction = busy ? request.variables : undefined;

  function send(text: string) {
    const clean = text.trim();
    if (!clean || busy || !connectionId) return;
    if (clean.length > PROMPT_MAX) {
      toast.error(`Prompts can be at most ${PROMPT_MAX} characters.`);
      return;
    }
    request.mutate({ kind: "send", prompt: clean });
  }

  function submitComposer() {
    if (!prompt.trim() || busy) return;
    send(prompt);
    setPrompt("");
  }

  function applyExample(example: ExamplePrompt) {
    if (example.needsWrite && can.edit) setMode("read_write");
    setPrompt(example.prompt);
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
    element.style.height = `${Math.min(200, Math.max(44, element.scrollHeight + 2))}px`;
  }, [prompt]);

  useEffect(() => {
    if (handoff) inputRef.current?.focus();
  }, [handoff]);

  if (!connectionId) {
    return (
      <div className="flex h-full items-center justify-center">
        {connectionsLoading ? (
          <LoadingBlock label="Loading connections…" />
        ) : connectionsError ? (
          <ErrorState error={connectionsError} title="Could not load connections" />
        ) : (
          <EmptyState
            icon={<Database />}
            title="No connection selected"
            description="Ask QueryFlow needs a connected database to ground its SQL in."
            action={
              <Link to="/connections" className="qf-link text-sm">
                Open Connections
              </Link>
            }
          />
        )}
      </div>
    );
  }

  const modelConfigured = settings.data?.model.configured;
  // The configured model can hand over to its fallback (daily quota); show who really answered last.
  const answeredBy = drafts.length > 0 ? (drafts[drafts.length - 1].model?.model ?? null) : null;
  const examples = EXAMPLE_PROMPTS.filter((example) => !example.needsWrite || can.edit);
  const showEmpty = drafts.length === 0 && !busy && !thread.isLoading && !(thread.error && !(isApiError(thread.error) && thread.error.status === 404));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-4 py-2.5">
        <div className="mr-auto min-w-0">
          <h1 className="flex items-center gap-2 text-base">
            <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />
            Ask QueryFlow
          </h1>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <span className="truncate">{connection?.display_name ?? "Connection"}</span>
            <Badge tone="info">PostgreSQL</Badge>
            {schema.data && <Badge>schema v{schema.data.version}</Badge>}
            {settings.data && (
              <span
                className="hidden text-subtle md:inline"
                title={`Configured model: ${settings.data.model.text_model}. Each answer names the model that actually produced it.`}
              >
                {answeredBy && answeredBy !== settings.data.model.text_model ? `${answeredBy} (answering for ${settings.data.model.text_model})` : `model: ${settings.data.model.text_model}`}
              </span>
            )}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={learningMode}
          onClick={() => {
            const next = !learningMode;
            setLearningMode(next);
            storeLearningMode(next);
          }}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors",
            learningMode ? "border-accent/40 bg-accent-soft text-accent" : "border-line-strong bg-surface text-muted hover:bg-sunken hover:text-fg",
          )}
          title="Learning mode explains every generated query clause by clause and shows all validation checks"
        >
          <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
          Learning mode {learningMode ? "on" : "off"}
        </button>
        <Dropdown
          align="right"
          label="Recent conversations"
          triggerClassName="inline-flex h-7 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-xs font-medium shadow-sm hover:bg-sunken"
          trigger={
            <>
              <History className="h-3.5 w-3.5" aria-hidden="true" />
              Recent
            </>
          }
          header={recentConversations.length === 0 ? <p className="px-3 py-2 text-xs text-muted">{recent.isLoading ? "Loading…" : recent.error ? "Could not load recent conversations." : "No earlier conversations on this connection."}</p> : undefined}
          menuClassName="w-80"
          items={recentConversations.map((group) => ({
            id: group.id,
            label: <span className="block max-w-[17rem] truncate">{truncateText(group.first.prompt, 70)}</span>,
            description: `${group.count} ${group.count === 1 ? "turn" : "turns"} · ${formatRelativeTime(group.latestAt)}`,
            selected: group.id === conversationId,
            onSelect: () => selectConversation(group.id),
          }))}
        />
        <Button size="sm" icon={<MessageSquarePlus />} disabled={busy || (!conversationId && drafts.length === 0)} onClick={() => selectConversation(null)}>
          New conversation
        </Button>
      </header>

      <SchemaContext connectionId={connectionId} />

      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={busy}>
        <div className="mx-auto w-full max-w-4xl space-y-4 px-4 py-5">
          {modelConfigured === false && (
            <div role="alert" className="rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm text-fg">
              The AI model is not configured on this server (MODEL_API_KEY is missing), so drafts cannot be generated. SQL Studio and the visual tools still work.
            </div>
          )}

          {thread.isLoading && <LoadingBlock label="Loading conversation…" />}
          {thread.error && !(isApiError(thread.error) && thread.error.status === 404) ? (
            <ErrorState error={thread.error} title="Could not load this conversation" onRetry={() => void thread.refetch()} />
          ) : null}

          {showEmpty && (
            <div className="py-6 text-center">
              <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
                <Sparkles className="h-5 w-5" />
              </div>
              <h2 className="text-lg">Ask a question about your data</h2>
              <p className="mx-auto mt-1 max-w-xl text-sm text-muted">
                Describe what you need in English or Bangla. QueryFlow drafts PostgreSQL grounded in your schema, shows how it understood you, and the server validates every statement before anything runs.
              </p>
              <ul className="mx-auto mt-5 grid max-w-2xl gap-2 text-left sm:grid-cols-2" aria-label="Example prompts">
                {examples.map((example) => (
                  <li key={example.prompt}>
                    <button
                      type="button"
                      onClick={() => applyExample(example)}
                      className="flex h-full w-full flex-col gap-1 rounded-lg border border-line bg-surface px-3 py-2.5 text-left shadow-card transition-colors hover:border-accent/50 hover:bg-accent-soft/40"
                    >
                      <span className="flex items-center gap-1.5">
                        <Badge tone={example.kind === "change" ? "warning" : example.kind === "clarify" ? "info" : example.kind === "bangla" ? "accent" : "success"}>
                          {example.kind === "change" ? "Change (approval)" : example.kind === "clarify" ? "Clarification" : example.kind === "bangla" ? "Bangla" : "Read"}
                        </Badge>
                      </span>
                      <span className="text-sm text-fg">{example.prompt}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {drafts.map((draft, index) => {
            const parent = draft.parent_draft_id ? drafts.find((d) => d.draft_id === draft.parent_draft_id) : undefined;
            const regenerated = !!parent && parent.prompt === draft.prompt && index > 0;
            return (
              <div key={draft.draft_id} className="space-y-3">
                {regenerated ? (
                  <p className="flex items-center gap-2 text-2xs font-medium uppercase tracking-wide text-subtle">
                    <span className="h-px flex-1 bg-line" aria-hidden="true" />
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    Regenerated answer
                    <span className="h-px flex-1 bg-line" aria-hidden="true" />
                  </p>
                ) : (
                  <UserBubble text={draft.prompt} />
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
              <div role="status" aria-live="polite" className="flex items-center gap-3 rounded-lg border border-line bg-raised px-4 py-3 shadow-card">
                <Spinner size="sm" />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-fg">{pendingAction.kind === "regenerate" ? "Writing a different draft…" : "Drafting SQL from your schema…"}</p>
                  <p className="text-xs text-muted">Reading the request, generating a candidate, then validating it against server policy. Nothing is executed.</p>
                </div>
              </div>
            </div>
          )}

          {request.isError && !busy && (
            <ErrorBanner
              error={request.error}
              title={request.variables?.kind === "regenerate" ? "Could not regenerate the draft" : "Could not create a draft"}
              onRetry={request.variables ? () => request.mutate(request.variables as Action) : undefined}
            />
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      <div className="border-t border-line bg-surface px-4 py-3">
        <form
          className="mx-auto w-full max-w-4xl"
          onSubmit={(e) => {
            e.preventDefault();
            submitComposer();
          }}
        >
          {drafts.length > 0 && (
            <div className="mb-2 flex gap-1.5 overflow-x-auto pb-0.5" aria-label="Example prompts">
              {examples.map((example) => (
                <button
                  key={example.prompt}
                  type="button"
                  onClick={() => applyExample(example)}
                  title={example.prompt}
                  className="shrink-0 rounded-full border border-line bg-canvas px-2.5 py-1 text-2xs font-medium text-muted transition-colors hover:border-accent/50 hover:text-fg"
                >
                  {example.label}
                </button>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2">
            <Textarea
              ref={inputRef}
              rows={1}
              aria-label={lastDraft?.status === "clarification_required" ? "Answer the question or ask something else" : "Ask a question about your data"}
              placeholder={
                lastDraft?.status === "clarification_required"
                  ? "Answer the question above, or ask something else…"
                  : drafts.length > 0
                    ? "Ask a follow-up, for example: only for the EEE department"
                    : "Ask in plain language, for example: Show the 10 students with the highest CGPA in CSE"
              }
              className="max-h-[200px] min-h-[44px] flex-1 resize-none"
              value={prompt}
              maxLength={PROMPT_MAX}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                // Enter sends; Shift+Enter adds a line. Never send while an IME (for example Bangla) is composing.
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submitComposer();
                }
              }}
            />
            <Button type="submit" variant="primary" icon={<SendHorizontal />} loading={busy} disabled={prompt.trim() === "" || modelConfigured === false} className="h-11">
              Send
            </Button>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-subtle">
            <span>
              <span className="qf-kbd">Enter</span> to send · <span className="qf-kbd">Shift</span> + <span className="qf-kbd">Enter</span> for a new line
            </span>
            {can.edit ? (
              <label className="inline-flex items-center gap-1.5">
                <span>Mode</span>
                <Select aria-label="Draft mode" wrapperClassName="w-52" className="h-7 py-0 text-xs" value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
                  <option value="read_only">Read only (SELECT)</option>
                  <option value="read_write">Allow change requests</option>
                </Select>
              </label>
            ) : (
              <span>Read only (your role is viewer)</span>
            )}
            {effectiveMode === "read_write" && <span className="text-warning">Changes are drafted for approval and never run directly.</span>}
            {prompt.length > PROMPT_MAX - 200 && (
              <span className={cn("ml-auto tabular-nums", prompt.length >= PROMPT_MAX && "text-danger")}>
                {prompt.length} / {PROMPT_MAX}
              </span>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
