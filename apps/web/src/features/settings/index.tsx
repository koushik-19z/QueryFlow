import { useState, type FormEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bot, CheckCircle2, Clock, Gauge, Lock, ShieldCheck, Trash2, UserPlus, Users, XCircle } from "lucide-react";
import {
  Badge,
  Button,
  Card,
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
  Table,
  TabPanel,
  Tabs,
  TBody,
  TD,
  TH,
  THead,
  TR,
  useToast,
} from "@/components";
import type { ApiError } from "@/lib/api/client";
import { addMember, removeMember, updateMemberRole } from "@/lib/api/endpoints";
import type { AppSettings, WorkspaceMember, WorkspaceRole } from "@/lib/api/types";
import { useAuth } from "@/lib/auth";
import { formatBytes, formatDate, formatDuration, formatNumber } from "@/lib/format";
import { useDocumentTitle, useMembers, useReadiness, useSettings } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";

type AssignableRole = Exclude<WorkspaceRole, "owner">;
const ASSIGNABLE: AssignableRole[] = ["viewer", "editor", "admin"];

const ROLE_HELP: Record<WorkspaceRole, string> = {
  viewer: "Run read-only queries, browse data, see own history.",
  editor: "Everything a viewer can do, plus request changes, save queries, upload images and preview imports.",
  admin: "Everything an editor can do, plus approve changes and DDL, manage members and connections, see all history.",
  owner: "Full control of the workspace. Cannot be changed or removed.",
};

// ---- General -----------------------------------------------------------------------------------------

function Row({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <dt className="min-w-0">
        <span className="block text-sm text-fg">{label}</span>
        {hint && <span className="block text-xs text-muted">{hint}</span>}
      </dt>
      <dd className="shrink-0 text-right text-sm font-medium text-fg">{value}</dd>
    </div>
  );
}

function YesNo({ value, yes = "Yes", no = "No", goodWhen = true }: { value: boolean; yes?: string; no?: string; goodWhen?: boolean }) {
  const good = value === goodWhen;
  return (
    <span className={`inline-flex items-center gap-1 ${good ? "text-success" : "text-warning"}`}>
      {good ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : <XCircle className="h-4 w-4" aria-hidden="true" />}
      {value ? yes : no}
    </span>
  );
}

function num(limits: AppSettings["limits"], key: string): number | null {
  const value = limits[key];
  return typeof value === "number" ? value : null;
}

function fmt(value: number | null, format: (n: number) => string): string {
  return value === null ? "-" : format(value);
}

