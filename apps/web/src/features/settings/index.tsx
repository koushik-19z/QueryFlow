import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  CheckCircle2,
  Gauge,
  Lock,
  MessageSquareText,
  Monitor,
  Moon,
  Palette,
  ServerCog,
  ShieldCheck,
  Sun,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  ErrorBanner,
  ErrorState,
  Field,
  IconButton,
  Input,
  Modal,
  Page,
  PageHeader,
  SectionCard,
  SegmentedControl,
  Select,
  Skeleton,
  SkeletonRows,
  StatusPill,
  TabPanel,
  Tabs,
  Tooltip,
  useToast,
} from "@/components";
import type { ApiError } from "@/lib/api/client";
import { addMember, removeMember, updateMemberRole } from "@/lib/api/endpoints";
import type { AppSettings, WorkspaceMember, WorkspaceRole } from "@/lib/api/types";
import { useAuth } from "@/lib/auth";
import { formatBytes, formatDate, formatNumber } from "@/lib/format";
import { useDocumentTitle, useMembers, useReadiness, useSettings } from "@/lib/hooks";
import { useTheme } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspace";

type AssignableRole = Exclude<WorkspaceRole, "owner">;
const ASSIGNABLE: AssignableRole[] = ["viewer", "editor", "admin"];

const ROLE_NAMES: Record<WorkspaceRole, string> = { viewer: "Viewer", editor: "Editor", admin: "Admin", owner: "Owner" };

const ROLE_HELP: Record<WorkspaceRole, string> = {
  viewer: "Read-only: can look at data and run queries that read, but can't change anything. Sees only their own history.",
  editor: "Everything a viewer can do, plus ask for changes, save queries, upload diagrams and import files.",
  admin: "Everything an editor can do, plus approve changes, manage members and databases, and see everyone's history.",
  owner: "Full control of the workspace. The owner can't be changed or removed.",
};

const ROLE_TONE: Record<WorkspaceRole, "accent" | "dark" | "info" | "neutral"> = { owner: "dark", admin: "accent", editor: "info", viewer: "neutral" };

// ---- Small building blocks ---------------------------------------------------------------------------

function Row({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <dt className="min-w-0">
        <span className="block text-sm text-fg">{label}</span>
        {hint && <span className="mt-0.5 block text-xs text-muted">{hint}</span>}
      </dt>
      <dd className="shrink-0 text-right text-sm font-semibold tabular-nums text-fg">{value}</dd>
    </div>
  );
}

function YesNo({ value, yes = "Yes", no = "No", goodWhen = true }: { value: boolean; yes?: string; no?: string; goodWhen?: boolean }) {
  const good = value === goodWhen;
  return <StatusPill tone={good ? "success" : "warning"}>{value ? yes : no}</StatusPill>;
}

function num(limits: AppSettings["limits"], key: string): number | null {
  const value = limits[key];
  return typeof value === "number" ? value : null;
}

/** 30000 -> "30 seconds", 90000 -> "1.5 minutes", 500 -> "half a second". */
function friendlyTime(ms: number): string {
  if (ms < 1000) return ms === 500 ? "half a second" : `${formatNumber(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${formatNumber(Math.round(seconds * 10) / 10)} ${seconds === 1 ? "second" : "seconds"}`;
  const minutes = seconds / 60;
  return `${formatNumber(Math.round(minutes * 10) / 10)} ${minutes === 1 ? "minute" : "minutes"}`;
}

function show(value: number | null, format: (n: number) => string): string {
  return value === null ? "-" : format(value);
}

// ---- Appearance --------------------------------------------------------------------------------------

type ThemeChoice = "light" | "dark" | "system";
const FOLLOW_DEVICE_KEY = "qf.theme.followDevice";

function readFollow(): boolean {
  try {
    return window.localStorage.getItem(FOLLOW_DEVICE_KEY) === "1";
  } catch {
    return false;
  }
}

