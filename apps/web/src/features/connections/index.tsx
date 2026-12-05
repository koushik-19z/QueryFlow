import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Activity, Cable, ChevronDown, Clock, Database, Gauge, KeyRound, Lock, MoreHorizontal, Pencil, PenLine, Plus, RefreshCw, ShieldCheck, Table2, Trash2, TriangleAlert } from "lucide-react";
import {
  Badge,
  Button,
  cn,
  Dropdown,
  EmptyState,
  ErrorBanner,
  ErrorState,
  Field,
  IconButton,
  Input,
  Modal,
  Page,
  plainLanguage,
  PageHeader,
  SectionCard,
  Select,
  Skeleton,
  StatCard,
  StatusPill,
  Tooltip,
  useToast,
} from "@/components";
import type { ApiError } from "@/lib/api/client";
import { createConnection, deleteConnection, renameConnection, testConnection } from "@/lib/api/endpoints";
import type { Connection, ConnectionTestResult, RoleCheck } from "@/lib/api/types";
import { formatDateTime, formatNumber, formatRelativeTime } from "@/lib/format";
import { useConnectionHealth, useDocumentTitle, useRefreshSchema, useSchema, useTargets } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";

type AccountName = "reader" | "writer" | "owner";

const ACCOUNT_INFO: Record<AccountName, { label: string; use: string }> = {
  reader: { label: "Read-only account", use: "Answers questions, shows tables and previews. It cannot change anything." },
  writer: { label: "Change account", use: "Makes inserts, updates and deletes, and only after someone approves them." },
  owner: { label: "Setup account", use: "Reads how tables are built and creates approved new tables in the Imported tables area." },
};

function healthWord(status: string): string {
  if (status === "healthy") return "Healthy";
  if (status === "unreachable") return "Can't connect";
  return "Not checked yet";
}

