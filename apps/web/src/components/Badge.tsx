import type { ReactNode } from "react";
import { AlertTriangle, ShieldAlert, ShieldCheck } from "lucide-react";
import type { RiskLevel } from "@/lib/api/types";
import { humanize } from "@/lib/format";
import { cn } from "./cn";

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger" | "accent";

const TONES: Record<BadgeTone, string> = {
  neutral: "bg-sunken text-muted border-line",
  info: "bg-info-soft text-info border-info/25",
  success: "bg-success-soft text-success border-success/25",
  warning: "bg-warning-soft text-warning border-warning/30",
  danger: "bg-danger-soft text-danger border-danger/25",
  accent: "bg-accent-soft text-accent border-accent/25",
};

export interface BadgeProps {
  tone?: BadgeTone;
  icon?: ReactNode;
  className?: string;
  title?: string;
  children: ReactNode;
}

export function Badge({ tone = "neutral", icon, className, title, children }: BadgeProps) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-2xs font-medium leading-4",
        TONES[tone],
        className,
      )}
    >
      {icon !== undefined && (
        <span className="inline-flex h-3 w-3 items-center [&>svg]:h-3 [&>svg]:w-3" aria-hidden="true">
          {icon}
        </span>
      )}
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

const STATUS_LABELS: Record<string, string> = {
  requires_approval: "Requires approval",
  rolled_back: "Rolled back",
  clarification_required: "Needs clarification",
};

/** Badge for any API status string (run, approval, proposal, policy, audit outcome, connection, draft). */
export function StatusBadge({ status, className }: { status: string | null | undefined; className?: string }) {
  if (!status) return <Badge className={className}>-</Badge>;
  return (
    <Badge tone={STATUS_TONES[status] ?? "neutral"} className={className}>
      {STATUS_LABELS[status] ?? humanize(status)}
    </Badge>
  );
}