function deviceTheme(): "light" | "dark" {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function AppearanceCard() {
  const { theme, setTheme } = useTheme();
  const [follow, setFollow] = useState(readFollow);
  // "Match my device" stays selected only while the theme still equals the device setting
  // (switching with the top-bar button is an explicit choice that wins).
  const choice: ThemeChoice = follow && theme === deviceTheme() ? "system" : theme;

  // While this page is open and "Match my device" is chosen, follow device changes.
  useEffect(() => {
    if (!follow || !window.matchMedia) return;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => setTheme(query.matches ? "dark" : "light");
    query.addEventListener?.("change", apply);
    return () => query.removeEventListener?.("change", apply);
  }, [follow, setTheme]);

  function choose(next: ThemeChoice) {
    const followNext = next === "system";
    try {
      window.localStorage.setItem(FOLLOW_DEVICE_KEY, followNext ? "1" : "0");
    } catch {
      // ignore
    }
    setFollow(followNext);
    setTheme(followNext ? deviceTheme() : next);
  }

  return (
    <SectionCard icon={<Palette />} title="Appearance" subtitle="How QueryFlow looks on this device. Only you see this choice.">
      <SegmentedControl<ThemeChoice>
        label="Colour theme"
        size="sm"
        className="max-w-full flex-wrap"
        value={choice}
        onChange={choose}
        options={[
          { value: "light", label: "Light", icon: <Sun /> },
          { value: "dark", label: "Dark", icon: <Moon /> },
          { value: "system", label: "Same as device", icon: <Monitor /> },
        ]}
      />
      <p className="mt-3 text-xs text-muted">
        {choice === "system" ? `Your device is set to ${deviceTheme()} right now.` : "You can also switch quickly with the sun / moon button in the top bar."}
      </p>
    </SectionCard>
  );
}

// ---- General -----------------------------------------------------------------------------------------

function GeneralSettings({ settings }: { settings: AppSettings }) {
  const readiness = useReadiness();
  const { limits, model, retention, security } = settings;
  const allowedTypes = Array.isArray(limits.upload_allowed_types) ? limits.upload_allowed_types : [];
  const assistantReady = model.configured;

  const status = [
    { label: "QueryFlow's own storage", ok: readiness.data?.checks.platform_db?.ok, detail: readiness.data?.checks.platform_db?.latency_ms },
    { label: "Your database", ok: readiness.data?.checks.target_db?.ok, detail: readiness.data?.checks.target_db?.latency_ms },
    { label: "Updates installed", ok: readiness.data?.checks.migrations?.ok, detail: null },
    { label: "Query assistant", ok: readiness.data?.checks.model?.configured, detail: null },
  ];

  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <SectionCard icon={<Gauge />} title="Limits" subtitle="Set by the server to keep things fast and safe. They apply to everyone in the workspace.">
        <dl className="divide-y divide-line/70">
          <Row label="A query is stopped after" hint="So one slow query can't hold everyone up." value={show(num(limits, "sql_statement_timeout_ms"), friendlyTime)} />
          <Row label="Wait for a busy table up to" value={show(num(limits, "sql_lock_timeout_ms"), friendlyTime)} />
          <Row label="Rows shown per result" hint="Bigger results show the first rows with a notice." value={show(num(limits, "sql_max_rows"), (n) => `up to ${formatNumber(n)}`)} />
          <Row label="Size of one result" value={show(num(limits, "sql_max_result_bytes"), (n) => `up to ${formatBytes(n)}`)} />
          <Row label="Longest query" value={show(num(limits, "sql_max_query_chars"), (n) => `${formatNumber(n)} characters`)} />
          <Row label="Rows per page when browsing" value={show(num(limits, "table_page_size_max"), (n) => `up to ${formatNumber(n)}`)} />
          <Row label="Rows in one CSV download" value={show(num(limits, "export_max_rows"), (n) => `up to ${formatNumber(n)}`)} />
          <Row
            label="Files you import"
            value={`${show(num(limits, "import_max_mb"), (n) => `${n} MB`)} · ${show(num(limits, "import_max_rows"), (n) => `${formatNumber(n)} rows`)}`}
          />
          <Row
            label="Pictures you upload"
            hint={allowedTypes.length > 0 ? `Accepted: ${allowedTypes.map((t) => t.replace("image/", "").toUpperCase()).join(", ")}` : undefined}
            value={`${show(num(limits, "upload_max_mb"), (n) => `${n} MB`)} · ${show(num(limits, "upload_max_pixels"), (n) => `${formatNumber(Math.round(n / 1_000_000))} megapixels`)}`}
          />
          <Row label="Questions per minute" hint="For each person." value={show(num(limits, "ai_rate_limit_per_min"), (n) => `up to ${formatNumber(n)}`)} />
        </dl>
      </SectionCard>

      <div className="flex flex-col gap-5">
        <SectionCard
          icon={<MessageSquareText />}
          title="Query assistant"
          subtitle="Turns questions into queries and explains queries in plain English."
          actions={<StatusPill tone={assistantReady ? "success" : "warning"}>{assistantReady ? "Connected" : "Not configured"}</StatusPill>}
        >
          {assistantReady ? (
            <p className="text-sm text-muted">Ask QueryFlow, query explanations and Diagram to tables are ready to use.</p>
          ) : (
            <p className="rounded-2xl bg-warning-soft px-4 py-3 text-sm text-fg ring-1 ring-warning/25">
              Ask QueryFlow, explanations and Diagram to tables are switched off until your server administrator sets them up. SQL Studio, Tables and the Query Builder work as usual.
            </p>
          )}
          <ul className="mt-3 space-y-1.5 text-xs text-muted">
            <li className="flex gap-2">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
              It only sees table and column names, never your rows or passwords.
            </li>
            <li className="flex gap-2">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
              It can only suggest. Every query is checked by the server, and you decide whether to run it.
            </li>
          </ul>
        </SectionCard>

        <AppearanceCard />

        <SectionCard icon={<Archive />} title="What QueryFlow keeps" subtitle="Saved in QueryFlow's own storage, separate from your database.">
          <dl className="divide-y divide-line/70">
            <Row label="Query text" value={retention.store_sql_text ? "Kept" : "Only a fingerprint"} />
            <Row label="Questions you ask" value={retention.store_prompts ? "Kept" : "Not kept"} />
            <Row label="Result rows" hint="History keeps counts, column names and timing only." value={<YesNo value={retention.store_result_rows} yes="Kept" no="Never kept" goodWhen={false} />} />
            <Row label="Uploaded pictures" value={`Deleted after ${formatNumber(retention.upload_retention_days)} days`} />
          </dl>
        </SectionCard>
      </div>

      <SectionCard className="xl:col-span-2" icon={<ShieldCheck />} title="Security" subtitle="How QueryFlow keeps your data safe, in plain words.">
        <div className="grid gap-x-10 lg:grid-cols-2">
          <dl className="divide-y divide-line/70">
            <Row label="Questions and queries can only read" hint="Reads use a read-only account, so they can look but not change data." value={<YesNo value={security.read_only_default} />} />
            <Row label="Changes need approval" hint="Adding, editing or deleting rows waits for an admin or owner to approve." value={<YesNo value={security.mutation_approval_required} />} />
            <Row label="Any database address can be used" hint="Only databases set up on the server are allowed." value={<YesNo value={security.arbitrary_hosts_allowed} yes="Allowed" no="Blocked" goodWhen={false} />} />
          </dl>
          <dl className="divide-y divide-line/70 border-t border-line/70 pt-3 lg:border-t-0 lg:pt-0">
            <Row label="Areas of the database you can see" value={<span className="font-mono text-xs font-medium">{security.allowed_schemas.join(", ")}</span>} />
            <Row label="New tables are created in" hint="Imports and approved table designs never touch existing tables." value={<span className="font-mono text-xs font-medium">{security.ddl_target_schema}</span>} />
            <Row label="Database type" value={security.supported_dialects.map((d) => (d === "postgres" ? "PostgreSQL" : d)).join(", ")} />
          </dl>
        </div>
        <ul className="mt-4 grid gap-x-10 gap-y-2 rounded-2xl bg-sunken/70 p-4 text-xs text-muted ring-1 ring-line/60 lg:grid-cols-2">
          {[
            "Every query is checked before it runs, one statement at a time. Dangerous commands like deleting a whole table are always blocked.",
            "Queries can only use tables and columns that really exist. QueryFlow's internal tables are off limits.",
            "Risky changes ask you to type a short confirmation before they run.",
            "Everything that happens is written to an activity log that can't be edited.",
          ].map((text) => (
            <li key={text} className="flex gap-2">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
              {text}
            </li>
          ))}
        </ul>
      </SectionCard>

      <SectionCard className="xl:col-span-2" icon={<ServerCog />} title="System status" subtitle={`QueryFlow version ${settings.version}`}>
        {readiness.isLoading ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-busy="true">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-16 rounded-2xl" />
            ))}
          </div>
        ) : readiness.error || !readiness.data ? (
          <ErrorBanner error={readiness.error ?? new Error("No status information.")} title="Couldn't check the system status" onRetry={() => void readiness.refetch()} />
        ) : (
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {status.map((item) => (
              <div key={item.label} className="rounded-2xl bg-sunken/70 px-4 py-3 ring-1 ring-line/60">
                <dt className="text-xs text-muted">{item.label}</dt>
                <dd className="mt-1.5 flex items-center gap-2">
                  {item.ok === undefined ? (
                    <StatusPill tone="neutral">Unknown</StatusPill>
                  ) : item.ok ? (
                    <StatusPill tone="success">{item.label === "Query assistant" ? "Connected" : "Working"}</StatusPill>
                  ) : (
                    <StatusPill tone={item.label === "Query assistant" ? "warning" : "danger"}>{item.label === "Query assistant" ? "Not configured" : "Problem"}</StatusPill>
                  )}
                  {typeof item.detail === "number" && <span className="text-xs tabular-nums text-muted">{item.detail} ms</span>}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </SectionCard>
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
      toast.success(`${member.display_name || member.email} joined as ${ROLE_NAMES[member.role].toLowerCase()}.`);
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
      title="Add a member"
      description="They need a QueryFlow account first. Ask them to sign up, then add their email here."
      size="sm"
      dismissable={!add.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={add.isPending}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="qf-add-member" icon={<UserPlus />} loading={add.isPending} disabled={!email.trim()}>
            Add member
          </Button>
        </>
      }
    >
      <form id="qf-add-member" onSubmit={submit} className="space-y-4">
        <ErrorBanner error={add.error} />
        <Field label="Their email" htmlFor="qf-member-email" required>
          <Input id="qf-member-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="colleague@example.com" autoComplete="off" data-autofocus="" />
        </Field>
        <Field label="Role" htmlFor="qf-member-role" required hint={ROLE_HELP[role]}>
          <Select id="qf-member-role" value={role} onChange={(e) => setRole(e.target.value as AssignableRole)}>
            {ASSIGNABLE.map((r) => (
              <option key={r} value={r}>
                {ROLE_NAMES[r]}
              </option>
            ))}
          </Select>
        </Field>
        <p className="text-xs text-muted">Start with the smallest role that works. You can change it at any time.</p>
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
      toast.success(`${member.display_name || member.email} is now ${ROLE_NAMES[member.role].toLowerCase()}.`);
    },
    onError: (error) => toast.error(error),
  });

  const remove = useMutation<void, ApiError, WorkspaceMember>({
    mutationFn: (member) => removeMember(workspace.id, member.user_id),
    onSuccess: (_result, member) => {
      void queryClient.invalidateQueries({ queryKey: ["members", workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ["workspaces"] });
      toast.success(`${member.display_name || member.email} no longer has access to ${workspace.name}.`);
      setRemoving(null);
    },
  });

  function closeRemove() {
    remove.reset();
    setRemoving(null);
  }

  return (
    <div className="grid gap-5 xl:grid-cols-3">
      <SectionCard
        className="xl:col-span-2"
        icon={<Users />}
        title={`Members of ${workspace.name}`}
        subtitle={can.admin ? "Add people, change what they can do, or remove access. Every change is logged." : "Only admins and owners can change who has access."}
        bodyClassName="!px-0 !pb-2 !pt-4"
        actions={
          can.admin ? (
            <Button size="sm" variant="primary" icon={<UserPlus />} onClick={() => setAddOpen(true)}>
              Add member
            </Button>
          ) : undefined
        }
      >
        {members.isLoading ? (
          <SkeletonRows rows={3} className="px-5 pb-3" />
        ) : members.error ? (
          <ErrorState error={members.error} title="Couldn't load the members" onRetry={() => void members.refetch()} />
        ) : !members.data || members.data.length === 0 ? (
          <EmptyState
            icon={<Users />}
            title="No members yet"
            description="Add the people who should be able to use this workspace."
            action={
              can.admin ? (
                <Button variant="primary" icon={<UserPlus />} onClick={() => setAddOpen(true)}>
                  Add member
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="divide-y divide-line/70 border-t border-line/70" aria-label="Members">
            {members.data.map((member) => {
              const isSelf = member.user_id === user?.id;
              const locked = member.role === "owner" || isSelf;
              const busy = changeRole.isPending && changeRole.variables?.userId === member.user_id;
              const name = member.display_name || member.email;
              return (
                <li key={member.user_id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <Avatar name={name} size="md" accent={isSelf} />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
                      <span className="truncate">{name}</span>
                      {isSelf && <Badge>You</Badge>}
                    </p>
                    <p className="truncate text-xs text-muted">
                      {member.email} · joined {formatDate(member.joined_at)}
                    </p>
                  </div>
                  {can.admin && !locked ? (
                    <>
                      <Select
                        aria-label={`Role of ${name}`}
                        wrapperClassName="w-32"
                        className="h-9 rounded-full text-xs"
                        value={member.role}
                        disabled={busy}
                        onChange={(e) => changeRole.mutate({ userId: member.user_id, role: e.target.value as AssignableRole })}
                      >
                        {ASSIGNABLE.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_NAMES[r]}
                          </option>
                        ))}
                      </Select>
                      <Tooltip content={`Remove ${name}`}>
                        <IconButton label={`Remove ${name}`} variant="circle" size="sm" onClick={() => setRemoving(member)} className="hover:text-danger">
                          <Trash2 />
                        </IconButton>
                      </Tooltip>
                    </>
                  ) : (
                    <span className="flex items-center gap-2">
                      <Badge size="md" tone={ROLE_TONE[member.role]} title={ROLE_HELP[member.role]}>
                        {ROLE_NAMES[member.role]}
                      </Badge>
                      {can.admin && <span className="hidden text-2xs text-subtle sm:inline">{member.role === "owner" ? "Can't be changed" : "You can't change your own role"}</span>}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </SectionCard>

      <SectionCard icon={<ShieldCheck />} title="What each role can do" subtitle="The server checks the role on every request.">
        <ul className="space-y-2.5">
          {(["viewer", "editor", "admin", "owner"] as WorkspaceRole[]).map((r) => (
            <li key={r} className="rounded-2xl bg-sunken/70 px-4 py-3 ring-1 ring-line/60">
              <Badge size="md" tone={ROLE_TONE[r]}>
                {ROLE_NAMES[r]}
              </Badge>
              <p className="mt-1.5 text-xs leading-5 text-muted">{ROLE_HELP[r]}</p>
            </li>
          ))}
        </ul>
      </SectionCard>

      <AddMemberModal open={addOpen} onClose={() => setAddOpen(false)} workspaceId={workspace.id} />
      {removing && (
        <Modal
          open
          onClose={closeRemove}
          title="Remove this member?"
          size="sm"
          dismissable={!remove.isPending}
          footer={
            <>
              <Button variant="ghost" disabled={remove.isPending} onClick={closeRemove}>
                Keep them
              </Button>
              <Button variant="danger" icon={<Trash2 />} loading={remove.isPending} onClick={() => remove.mutate(removing)}>
                Remove member
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-sm">
            <ErrorBanner error={remove.error} />
            <p>
              <span className="font-semibold">{removing.display_name || removing.email}</span> will lose access to <span className="font-semibold">{workspace.name}</span> straight away.
            </p>
            <p className="text-muted">Their past queries stay in History. You can add them again later.</p>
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
      <PageHeader
        title="Settings"
        description="Limits, safety, appearance and who has access to this workspace."
        actions={
          <Tabs
            label="Settings sections"
            value={tab}
            onChange={(id) => setParams(id === "general" ? {} : { tab: id }, { replace: true })}
            tabs={[
              { id: "general", label: "General" },
              { id: "members", label: "Members & roles" },
            ]}
          />
        }
      />
      {tab === "general" ? (
        <TabPanel id="general">
          {settings.isLoading ? (
            <div className="grid gap-5 lg:grid-cols-2" aria-busy="true" aria-label="Loading settings">
              <Skeleton className="h-[30rem] rounded-2xl" />
              <div className="space-y-5">
                <Skeleton className="h-48 rounded-2xl" />
                <Skeleton className="h-40 rounded-2xl" />
              </div>
            </div>
          ) : settings.error || !settings.data ? (
            <ErrorState error={settings.error ?? new Error("Settings are unavailable.")} title="Couldn't load the settings" onRetry={() => void settings.refetch()} />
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
