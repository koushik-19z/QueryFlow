import type { ReactNode } from "react";
import { AlertCircle, Loader2, RotateCw } from "lucide-react";
import { isApiError } from "@/lib/api/client";
import { Button } from "./Button";
import { cn } from "./cn";

// ---- Spinner / Skeleton ----------------------------------------------------------------------

export interface SpinnerProps {
  size?: "sm" | "md" | "lg";
  label?: string;
  className?: string;
}

const SPINNER_SIZES = { sm: "h-4 w-4", md: "h-5 w-5", lg: "h-8 w-8" } as const;

export function Spinner({ size = "md", label, className }: SpinnerProps) {
  return (
    <span role="status" className={cn("inline-flex items-center gap-2 text-muted", className)}>
      <Loader2 className={cn("animate-spin", SPINNER_SIZES[size])} aria-hidden="true" />
      {label ? <span className="text-sm">{label}</span> : <span className="sr-only">Loading</span>}
    </span>
  );
}

/** Centered spinner for a whole panel or page. */
export function LoadingBlock({ label = "Loading…", className }: { label?: string; className?: string }) {
  return (
    <div className={cn("flex min-h-[160px] items-center justify-center p-6", className)}>
      <Spinner label={label} />
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("animate-pulse rounded bg-line/70", className)} />;
}

export function SkeletonRows({ rows = 5, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("space-y-2", className)} role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className={cn("h-8", i % 3 === 2 ? "w-4/5" : "w-full")} />
      ))}
    </div>
  );
}

// ---- EmptyState ------------------------------------------------------------------------------

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 py-10 text-center", className)}>
      {icon !== undefined && (
        <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-sunken text-subtle [&>svg]:h-5 [&>svg]:w-5" aria-hidden="true">
          {icon}
        </div>
      )}
      <h3 className="text-sm font-semibold">{title}</h3>
      {description !== undefined && <p className="mt-1 max-w-md text-sm text-muted">{description}</p>}
      {action !== undefined && <div className="mt-4">{action}</div>}
    </div>
  );
}

// ---- Error rendering -------------------------------------------------------------------------

const CODE_TITLES: Record<string, string> = {
  NETWORK_ERROR: "Cannot reach the server",
  API_UNAVAILABLE: "Server unavailable",
  UNAUTHENTICATED: "Session expired",
  INVALID_CREDENTIALS: "Sign-in failed",
  INSUFFICIENT_ROLE: "Not allowed for your role",
  POLICY_DENIED: "Blocked by policy",
  APPROVAL_REQUIRED: "Approval required",
  DB_PERMISSION_DENIED: "Database permission denied",
  ARBITRARY_HOST_NOT_ALLOWED: "Target not allowed",
  NOT_FOUND: "Not found",
  TABLE_NOT_FOUND: "Table not found",
  USER_NOT_FOUND: "User not found",
  QUERY_TIMEOUT: "Query timed out",
  SQL_PARSE_ERROR: "SQL could not be parsed",
  SQL_EXECUTION_ERROR: "The database rejected the statement",
  INVALID_FILTER: "Invalid filter",
  UNKNOWN_COLUMN: "Unknown column",
  CONFIRMATION_MISMATCH: "Confirmation text does not match",
  INVALID_FILE: "File not accepted",
  IMPORT_VALIDATION_FAILED: "Import validation failed",
  DDL_EXECUTION_FAILED: "DDL execution failed",
  EMAIL_TAKEN: "Email already registered",
  ALREADY_MEMBER: "Already a member",
  CONFLICT: "Conflict",
  INVALID_STATE: "Action not available",
  STALE_PREVIEW: "Preview is out of date",
  SCHEMA_CHANGED: "Schema changed",
  AFFECTED_ROWS_CHANGED: "Affected rows changed",
  TABLE_ALREADY_EXISTS: "Table already exists",
  PAYLOAD_TOO_LARGE: "Too large",
  VALIDATION_ERROR: "Invalid input",
  RATE_LIMITED: "Too many requests",
  INTERNAL_ERROR: "Server error",
  MODEL_ERROR: "AI model error",
  MODEL_NOT_CONFIGURED: "AI model not configured",
  MODEL_TIMEOUT: "AI model timed out",
  CONNECTION_UNAVAILABLE: "Database unreachable",
};

export interface ErrorInfo {
  title: string;
  message: string;
  code: string | null;
  /** Extra lines derived from the envelope's `details` (violations, field errors, hints...). */
  lines: string[];
  retryable: boolean;
}

function asString(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number") return String(value);
  return null;
}