function AccountRow({ name, check }: { name: AccountName; check: RoleCheck }) {
  return (
    <li className="flex flex-wrap items-start gap-3 px-4 py-3">
      <span className={cn("mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ring-1", check.ok ? "bg-success-soft text-success ring-success/20" : "bg-danger-soft text-danger ring-danger/20")} aria-hidden="true">
        {name === "reader" ? <Lock className="h-4 w-4" /> : name === "writer" ? <PenLine className="h-4 w-4" /> : <KeyRound className="h-4 w-4" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
          {ACCOUNT_INFO[name].label}
          <StatusPill tone={check.ok ? "success" : "danger"}>{check.ok ? "Connected" : "Failed"}</StatusPill>
          {check.read_only ? <Badge tone="success">Read-only</Badge> : <Badge>Can change data</Badge>}
        </p>
        <p className="mt-0.5 text-xs text-muted">{check.message ? plainLanguage(check.message) : ACCOUNT_INFO[name].use}</p>
      </div>
    </li>
  );
}

function TestResultModal({ result, error, busy, name, onClose }: { result: ConnectionTestResult | null; error: unknown; busy: boolean; name: string; onClose(): void }) {
  return (
    <Modal
      open
      onClose={onClose}
      title={`Connection test: ${name}`}
      description="We signed in with each database account QueryFlow uses. Passwords stay on the server and never reach your browser."
      size="lg"
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {busy ? (
        <SkeletonBlock />
      ) : error ? (
        <ErrorBanner error={error} title="The connection test didn't work" />
      ) : result ? (
        <div className="space-y-4">
          <div
            className={cn("flex items-start gap-2.5 rounded-2xl px-4 py-3 text-sm ring-1", result.ok ? "bg-success-soft ring-success/20" : "bg-danger-soft ring-danger/20")}
            role="status"
          >
            {result.ok ? <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" /> : <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />}
            <span className="text-fg">{result.ok ? "" : "Something isn't working. "}{plainLanguage(result.message)}</span>
          </div>
          <dl className="grid grid-cols-2 gap-3 rounded-2xl bg-sunken/70 p-4 text-sm ring-1 ring-line/60 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted">Database</dt>
              <dd className="font-medium">{result.database_name}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Response time</dt>
              <dd className="font-medium">{result.latency_ms !== null ? `${result.latency_ms} ms` : "-"}</dd>
            </div>
            <div className="col-span-2 sm:col-span-1">
              <dt className="text-xs text-muted">Database version</dt>
              <dd className="truncate font-medium" title={result.server_version ?? undefined}>
                {result.server_version ?? "-"}
              </dd>
            </div>
          </dl>
          <ul className="divide-y divide-line/70 overflow-hidden rounded-2xl bg-surface ring-1 ring-line/70">
            <AccountRow name="reader" check={result.roles.reader} />
            <AccountRow name="writer" check={result.roles.writer} />
            <AccountRow name="owner" check={result.roles.owner} />
          </ul>
        </div>
      ) : null}
    </Modal>
  );
}

function SkeletonBlock() {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Testing the connection">
      <Skeleton className="h-12 w-full rounded-2xl" />
      <Skeleton className="h-16 w-full rounded-2xl" />
      <Skeleton className="h-40 w-full rounded-2xl" />
    </div>
  );
}

function ConnectionCard({ connection, active, canAdmin, onActivate, onRename, onDelete }: { connection: Connection; active: boolean; canAdmin: boolean; onActivate(): void; onRename(): void; onDelete(): void }) {
  const { workspace } = useWorkspace();
  const toast = useToast();
  const queryClient = useQueryClient();
  const health = useConnectionHealth(connection.id, { poll: active });
  const schema = useSchema(connection.id);
  const refresh = useRefreshSchema();
  const [testOpen, setTestOpen] = useState(false);

  const test = useMutation<ConnectionTestResult, ApiError>({
    mutationFn: () => testConnection({ workspace_id: workspace.id, target_key: connection.target_key }),
  });

  const status = health.data?.status ?? connection.status;
  const dot = status === "healthy" ? "bg-success" : status === "unreachable" ? "bg-danger" : "bg-subtle";

  function runTest() {
    setTestOpen(true);
    test.reset();
    test.mutate();
  }

  async function checkHealth() {
    const result = await health.refetch();
    void queryClient.invalidateQueries({ queryKey: ["connections", workspace.id] });
    if (result.data) {
      if (result.data.status === "healthy") toast.success(`${connection.display_name} is healthy (answered in ${result.data.latency_ms ?? "?"} ms).`);
      else toast.error(result.data.message ?? `Can't connect to ${connection.display_name} right now.`);
    } else if (result.error) {
      toast.error(result.error);
    }
  }

  function refreshSchema() {
    refresh.mutate(connection.id, {
      onSuccess: (result) =>
        toast.success(
          result.changed
            ? `Table list updated: ${formatNumber(result.snapshot.table_count)} tables found.`
            : `Table list is already up to date (${formatNumber(result.snapshot.table_count)} tables).`,
        ),
      onError: (error) => toast.error(error),
    });
  }

  const tableCount = schema.data?.table_count;
  const syncedAt = schema.data?.captured_at ?? connection.last_schema_sync_at;
  const checkedAt = health.data?.checked_at ?? connection.last_checked_at;

  return (
    <SectionCard
      className={cn(active && "ring-2 ring-brand/50")}
      ariaLabel={`Database ${connection.display_name}`}
      icon={<Database />}
      title={
        <span className="flex flex-wrap items-center gap-2">
          {connection.display_name}
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
            <span className={cn("h-2 w-2 rounded-full", dot, status === "healthy" && "shadow-[0_0_0_3px_rgb(var(--qf-success)/0.18)]")} aria-hidden="true" />
            {health.isLoading ? "Checking…" : healthWord(status)}
          </span>
          {active && (
            <Badge tone="accent" dot>
              In use
            </Badge>
          )}
        </span>
      }
      subtitle={
        <>
          PostgreSQL database <span className="font-mono">{connection.database_name}</span>
        </>
      }
      actions={
        <>
          {!active && (
            <Button size="sm" onClick={onActivate}>
              Use this database
            </Button>
          )}
          <Tooltip content="Check now">
            <IconButton label={`Check ${connection.display_name} now`} variant="circle" size="sm" onClick={() => void checkHealth()} disabled={health.isFetching}>
              <RefreshCw className={cn(health.isFetching && "animate-spin")} />
            </IconButton>
          </Tooltip>
          {canAdmin && (
            <Dropdown
              align="right"
              label={`More actions for ${connection.display_name}`}
              triggerClassName="h-8 w-8 justify-center border border-line bg-surface text-fg shadow-soft hover:bg-sunken"
              trigger={<MoreHorizontal className="h-4 w-4" aria-hidden="true" />}
              items={[
                { id: "rename", label: "Rename", icon: <Pencil />, onSelect: onRename },
                { id: "delete", label: "Remove from workspace", icon: <Trash2 />, danger: true, separatorBefore: true, onSelect: onDelete },
              ]}
            />
          )}
        </>
      }
    >
      {health.data?.message && status !== "healthy" && (
        <p role="alert" className="mb-4 flex items-start gap-2 rounded-2xl bg-danger-soft px-4 py-3 text-sm text-fg ring-1 ring-danger/20">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
          <span>
            <span className="font-semibold">Can't connect right now.</span> {plainLanguage(health.data.message)}
          </span>
        </p>
      )}

      <div className="grid gap-3 rounded-2xl bg-sunken/80 p-3 ring-1 ring-line/60 grid-cols-2 lg:grid-cols-4">
        <StatCard className="!p-4"
          icon={<Activity />}
          label="Status"
          loading={health.isLoading}
          value={
            <span className="inline-flex items-center gap-2 text-xl">
              <span className={cn("h-2.5 w-2.5 rounded-full", dot)} aria-hidden="true" />
              {healthWord(status)}
            </span>
          }
          hint={<span title={formatDateTime(checkedAt)}>Checked {formatRelativeTime(checkedAt)}</span>}
        />
        <StatCard className="!p-4"
          icon={<Gauge />}
          label="Speed"
          loading={health.isLoading}
          value={health.data?.latency_ms != null ? `${formatNumber(health.data.latency_ms)} ms` : "-"}
          hint={health.data?.latency_ms != null ? (health.data.latency_ms < 100 ? "Fast" : health.data.latency_ms < 500 ? "Normal" : "Slow") : "Check to measure"}
        />
        <StatCard className="!p-4"
          icon={<Table2 />}
          label="Tables"
          loading={schema.isLoading}
          value={tableCount !== undefined ? formatNumber(tableCount) : "-"}
          hint={schema.data ? `${formatNumber(schema.data.column_count)} columns` : "Not loaded yet"}
        />
        <StatCard className="!p-4"
          icon={<Clock />}
          label="Synced"
          loading={schema.isLoading}
          value={<span className="text-xl" title={formatDateTime(syncedAt)}>{formatRelativeTime(syncedAt)}</span>}
          hint="Table list last read"
        />
      </div>
      {schema.error ? <ErrorBanner error={schema.error} title="Couldn't load the list of tables" className="mt-3" /> : null}

      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <div className="flex items-start gap-3 rounded-2xl bg-surface p-4 ring-1 ring-line/70">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-success-soft text-success" aria-hidden="true">
            <Lock className="h-4 w-4" />
          </span>
          <div className="min-w-0 text-sm">
            <p className="flex flex-wrap items-center gap-2 font-medium text-fg">
              Reading data
              {connection.read_only_default ? <Badge tone="success">Read-only</Badge> : <Badge tone="warning">Read and write</Badge>}
              {health.data?.reader_read_only === false && (
                <Badge tone="danger" title="The read-only account reported that it can change data. Ask your server administrator to fix it.">
                  Needs attention
                </Badge>
              )}
            </p>
            <p className="mt-0.5 text-xs text-muted">Questions, browsing and previews use a read-only account. They can look at data but can't change it.</p>
          </div>
        </div>
        <div className="flex items-start gap-3 rounded-2xl bg-surface p-4 ring-1 ring-line/70">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
            <PenLine className="h-4 w-4" />
          </span>
          <div className="min-w-0 text-sm">
            <p className="font-medium text-fg">Changing data</p>
            <p className="mt-0.5 text-xs text-muted">Changes use a separate account and run only after an admin or owner approves them. New tables go into the Imported tables area.</p>
          </div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {schema.data && (
          <details className="group mr-auto min-w-0 text-sm">
            <summary className="flex cursor-pointer select-none list-none items-center gap-1 rounded-full px-1 text-xs font-medium text-muted hover:text-fg">
              <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" aria-hidden="true" />
              See the {formatNumber(schema.data.table_count)} tables
            </summary>
            <ul className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
              {schema.data.schemas.flatMap((ns) =>
                ns.tables.length === 0
                  ? [
                      <li key={ns.name} className="text-xs text-subtle">
                        <span className="font-mono">{ns.name}</span>: no tables
                      </li>,
                    ]
                  : ns.tables.map((table) => (
                      <li key={table.qualified_name} className="flex items-baseline justify-between gap-2 text-xs">
                        <span className="truncate font-mono text-fg">{table.qualified_name}</span>
                        <span className="shrink-0 text-subtle">
                          {table.columns.length} columns{table.row_estimate !== null && table.row_estimate >= 0 ? ` · about ${formatNumber(table.row_estimate)} rows` : ""}
                        </span>
                      </li>
                    )),
              )}
            </ul>
          </details>
        )}
        <div className={cn("flex flex-wrap gap-2", !schema.data && "ml-auto")}>
          <Button size="sm" icon={<ShieldCheck />} onClick={runTest}>
            Test connection
          </Button>
          <Button size="sm" variant="dark" icon={<RefreshCw />} loading={refresh.isPending} onClick={refreshSchema} title="Read the list of tables and columns again, for example after someone added a table">
            Refresh table list
          </Button>
        </div>
      </div>

      {testOpen && <TestResultModal name={connection.display_name} result={test.data ?? null} error={test.error} busy={test.isPending} onClose={() => setTestOpen(false)} />}
    </SectionCard>
  );
}

function AddConnectionModal({ open, onClose }: { open: boolean; onClose(): void }) {
  const { workspace, setConnectionId } = useWorkspace();
  const targets = useTargets();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [targetKey, setTargetKey] = useState("");
  const [name, setName] = useState("");

  const create = useMutation<Connection, ApiError>({
    mutationFn: () => createConnection({ workspace_id: workspace.id, target_key: targetKey, display_name: name.trim() }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["connections", workspace.id] });
      setConnectionId(created.id);
      toast.success(`"${created.display_name}" added and selected.`);
      onClose();
    },
  });

  useEffect(() => {
    if (open) {
      setName("");
      create.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (open && !targetKey && targets.data && targets.data[0]) setTargetKey(targets.data[0].target_key);
  }, [open, targetKey, targets.data]);

  const selected = targets.data?.find((t) => t.target_key === targetKey);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!targetKey || !name.trim() || create.isPending) return;
    create.mutate();
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add a database"
      description="Pick one of the databases your server administrator has set up. For your safety, QueryFlow never asks for addresses or passwords in the browser."
      dismissable={!create.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={create.isPending}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="qf-add-connection" loading={create.isPending} disabled={!targetKey || !name.trim()}>
            Add database
          </Button>
        </>
      }
    >
      <form id="qf-add-connection" onSubmit={submit} className="space-y-4">
        <ErrorBanner error={create.error} />
        {targets.error ? (
          <ErrorBanner error={targets.error} title="Couldn't load the available databases" onRetry={() => void targets.refetch()} />
        ) : (
          <Field label="Database" htmlFor="qf-conn-target" required hint={selected?.description}>
            <Select id="qf-conn-target" value={targetKey} onChange={(e) => setTargetKey(e.target.value)} disabled={targets.isLoading}>
              {targets.isLoading && <option value="">Loading…</option>}
              {(targets.data ?? []).map((target) => (
                <option key={target.target_key} value={target.target_key}>
                  {target.display_name} ({target.database_name})
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Name shown in QueryFlow" htmlFor="qf-conn-name" required hint="Pick something your team will recognise. It must be different from the other names here.">
          <Input id="qf-conn-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="For example: University (reports)" autoComplete="off" data-autofocus="" />
        </Field>
      </form>
    </Modal>
  );
}

function RenameModal({ connection, onClose }: { connection: Connection; onClose(): void }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(connection.display_name);
  const rename = useMutation<Connection, ApiError>({
    mutationFn: () => renameConnection(connection.id, name.trim()),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ["connections", workspace.id] });
      toast.success(`Renamed to "${updated.display_name}".`);
      onClose();
    },
  });
  const unchanged = name.trim() === connection.display_name;

  return (
    <Modal
      open
      onClose={onClose}
      title="Rename database"
      description="This only changes the name shown in QueryFlow."
      size="sm"
      dismissable={!rename.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={rename.isPending}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="qf-rename-connection" loading={rename.isPending} disabled={!name.trim() || unchanged}>
            Save name
          </Button>
        </>
      }
    >
      <form
        id="qf-rename-connection"
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && !unchanged && !rename.isPending) rename.mutate();
        }}
      >
        <ErrorBanner error={rename.error} />
        <Field label="Name shown in QueryFlow" htmlFor="qf-rename-name" required>
          <Input id="qf-rename-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} data-autofocus="" autoComplete="off" />
        </Field>
      </form>
    </Modal>
  );
}

