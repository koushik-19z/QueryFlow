import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  Cable,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  Database,
  Lock,
  LogOut,
  Menu,
  Moon,
  Plus,
  Search,
  Settings as SettingsIcon,
  Sun,
  X,
} from "lucide-react";
import { Avatar, Button, cn, Dropdown, ErrorBanner, Field, IconButton, Input, KeyHint, Modal, Tooltip, useToast } from "@/components";
import { createWorkspace, listApprovals, listProposals } from "@/lib/api/endpoints";
import type { ConnectionStatus, Workspace } from "@/lib/api/types";
import { useAuth } from "@/lib/auth";
import { useConnectionHealth } from "@/lib/hooks";
import { useTheme } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspace";
import { CommandPalette } from "./CommandPalette";
import { NAV_GROUPS, type NavGroup } from "./navigation";

const SIDEBAR_KEY = "qf.sidebarCollapsed";

const HEALTH_DOT: Record<ConnectionStatus, string> = {
  healthy: "bg-success",
  unreachable: "bg-danger",
  unknown: "bg-subtle",
};

const HEALTH_TEXT: Record<ConnectionStatus, string> = {
  healthy: "Connected",
  unreachable: "Can't connect",
  unknown: "Not checked yet",
};

const ROLE_TEXT: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  editor: "Editor",
  viewer: "Viewer (read-only)",
};

function LogoMark({ className }: { className?: string }) {
  return (
    <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-ink shadow-soft", className)} aria-hidden="true">
      <svg viewBox="0 0 24 24" className="h-5 w-5">
        <rect x="3" y="12" width="4.5" height="8" rx="2.25" fill="rgb(var(--qf-brand))" />
        <rect x="9.75" y="7" width="4.5" height="13" rx="2.25" fill="rgb(var(--qf-brand))" />
        <rect x="16.5" y="3.5" width="4.5" height="16.5" rx="2.25" fill="rgb(var(--qf-chart-2))" />
      </svg>
    </span>
  );
}

/** Pending work for reviewers: change approvals + diagram proposals still in draft. Hidden when the calls fail. */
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
      description="A workspace keeps its own databases, members and history. You become its owner, and the University demo database is added so you can start right away."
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
        <Field label="Workspace name" htmlFor="qf-ws-name" required hint="Up to 80 characters. You can rename it later.">
          <Input id="qf-ws-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Research Lab" data-autofocus="" autoComplete="off" />
        </Field>
      </form>
    </Modal>
  );
}

interface SidebarProps {
  groups: NavGroup[];
  collapsed: boolean;
  pending: number;
  onNavigate?(): void;
}

