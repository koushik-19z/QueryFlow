// Small pieces shared by the data browser, query builder and import pages.
import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Cable, Lock } from "lucide-react";
import { Button, cn, EmptyState, ErrorState, LoadingBlock } from "@/components";
import type { JsonValue, TableFilter, WorkspaceRole } from "@/lib/api/types";
import { formatCell, splitQualifiedName } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";

/** Canonical data-browser URL of a table ("public.students" -> "/data/public/students"). */
export function tablePath(qualified: string): string {
  const { schema, table } = splitQualifiedName(qualified);
  return `/data/${encodeURIComponent(schema)}/${encodeURIComponent(table)}`;
}

/** Router state understood by the table page: opens it with these filters applied (kept out of the URL). */
export interface TableLinkState {
  filters?: TableFilter[];
}

/**
 * Renders children with the active connection id, or the matching loading / error / empty state.
 * Every page in these features needs a connection before it can do anything.
 */
export function ConnectionGate({ children }: { children(connectionId: string): ReactNode }) {
  const { connectionId, connectionsLoading, connectionsError, can } = useWorkspace();
  const navigate = useNavigate();
  if (connectionId) return <>{children(connectionId)}</>;
  if (connectionsLoading) return <LoadingBlock label="Loading your databases…" className="h-full" />;
  if (connectionsError) return <ErrorState error={connectionsError} title="Couldn't load this workspace's databases" className="h-full" />;
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="qf-card w-full max-w-lg">
        <EmptyState
          icon={<Cable />}
          title="No database in this workspace yet"
          description={
            can.admin
              ? "Add a database connection first. The demo database is ready to add with one click."
              : "Ask a workspace admin to add a database connection. Then you can come back here."
          }
          action={
            <Button variant="primary" onClick={() => navigate("/connections")}>
              Open Databases
            </Button>
          }
        />
      </div>
    </div>
  );
}

const ROLE_WORDS: Record<string, string> = { viewer: "Viewer", editor: "Editor", admin: "Admin", owner: "Owner" };

/** Plain name of a workspace role ("viewer" -> "Viewer"). */
export function roleName(role: string): string {
  return ROLE_WORDS[role] ?? role;
}

/** Inline explanation of why a control is unavailable for the caller's role. */
export function PermissionNote({ role, needs, action, className }: { role: WorkspaceRole; needs: string; action: string; className?: string }) {
  const readOnly = role === "viewer";
  return (
    <div role="note" className={cn("flex items-start gap-3 rounded-2xl bg-surface px-4 py-3 text-sm shadow-soft ring-1 ring-line/70", className)}>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sunken text-muted ring-1 ring-line" aria-hidden="true">
        <Lock className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <p className="font-medium text-fg">{readOnly ? "Read-only: you can look, but not change data" : `You're signed in as ${roleName(role)}`}</p>
        <p className="mt-0.5 text-xs text-muted">
          {action} needs the {roleName(needs)} role or higher. Ask a workspace admin if you need it.
        </p>
      </div>
    </div>
  );
}

/** A value from a result row: NULL is visually distinct from an empty string, booleans and JSON are readable. */
export function CellValue({ value, numeric = false, className }: { value: JsonValue | undefined; numeric?: boolean; className?: string }) {
  if (value === null || value === undefined) return <span className={cn("select-none font-mono text-2xs uppercase tracking-wide text-subtle", className)}>NULL</span>;
  if (value === "") return <span className={cn("select-none text-2xs italic text-subtle", className)}>empty string</span>;
  if (typeof value === "boolean") return <span className={cn("font-mono text-xs", className)}>{value ? "true" : "false"}</span>;
  return <span className={cn(numeric && "tabular-nums", className)}>{formatCell(value)}</span>;
}

/** Full-length rendering for detail views (pretty JSON, preserved whitespace). */
export function fullValueText(value: JsonValue | undefined): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "object") {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
  return String(value);
}