function GeneralSettings({ settings }: { settings: AppSettings }) {
  const readiness = useReadiness();
  const { limits, model, retention, security } = settings;
  const allowedTypes = Array.isArray(limits.upload_allowed_types) ? limits.upload_allowed_types : [];

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title={<span className="flex items-center gap-2"><Gauge className="h-4 w-4 text-accent" aria-hidden="true" />Query and upload limits</span>} description="Enforced by the server on every request. They cannot be raised from the browser.">
        <dl className="divide-y divide-line">
          <Row label="Statement timeout" hint="A running query is cancelled after this time." value={fmt(num(limits, "sql_statement_timeout_ms"), formatDuration)} />
          <Row label="Lock timeout" value={fmt(num(limits, "sql_lock_timeout_ms"), formatDuration)} />
          <Row label="Max rows per result" hint="Larger results are truncated with a notice." value={fmt(num(limits, "sql_max_rows"), formatNumber)} />
          <Row label="Max result size" value={fmt(num(limits, "sql_max_result_bytes"), formatBytes)} />
          <Row label="Max SQL length" value={fmt(num(limits, "sql_max_query_chars"), (n) => `${formatNumber(n)} characters`)} />
          <Row label="Table page size (max)" value={fmt(num(limits, "table_page_size_max"), formatNumber)} />
          <Row label="CSV export (max rows)" value={fmt(num(limits, "export_max_rows"), formatNumber)} />
          <Row label="Import file" value={`${fmt(num(limits, "import_max_mb"), (n) => `${n} MB`)} · ${fmt(num(limits, "import_max_rows"), (n) => `${formatNumber(n)} rows`)}`} />
          <Row
            label="Image upload"
            hint={allowedTypes.length > 0 ? allowedTypes.map((t) => t.replace("image/", "").toUpperCase()).join(", ") : undefined}
            value={`${fmt(num(limits, "upload_max_mb"), (n) => `${n} MB`)} · ${fmt(num(limits, "upload_max_pixels"), (n) => `${formatNumber(Math.round(n / 1_000_000))} MP`)}`}
          />
          <Row label="AI requests" hint="Per user." value={fmt(num(limits, "ai_rate_limit_per_min"), (n) => `${formatNumber(n)} / minute`)} />
        </dl>
      </Card>

      <div className="space-y-4">
        <Card title={<span className="flex items-center gap-2"><Bot className="h-4 w-4 text-accent" aria-hidden="true" />Model provider</span>} description="The model only proposes SQL and schema drafts. It has no database access and no tools.">
          <dl className="divide-y divide-line">
            <Row label="Status" value={<YesNo value={model.configured} yes="Configured" no="Not configured" />} />
            <Row label="Provider" value={<span className="capitalize">{model.provider}</span>} />
            <Row label="Text model" value={<span className="font-mono text-xs">{model.text_model}</span>} />
            <Row label="Vision model" value={<span className="font-mono text-xs">{model.vision_model}</span>} />
            <Row label="Prompt version" value={<span className="font-mono text-xs">{model.prompt_version}</span>} />
          </dl>
          {!model.configured && (
            <p className="mt-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-fg">
              AI features (Ask QueryFlow, explanations, Image to SQL) are unavailable until the server operator sets a model API key. SQL Studio, Data and the Query Builder work without it.
            </p>
          )}
          <p className="mt-2 text-xs text-muted">The API key is held by the server and is never shown here. The model receives table and column names only - never row data or credentials.</p>
        </Card>

        <Card title={<span className="flex items-center gap-2"><Clock className="h-4 w-4 text-accent" aria-hidden="true" />Retention</span>} description="What QueryFlow keeps in its own platform database.">
          <dl className="divide-y divide-line">
            <Row label="SQL text of runs" value={retention.store_sql_text ? "Stored" : "Hash only"} />
            <Row label="Prompts" value={retention.store_prompts ? "Stored" : "Not stored"} />
            <Row label="Result rows" hint="History keeps counts, column names and timing only." value={<YesNo value={retention.store_result_rows} yes="Stored" no="Never stored" goodWhen={false} />} />
            <Row label="Uploaded images" value={`Deleted after ${formatNumber(retention.upload_retention_days)} days`} />
          </dl>
        </Card>
      </div>

      <Card
        className="lg:col-span-2"
        title={<span className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-accent" aria-hidden="true" />Security model</span>}
        description="The model proposes, the backend validates, the database enforces, the user approves."
      >
        <div className="grid gap-x-8 lg:grid-cols-2">
          <dl className="divide-y divide-line">
            <Row label="Queries read-only by default" hint="Reads run in a read-only transaction with a SELECT-only database role." value={<YesNo value={security.read_only_default} />} />
            <Row label="Changes require approval" hint="INSERT / UPDATE / DELETE run only after an admin or owner approves." value={<YesNo value={security.mutation_approval_required} />} />
            <Row label="Arbitrary hosts" hint="Only server-preconfigured databases can be used." value={<YesNo value={security.arbitrary_hosts_allowed} yes="Allowed" no="Blocked" goodWhen={false} />} />
          </dl>
          <dl className="divide-y divide-line">
            <Row label="Visible schemas" value={<span className="font-mono text-xs">{security.allowed_schemas.join(", ")}</span>} />
            <Row label="New tables go to" hint="Approved image proposals and imports never touch existing tables." value={<span className="font-mono text-xs">{security.ddl_target_schema}</span>} />
            <Row label="Dialects" value={security.supported_dialects.map((d) => (d === "postgres" ? "PostgreSQL" : d)).join(", ")} />
          </dl>
        </div>
        <ul className="mt-3 grid gap-x-8 gap-y-1.5 text-xs text-muted lg:grid-cols-2">
          <li className="flex gap-2"><Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />Every statement is parsed server-side; one statement at a time; DROP, TRUNCATE, GRANT, COPY and similar are always denied.</li>
          <li className="flex gap-2"><Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />Every table and column must exist in the current schema snapshot; system catalogs are off limits.</li>
          <li className="flex gap-2"><Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />High-risk approvals require typing a confirmation phrase.</li>
          <li className="flex gap-2"><Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />Every run, denial, error and approval is written to an append-only audit trail.</li>
        </ul>
      </Card>

      <Card className="lg:col-span-2" title="System status" description={`QueryFlow ${settings.version} · environment: ${settings.app_env}`}>
        {readiness.isLoading ? (
          <SkeletonRows rows={2} />
        ) : readiness.error || !readiness.data ? (
          <ErrorBanner error={readiness.error ?? new Error("No readiness data.")} title="Could not read system status" onRetry={() => void readiness.refetch()} />
        ) : (
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: "Platform database", ok: readiness.data.checks.platform_db?.ok, detail: readiness.data.checks.platform_db?.latency_ms != null ? `${readiness.data.checks.platform_db.latency_ms} ms` : null },
              { label: "Target database", ok: readiness.data.checks.target_db?.ok, detail: readiness.data.checks.target_db?.latency_ms != null ? `${readiness.data.checks.target_db.latency_ms} ms` : null },
              { label: "Migrations", ok: readiness.data.checks.migrations?.ok, detail: readiness.data.checks.migrations?.revision ?? null },
              { label: "Model", ok: readiness.data.checks.model?.configured, detail: readiness.data.checks.model?.provider ?? null },
            ].map((item) => (
              <div key={item.label} className="rounded-md border border-line px-3 py-2">
                <dt className="text-xs text-muted">{item.label}</dt>
                <dd className="mt-1 flex items-center gap-2 text-sm font-medium">
                  {item.ok === undefined ? <Badge>Unknown</Badge> : item.ok ? <Badge tone="success">OK</Badge> : <Badge tone="danger">Problem</Badge>}
                  {item.detail && <span className="truncate font-mono text-xs font-normal text-muted">{item.detail}</span>}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Card>
    </div>
  );
}

// ---- Members -----------------------------------------------------------------------------------------

function AddMemberModal({ open, onClose, workspaceId }: { open: boolean; onClose(): void; workspaceId: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<AssignableRole>("viewer");

  const add = useMutation<WorkspaceMember, ApiError>({
    mutationFn: () => addMember(workspaceId, { email: email.trim().toLowerCase(), role }),
    onSuccess: (member) => {
      void queryClient.invalidateQueries({ queryKey: ["members", workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ["workspaces"] });
      toast.success(`${member.display_name || member.email} added as ${member.role}.`);
      setEmail("");
      setRole("viewer");
      onClose();
    },
  });

  function close() {
    add.reset();
    onClose();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!email.trim() || add.isPending) return;
    add.mutate();
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title="Add member"
      description="The person must already have a QueryFlow account."
      size="sm"
      dismissable={!add.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={add.isPending}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="qf-add-member" loading={add.isPending} disabled={!email.trim()}>
            Add member
          </Button>
        </>
      }
    >
      <form id="qf-add-member" onSubmit={submit} className="space-y-4">
        <ErrorBanner error={add.error} />
        <Field label="Email" htmlFor="qf-member-email" required>
          <Input id="qf-member-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="colleague@example.com" autoComplete="off" data-autofocus="" />
        </Field>
        <Field label="Role" htmlFor="qf-member-role" required hint={ROLE_HELP[role]}>
          <Select id="qf-member-role" value={role} onChange={(e) => setRole(e.target.value as AssignableRole)}>
            {ASSIGNABLE.map((r) => (
              <option key={r} value={r}>
                {r.charAt(0).toUpperCase() + r.slice(1)}
              </option>
            ))}
          </Select>
        </Field>
      </form>
    </Modal>
  );
}

function MembersSettings() {
  const { workspace, can } = useWorkspace();
  const { user } = useAuth();
  const members = useMembers(workspace.id);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [addOpen, setAddOpen] = useState(false);
  const [removing, setRemoving] = useState<WorkspaceMember | null>(null);

  const changeRole = useMutation<WorkspaceMember, ApiError, { userId: string; role: AssignableRole }>({
    mutationFn: ({ userId, role }) => updateMemberRole(workspace.id, userId, role),
    onSuccess: (member) => {
      void queryClient.invalidateQueries({ queryKey: ["members", workspace.id] });
      toast.success(`${member.display_name || member.email} is now ${member.role}.`);
    },
    onError: (error) => toast.error(error),
  });

  const remove = useMutation<void, ApiError, WorkspaceMember>({
    mutationFn: (member) => removeMember(workspace.id, member.user_id),
    onSuccess: (_result, member) => {
      void queryClient.invalidateQueries({ queryKey: ["members", workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ["workspaces"] });
      toast.success(`${member.display_name || member.email} removed from the workspace.`);
      setRemoving(null);
    },
  });

  return (
    <div className="space-y-4">
      <Card
        title={
          <span className="flex items-center gap-2">
            <Users className="h-4 w-4 text-accent" aria-hidden="true" />
            Members of {workspace.name}
          </span>
        }
        description={can.admin ? "Add people, change roles or remove access. Every change is audited." : "Only admins and owners can change membership."}
        bodyClassName="p-0"
        actions={
          can.admin ? (
            <Button size="sm" variant="primary" icon={<UserPlus />} onClick={() => setAddOpen(true)}>
              Add member
            </Button>
          ) : undefined
        }
      >
        {members.isLoading ? (
          <SkeletonRows rows={3} className="p-4" />
        ) : members.error ? (
          <ErrorState error={members.error} title="Could not load members" onRetry={() => void members.refetch()} />
        ) : !members.data || members.data.length === 0 ? (
          <EmptyState icon={<Users />} title="No members" />
        ) : (
          <Table>
            <THead>
              <tr>
                <TH>Member</TH>
                <TH>Role</TH>
                <TH>Joined</TH>
                {can.admin && <TH className="text-right">Actions</TH>}
              </tr>
            </THead>
            <TBody>
              {members.data.map((member) => {
                const isSelf = member.user_id === user?.id;
                const locked = member.role === "owner" || isSelf;
                const busy = changeRole.isPending && changeRole.variables?.userId === member.user_id;
                return (
                  <TR key={member.user_id}>
                    <TD>
                      <span className="block font-medium text-fg">
                        {member.display_name || member.email}
                        {isSelf && <Badge className="ml-2">You</Badge>}
                      </span>
                      <span className="block text-xs text-muted">{member.email}</span>
                    </TD>
                    <TD>
                      {can.admin && !locked ? (
                        <Select
                          aria-label={`Role of ${member.display_name || member.email}`}
                          wrapperClassName="w-32"
                          className="h-8 text-xs"
                          value={member.role}
                          disabled={busy}
                          onChange={(e) => changeRole.mutate({ userId: member.user_id, role: e.target.value as AssignableRole })}
                        >
                          {ASSIGNABLE.map((r) => (
                            <option key={r} value={r}>
                              {r.charAt(0).toUpperCase() + r.slice(1)}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <Badge tone={member.role === "owner" ? "accent" : member.role === "admin" ? "info" : "neutral"} title={ROLE_HELP[member.role]}>
                          {member.role.charAt(0).toUpperCase() + member.role.slice(1)}
                        </Badge>
                      )}
                    </TD>
                    <TD className="text-muted">{formatDate(member.joined_at)}</TD>
                    {can.admin && (
                      <TD className="text-right">
                        {locked ? (
                          <span className="text-xs text-subtle">{member.role === "owner" ? "Owner cannot be changed" : "You cannot change yourself"}</span>
                        ) : (
                          <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={() => setRemoving(member)} aria-label={`Remove ${member.display_name || member.email}`}>
                            Remove
                          </Button>
                        )}
                      </TD>
                    )}
                  </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </Card>

      <Card title="What each role can do">
        <dl className="grid gap-3 sm:grid-cols-2">
          {(["viewer", "editor", "admin", "owner"] as WorkspaceRole[]).map((r) => (
            <div key={r} className="rounded-md border border-line px-3 py-2">
              <dt className="text-sm font-semibold capitalize">{r}</dt>
              <dd className="mt-0.5 text-xs text-muted">{ROLE_HELP[r]}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-xs text-muted">Roles are checked by the server on every request; hiding a button here is only a convenience.</p>
      </Card>

      <AddMemberModal open={addOpen} onClose={() => setAddOpen(false)} workspaceId={workspace.id} />
      {removing && (
        <Modal
          open
          onClose={() => {
            remove.reset();
            setRemoving(null);
          }}
          title="Remove member?"
          size="sm"
          dismissable={!remove.isPending}
          footer={
            <>
              <Button
                variant="ghost"
                disabled={remove.isPending}
                onClick={() => {
                  remove.reset();
                  setRemoving(null);
                }}
              >
                Cancel
              </Button>
              <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate(removing)}>
                Remove member
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-sm">
            <ErrorBanner error={remove.error} />
            <p>
              <span className="font-semibold">{removing.display_name || removing.email}</span> will lose access to <span className="font-semibold">{workspace.name}</span>. Their past runs stay in History.
            </p>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ---- Page --------------------------------------------------------------------------------------------

export default function SettingsPage() {
  useDocumentTitle("Settings");
  const settings = useSettings();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "members" ? "members" : "general";

  return (
    <Page>
      <PageHeader title="Settings" description="Server limits, model provider, retention, the security model and who has access to this workspace." />
      <Tabs
        label="Settings sections"
        className="mb-4"
        value={tab}
        onChange={(id) => setParams(id === "general" ? {} : { tab: id }, { replace: true })}
        tabs={[
          { id: "general", label: "Limits & security" },
          { id: "members", label: "Members & roles" },
        ]}
      />
      {tab === "general" ? (
        <TabPanel id="general">
          {settings.isLoading ? (
            <SkeletonRows rows={8} />
          ) : settings.error || !settings.data ? (
            <ErrorState error={settings.error ?? new Error("Settings are unavailable.")} title="Could not load settings" onRetry={() => void settings.refetch()} />
          ) : (
            <GeneralSettings settings={settings.data} />
          )}
        </TabPanel>
      ) : (
        <TabPanel id="members">
          <MembersSettings />
        </TabPanel>
      )}
    </Page>
  );
}