function SidebarNav({ groups, collapsed, pending, onNavigate }: SidebarProps) {
  return (
    <nav aria-label="Main" className={cn("min-h-0 flex-1 overflow-y-auto py-2", collapsed ? "px-2" : "px-3")}>
      {groups.map((group, index) => (
        <div key={group.title} className={cn(index > 0 && "mt-5")}>
          {collapsed ? (
            index > 0 && <div className="mx-3 mb-3 border-t border-line" aria-hidden="true" />
          ) : (
            <p className="mb-1.5 px-3 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-subtle">{group.title}</p>
          )}
          <ul className="space-y-1">
            {group.items.map((item) => {
              const count = item.counter === "pending" ? pending : 0;
              const link = (
                <NavLink
                  to={item.to}
                  end={item.end}
                  onClick={onNavigate}
                  aria-label={collapsed ? (count > 0 ? `${item.label}, ${count} waiting` : item.label) : undefined}
                  className={({ isActive }) =>
                    cn(
                      "group relative flex h-10 items-center gap-3 rounded-full text-sm transition-colors",
                      collapsed ? "w-10 justify-center" : "px-3",
                      isActive
                        ? "bg-surface font-semibold text-fg shadow-soft ring-1 ring-line/80"
                        : "text-muted hover:bg-surface/60 hover:text-fg",
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      {isActive && (
                        <span
                          className={cn("absolute top-1/2 h-5 w-1 -translate-y-1/2 rounded-full bg-brand", collapsed ? "-left-2" : "-left-3")}
                          aria-hidden="true"
                        />
                      )}
                      <span
                        className={cn("inline-flex h-[18px] w-[18px] shrink-0 items-center [&>svg]:h-[18px] [&>svg]:w-[18px]", isActive ? "text-brand" : "")}
                        aria-hidden="true"
                      >
                        {item.icon}
                      </span>
                      {!collapsed && <span className="truncate">{item.label}</span>}
                      {count > 0 && (
                        <span
                          className={cn(
                            "rounded-full text-2xs font-semibold leading-5 tabular-nums",
                            collapsed
                              ? "absolute -right-1 -top-1 min-w-[1.25rem] bg-brand-solid px-1 text-center text-brand-fg"
                              : "ml-auto min-w-[1.5rem] border border-line bg-surface px-1.5 text-center text-fg",
                          )}
                          aria-hidden={collapsed ? true : undefined}
                        >
                          {count > 99 ? "99+" : count}
                          {!collapsed && <span className="sr-only"> waiting</span>}
                        </span>
                      )}
                    </>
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

interface UserCardProps {
  name: string;
  email: string;
  roleText: string;
  collapsed: boolean;
  onSignOut(): void;
}

function UserCard({ name, email, roleText, collapsed, onSignOut }: UserCardProps) {
  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-2 p-2">
        <Avatar name={name || email} size="md" label={`${name} (${roleText})`} />
        <IconButton label="Sign out" variant="circle" size="sm" onClick={onSignOut}>
          <LogOut />
        </IconButton>
      </div>
    );
  }
  return (
    <div className="m-3 flex items-center gap-3 rounded-2xl bg-surface p-2.5 shadow-soft ring-1 ring-line/80">
      <Avatar name={name || email} size="md" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-fg">{name}</p>
        <p className="truncate text-xs text-muted" title={email}>
          {roleText}
        </p>
      </div>
      <IconButton label="Sign out" size="sm" onClick={onSignOut} className="text-accent hover:bg-accent-soft hover:text-accent">
        <LogOut />
      </IconButton>
    </div>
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
  const [searchOpen, setSearchOpen] = useState(false);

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

  // Ctrl/Cmd+K opens search everywhere except inside the SQL editor (where Ctrl+K starts editor shortcuts).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "k") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.(".monaco-editor")) return;
      event.preventDefault();
      setSearchOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const closeSearch = useCallback(() => setSearchOpen(false), []);

  const pending = usePendingCount(workspace.id);
  const health = useConnectionHealth(connectionId);
  const status: ConnectionStatus = health.data?.status ?? connection?.status ?? "unknown";

  function switchWorkspace(id: string) {
    if (id === workspace.id) return;
    setWorkspaceId(id);
    // Workspace-scoped pages (run detail, approval detail, table detail) do not carry over.
    const top = `/${location.pathname.split("/")[1] ?? ""}`;
    if (location.pathname !== top) navigate(top);
  }

  function signOut() {
    // Go to "/" first so the login redirect does not remember a workspace-specific page.
    navigate("/", { replace: true });
    logout();
  }

  const displayName = user?.display_name || user?.email || "You";
  const roleText = ROLE_TEXT[role] ?? role;

  const logoBlock = (compact: boolean) => (
    <NavLink to="/" aria-label="QueryFlow home" className="flex min-w-0 items-center gap-3 rounded-xl">
      <LogoMark />
      {!compact && (
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-bold tracking-tight text-fg">QueryFlow</span>
          <span className="block truncate text-xs text-muted">{workspace.name}</span>
        </span>
      )}
    </NavLink>
  );

  return (
    <div className="flex h-full bg-canvas">
      <a href="#qf-main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-[80] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-ink-fg">
        Skip to content
      </a>

      {/* Desktop / tablet sidebar */}
      <aside className={cn("hidden shrink-0 flex-col md:flex", collapsed ? "w-[76px]" : "w-[252px]")} aria-label="Sidebar">
        <div className={cn("flex shrink-0 items-center gap-2 pb-3 pt-4", collapsed ? "flex-col px-2" : "px-4")}>
          <div className={cn("flex min-w-0 flex-1 items-center rounded-2xl bg-surface shadow-soft ring-1 ring-line/80", collapsed ? "p-1.5" : "p-2 pr-1.5")}>
            {logoBlock(collapsed)}
            {!collapsed && (
              <IconButton label="Collapse sidebar" size="sm" variant="circle" className="ml-auto" onClick={() => setCollapsed(true)}>
                <ChevronsLeft />
              </IconButton>
            )}
          </div>
          {collapsed && (
            <IconButton label="Expand sidebar" size="sm" variant="circle" onClick={() => setCollapsed(false)}>
              <ChevronsRight />
            </IconButton>
          )}
        </div>
        <SidebarNav groups={NAV_GROUPS} collapsed={collapsed} pending={pending} />
        <UserCard name={displayName} email={user?.email ?? ""} roleText={roleText} collapsed={collapsed} onSignOut={signOut} />
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 animate-fade-in bg-[rgb(20_14_10/0.4)]" aria-hidden="true" onClick={() => setMobileOpen(false)} />
          <aside className="relative flex h-full w-72 animate-slide-in-left flex-col bg-canvas shadow-pop" aria-label="Navigation drawer">
            <div className="flex shrink-0 items-center gap-2 px-4 pb-3 pt-4">
              <div className="flex min-w-0 flex-1 items-center rounded-2xl bg-surface p-2 shadow-soft ring-1 ring-line/80">{logoBlock(false)}</div>
              <IconButton label="Close navigation" variant="circle" size="sm" onClick={() => setMobileOpen(false)}>
                <X />
              </IconButton>
            </div>
            <SidebarNav groups={NAV_GROUPS} collapsed={false} pending={pending} onNavigate={() => setMobileOpen(false)} />
            <UserCard name={displayName} email={user?.email ?? ""} roleText={roleText} collapsed={false} onSignOut={signOut} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="flex h-[72px] shrink-0 items-center gap-2 px-3 sm:gap-3 sm:px-5 lg:px-8">
          <IconButton label="Open navigation" variant="circle" className="md:hidden" onClick={() => setMobileOpen(true)}>
            <Menu />
          </IconButton>

          {/* Search: opens the palette */}
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            aria-label="Search pages and tables (Ctrl+K)"
            className="flex h-11 min-w-0 items-center gap-2.5 rounded-full bg-surface pl-4 pr-2 text-sm text-subtle shadow-soft ring-1 ring-line/80 transition-colors hover:text-muted xl:w-72"
          >
            <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="hidden flex-1 truncate text-left xl:block">Search tables and pages</span>
            <KeyHint keys={["Mod", "K"]} className="hidden sm:inline-flex" />
          </button>

          <Dropdown
            label={`Workspace: ${workspace.name}. Change workspace`}
            triggerClassName="h-11 max-w-[11rem] bg-surface pl-1.5 pr-3 text-fg shadow-soft ring-1 ring-line/80 hover:bg-sunken xl:max-w-[16rem]"
            trigger={
              <>
                <Avatar name={workspace.name} size="sm" />
                <span className="hidden min-w-0 text-left lg:block">
                  <span className="block truncate text-sm font-semibold leading-4">{workspace.name}</span>
                  <span className="block truncate text-2xs leading-4 text-muted">{roleText}</span>
                </span>
                <ChevronDown className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
              </>
            }
            header="Your workspaces"
            menuClassName="w-72"
            items={[
              ...workspaces.map((w) => ({
                id: w.id,
                label: w.name,
                description: `${ROLE_TEXT[w.role] ?? w.role} · ${w.member_count} ${w.member_count === 1 ? "member" : "members"}`,
                selected: w.id === workspace.id,
                onSelect: () => switchWorkspace(w.id),
              })),
              { id: "__new", label: "New workspace…", icon: <Plus />, separatorBefore: true, onSelect: () => setNewWorkspaceOpen(true) },
            ]}
          />

          <Dropdown
            label={connection ? `Database: ${connection.display_name}, ${HEALTH_TEXT[status]}. Change database` : "Database: none. Choose a database"}
            disabled={connectionsLoading}
            triggerClassName="hidden h-11 max-w-[13rem] bg-surface px-3.5 text-fg shadow-soft ring-1 ring-line/80 hover:bg-sunken lg:inline-flex xl:max-w-[18rem]" 
            trigger={
              <>
                <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", HEALTH_DOT[status], status === "healthy" && "ring-4 ring-success/15")} aria-hidden="true" />
                <Database className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                <span className="truncate font-medium">{connectionsLoading ? "Loading…" : connection ? connection.display_name : "No database"}</span>
                {connection?.read_only_default && <Lock className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />}
                <ChevronDown className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
              </>
            }
            header={
              connection ? (
                <div>
                  <p className="font-medium text-fg">
                    {HEALTH_TEXT[status]}
                    {health.data?.latency_ms != null ? ` · ${health.data.latency_ms} ms` : ""}
                  </p>
                  {connection.read_only_default && <p className="mt-0.5">Read-only: you can look, but changes need an approved request.</p>}
                </div>
              ) : (
                "This workspace has no database yet."
              )
            }
            menuClassName="w-80"
            items={[
              ...connections.map((c) => ({
                id: c.id,
                label: c.display_name,
                description: `${c.database_name} · PostgreSQL${c.read_only_default ? " · read-only" : ""}`,
                selected: c.id === connectionId,
                onSelect: () => setConnectionId(c.id),
              })),
              { id: "__manage", label: "Manage databases", icon: <Cable />, separatorBefore: connections.length > 0, onSelect: () => navigate("/connections") },
            ]}
          />

          <div className="ml-auto flex items-center gap-2">
            <IconButton label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} variant="circle" size="lg" onClick={toggleTheme} className="hidden xl:inline-flex">
              {theme === "dark" ? <Sun /> : <Moon />}
            </IconButton>
            <span className="relative hidden sm:inline-flex">
              <IconButton
                label={pending > 0 ? `Approvals: ${pending} waiting for review` : "Approvals: nothing waiting"}
                variant="circle"
                size="lg"
                onClick={() => navigate("/approvals")}
              >
                <Bell />
              </IconButton>
              {pending > 0 && <span className="pointer-events-none absolute right-2.5 top-2.5 h-2.5 w-2.5 rounded-full bg-brand ring-2 ring-surface" aria-hidden="true" />}
            </span>
            <Dropdown
              align="right"
              label={`Account menu for ${displayName}`}
              triggerClassName="h-11 w-11 justify-center rounded-full p-0 hover:opacity-90"
              trigger={<Avatar name={displayName} size="md" accent />}
              menuClassName="w-72"
              header={
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar name={displayName} size="md" accent />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-fg">{displayName}</p>
                    <p className="truncate">{user?.email}</p>
                    <p className="mt-0.5">
                      {workspace.name}: <span className="font-medium text-fg">{roleText}</span>
                    </p>
                  </div>
                </div>
              }
              items={[
                { id: "settings", label: "Settings", icon: <SettingsIcon />, onSelect: () => navigate("/settings") },
                { id: "connections", label: "Databases", icon: <Cable />, onSelect: () => navigate("/connections") },
                { id: "theme", label: theme === "dark" ? "Light theme" : "Dark theme", icon: theme === "dark" ? <Sun /> : <Moon />, onSelect: toggleTheme },
                { id: "signout", label: "Sign out", icon: <LogOut />, separatorBefore: true, onSelect: signOut },
              ]}
            />
          </div>
        </header>

        <main id="qf-main" tabIndex={-1} className="relative min-h-0 flex-1 overflow-hidden outline-none">
          {children}
        </main>
      </div>

      <CommandPalette open={searchOpen} onClose={closeSearch} />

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
