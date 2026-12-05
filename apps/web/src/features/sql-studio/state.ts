// Editor tab state for SQL Studio. Tabs are persisted per workspace in localStorage and hold SQL text and
// labels only: never results, validation output or anything secret.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExecuteResult, ExplainResult, ExecuteSource, PolicyResult, SqlExplanation } from "@/lib/api/types";
import type { StudioMessage } from "./messages";

export interface StudioTab {
  id: string;
  title: string;
  sql: string;
  /** Saved query this tab was opened from / saved to, and the text last saved. */
  savedQueryId?: string;
  savedSql?: string;
  /** AI draft this SQL came from, and the text exactly as it arrived (for run attribution). */
  draftId?: string;
  originSql?: string;
  source?: ExecuteSource;
}

export type ResultPanel = "results" | "chart" | "plan" | "explanation" | "messages";

/** Per-tab, in-memory only. */
export interface TabRuntime {
  policy: PolicyResult | null;
  /** Exact text `policy` was computed for. Run is only offered when this equals the editor text. */
  validatedSql: string | null;
  validating: boolean;
  validateError: unknown;
  running: boolean;
  result: ExecuteResult | null;
  resultSql: string | null;
  runError: unknown;
  explaining: boolean;
  plan: ExplainResult | null;
  planSql: string | null;
  planError: unknown;
  aiLoading: boolean;
  explanation: SqlExplanation | null;
  explanationSql: string | null;
  aiError: unknown;
  messages: StudioMessage[];
  unread: number;
  panel: ResultPanel;
}

export const EMPTY_RUNTIME: TabRuntime = {
  policy: null,
  validatedSql: null,
  validating: false,
  validateError: null,
  running: false,
  result: null,
  resultSql: null,
  runError: null,
  explaining: false,
  plan: null,
  planSql: null,
  planError: null,
  aiLoading: false,
  explanation: null,
  explanationSql: null,
  aiError: null,
  messages: [],
  unread: 0,
  panel: "results",
};

export const MAX_TABS = 20;
const STORAGE_PREFIX = "qf.sql-studio.tabs.";
const MAX_PERSISTED_CHARS = 200_000;

interface TabsState {
  tabs: StudioTab[];
  activeId: string;
}

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

function nextTitle(tabs: StudioTab[]): string {
  let max = 0;
  for (const tab of tabs) {
    const match = /^Query (\d+)$/.exec(tab.title);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `Query ${max + 1}`;
}

export function isDefaultTitle(title: string): boolean {
  return /^Query \d+$/.test(title);
}

const EXECUTE_SOURCES: readonly ExecuteSource[] = ["studio", "ask", "builder", "history_replay", "saved_query", "image"];

/** Persisted text is untrusted: only a source the server accepts on /sql/execute is kept. */
function executeSource(value: unknown): ExecuteSource | undefined {
  return EXECUTE_SOURCES.find((s) => s === value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function load(workspaceId: string): TabsState {
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + workspaceId);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && Array.isArray((parsed as { tabs?: unknown }).tabs)) {
        const tabs: StudioTab[] = [];
        for (const item of (parsed as { tabs: unknown[] }).tabs.slice(0, MAX_TABS)) {
          if (!item || typeof item !== "object") continue;
          const t = item as Record<string, unknown>;
          if (typeof t.id !== "string" || typeof t.title !== "string" || typeof t.sql !== "string") continue;
          tabs.push({
            id: t.id,
            title: t.title,
            sql: t.sql,
            savedQueryId: optionalString(t.savedQueryId),
            savedSql: typeof t.savedSql === "string" ? t.savedSql : undefined,
            draftId: optionalString(t.draftId),
            originSql: typeof t.originSql === "string" ? t.originSql : undefined,
            source: executeSource(t.source),
          });
        }
        if (tabs.length > 0) {
          const activeId = (parsed as { activeId?: unknown }).activeId;
          const first = tabs[0] as StudioTab;
          return { tabs, activeId: typeof activeId === "string" && tabs.some((t) => t.id === activeId) ? activeId : first.id };
        }
      }
    }
  } catch {
    // Corrupt or unavailable storage: start fresh.
  }
  const id = newId();
  return { tabs: [{ id, title: "Query 1", sql: "" }], activeId: id };
}

