// SQL Studio (plan 3.2): editor tabs, schema sidebar, Monaco editor with live server-side validation,
// read-only execution, EXPLAIN, AI explanation, saved queries and the mutation -> approval hand-off.
// The browser never decides whether SQL is safe: Run is offered only for text the server has answered "allowed" for,
// and /sql/execute validates again on the server.
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlignLeft, Bookmark, ChevronDown, Database, GitBranch, PanelLeftClose, PanelLeftOpen, Play, Save, ShieldCheck, ShieldAlert, Sparkles } from "lucide-react";
import {
  Button,
  Dropdown,
  EmptyState,
  ErrorState,
  IconButton,
  LoadingBlock,
  SchemaTree,
  Select,
  SqlEditor,
  cn,
  useToast,
  type SqlEditorHandle,
} from "@/components";
import { isApiError, type ApiError } from "@/lib/api/client";
import { executeSql, explainSql, explainSqlText, formatSql, getSavedQuery, getSqlDraft, updateSavedQuery, validateSql } from "@/lib/api/endpoints";
import type { Approval, ExecuteSource, PolicyResult, SavedQuery } from "@/lib/api/types";
import { formatDuration, pluralize } from "@/lib/format";
import { useAuth } from "@/lib/auth";
import { useStudioHandoff } from "@/lib/handoff";
import { useDebouncedValue, useDocumentTitle, useRefreshSchema, useSchema } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";
import { EditorTabs } from "./EditorTabs";
import { policyMarkers } from "./markers";
import { errorToMessage, isAbortError, makeMessage, policyOf, type MessageAction, type MessageInput } from "./messages";
import { MutationRequestDialog } from "./MutationRequestDialog";
import { ResultsPanel } from "./ResultsPanel";
import { SaveQueryModal, SavedQueriesDrawer, savedQueriesKey } from "./SavedQueries";
import { EMPTY_RUNTIME, isDefaultTitle, useStudioTabs, type ResultPanel, type StudioTab, type TabRuntime } from "./state";
import { ValidationStrip } from "./ValidationStrip";

/** SQL arriving from another page or the URL. It is only ever loaded into a tab and validated; see `autoRun`. */
type Incoming =
  | { kind: "sql"; sql: string; title?: string; draftId?: string; savedQueryId?: string; autoRun?: boolean; source?: ExecuteSource; origin: string }
  | { kind: "draft"; draftId: string }
  | { kind: "saved"; savedQueryId: string };

const SPLIT_KEY = "qf.sql-studio.split";
const SCHEMA_OPEN_KEY = "qf.sql-studio.schemaOpen";
const MAX_MESSAGES = 100;
const MAX_URL_SQL_CHARS = 20_000;
const TOOL_TRIGGER = "h-7 gap-1.5 border border-line-strong bg-surface px-2.5 text-xs font-medium text-fg shadow-sm hover:bg-sunken";

function readNumber(key: string, fallback: number): number {
  try {
    const value = Number(window.localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : fallback;
  } catch {
    return fallback;
  }
}

function readSchemaOpen(): boolean {
  try {
    const stored = window.localStorage.getItem(SCHEMA_OPEN_KEY);
    if (stored === "1") return true;
    if (stored === "0") return false;
  } catch {
    // fall through to the width-based default
  }
  return window.innerWidth >= 1024;
}

function store(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // preference only
  }
}

