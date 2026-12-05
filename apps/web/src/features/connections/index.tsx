import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Activity, Cable, CheckCircle2, Database, Lock, Pencil, Plus, RefreshCw, ShieldCheck, Trash2, XCircle } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  cn,
  Dropdown,
  EmptyState,
  ErrorBanner,
  ErrorState,
  Field,
  Input,
  Modal,
  Page,
  PageHeader,
  Select,
  SkeletonRows,
  StatusBadge,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
  useToast,
} from "@/components";
import type { ApiError } from "@/lib/api/client";
import { createConnection, deleteConnection, renameConnection, testConnection } from "@/lib/api/endpoints";
import type { Connection, ConnectionTestResult, RoleCheck } from "@/lib/api/types";
import { formatDateTime, formatNumber, formatRelativeTime } from "@/lib/format";
import { useConnectionHealth, useDocumentTitle, useRefreshSchema, useSchema, useTargets } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";

const ROLE_INFO: Record<"reader" | "writer" | "owner", { label: string; use: string }> = {
  reader: { label: "Reader", use: "All queries, browsing, previews" },
  writer: { label: "Writer", use: "Approved inserts / updates / deletes only" },
  owner: { label: "Owner", use: "Schema introspection and approved sandbox DDL" },
};

function RoleRow({ name, check }: { name: "reader" | "writer" | "owner"; check: RoleCheck }) {
  return (
    <TR>
      <TD className="font-medium">{ROLE_INFO[name].label}</TD>
      <TD>
        {check.ok ? (
          <span className="inline-flex items-center gap-1 text-success">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Connected
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-danger">
            <XCircle className="h-4 w-4" aria-hidden="true" /> Failed
          </span>
        )}
      </TD>
      <TD>{check.read_only ? <Badge tone="success" icon={<Lock />}>Read-only</Badge> : <Badge>Can write</Badge>}</TD>
      <TD className="text-xs text-muted">{check.message ?? ROLE_INFO[name].use}</TD>
    </TR>
  );
}