/** Turns any thrown value (ApiError envelope included) into display data. */
export function describeError(error: unknown): ErrorInfo {
  if (isApiError(error)) {
    const lines: string[] = [];
    const d = error.details ?? {};

    const policy = d.policy;
    if (policy && typeof policy === "object") {
      const violations = (policy as { violations?: unknown }).violations;
      if (Array.isArray(violations)) {
        for (const v of violations) {
          const message = v && typeof v === "object" ? asString((v as { message?: unknown }).message) : null;
          if (message && message !== error.message) lines.push(message);
        }
      }
    }
    if (Array.isArray(d.fields)) {
      for (const f of d.fields) {
        if (!f || typeof f !== "object") continue;
        const loc = (f as { loc?: unknown }).loc;
        const where = Array.isArray(loc) ? loc.filter((p) => p !== "body" && p !== "query").join(".") : asString(loc);
        const message = asString((f as { message?: unknown }).message);
        if (message) lines.push(where ? `${where}: ${message}` : message);
      }
    }
    if (Array.isArray(d.errors)) {
      for (const e of d.errors.slice(0, 20)) {
        if (!e || typeof e !== "object") continue;
        const item = e as { row?: unknown; column?: unknown; message?: unknown };
        const message = asString(item.message);
        if (message) lines.push(`Row ${asString(item.row) ?? "?"}, column ${asString(item.column) ?? "?"}: ${message}`);
      }
      const count = typeof d.error_count === "number" ? d.error_count : null;
      if (count !== null && count > 20) lines.push(`…and ${count - 20} more.`);
    }
    if (Array.isArray(d.suggestions)) {
      for (const s of d.suggestions) {
        const text = asString(s);
        if (text) lines.push(text);
      }
    }
    const hint = asString(d.hint);
    if (hint) lines.push(`Hint: ${hint}`);
    const dbMessage = asString(d.db_message);
    if (dbMessage && dbMessage !== error.message) lines.push(dbMessage);
    const reason = asString(d.reason);
    if (reason && reason !== error.message) lines.push(reason);
    if (typeof d.line === "number") lines.push(`At line ${d.line}${typeof d.column === "number" ? `, column ${d.column}` : ""}.`);
    if (typeof d.required === "string" && typeof d.actual === "string") lines.push(`Requires role ${d.required}; your role is ${d.actual}.`);
    if (typeof d.retry_after_s === "number") lines.push(`Try again in about ${Math.ceil(d.retry_after_s)} s.`);
    if (typeof d.timeout_ms === "number") lines.push(`Limit: ${d.timeout_ms} ms.`);
    if (d.rolled_back === true) lines.push("The transaction was rolled back; nothing was changed.");
    if (Array.isArray(d.allowed) && d.allowed.length > 0) lines.push(`Allowed in state: ${d.allowed.join(", ")}.`);
    if (Array.isArray(d.tables) && d.tables.length > 0) lines.push(`Tables: ${d.tables.join(", ")}.`);
    if (typeof d.request_id === "string") lines.push(`Request id: ${d.request_id}`);

    const retryable = error.status === 0 || error.status >= 500 || error.status === 408 || error.status === 429;
    return { title: CODE_TITLES[error.code] ?? "Request failed", message: error.message, code: error.code, lines, retryable };
  }
  if (error instanceof Error) return { title: "Something went wrong", message: error.message || "Unexpected error.", code: null, lines: [], retryable: true };
  if (typeof error === "string" && error) return { title: "Something went wrong", message: error, code: null, lines: [], retryable: true };
  return { title: "Something went wrong", message: "Unexpected error.", code: null, lines: [], retryable: true };
}

export interface ErrorBannerProps {
  error: unknown;
  title?: string;
  onRetry?(): void;
  className?: string;
  /** Extra content under the message (for example a PolicyChecks list). */
  children?: ReactNode;
}

/** Inline banner that renders the API error envelope (code, message and useful details). Renders nothing for a null error. */
export function ErrorBanner({ error, title, onRetry, className, children }: ErrorBannerProps) {
  if (error === null || error === undefined || error === false) return null;
  const info = describeError(error);
  return (
    <div role="alert" className={cn("rounded-md border border-danger/30 bg-danger-soft px-3 py-2.5 text-sm", className)}>
      <div className="flex items-start gap-2.5">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-fg">
            {title ?? info.title}
            {info.code && <span className="ml-2 font-mono text-2xs font-normal text-muted">{info.code}</span>}
          </p>
          <p className="mt-0.5 break-words text-fg/90">{info.message}</p>
          {info.lines.length > 0 && (
            <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs text-muted">
              {info.lines.map((line, i) => (
                <li key={i} className="break-words">
                  {line}
                </li>
              ))}
            </ul>
          )}
          {children}
        </div>
        {onRetry && (
          <Button size="sm" variant="secondary" icon={<RotateCw />} onClick={onRetry}>
            Retry
          </Button>
        )}
      </div>
    </div>
  );
}

export interface ErrorStateProps {
  error: unknown;
  title?: string;
  onRetry?(): void;
  className?: string;
}

/** Centered, page-level error (use ErrorBanner for inline errors). */
export function ErrorState({ error, title, onRetry, className }: ErrorStateProps) {
  const info = describeError(error);
  return (
    <div role="alert" className={cn("flex flex-col items-center justify-center px-6 py-10 text-center", className)}>
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-danger-soft text-danger" aria-hidden="true">
        <AlertCircle className="h-5 w-5" />
      </div>
      <h3 className="text-sm font-semibold">{title ?? info.title}</h3>
      <p className="mt-1 max-w-lg break-words text-sm text-muted">{info.message}</p>
      {info.lines.length > 0 && (
        <ul className="mt-2 max-w-lg space-y-0.5 text-xs text-muted">
          {info.lines.map((line, i) => (
            <li key={i} className="break-words">
              {line}
            </li>
          ))}
        </ul>
      )}
      {info.code && <p className="mt-2 font-mono text-2xs text-subtle">{info.code}</p>}
      {onRetry && (
        <Button className="mt-4" size="sm" icon={<RotateCw />} onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}
