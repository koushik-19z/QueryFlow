import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Blocks,
  Building2,
  Cable,
  CheckSquare,
  ChevronsUpDown,
  Database,
  FileUp,
  History as HistoryIcon,
  Home,
  ImageUp,
  Lock,
  LogOut,
  Menu,
  MessageSquareText,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Settings as SettingsIcon,
  Sun,
  Table2,
  TerminalSquare,
  X,
} from "lucide-react";
import { Badge, Button, cn, Dropdown, ErrorBanner, Field, IconButton, Input, Modal, Tooltip, useToast } from "@/components";
import { createWorkspace, listApprovals, listProposals } from "@/lib/api/endpoints";
import type { ConnectionStatus, Workspace } from "@/lib/api/types";
import { useAuth } from "@/lib/auth";
import { useConnectionHealth } from "@/lib/hooks";
import { useTheme } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspace";

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  end?: boolean;
  badge?: number;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const SIDEBAR_KEY = "qf.sidebarCollapsed";

const HEALTH_DOT: Record<ConnectionStatus, string> = {
  healthy: "bg-success",
  unreachable: "bg-danger",
  unknown: "bg-subtle",
};

const HEALTH_TEXT: Record<ConnectionStatus, string> = {
  healthy: "Healthy",
  unreachable: "Unreachable",
  unknown: "Not checked yet",
};

function Logo({ compact }: { compact: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-fg shadow-sm" aria-hidden="true">
        <Database className="h-4 w-4" />
      </span>
      {!compact && <span className="text-[15px] font-semibold tracking-tight text-fg">QueryFlow</span>}
    </span>
  );
}

/** Pending work for reviewers: mutation approvals + image proposals still in draft. Hidden when the calls fail. */
function usePendingCount(workspaceId: string): number {
  const approvals = useQuery({
    queryKey: ["approvals", workspaceId, "pending-count"],
    queryFn: async () => (await listApprovals({ workspace_id: workspaceId, status: "pending", page: 1, page_size: 1 })).total,
    refetchInterval: 60_000,
    retry: false,
  });
  const proposals = useQuery({
    queryKey: ["proposals", workspaceId, "draft-count"],
    queryFn: async () => (await listProposals({ workspace_id: workspaceId, review_state: "draft", page: 1, page_size: 1 })).total,
    refetchInterval: 60_000,
    retry: false,
  });
  return (approvals.data ?? 0) + (proposals.data ?? 0);
}

function NewWorkspaceModal({ open, onClose, onCreated }: { open: boolean; onClose(): void; onCreated(workspace: Workspace): void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
    }
  }, [open]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await createWorkspace(trimmed));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New workspace"
      description="You become the owner. The University (demo) connection is added automatically."
      size="sm"
      dismissable={!busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="qf-new-workspace-form" loading={busy} disabled={!name.trim()}>
            Create workspace
          </Button>
        </>
      }
    >
      <form id="qf-new-workspace-form" onSubmit={submit} className="space-y-3">
        <ErrorBanner error={error} />
        <Field label="Workspace name" htmlFor="qf-ws-name" required hint="1-80 characters.">
          <Input id="qf-ws-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Research Lab" data-autofocus="" autoComplete="off" />
        </Field>
      </form>
    </Modal>
  );
}