function DeleteModal({ connection, onClose }: { connection: Connection; onClose(): void }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const remove = useMutation<void, ApiError>({
    mutationFn: () => deleteConnection(connection.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["connections", workspace.id] });
      queryClient.removeQueries({ queryKey: ["schema", connection.id] });
      toast.success(`"${connection.display_name}" removed from the workspace.`);
      onClose();
    },
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="Remove this database from the workspace?"
      size="sm"
      dismissable={!remove.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={remove.isPending}>
            Keep it
          </Button>
          <Button variant="danger" icon={<Trash2 />} loading={remove.isPending} onClick={() => remove.mutate()}>
            Remove
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <ErrorBanner error={remove.error} />
        <p>
          <span className="font-semibold">{connection.display_name}</span> will no longer be available in this workspace. The database itself and all its data stay exactly as they are.
        </p>
        <p className="text-muted">Past queries stay in History. You can add the database again later.</p>
      </div>
    </Modal>
  );
}

function Note({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="mb-5 flex items-start gap-3 rounded-2xl bg-surface px-5 py-4 text-sm shadow-card ring-1 ring-line/70">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-success-soft text-success [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">
        {icon}
      </span>
      <p className="text-muted">{children}</p>
    </div>
  );
}

export default function ConnectionsPage() {
  useDocumentTitle("Databases");
  const { workspace, connections, connectionId, setConnectionId, can, connectionsLoading, connectionsError } = useWorkspace();
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [renaming, setRenaming] = useState<Connection | null>(null);
  const [deleting, setDeleting] = useState<Connection | null>(null);

  return (
    <Page>
      <PageHeader
        title="Databases"
        description={
          <>
            The databases <span className="font-medium text-fg">{workspace.name}</span> can use. Check that they're healthy and keep their table lists up to date.
          </>
        }
        actions={
          can.admin ? (
            <Button variant="primary" icon={<Plus />} onClick={() => setAddOpen(true)}>
              Add database
            </Button>
          ) : (
            <Badge size="md" title="Only admins and owners can add, rename or remove databases.">
              Managed by admins
            </Badge>
          )
        }
      />

      <Note icon={<ShieldCheck />}>
        <span className="font-medium text-fg">Your data stays protected.</span> QueryFlow reads with a read-only account. Changes use a separate account and only after approval. Passwords and server
        addresses stay on the server and never reach your browser.
      </Note>

      {connectionsError ? (
        <ErrorState error={connectionsError} title="Couldn't load the databases" onRetry={() => void queryClient.invalidateQueries({ queryKey: ["connections", workspace.id] })} />
      ) : connectionsLoading ? (
        <div className="space-y-4" aria-busy="true" aria-label="Loading databases">
          <Skeleton className="h-72 w-full rounded-2xl" />
        </div>
      ) : connections.length === 0 ? (
        <SectionCard>
          <EmptyState
            icon={<Cable />}
            title="No databases yet"
            description={can.admin ? "Add one of the databases your server has set up, and you can start asking questions right away." : "Ask a workspace admin or owner to add a database. Until then there's nothing to query."}
            action={
              can.admin ? (
                <Button variant="primary" icon={<Plus />} onClick={() => setAddOpen(true)}>
                  Add database
                </Button>
              ) : undefined
            }
          />
        </SectionCard>
      ) : (
        <div className="space-y-5">
          {connections.map((connection) => (
            <ConnectionCard
              key={connection.id}
              connection={connection}
              active={connection.id === connectionId}
              canAdmin={can.admin}
              onActivate={() => setConnectionId(connection.id)}
              onRename={() => setRenaming(connection)}
              onDelete={() => setDeleting(connection)}
            />
          ))}
        </div>
      )}

      <AddConnectionModal open={addOpen} onClose={() => setAddOpen(false)} />
      {renaming && <RenameModal connection={renaming} onClose={() => setRenaming(null)} />}
      {deleting && <DeleteModal connection={deleting} onClose={() => setDeleting(null)} />}
    </Page>
  );
}
