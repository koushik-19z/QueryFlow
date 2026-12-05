import type { ReactNode } from "react";
import { AlertTriangle, ShieldAlert, ShieldCheck } from "lucide-react";
import type { RiskLevel } from "@/lib/api/types";
import { humanize } from "@/lib/format";
import { cn } from "./cn";

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger" | "accent" | "dark";

const TONES: Record<BadgeTone, string> = {
  neutral: "bg-sunken text-muted border-line",
  info: "bg-info-soft text-info border-info/20",
  success: "bg-success-soft text-success border-success/20",
  warning: "bg-warning-soft text-warning border-warning/25",
  danger: "bg-danger-soft text-danger border-danger/20",
  accent: "bg-accent-soft text-accent border-accent/20",
  dark: "bg-ink text-ink-fg border-transparent",
};

const DOTS: Record<BadgeTone, string> = {
  neutral: "bg-subtle",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  accent: "bg-brand",
  dark: "bg-brand",
};

export interface BadgeProps {
  tone?: BadgeTone;
  icon?: ReactNode;
  /** Small colored dot before the text (status style). Ignored when `icon` is set. */
  dot?: boolean;
  /** "sm" (default, 11px) or "md" (12px, roomier; used by StatusPill in tables). */
  size?: "sm" | "md";
  className?: string;
  title?: string;
  children: ReactNode;
}

export function Badge({ tone = "neutral", icon, dot = false, size = "sm", className, title, children }: BadgeProps) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-full border font-medium",
        size === "md" ? "gap-1.5 px-2.5 py-1 text-xs leading-4" : "gap-1 px-2 py-0.5 text-2xs leading-4",
        TONES[tone],
        className,
      )}
    >
      {icon !== undefined ? (
        <span className="inline-flex h-3 w-3 items-center [&>svg]:h-3 [&>svg]:w-3" aria-hidden="true">
          {icon}
        </span>
      ) : dot ? (
        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", DOTS[tone])} aria-hidden="true" />
      ) : null}
      {children}
    </span>
  );
}

const RISK: Record<RiskLevel, { tone: BadgeTone; label: string; icon: ReactNode }> = {
  low: { tone: "success", label: "Low risk", icon: <ShieldCheck /> },
  medium: { tone: "warning", label: "Medium risk", icon: <AlertTriangle /> },
  high: { tone: "danger", label: "High risk", icon: <ShieldAlert /> },
};

export function RiskBadge({ risk, className }: { risk: RiskLevel; className?: string }) {
  const meta = RISK[risk] ?? RISK.high;
  return (
    <Badge tone={meta.tone} icon={meta.icon} className={className}>
      {meta.label}
    </Badge>
  );
}

// One place that maps every status word used by the API to a tone.
const STATUS_TONES: Record<string, BadgeTone> = {
  // runs
  succeeded: "success",
  failed: "danger",
  denied: "danger",
  timeout: "warning",
  rolled_back: "warning",
  unknown: "neutral",
  // approvals
  pending: "warning",
  executed: "success",
  rejected: "danger",
  cancelled: "neutral",
  approved: "success",
  // proposals
  draft: "info",
  // policy
  allowed: "success",
  requires_approval: "warning",
  passed: "success",
  skipped: "neutral",
  // audit outcome
  success: "success",
  error: "danger",
  // connections
  healthy: "success",
  unreachable: "danger",
  // drafts
  ready: "success",
  clarification_required: "info",
  refused: "danger",
};

// Plain-language labels. Anything not listed is humanized ("rolled_back" -> "Rolled back").
const STATUS_LABELS: Record<string, string> = {
  succeeded: "Completed",
  denied: "Blocked",
  timeout: "Timed out",
  executed: "Applied",
  requires_approval: "Needs approval",
  rolled_back: "Rolled back",
  clarification_required: "Needs more detail",
  refused: "Can't do this",
  unknown: "Unknown",
};

/** Tone for any API status string (for custom renderings). */
export function statusTone(status: string | null | undefined): BadgeTone {
  return (status && STATUS_TONES[status]) || "neutral";
}

/** Plain-language label for any API status string. */
export function statusLabel(status: string | null | undefined): string {
  if (!status) return "-";
  return STATUS_LABELS[status] ?? humanize(status);
}

/** Small pill for any API status string (run, approval, proposal, policy, audit outcome, connection, draft). */
export function StatusBadge({ status, className }: { status: string | null | undefined; className?: string }) {
  if (!status) return <Badge className={className}>-</Badge>;
  return (
    <Badge tone={statusTone(status)} dot className={className}>
      {statusLabel(status)}
    </Badge>
  );
}

export interface StatusPillProps {
  /** An API status word ("succeeded", "pending", "denied"...) - or pass `tone` + `children` for a custom pill. */
  status?: string | null;
  tone?: BadgeTone;
  children?: ReactNode;
  className?: string;
  title?: string;
}

/** Roomier "● Completed" pill for tables and cards (the reference's status column). */
export function StatusPill({ status, tone, children, className, title }: StatusPillProps) {
  return (
    <Badge tone={tone ?? statusTone(status)} dot size="md" className={cn("bg-surface", className)} title={title}>
      {children ?? statusLabel(status)}
    </Badge>
  );
}