export default function SqlStudioPage() {
  useDocumentTitle("SQL Studio");
  const { workspace, connectionId, connectionsLoading, connectionsError } = useWorkspace();
  const { user } = useAuth();
  const navigate = useNavigate();
  const handoff = useStudioHandoff();
  const [searchParams] = useSearchParams();

  // Captured once per visit; consumed by the workbench after it mounts.
  const incoming = useRef<Incoming | null>(null);
  const captured = useRef(false);
  if (!captured.current) {
    captured.current = true;
    const urlSql = searchParams.get("sql");
    const urlDraft = searchParams.get("draft") ?? searchParams.get("draft_id");
    const urlSaved = searchParams.get("saved");
    if (handoff) {
      incoming.current = {
        kind: "sql",
        sql: handoff.sql,
        title: handoff.title,
        draftId: handoff.draftId,
        savedQueryId: handoff.savedQueryId,
        autoRun: handoff.autoRun,
        source: handoff.source,
        origin: handoff.title ?? "another page",
      };
    } else if (urlDraft) {
      incoming.current = { kind: "draft", draftId: urlDraft };
    } else if (urlSaved) {
      incoming.current = { kind: "saved", savedQueryId: urlSaved };
    } else if (urlSql && urlSql.trim()) {
      // SQL from a link is untrusted text: loaded for review, never auto-run.
      incoming.current = { kind: "sql", sql: urlSql.slice(0, MAX_URL_SQL_CHARS), origin: "a link" };
    }
  }

  // Drop ?sql= / ?draft= / ?saved= from the address bar so a reload does not replay them.
  const hasParams = searchParams.has("sql") || searchParams.has("draft") || searchParams.has("draft_id") || searchParams.has("saved");
  useEffect(() => {
    if (hasParams) navigate("/studio", { replace: true });
  }, [hasParams, navigate]);

  if (!connectionId) {
    if (connectionsLoading) return <LoadingBlock label="Loading connections…" className="h-full" />;
    if (connectionsError) return <ErrorState error={connectionsError} title="Could not load connections" className="h-full" />;
    return (
      <EmptyState
        className="h-full"
        icon={<Database />}
        title="No database connection"
        description="SQL Studio needs a connection to validate and run SQL against. A workspace admin can add one of the preconfigured targets."
        action={
          <Link to="/connections" className="qf-link text-sm">
            Go to Connections
          </Link>
        }
      />
    );
  }

  return <Workbench key={`${user?.id ?? ""}.${workspace.id}`}connectionId={connectionId} incoming={incoming} />;
}