function TestResultModal({ result, error, busy, name, onClose }: { result: ConnectionTestResult | null; error: unknown; busy: boolean; name: string; onClose(): void }) {
  return (
    <Modal
      open
      onClose={onClose}
      title={`Connection test: ${name}`}
      description="The server opens each database role and reports. No credentials are ever sent to the browser."
      size="lg"
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {busy ? (
        <SkeletonRows rows={4} />
      ) : error ? (
        <ErrorBanner error={error} title="Connection test failed" />
      ) : result ? (
        <div className="space-y-4">
          <div className={cn("flex items-start gap-2 rounded-md border px-3 py-2.5 text-sm", result.ok ? "border-success/30 bg-success-soft" : "border-danger/30 bg-danger-soft")} role="status">
            {result.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />}
            <span className="text-fg">{result.message}</span>
          </div>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-xs text-muted">Database</dt>
              <dd className="font-medium">{result.database_name}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Target</dt>
              <dd className="font-mono text-xs">{result.target_key}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Server</dt>
              <dd className="font-medium">{result.server_version ?? "-"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Latency</dt>
              <dd className="font-medium">{result.latency_ms !== null ? `${result.latency_ms} ms` : "-"}</dd>
            </div>
          </dl>
          <div className="overflow-hidden rounded-md border border-line">
            <Table>
              <THead>
                <tr>
                  <TH>Server-side role</TH>
                  <TH>Status</TH>
                  <TH>Access</TH>
                  <TH>Used for</TH>
                </tr>
              </THead>
              <TBody>
                <RoleRow name="reader" check={result.roles.reader} />
                <RoleRow name="writer" check={result.roles.writer} />
                <RoleRow name="owner" check={result.roles.owner} />
              </TBody>
            </Table>
          </div>
        </div>
      ) : null}
    </Modal>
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

  function runTest() {
    setTestOpen(true);
    test.reset();
    test.mutate();
  }

  async function checkHealth() {
    const result = await health.refetch();
    void queryClient.invalidateQueries({ queryKey: ["connections", workspace.id] });
    if (result.data) {
      if (result.data.status === "healthy") toast.success(`${connection.display_name} is healthy (${result.data.latency_ms ?? "?"} ms).`);
      else toast.error(result.data.message ?? `${connection.display_name} is ${result.data.status}.`);
    } else if (result.error) {
      toast.error(result.error);
    }
  }

  function refreshSchema() {
    refresh.mutate(connection.id, {
      onSuccess: (result) =>
        toast.success(
          result.changed
            ? `Schema changed: now version ${result.snapshot.version} (${result.snapshot.table_count} tables).`
            : `Schema is up to date (version ${result.snapshot.version}).`,
        ),
      onError: (error) => toast.error(error),
    });
  }

  return (
    <Card
      className={cn(active && "ring-2 ring-accent/40")}
      title={
        <span className="flex flex-wrap items-center gap-2">
          <Database className="h-4 w-4 text-accent" aria-hidden="true" />
          {connection.display_name}
          <StatusBadge status={status} />
          {active && <Badge tone="accent">Active</Badge>}
        </span>
      }
      description={
        <>
          Preconfigured target <span className="font-mono">{connection.target_key}</span> · database <span className="font-mono">{connection.database_name}</span> · PostgreSQL
        </>
      }
      actions={
        <>
          {!active && (
            <Button size="sm" onClick={onActivate}>
              Use this connection
            </Button>
          )}
          {canAdmin && (
            <Dropdown
              align="right"
              label={`More actions for ${connection.display_name}`}
              triggerClassName="h-7 border border-line-strong bg-surface px-2 text-xs text-fg shadow-sm hover:bg-sunken"
              trigger="More"
              items={[
                { id: "rename", label: "Rename", icon: <Pencil />, onSelect: onRename },
                { id: "delete", label: "Delete profile", icon: <Trash2 />, danger: true, separatorBefore: true, onSelect: onDelete },
              ]}
            />
          )}
        </>
      }
    >
      {health.data?.message && status !== "healthy" && (
        <p role="alert" className="mb-3 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-fg">
          {health.data.message}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm md:grid-cols-4">
        <div>
          <dt className="text-xs text-muted">Health</dt>
          <dd className="mt-0.5 font-medium capitalize">{health.isLoading ? "Checking…" : status}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Latency</dt>
          <dd className="mt-0.5 font-medium">{health.data?.latency_ms != null ? `${health.data.latency_ms} ms` : "-"}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Server version</dt>
          <dd className="mt-0.5 truncate font-medium" title={health.data?.server_version ?? undefined}>
            {health.data?.server_version ?? "-"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Last checked</dt>
          <dd className="mt-0.5 font-medium" title={formatDateTime(health.data?.checked_at ?? connection.last_checked_at)}>
            {formatRelativeTime(health.data?.checked_at ?? connection.last_checked_at)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Default access</dt>
          <dd className="mt-0.5">
            {connection.read_only_default ? (
              <Badge tone="success" icon={<Lock />}>
                Read-only
              </Badge>
            ) : (
              <Badge tone="warning">Read / write</Badge>
            )}
            {health.data?.reader_read_only === false && (
              <Badge tone="danger" className="ml-1" title="The reader role reported it is not read-only.">
                Reader can write
              </Badge>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Schema version</dt>
          <dd className="mt-0.5 font-medium">{schema.data ? `v${schema.data.version}` : connection.schema_version !== null ? `v${connection.schema_version}` : "-"}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Schema synced</dt>
          <dd className="mt-0.5 font-medium" title={formatDateTime(schema.data?.captured_at ?? connection.last_schema_sync_at)}>
            {formatRelativeTime(schema.data?.captured_at ?? connection.last_schema_sync_at)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Objects</dt>
          <dd className="mt-0.5 font-medium">{schema.data ? `${formatNumber(schema.data.table_count)} tables · ${formatNumber(schema.data.column_count)} columns` : schema.isLoading ? "Loading…" : "-"}</dd>
        </div>
      </dl>
      {schema.error ? <ErrorBanner error={schema.error} title="Could not load the schema snapshot" className="mt-3" /> : null}

      <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-3">
        <Button size="sm" icon={<ShieldCheck />} onClick={runTest}>
          Test connection
        </Button>
        <Button size="sm" icon={<Activity />} loading={health.isFetching} onClick={() => void checkHealth()}>
          Check health
        </Button>
        <Button size="sm" icon={<RefreshCw />} loading={refresh.isPending} onClick={refreshSchema}>
          Refresh schema
        </Button>
      </div>

      {schema.data && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer select-none text-xs font-medium text-muted hover:text-fg">Tables in the current snapshot</summary>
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
                        {table.columns.length} cols{table.row_estimate !== null && table.row_estimate >= 0 ? ` · ~${formatNumber(table.row_estimate)} rows` : ""}
                      </span>
                    </li>
                  )),
            )}
          </ul>
        </details>
      )}

      {testOpen && <TestResultModal name={connection.display_name} result={test.data ?? null} error={test.error} busy={test.isPending} onClose={() => setTestOpen(false)} />}
    </Card>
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
      toast.success(`Connection "${created.display_name}" added.`);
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
      title="Add connection profile"
      description="Profiles point at databases the server operator has preconfigured. QueryFlow does not accept hosts, ports, URLs or passwords from the browser."
      dismissable={!create.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={create.isPending}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="qf-add-connection" loading={create.isPending} disabled={!targetKey || !name.trim()}>
            Add connection
          </Button>
        </>
      }
    >
      <form id="qf-add-connection" onSubmit={submit} className="space-y-4">
        <ErrorBanner error={create.error} />
        {targets.error ? (
          <ErrorBanner error={targets.error} title="Could not load available targets" onRetry={() => void targets.refetch()} />
        ) : (
          <Field label="Database target" htmlFor="qf-conn-target" required hint={selected?.description}>
            <Select id="qf-conn-target" value={targetKey} onChange={(e) => setTargetKey(e.target.value)} disabled={targets.isLoading}>
              {targets.isLoading && <option value="">Loading…</option>}
              {(targets.data ?? []).map((target) => (
                <option key={target.target_key} value={target.target_key}>
                  {target.display_name} ({target.database_name}, PostgreSQL)
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Display name" htmlFor="qf-conn-name" required hint="Must be unique in this workspace.">
          <Input id="qf-conn-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="University (analytics)" autoComplete="off" data-autofocus="" />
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
      title="Rename connection"
      size="sm"
      dismissable={!rename.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={rename.isPending}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="qf-rename-connection" loading={rename.isPending} disabled={!name.trim() || unchanged}>
            Save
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
        <Field label="Display name" htmlFor="qf-rename-name" required>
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
      toast.success(`Connection "${connection.display_name}" deleted.`);
      onClose();
    },
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="Delete connection profile?"
      size="sm"
      dismissable={!remove.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={remove.isPending}>
            Cancel
          </Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
            Delete profile
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <ErrorBanner error={remove.error} />
        <p>
          This removes the profile <span className="font-semibold">{connection.display_name}</span> from the workspace. The database itself and its data are not touched.
        </p>
        <p className="text-muted">Past runs and drafts stay in History, but are no longer linked to a connection.</p>
      </div>
    </Modal>
  );
}

export default function ConnectionsPage() {
  useDocumentTitle("Connections");
  const { workspace, connections, connectionId, setConnectionId, can, connectionsLoading, connectionsError } = useWorkspace();
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [renaming, setRenaming] = useState<Connection | null>(null);
  const [deleting, setDeleting] = useState<Connection | null>(null);

  return (
    <Page>
      <PageHeader
        title="Connections"
        description={
          <>
            Connection profiles of <span className="font-medium text-fg">{workspace.name}</span>. Test them, check health and keep the schema snapshot current.
          </>
        }
        actions={
          can.admin ? (
            <Button variant="primary" icon={<Plus />} onClick={() => setAddOpen(true)}>
              Add connection
            </Button>
          ) : (
            <Badge title="Only admins and owners can add, rename or delete connections.">Managed by admins</Badge>
          )
        }
      />

      <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-line bg-surface px-4 py-3 text-sm shadow-card">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
        <p className="text-muted">
          <span className="font-medium text-fg">Credentials stay on the server.</span> The browser never receives a host, password or connection string. Reads use a read-only role; approved changes use a separate
          writer role; new tables are created only in the <span className="font-mono">sandbox</span> schema.
        </p>
      </div>

      {connectionsError ? (
        <ErrorState error={connectionsError} title="Could not load connections" onRetry={() => void queryClient.invalidateQueries({ queryKey: ["connections", workspace.id] })} />
      ) : connectionsLoading ? (
        <SkeletonRows rows={6} />
      ) : connections.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Cable />}
            title="No connections yet"
            description={can.admin ? "Add a profile for one of the preconfigured databases to start querying." : "Ask a workspace admin or owner to add a connection."}
            action={
              can.admin ? (
                <Button variant="primary" icon={<Plus />} onClick={() => setAddOpen(true)}>
                  Add connection
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <div className="space-y-4">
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