function save(workspaceId: string, state: TabsState): void {
  try {
    let text = JSON.stringify(state);
    if (text.length > MAX_PERSISTED_CHARS) {
      // Keep storage bounded: drop the redundant copies first.
      text = JSON.stringify({ ...state, tabs: state.tabs.map((t) => ({ ...t, savedSql: undefined, originSql: undefined })) });
    }
    if (text.length <= MAX_PERSISTED_CHARS * 2) window.localStorage.setItem(STORAGE_PREFIX + workspaceId, text);
  } catch {
    // Storage full or blocked: tabs still work for this session.
  }
}

export interface StudioTabsApi {
  tabs: StudioTab[];
  activeId: string;
  activeTab: StudioTab;
  canAdd: boolean;
  setActive(id: string): void;
  /** Adds a tab, makes it active and returns its id (null when the tab limit is reached). */
  addTab(init?: Partial<Omit<StudioTab, "id">>): string | null;
  closeTab(id: string): void;
  renameTab(id: string, title: string): void;
  updateTab(id: string, patch: Partial<Omit<StudioTab, "id">>): void;
  updateWhere(match: (tab: StudioTab) => boolean, patch: Partial<Omit<StudioTab, "id">>): void;
}

/** `workspaceId` is the storage scope: the caller passes "<user id>.<workspace id>". */
export function useStudioTabs(workspaceId: string): StudioTabsApi {
  const [state, setState] = useState<TabsState>(() => load(workspaceId));
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    save(workspaceId, state);
  }, [workspaceId, state]);

  const setActive = useCallback((id: string) => {
    setState((prev) => (prev.activeId === id || !prev.tabs.some((t) => t.id === id) ? prev : { ...prev, activeId: id }));
  }, []);

  const addTab = useCallback((init?: Partial<Omit<StudioTab, "id">>): string | null => {
    if (stateRef.current.tabs.length >= MAX_TABS) return null;
    const id = newId();
    setState((prev) => {
      if (prev.tabs.length >= MAX_TABS) return prev;
      const title = init?.title?.trim() ? init.title.trim().slice(0, 80) : nextTitle(prev.tabs);
      return { tabs: [...prev.tabs, { sql: "", ...init, id, title }], activeId: id };
    });
    return id;
  }, []);

  const closeTab = useCallback((id: string) => {
    setState((prev) => {
      const index = prev.tabs.findIndex((t) => t.id === id);
      if (index < 0) return prev;
      const tabs = prev.tabs.filter((t) => t.id !== id);
      if (tabs.length === 0) {
        const fresh = newId();
        return { tabs: [{ id: fresh, title: "Query 1", sql: "" }], activeId: fresh };
      }
      const neighbour = tabs[Math.min(index, tabs.length - 1)] as StudioTab;
      return { tabs, activeId: prev.activeId === id ? neighbour.id : prev.activeId };
    });
  }, []);

  const updateWhere = useCallback((match: (tab: StudioTab) => boolean, patch: Partial<Omit<StudioTab, "id">>) => {
    setState((prev) => {
      let changed = false;
      const tabs = prev.tabs.map((t) => {
        if (!match(t)) return t;
        changed = true;
        return { ...t, ...patch };
      });
      return changed ? { ...prev, tabs } : prev;
    });
  }, []);

  const updateTab = useCallback((id: string, patch: Partial<Omit<StudioTab, "id">>) => updateWhere((t) => t.id === id, patch), [updateWhere]);

  const renameTab = useCallback(
    (id: string, title: string) => {
      const clean = title.trim().slice(0, 80);
      if (clean) updateTab(id, { title: clean });
    },
    [updateTab],
  );

  const activeTab = useMemo(() => state.tabs.find((t) => t.id === state.activeId) ?? (state.tabs[0] as StudioTab), [state]);

  return {
    tabs: state.tabs,
    activeId: activeTab.id,
    activeTab,
    canAdd: state.tabs.length < MAX_TABS,
    setActive,
    addTab,
    closeTab,
    renameTab,
    updateTab,
    updateWhere,
  };
}
