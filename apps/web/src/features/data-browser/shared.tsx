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
  if (connectionsLoading) return <LoadingBlock label="Loading connections…" className="h-full" />;
  if (connectionsError) return <ErrorState error={connectionsError} title="Could not load connections" className="h-full" />;
  return (
    <EmptyState
      className="h-full"
      icon={<Cable />}
      title="No database connection"
      description={
        can.admin
          ? "This workspace has no connection yet. Add the preconfigured demo database to start."
          : "This workspace has no connection yet. Ask a workspace admin to add one."
      }
      action={
        <Button variant="primary" onClick={() => navigate("/connections")}>
          Open connections
        </Button>
      }
    />
  );
}

/** Inline explanation of why a control is unavailable for the caller's role. */
export function PermissionNote({ role, needs, action, className }: { role: WorkspaceRole; needs: string; action: string; className?: string }) {
  return (
    <div role="note" className={cn("flex items-start gap-2 rounded-md border border-line bg-sunken px-3 py-2 text-xs text-muted", className)}>
      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <p>
        Your role in this workspace is <span className="font-medium text-fg">{role}</span>. {action} needs the {needs} role. The server enforces this on every
        request.
      </p>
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