function Workbench({ connectionId, incoming }: { connectionId: string; incoming: MutableRefObject<Incoming | null> }) {
  const { workspace, connection, can } = useWorkspace();
  const toast = useToast();
  const queryClient = useQueryClient();
  const schema = useSchema(connectionId);
  const refreshSchema = useRefreshSchema();
  // Tabs are stored per workspace and per signed-in user, so another account on this browser never sees them.
  const { user } = useAuth();
  const tabsApi = useStudioTabs(user ? `${user.id}.${workspace.id}` : workspace.id);
  const { tabs, activeId, activeTab } = tabsApi;
  const sql = activeTab.sql;

  const editorRef = useRef<SqlEditorHandle | null>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const editorBoxRef = useRef<HTMLDivElement>(null);

  const [runtime, setRuntime] = useState<Record<string, TabRuntime>>({});
  const [schemaOpen, setSchemaOpen] = useState(readSchemaOpen);
  const [split, setSplit] = useState(() => Math.min(75, Math.max(15, readNumber(SPLIT_KEY, 42))));
  const [detailsOpen, setDetailsOpen] = useState<"auto" | boolean>("auto");
  const [maxRows, setMaxRows] = useState<number | null>(null);
  const [savedOpen, setSavedOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [mutation, setMutation] = useState<{ tabId: string; sql: string; draftId?: string } | null>(null);

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const closedRef = useRef(new Set<string>());
  const validateCtrl = useRef<Record<string, AbortController | undefined>>({});
  const runCtrl = useRef<Record<string, AbortController | undefined>>({});
  const pendingAutoRun = useRef<{ tabId: string; sql: string } | null>(null);

  const rt = runtime[activeId] ?? EMPTY_RUNTIME;

  const patch = useCallback((tabId: string, update: Partial<TabRuntime> | ((prev: TabRuntime) => Partial<TabRuntime>)) => {
    if (closedRef.current.has(tabId)) return;
    setRuntime((prev) => {
      const current = prev[tabId] ?? EMPTY_RUNTIME;
      const next = typeof update === "function" ? update(current) : update;
      return { ...prev, [tabId]: { ...current, ...next } };
    });
  }, []);

  const pushMessage = useCallback(
    (tabId: string, input: MessageInput, showPanel = false) => {
      patch(tabId, (prev) => {
        const panel: ResultPanel = showPanel ? "messages" : prev.panel;
        const visible = panel === "messages" && activeIdRef.current === tabId;
        return { messages: [makeMessage(input), ...prev.messages].slice(0, MAX_MESSAGES), unread: visible ? 0 : prev.unread + 1, panel };
      });
    },
    [patch],
  );

  // ---- validation (server-side, live) ------------------------------------------------------------

  const validateTab = useCallback(
    async (tabId: string, text: string): Promise<PolicyResult | null> => {
      validateCtrl.current[tabId]?.abort();
      if (!text.trim()) {
        patch(tabId, { policy: null, validatedSql: null, validating: false, validateError: null });
        return null;
      }
      const ctrl = new AbortController();
      validateCtrl.current[tabId] = ctrl;
      patch(tabId, { validating: true });
      try {
        const policy = await validateSql({ connection_id: connectionId, sql: text, mode: "read_write" }, ctrl.signal);
        if (ctrl.signal.aborted) return null;
        patch(tabId, { policy, validatedSql: text, validating: false, validateError: null });
        return policy;
      } catch (error) {
        if (ctrl.signal.aborted || isAbortError(error)) return null;
        patch(tabId, { policy: null, validatedSql: null, validating: false, validateError: error });
        return null;
      }
    },
    [connectionId, patch],
  );

  // Results belong to the connection they were read from.
  const firstConnection = useRef(connectionId);
  useEffect(() => {
    if (firstConnection.current === connectionId) return;
    firstConnection.current = connectionId;
    for (const ctrl of Object.values(runCtrl.current)) ctrl?.abort();
    setRuntime({});
  }, [connectionId]);

  const live = useMemo(() => ({ tabId: activeId, sql }), [activeId, sql]);
  const debounced = useDebouncedValue(live, 450);
  const schemaVersion = schema.data?.version ?? null;
  useEffect(() => {
    void validateTab(debounced.tabId, debounced.sql);
  }, [debounced, validateTab, schemaVersion]);

  useEffect(() => {
    const validating = validateCtrl.current;
    const running = runCtrl.current;
    return () => {
      for (const ctrl of Object.values(validating)) ctrl?.abort();
      for (const ctrl of Object.values(running)) ctrl?.abort();
    };
  }, []);

  const empty = sql.trim() === "";
  const fresh = !empty && rt.policy !== null && rt.validatedSql === sql && !rt.validating;
  const status = fresh && rt.policy ? rt.policy.status : null;
  const statementType = fresh && rt.policy ? rt.policy.statement_type : null;
  const markers = useMemo(() => (fresh ? policyMarkers(rt.policy, sql) : []), [fresh, rt.policy, sql]);
  const expanded = detailsOpen === "auto" ? status === "denied" : detailsOpen;

  // ---- actions ----------------------------------------------------------------------------------

  function attribution(tab: StudioTab, text: string): { source: ExecuteSource; draftId: string | null } {
    if (tab.savedQueryId && tab.savedSql === text) return { source: "saved_query", draftId: null };
    if (tab.originSql === text) return { source: tab.source ?? "studio", draftId: tab.draftId ?? null };
    return { source: "studio", draftId: null };
  }

  const openMutation = useCallback(
    (tabId: string, text: string) => {
      if (!can.edit) {
        pushMessage(tabId, { level: "warning", title: "Not run: this statement changes data", body: "Your workspace role cannot request data changes. Editors and above can send a change for approval.", sql: text }, true);
        return;
      }
      const tab = tabsRef.current.find((t) => t.id === tabId);
      setMutation({ tabId, sql: text, draftId: tab && tab.originSql === text ? tab.draftId : undefined });
    },
    [can.edit, pushMessage],
  );

  const runExplain = useCallback(
    async (tabId: string, text: string, analyze: boolean) => {
      patch(tabId, { explaining: true, planError: null, panel: "plan" });
      try {
        const plan = await explainSql({ connection_id: connectionId, sql: text, analyze });
        patch(tabId, { explaining: false, plan, planSql: text });
        pushMessage(tabId, {
          level: "success",
          title: analyze ? "EXPLAIN ANALYZE finished" : "EXPLAIN finished",
          body: `${pluralize(plan.hints.length, "hint")} · ${formatDuration(plan.duration_ms)}${analyze ? " · the query was executed to measure it" : " · the query was not executed"}`,
          runId: plan.run_id,
        });
      } catch (error) {
        patch(tabId, { explaining: false, planError: error, plan: null, planSql: null });
        pushMessage(tabId, errorToMessage(error, "Explain plan failed", text));
      }
      void queryClient.invalidateQueries({ queryKey: ["history", workspace.id] });
    },
    [connectionId, patch, pushMessage, queryClient, workspace.id],
  );

  const run = useCallback(
    async (tabId: string, text: string) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      const current = runtimeRef.current[tabId] ?? EMPTY_RUNTIME;
      if (!tab || !text.trim() || current.running) return;
      const whole = text === tab.sql;

      // 1. The server decides. Reuse its answer only if it is for exactly this text.
      let policy: PolicyResult | null;
      if (whole && current.policy && current.validatedSql === text && !current.validating) {
        policy = current.policy;
      } else if (whole) {
        policy = await validateTab(tabId, text);
        if (!policy) return; // empty text, superseded, or the failure is shown in the validation strip
      } else {
        try {
          policy = await validateSql({ connection_id: connectionId, sql: text, mode: "read_write" });
        } catch (error) {
          pushMessage(tabId, errorToMessage(error, "Could not validate the selection", text), true);
          return;
        }
      }

      if (policy.status === "denied") {
        pushMessage(
          tabId,
          {
            level: "error",
            title: whole ? "Not run: denied by server policy" : "Selection not run: denied by server policy",
            body: policy.violations[0]?.message ?? "The policy gate denied this statement.",
            lines: policy.violations.slice(1).map((v) => v.message),
            code: policy.violations[0]?.code ?? "POLICY_DENIED",
            sql: text,
            action: whole ? "validation_details" : undefined,
          },
          !whole,
        );
        if (whole) setDetailsOpen(true);
        return;
      }
      if (policy.status === "requires_approval") {
        openMutation(tabId, text);
        return;
      }
      if (policy.statement_type === "explain") {
        // /sql/execute refuses EXPLAIN; the dedicated endpoint runs it with the same safeguards.
        await runExplain(tabId, text, /^\s*explain\s*(\(([^)]*\banalyze\b[^)]*)\)|\s+analyze\b)/i.test(text));
        return;
      }

      // 2. Execute (the server validates once more, with the read-only role).
      runCtrl.current[tabId]?.abort();
      const ctrl = new AbortController();
      runCtrl.current[tabId] = ctrl;
      const { source, draftId } = attribution(tab, text);
      patch(tabId, { running: true, runError: null, panel: "results" });
      try {
        const result = await executeSql({ connection_id: connectionId, sql: text, source, draft_id: draftId, max_rows: maxRows }, ctrl.signal);
        if (ctrl.signal.aborted) return;
        patch(tabId, { running: false, result, resultSql: text, runError: null });
        pushMessage(tabId, {
          level: result.truncated ? "warning" : "success",
          title: `Returned ${pluralize(result.row_count, "row")} in ${formatDuration(result.duration_ms)}`,
          body: result.truncated
            ? `The result was cut at the server's ${result.truncation_reason === "byte_limit" ? "size" : "row"} limit; more rows exist. Add a tighter WHERE or LIMIT to see specific rows.`
            : whole
              ? undefined
              : "Ran the selected text only.",
          runId: result.run_id,
          sql: whole ? undefined : text,
        });
      } catch (error) {
        if (ctrl.signal.aborted || isAbortError(error)) {
          patch(tabId, { running: false });
          pushMessage(tabId, { level: "info", title: "Stopped waiting for the result", body: "The request was abandoned in the browser. The server ends the statement itself when it reaches its timeout; a read query changes nothing." });
          return;
        }
        if (isApiError(error) && error.code === "APPROVAL_REQUIRED") {
          patch(tabId, { running: false });
          openMutation(tabId, text);
          return;
        }
        patch(tabId, { running: false, runError: error, result: null, resultSql: text });
        const serverPolicy = policyOf(error);
        if (serverPolicy && whole) patch(tabId, { policy: serverPolicy, validatedSql: text });
        pushMessage(tabId, errorToMessage(error, "Run failed", text));
      } finally {
        if (runCtrl.current[tabId] === ctrl) runCtrl.current[tabId] = undefined;
        void queryClient.invalidateQueries({ queryKey: ["history", workspace.id] });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [connectionId, maxRows, openMutation, patch, pushMessage, queryClient, runExplain, validateTab, workspace.id],
  );

  // Handoff auto-run: only after the server has answered "allowed" for exactly the handed-over text.
  useEffect(() => {
    const pending = pendingAutoRun.current;
    if (!pending) return;
    const state = runtime[pending.tabId];
    if (!state || state.validating || state.validatedSql !== pending.sql || !state.policy) {
      if (state?.validateError) pendingAutoRun.current = null;
      return;
    }
    pendingAutoRun.current = null;
    const tab = tabsRef.current.find((t) => t.id === pending.tabId);
    if (!tab || tab.sql !== pending.sql) return;
    if (state.policy.status === "allowed" && state.policy.statement_type === "select") void run(pending.tabId, pending.sql);
    else pushMessage(pending.tabId, { level: "info", title: "Not run automatically", body: "The server did not answer \"allowed\" for this statement, so it was only loaded into the editor. Review the validation result." });
  }, [runtime, run, pushMessage]);

  const explainWithAi = useCallback(
    async (tabId: string, text: string, language: "en" | "bn") => {
      patch(tabId, { aiLoading: true, aiError: null, panel: "explanation" });
      try {
        const explanation = await explainSqlText({ connection_id: connectionId, sql: text, language });
        patch(tabId, { aiLoading: false, explanation, explanationSql: text });
      } catch (error) {
        patch(tabId, { aiLoading: false, aiError: error, explanation: null, explanationSql: null });
        pushMessage(tabId, errorToMessage(error, "AI explanation failed", text));
      }
    },
    [connectionId, patch, pushMessage],
  );

  const format = useMutation<string, ApiError, { tabId: string; text: string }>({
    mutationFn: async ({ text }) => (await formatSql(text)).sql,
    onSuccess: (formatted, { tabId, text }) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab || tab.sql !== text) return; // edited while formatting: keep the user's text
      if (formatted === text) toast.info("Already formatted.");
      else tabsApi.updateTab(tabId, { sql: formatted });
    },
    onError: (error, { tabId, text }) => {
      toast.error(error);
      pushMessage(tabId, errorToMessage(error, "Format failed", text));
    },
  });

  const saveChanges = useMutation<SavedQuery, ApiError, { tab: StudioTab; text: string }>({
    mutationFn: ({ tab, text }) => updateSavedQuery(tab.savedQueryId as string, { sql_text: text }),
    onSuccess: (query, { tab, text }) => {
      tabsApi.updateTab(tab.id, { savedSql: text });
      void queryClient.invalidateQueries({ queryKey: savedQueriesKey(workspace.id) });
      toast.success(`Saved changes to "${query.name}".`);
    },
    onError: (error, { tab }) => {
      if (error.code === "NOT_FOUND") {
        tabsApi.updateTab(tab.id, { savedQueryId: undefined, savedSql: undefined });
        toast.error("That saved query no longer exists. Use Save to store this SQL as a new query.");
      } else toast.error(error);
    },
  });

  function openSaved(query: SavedQuery) {
    const existing = tabsRef.current.find((t) => t.savedQueryId === query.id);
    if (existing) {
      tabsApi.setActive(existing.id);
      if (existing.sql !== query.sql_text) toast.info(`"${query.name}" is already open with edits; showing that tab.`);
    } else {
      const id = tabsApi.addTab({ title: query.name, sql: query.sql_text, savedQueryId: query.id, savedSql: query.sql_text });
      if (!id) {
        toast.error("Tab limit reached. Close a tab, then open the saved query again.");
        return;
      }
    }
    setSavedOpen(false);
  }

  function addIncomingTab(init: Partial<Omit<StudioTab, "id">>, origin: string): string | null {
    const id = tabsApi.addTab(init);
    if (!id) {
      toast.error("Tab limit reached. Close a tab to load the incoming SQL.");
      return null;
    }
    pushMessage(id, { level: "info", title: `SQL loaded from ${origin}`, body: "It is validated again by the server here, and nothing runs until the server allows it. Statements that change data always go through approval." });
    return id;
  }

  // Consume SQL handed over from Ask, History, the Query Builder or the URL (once).
  useEffect(() => {
    const item = incoming.current;
    if (!item) return;
    incoming.current = null;
    if (item.kind === "sql") {
      // The sender states where the SQL came from; a title is only a label and is never interpreted.
      const source: ExecuteSource | undefined = item.source ?? (item.draftId ? "ask" : undefined);
      if (item.savedQueryId) {
        const id = addIncomingTab({ title: item.title, sql: item.sql, savedQueryId: item.savedQueryId, savedSql: item.sql }, item.origin);
        if (id && item.autoRun) pendingAutoRun.current = { tabId: id, sql: item.sql };
        return;
      }
      const id = addIncomingTab({ title: item.title, sql: item.sql, draftId: item.draftId, originSql: item.sql, source }, item.origin);
      if (id && item.autoRun) pendingAutoRun.current = { tabId: id, sql: item.sql };
    } else if (item.kind === "draft") {
      getSqlDraft(item.draftId)
        .then((draft) => {
          const text = draft.sql ?? draft.candidate_sql;
          if (!text) {
            toast.error("That AI draft has no SQL to open.");
            return;
          }
          addIncomingTab({ title: draft.prompt.slice(0, 60) || "AI draft", sql: text, draftId: draft.draft_id, originSql: text, source: "ask" }, "an AI draft");
        })
        .catch((error: unknown) => toast.error(error));
    } else {
      getSavedQuery(item.savedQueryId)
        .then((query) => openSaved(query))
        .catch((error: unknown) => toast.error(error));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function closeTab(id: string) {
    const tab = tabsRef.current.find((t) => t.id === id);
    if (!tab) return;
    const unsaved = tab.sql.trim() !== "" && (tab.savedQueryId === undefined || tab.savedSql !== tab.sql);
    if (unsaved && !window.confirm(`Close "${tab.title}"? Its SQL text is not saved as a query and will be discarded.`)) return;
    closedRef.current.add(id);
    validateCtrl.current[id]?.abort();
    runCtrl.current[id]?.abort();
    setRuntime((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    tabsApi.closeTab(id);
  }

  function setPanel(panel: ResultPanel) {
    patch(activeId, panel === "messages" ? { panel, unread: 0 } : { panel });
  }

  function refreshAndRevalidate() {
    refreshSchema.mutate(connectionId, {
      onSuccess: (result) => {
        toast.success(result.changed ? `Schema refreshed to version ${result.snapshot.version}.` : "Schema is up to date.");
        const tab = tabsRef.current.find((t) => t.id === activeIdRef.current);
        if (tab) void validateTab(tab.id, tab.sql);
      },
      onError: (error) => toast.error(error),
    });
  }

  function onAction(action: MessageAction, text?: string) {
    if (action === "refresh_schema") refreshAndRevalidate();
    else if (action === "request_approval") openMutation(activeId, text ?? sql);
    else setDetailsOpen(true);
  }

  function onRequested(approval: Approval) {
    const tabId = mutation?.tabId ?? activeId;
    setMutation(null);
    toast.success("Approval request sent. Nothing has been changed yet.");
    pushMessage(
      tabId,
      {
        level: "success",
        title: `Approval requested: ${approval.statement_type.toUpperCase()} on ${approval.target_table}`,
        body: "The request is waiting for an admin or owner under Approvals. Nothing is written until it is approved; the server validates it again at that point.",
        sql: approval.sql,
      },
      true,
    );
  }

  // ---- split resize ---------------------------------------------------------------------------------

  function setSplitClamped(value: number) {
    const next = Math.min(75, Math.max(15, Math.round(value)));
    setSplit(next);
    store(SPLIT_KEY, String(next));
  }

  function onResizeStart(event: ReactPointerEvent<HTMLDivElement>) {
    const column = columnRef.current;
    const box = editorBoxRef.current;
    if (!column || !box) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    handle.focus(); // preventDefault() above suppresses the default focus; keep arrow-key resizing available after a click
    const top = box.getBoundingClientRect().top;
    const height = column.getBoundingClientRect().height;
    const move = (e: PointerEvent) => setSplitClamped(((e.clientY - top) / height) * 100);
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  }

  // ---- render ---------------------------------------------------------------------------------------

  const busyIds = useMemo(() => new Set(Object.entries(runtime).filter(([, r]) => r.running || r.explaining).map(([id]) => id)), [runtime]);
  const isMutation = status === "requires_approval";
  const canRun = status === "allowed" && !rt.running;
  const canExplain = status === "allowed" && (statementType === "select" || statementType === "explain") && !rt.explaining;
  const dirtySaved = activeTab.savedQueryId !== undefined && activeTab.savedSql !== sql;
  const runTitle = empty
    ? "Write a statement first"
    : rt.validateError
      ? "Validation failed; retry it before running"
      : !fresh
        ? "Waiting for the server's validation result"
        : status === "denied"
          ? "Denied by server policy; see the validation details"
          : rt.running
            ? "A query is already running in this tab"
            : "Run on the read-only connection (Ctrl/Cmd+Enter; runs the selection if there is one)";
  const exportName = (isDefaultTitle(activeTab.title) ? "query-result" : activeTab.title.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase()) || "query-result";

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Editor tabs */}
      <div className="flex shrink-0 items-end gap-2 border-b border-line bg-sunken pr-2">
        <IconButton
          size="sm"
          className="mb-1 ml-1"
          label={schemaOpen ? "Hide schema sidebar" : "Show schema sidebar"}
          aria-expanded={schemaOpen}
          aria-controls="studio-schema"
          onClick={() => {
            store(SCHEMA_OPEN_KEY, schemaOpen ? "0" : "1");
            setSchemaOpen(!schemaOpen);
          }}
        >
          {schemaOpen ? <PanelLeftClose aria-hidden="true" /> : <PanelLeftOpen aria-hidden="true" />}
        </IconButton>
        <EditorTabs
          tabs={tabs}
          activeId={activeId}
          canAdd={tabsApi.canAdd}
          busyIds={busyIds}
          onSelect={tabsApi.setActive}
          onAdd={() => {
            tabsApi.addTab();
            window.requestAnimationFrame(() => editorRef.current?.focus());
          }}
          onClose={closeTab}
          onRename={tabsApi.renameTab}
        />
        <Button size="sm" variant="ghost" className="mb-1" icon={<Bookmark />} onClick={() => setSavedOpen(true)}>
          Saved queries
        </Button>
      </div>

      <div className="relative flex min-h-0 flex-1">
        {schemaOpen && (
          <aside id="studio-schema" aria-label="Schema" className="absolute inset-y-0 left-0 z-20 flex w-64 flex-col border-r border-line bg-surface shadow-pop lg:static lg:z-auto lg:shrink-0 lg:shadow-none">
            <div className="min-h-0 flex-1">
              <SchemaTree
                snapshot={schema.data}
                loading={schema.isLoading}
                error={schema.error}
                onInsertText={(text) => editorRef.current?.insertText(text)}
                onRefresh={refreshAndRevalidate}
                refreshing={refreshSchema.isPending}
              />
            </div>
            <p className="shrink-0 border-t border-line px-3 py-1.5 text-2xs text-subtle">
              Double-click a table or column to insert it at the cursor. {connection ? `Connection: ${connection.display_name}.` : ""}
            </p>
          </aside>
        )}

        <div ref={columnRef} className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* Toolbar */}
          <div role="toolbar" aria-label="Editor actions" className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line bg-surface px-2 py-1.5">
            {isMutation ? (
              <Button size="sm" variant="primary" icon={<ShieldAlert />} disabled={!can.edit} title={can.edit ? "This statement changes data: preview it and send it for approval" : "Your role cannot request data changes"} onClick={() => openMutation(activeId, sql)}>
                Request approval
              </Button>
            ) : (
              <Button size="sm" variant="primary" icon={<Play />} loading={rt.running} disabled={!canRun} title={runTitle} onClick={() => void run(activeId, editorRef.current?.getSelectionOrValue() ?? sql)}>
                Run
              </Button>
            )}
            <Button size="sm" icon={<ShieldCheck />} disabled={empty} loading={rt.validating} title="Ask the server to validate the statement now" onClick={() => { setDetailsOpen(true); void validateTab(activeId, sql); }}>
              Validate
            </Button>
            <Dropdown
              label="Explain plan"
              disabled={!canExplain}
              triggerClassName={TOOL_TRIGGER}
              trigger={
                <>
                  <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                  Explain plan
                  <ChevronDown className="h-3 w-3 text-subtle" aria-hidden="true" />
                </>
              }
              items={[
                { id: "explain", label: "Explain", description: "Show the estimated plan. The query is not executed.", onSelect: () => void runExplain(activeId, sql, false) },
                { id: "analyze", label: "Explain analyze", description: "Execute the SELECT (read-only, with the usual limits) to measure real timings.", onSelect: () => void runExplain(activeId, sql, true) },
              ]}
            />
            <Dropdown
              label="Explain with AI"
              disabled={empty || rt.aiLoading}
              triggerClassName={TOOL_TRIGGER}
              trigger={
                <>
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  Explain with AI
                  <ChevronDown className="h-3 w-3 text-subtle" aria-hidden="true" />
                </>
              }
              items={[
                { id: "en", label: "Explain in English", description: "Plain-language description of what the statement does.", onSelect: () => void explainWithAi(activeId, sql, "en") },
                { id: "bn", label: "Explain in Bangla (বাংলা)", description: "The same explanation written in Bangla.", onSelect: () => void explainWithAi(activeId, sql, "bn") },
              ]}
            />
            <Button size="sm" icon={<AlignLeft />} disabled={empty} loading={format.isPending} title="Format SQL (Shift+Alt+F). Formatting never implies the statement is allowed." onClick={() => format.mutate({ tabId: activeId, text: sql })}>
              Format
            </Button>
            {activeTab.savedQueryId ? (
              <Dropdown
                label="Save"
                disabled={!can.edit || empty || saveChanges.isPending}
                triggerClassName={TOOL_TRIGGER}
                trigger={
                  <>
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    Save
                    <ChevronDown className="h-3 w-3 text-subtle" aria-hidden="true" />
                  </>
                }
                items={[
                  { id: "save", label: "Save changes", description: dirtySaved ? `Update "${activeTab.title}" with the SQL in the editor.` : "No changes since the last save.", disabled: !dirtySaved, onSelect: () => saveChanges.mutate({ tab: activeTab, text: sql }) },
                  { id: "save-as", label: "Save as new…", description: "Keep the original and store this SQL under a new name.", onSelect: () => setSaveOpen(true) },
                ]}
              />
            ) : (
              <Button size="sm" icon={<Save />} disabled={!can.edit || empty} title={can.edit ? "Save this SQL as a named query for the workspace" : "Editors and above can save queries"} onClick={() => setSaveOpen(true)}>
                Save
              </Button>
            )}
            <div className="ml-auto flex items-center gap-2">
              <label htmlFor="studio-max-rows" className="hidden text-xs text-muted sm:block">
                Rows
              </label>
              <Select
                id="studio-max-rows"
                aria-label="Maximum rows to return"
                title="Lower the row cap for this tab's runs. The server's own limit always applies and cannot be raised here."
                wrapperClassName="w-32"
                className="h-7 py-0 text-xs"
                value={maxRows ?? ""}
                onChange={(e) => setMaxRows(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">Server limit</option>
                {[10, 50, 100].map((n) => (
                  <option key={n} value={n}>
                    Up to {n}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          {/* Editor */}
          <div
            ref={editorBoxRef}
            id="studio-editor-panel"
            role="tabpanel"
            aria-labelledby={`studio-tab-${activeId}`}
            className="min-h-[90px] shrink grow-0 bg-surface"
            style={{ flexBasis: `${split}%` }}
          >
            <SqlEditor
              key={activeId}
              value={sql}
              onChange={(value) => tabsApi.updateTab(activeId, { sql: value })}
              snapshot={schema.data}
              markers={markers}
              editorRef={editorRef}
              onRun={(text) => void run(activeId, text)}
              onFormat={() => {
                if (!empty && !format.isPending) format.mutate({ tabId: activeId, text: sql });
              }}
              ariaLabel={`SQL editor, ${activeTab.title}`}
            />
          </div>

          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize editor and results"
            aria-valuemin={15}
            aria-valuemax={75}
            aria-valuenow={split}
            tabIndex={0}
            onPointerDown={onResizeStart}
            onKeyDown={(event) => {
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setSplitClamped(split - 4);
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setSplitClamped(split + 4);
              }
            }}
            className={cn("group flex h-1.5 shrink-0 cursor-row-resize touch-none items-center justify-center bg-line/60 hover:bg-accent/40 focus-visible:bg-accent/60")}
          >
            <span className="h-0.5 w-8 rounded-full bg-line-strong group-hover:bg-accent" aria-hidden="true" />
          </div>

          <ValidationStrip
            policy={rt.policy}
            pending={!empty && !fresh && !rt.validateError}
            empty={empty}
            error={rt.validateError}
            expanded={expanded}
            canRequestApproval={can.edit}
            onToggle={() => setDetailsOpen(!expanded)}
            onRetry={() => void validateTab(activeId, sql)}
            onRequestApproval={() => openMutation(activeId, sql)}
          />

          <div className="min-h-[110px] flex-1 border-t border-line">
            <ResultsPanel
              runtime={rt}
              currentSql={sql}
              exportName={exportName}
              canRequestApproval={can.edit}
              onPanelChange={setPanel}
              onCancelRun={() => runCtrl.current[activeId]?.abort()}
              onClearMessages={() => patch(activeId, { messages: [], unread: 0 })}
              onAction={onAction}
            />
          </div>
        </div>
      </div>

      <SavedQueriesDrawer
        open={savedOpen}
        onClose={() => setSavedOpen(false)}
        onOpen={openSaved}
        onChanged={(query) => tabsApi.updateWhere((t) => t.savedQueryId === query.id, { title: query.name })}
        onDeleted={(id) => tabsApi.updateWhere((t) => t.savedQueryId === id, { savedQueryId: undefined, savedSql: undefined })}
      />

      <SaveQueryModal
        open={saveOpen}
        mode="create"
        sql={sql}
        defaultName={isDefaultTitle(activeTab.title) || activeTab.savedQueryId ? "" : activeTab.title}
        onClose={() => setSaveOpen(false)}
        onSaved={(query) => {
          setSaveOpen(false);
          tabsApi.updateTab(activeId, { title: query.name, savedQueryId: query.id, savedSql: query.sql_text });
        }}
      />

      <MutationRequestDialog
        sql={mutation?.sql ?? null}
        workspaceId={workspace.id}
        connectionId={connectionId}
        draftId={mutation?.draftId}
        onClose={() => setMutation(null)}
        onRequested={onRequested}
        onError={(error, stage) => {
          if (mutation) pushMessage(mutation.tabId, errorToMessage(error, stage === "preview" ? "Change preview failed" : "Approval request failed", mutation.sql));
        }}
      />
    </div>
  );
}
