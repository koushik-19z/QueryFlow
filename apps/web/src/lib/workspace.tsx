import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth, ME_QUERY_KEY } from "./auth";
import { createWorkspace, listConnections, listWorkspaces } from "./api/endpoints";
import { errorMessage } from "./api/client";
import type { Connection, MeResponse, Workspace, WorkspaceRole } from "./api/types";

export const WORKSPACE_KEY = "qf.workspaceId";
export const CONNECTION_KEY = "qf.connectionId";

const ROLE_ORDER: Record<WorkspaceRole, number> = { viewer: 0, editor: 1, admin: 2, owner: 3 };

/** True when `role` is at least `min` (viewer < editor < admin < owner). UI hint only; the server decides. */
export function roleAtLeast(role: WorkspaceRole, min: WorkspaceRole): boolean {
  return ROLE_ORDER[role] >= ROLE_ORDER[min];
}

// Selections are stored as small JSON maps so they are remembered per user / per workspace:
//   qf.workspaceId  = { [userId]: workspaceId }
//   qf.connectionId = { [workspaceId]: connectionId }
function readMap(key: string): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, string>;
  } catch {
    // ignore corrupt or unavailable storage
  }
  return {};
}

function writeMapEntry(key: string, entry: string, value: string): void {
  try {
    const map = readMap(key);
    map[entry] = value;
    window.localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export interface WorkspaceContextValue {
  workspaces: Workspace[];
  workspace: Workspace;
  role: WorkspaceRole;
  connections: Connection[];
  connection: Connection | null;
  connectionId: string | null;
  setWorkspaceId(id: string): void;
  setConnectionId(id: string): void;
  can: { edit: boolean; approve: boolean; admin: boolean };
  /** Extra (not in the minimal contract): loading / error state of the connection list. */
  connectionsLoading: boolean;
  connectionsError: unknown;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function FullPageMessage({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full min-h-[320px] items-center justify-center p-6">
      <div className="qf-card w-full max-w-md p-7 text-center">{children}</div>
    </div>
  );
}

function NoWorkspace({ onCreated }: { onCreated(workspace: Workspace): void }) {
  const [name, setName] = useState("My Workspace");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { logout } = useAuth();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await createWorkspace(name.trim()));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FullPageMessage>
      <h1 className="text-2xl font-semibold tracking-tight">Create a workspace</h1>
      <p className="mt-1.5 text-sm text-muted">A workspace is where your team's databases, questions and approvals live. Create one to get started; it comes with the University sample database.</p>
      <form onSubmit={submit} className="mt-4 space-y-3 text-left">
        <label className="block text-xs font-medium text-muted" htmlFor="qf-new-workspace">
          Workspace name
        </label>
        <input id="qf-new-workspace" className="qf-field" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <div className="flex items-center justify-between">
          <button type="button" className="qf-link text-sm" onClick={logout}>
            Sign out
          </button>
          <button
            type="submit"
            disabled={busy || !name.trim()}
            className="rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-accent-fg shadow-soft transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:opacity-60"
          >
            {busy ? "Creating…" : "Create workspace"}
          </button>
        </div>
      </form>
    </FullPageMessage>
  );
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const userId = user?.id ?? "";

  const workspacesQuery = useQuery({
    queryKey: ["workspaces"],
    queryFn: async () => (await listWorkspaces()).items,
    enabled: !!userId,
    initialData: () => queryClient.getQueryData<MeResponse>(ME_QUERY_KEY)?.workspaces,
    staleTime: 60_000,
  });
  const workspaces = useMemo(() => workspacesQuery.data ?? [], [workspacesQuery.data]);
  const defaultWorkspaceId = queryClient.getQueryData<MeResponse>(ME_QUERY_KEY)?.default_workspace_id ?? null;

  const [workspaceId, setWorkspaceIdState] = useState<string | null>(() => (userId ? (readMap(WORKSPACE_KEY)[userId] ?? null) : null));

  const workspace = useMemo<Workspace | null>(() => {
    if (workspaces.length === 0) return null;
    return (
      workspaces.find((w) => w.id === workspaceId) ??
      workspaces.find((w) => w.id === defaultWorkspaceId) ??
      workspaces[0] ??
      null
    );
  }, [workspaces, workspaceId, defaultWorkspaceId]);

  const activeWorkspaceId = workspace?.id ?? null;

  const connectionsQuery = useQuery({
    queryKey: ["connections", activeWorkspaceId],
    queryFn: async () => (await listConnections(activeWorkspaceId as string)).items,
    enabled: !!activeWorkspaceId,
    staleTime: 30_000,
  });
  const connections = useMemo(() => connectionsQuery.data ?? [], [connectionsQuery.data]);

  const [connectionChoice, setConnectionChoice] = useState<Record<string, string>>(() => readMap(CONNECTION_KEY));

  const connection = useMemo<Connection | null>(() => {
    if (!activeWorkspaceId || connections.length === 0) return null;
    const chosen = connectionChoice[activeWorkspaceId];
    return connections.find((c) => c.id === chosen) ?? connections[0] ?? null;
  }, [connections, connectionChoice, activeWorkspaceId]);

  // Keep storage in step with the effective selection (also heals stale ids).
  useEffect(() => {
    if (userId && activeWorkspaceId) writeMapEntry(WORKSPACE_KEY, userId, activeWorkspaceId);
  }, [userId, activeWorkspaceId]);
  useEffect(() => {
    if (activeWorkspaceId && connection) writeMapEntry(CONNECTION_KEY, activeWorkspaceId, connection.id);
  }, [activeWorkspaceId, connection]);

  const setWorkspaceId = useCallback((id: string) => setWorkspaceIdState(id), []);
  const setConnectionId = useCallback(
    (id: string) => {
      if (!activeWorkspaceId) return;
      setConnectionChoice((prev) => ({ ...prev, [activeWorkspaceId]: id }));
    },
    [activeWorkspaceId],
  );

  const value = useMemo<WorkspaceContextValue | null>(() => {
    if (!workspace) return null;
    const role = workspace.role;
    return {
      workspaces,
      workspace,
      role,
      connections,
      connection,
      connectionId: connection?.id ?? null,
      setWorkspaceId,
      setConnectionId,
      can: { edit: roleAtLeast(role, "editor"), approve: roleAtLeast(role, "admin"), admin: roleAtLeast(role, "admin") },
      connectionsLoading: connectionsQuery.isLoading,
      connectionsError: connectionsQuery.error,
    };
  }, [workspaces, workspace, connections, connection, setWorkspaceId, setConnectionId, connectionsQuery.isLoading, connectionsQuery.error]);

  if (!value) {
    if (workspacesQuery.isLoading || workspacesQuery.isFetching) {
      return (
        <FullPageMessage>
          <p role="status" className="text-muted">
            Loading your workspaces…
          </p>
        </FullPageMessage>
      );
    }
    if (workspacesQuery.error) {
      return (
        <FullPageMessage>
          <h1 className="text-xl font-semibold tracking-tight">Could not load your workspaces</h1>
          <p role="alert" className="mt-1 text-muted">
            {errorMessage(workspacesQuery.error)}
          </p>
          <button
            type="button"
            className="mt-5 rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-accent-fg shadow-soft transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:opacity-60"
            onClick={() => void workspacesQuery.refetch()}
          >
            Try again
          </button>
        </FullPageMessage>
      );
    }
    return (
      <NoWorkspace
        onCreated={(created) => {
          queryClient.setQueryData<Workspace[]>(["workspaces"], (prev) => [...(prev ?? []), created]);
          setWorkspaceIdState(created.id);
        }}
      />
    );
  }

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used inside the authenticated app shell.");
  return ctx;
}