function Sidebar({ groups, collapsed, onNavigate }: { groups: NavGroup[]; collapsed: boolean; onNavigate?(): void }) {
  return (
    <nav aria-label="Main" className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
      {groups.map((group, index) => (
        <div key={group.title} className={cn(index > 0 && "mt-4")}>
          {collapsed ? (
            index > 0 && <div className="mx-2 mb-2 border-t border-line" aria-hidden="true" />
          ) : (
            <p className="mb-1 px-2.5 text-2xs font-semibold uppercase tracking-wider text-subtle">{group.title}</p>
          )}
          <ul className="space-y-0.5">
            {group.items.map((item) => {
              const link = (
                <NavLink
                  to={item.to}
                  end={item.end}
                  onClick={onNavigate}
                  aria-label={collapsed ? item.label : undefined}
                  className={({ isActive }) =>
                    cn(
                      "relative flex h-9 items-center gap-2.5 rounded-md text-sm transition-colors",
                      collapsed ? "w-10 justify-center" : "px-2.5",
                      isActive ? "bg-accent-soft font-medium text-accent" : "text-muted hover:bg-sunken hover:text-fg",
                    )
                  }
                >
                  <span className="inline-flex h-4 w-4 shrink-0 items-center [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">
                    {item.icon}
                  </span>
                  {!collapsed && <span className="truncate">{item.label}</span>}
                  {item.badge !== undefined && item.badge > 0 && (
                    <span
                      className={cn(
                        "rounded-full bg-warning-soft text-2xs font-semibold leading-4 text-warning",
                        collapsed ? "absolute right-0.5 top-0.5 min-w-[1rem] px-1 text-center" : "ml-auto px-1.5",
                      )}
                      aria-label={`${item.badge} pending`}
                    >
                      {item.badge > 99 ? "99+" : item.badge}
                    </span>
                  )}
                </NavLink>
              );
              return (
                <li key={item.to} className={cn(collapsed && "flex justify-center")}>
                  {collapsed ? (
                    <Tooltip content={item.label} side="bottom">
                      {link}
                    </Tooltip>
                  ) : (
                    link
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const { workspaces, workspace, role, connections, connection, connectionId, setWorkspaceId, setConnectionId, connectionsLoading } = useWorkspace();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const toast = useToast();

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(SIDEBAR_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [newWorkspaceOpen, setNewWorkspaceOpen] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_KEY, collapsed ? "1" : "0");
    } catch {
      // ignore
    }
  }, [collapsed]);

  // Close the mobile drawer after navigation and on Escape.
  useEffect(() => setMobileOpen(false), [location.pathname]);
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileOpen]);

  const pending = usePendingCount(workspace.id);
  const health = useConnectionHealth(connectionId);
  const status: ConnectionStatus = health.data?.status ?? connection?.status ?? "unknown";

  const groups: NavGroup[] = [
    {
      title: "Workspace",
      items: [
        { to: "/", label: "Home", icon: <Home />, end: true },
        { to: "/ask", label: "Ask QueryFlow", icon: <MessageSquareText /> },
        { to: "/image-to-sql", label: "Image to SQL", icon: <ImageUp /> },
        { to: "/studio", label: "SQL Studio", icon: <TerminalSquare /> },
      ],
    },
    {
      title: "Data",
      items: [
        { to: "/data", label: "Data", icon: <Table2 /> },
        { to: "/builder", label: "Query Builder", icon: <Blocks /> },
        { to: "/import", label: "Import", icon: <FileUp /> },
        { to: "/erd", label: "Schema / ERD", icon: <Network /> },
      ],
    },
    {
      title: "Review",
      items: [
        { to: "/history", label: "History", icon: <HistoryIcon /> },
        { to: "/approvals", label: "Approvals", icon: <CheckSquare />, badge: pending },
      ],
    },
    {
      title: "Manage",
      items: [
        { to: "/connections", label: "Connections", icon: <Cable /> },
        { to: "/settings", label: "Settings", icon: <SettingsIcon /> },
      ],
    },
  ];

  function switchWorkspace(id: string) {
    if (id === workspace.id) return;
    setWorkspaceId(id);
    // Workspace-scoped pages (run detail, approval detail, table detail) do not carry over.
    const top = `/${location.pathname.split("/")[1] ?? ""}`;
    if (location.pathname !== top) navigate(top);
  }

  const initials = (user?.display_name || user?.email || "?")
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");

  return (
    <div className="flex h-full bg-canvas">
      <a href="#qf-main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-[80] focus:rounded-md focus:bg-accent focus:px-3 focus:py-2 focus:text-accent-fg">
        Skip to content
      </a>

      {/* Desktop / tablet sidebar */}
      <aside className={cn("hidden shrink-0 flex-col border-r border-line bg-surface md:flex", collapsed ? "w-14" : "w-56")}>
        <div className={cn("flex h-14 shrink-0 items-center border-b border-line", collapsed ? "justify-center" : "px-3.5")}>
          <NavLink to="/" aria-label="QueryFlow home" className="rounded-md">
            <Logo compact={collapsed} />
          </NavLink>
        </div>
        <Sidebar groups={groups} collapsed={collapsed} />
        <div className={cn("flex shrink-0 border-t border-line p-2", collapsed ? "justify-center" : "justify-end")}>
          <IconButton label={collapsed ? "Expand navigation" : "Collapse navigation"} size="sm" onClick={() => setCollapsed((v) => !v)}>
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </IconButton>
        </div>
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 animate-fade-in bg-black/40" aria-hidden="true" onClick={() => setMobileOpen(false)} />
          <aside className="relative flex h-full w-64 flex-col border-r border-line bg-surface shadow-pop" aria-label="Navigation drawer">
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-line px-3.5">
              <Logo compact={false} />
              <IconButton label="Close navigation" size="sm" onClick={() => setMobileOpen(false)}>
                <X />
              </IconButton>
            </div>
            <Sidebar groups={groups} collapsed={false} onNavigate={() => setMobileOpen(false)} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 sm:px-4">
          <IconButton label="Open navigation" className="md:hidden" onClick={() => setMobileOpen(true)}>
            <Menu />
          </IconButton>

          <Dropdown
            label={`Workspace: ${workspace.name}`}
            triggerClassName="h-9 max-w-[11rem] border border-line-strong bg-surface px-2.5 text-fg shadow-sm hover:bg-sunken sm:max-w-[15rem]"
            trigger={
              <>
                <Building2 className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                <span className="truncate font-medium">{workspace.name}</span>
                <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden="true" />
              </>
            }
            header="Workspaces"
            menuClassName="w-72"
            items={[
              ...workspaces.map((w) => ({
                id: w.id,
                label: w.name,
                description: `${w.role} · ${w.member_count} ${w.member_count === 1 ? "member" : "members"}`,
                selected: w.id === workspace.id,
                onSelect: () => switchWorkspace(w.id),
              })),
              { id: "__new", label: "New workspace…", icon: <Plus />, separatorBefore: true, onSelect: () => setNewWorkspaceOpen(true) },
            ]}
          />

          <Dropdown
            label={connection ? `Connection: ${connection.display_name} (${HEALTH_TEXT[status]})` : "Connection"}
            disabled={connectionsLoading}
            triggerClassName="h-9 max-w-[11rem] border border-line-strong bg-surface px-2.5 text-fg shadow-sm hover:bg-sunken sm:max-w-[16rem]"
            trigger={
              <>
                <span className={cn("h-2 w-2 shrink-0 rounded-full", HEALTH_DOT[status], status === "healthy" && "ring-2 ring-success/25")} aria-hidden="true" />
                <span className="truncate">{connectionsLoading ? "Loading…" : connection ? connection.display_name : "No connection"}</span>
                <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden="true" />
              </>
            }
            header={connection ? `Active database · ${HEALTH_TEXT[status]}${health.data?.latency_ms != null ? ` · ${health.data.latency_ms} ms` : ""}` : "No connection in this workspace"}
            menuClassName="w-72"
            items={[
              ...connections.map((c) => ({
                id: c.id,
                label: c.display_name,
                description: `${c.database_name} · PostgreSQL${c.read_only_default ? " · read-only by default" : ""}`,
                selected: c.id === connectionId,
                onSelect: () => setConnectionId(c.id),
              })),
              { id: "__manage", label: "Manage connections", icon: <Cable />, separatorBefore: connections.length > 0, onSelect: () => navigate("/connections") },
            ]}
          />

          <div className="hidden items-center gap-1.5 lg:flex">
            <Badge tone="info" icon={<Database />} title="SQL dialect of the active connection">
              PostgreSQL
            </Badge>
            {connection?.read_only_default && (
              <Tooltip content="Queries run with a read-only database role. Changes need an approved request." side="bottom">
                <Badge tone="neutral" icon={<Lock />}>
                  Read-only by default
                </Badge>
              </Tooltip>
            )}
          </div>

          <div className="ml-auto flex items-center gap-1">
            <IconButton label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} onClick={toggleTheme}>
              {theme === "dark" ? <Sun /> : <Moon />}
            </IconButton>
            <Dropdown
              align="right"
              label={`Account menu for ${user?.display_name ?? "user"}`}
              triggerClassName="h-9 gap-2 rounded-full px-1 pr-1 hover:bg-sunken sm:pr-2.5"
              trigger={
                <>
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent" aria-hidden="true">
                    {initials || "?"}
                  </span>
                  <span className="hidden max-w-[9rem] truncate text-sm text-fg lg:block">{user?.display_name}</span>
                </>
              }
              menuClassName="w-64"
              header={
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-fg">{user?.display_name}</p>
                  <p className="truncate">{user?.email}</p>
                  <p className="mt-1">
                    Role in this workspace: <span className="font-medium capitalize text-fg">{role}</span>
                  </p>
                </div>
              }
              items={[
                { id: "settings", label: "Settings", icon: <SettingsIcon />, onSelect: () => navigate("/settings") },
                { id: "theme", label: theme === "dark" ? "Light theme" : "Dark theme", icon: theme === "dark" ? <Sun /> : <Moon />, onSelect: toggleTheme },
                {
                  id: "signout",
                  label: "Sign out",
                  icon: <LogOut />,
                  separatorBefore: true,
                  onSelect: () => {
                    // Go to "/" first so the login redirect does not remember a workspace-specific page.
                    navigate("/", { replace: true });
                    logout();
                  },
                },
              ]}
            />
          </div>
        </header>

        <main id="qf-main" tabIndex={-1} className="relative min-h-0 flex-1 overflow-hidden outline-none">
          {children}
        </main>
      </div>

      <NewWorkspaceModal
        open={newWorkspaceOpen}
        onClose={() => setNewWorkspaceOpen(false)}
        onCreated={(created) => {
          queryClient.setQueryData<Workspace[]>(["workspaces"], (prev) => [...(prev ?? []).filter((w) => w.id !== created.id), created]);
          void queryClient.invalidateQueries({ queryKey: ["workspaces"] });
          setNewWorkspaceOpen(false);
          setWorkspaceId(created.id);
          toast.success(`Workspace "${created.name}" created.`);
          navigate("/");
        }}
      />
    </div>
  );
}
