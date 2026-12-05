// Plain-language labels shared by the approvals inbox, its drawers and the proposal list.
import { StatusPill, type BadgeTone } from "@/components";
import type { ApprovalSummary, ConfidenceSummary, ImageSourceType, ReviewState, RiskLevel } from "@/lib/api/types";
import { formatNumber } from "@/lib/format";

export const SOURCE_LABELS: Record<ImageSourceType, string> = {
  erd: "Table diagram",
  table_screenshot: "Screenshot of a table",
  sql_task: "Written task",
  handwritten: "Hand-drawn sketch",
  unknown: "Picture",
};

export const REVIEW_STATE_LABEL: Record<ReviewState, string> = { draft: "Waiting", approved: "Created", rejected: "Rejected" };
export const REVIEW_STATE_TONE: Record<ReviewState, BadgeTone> = { draft: "warning", approved: "success", rejected: "danger" };

const RISK: Record<RiskLevel, { tone: BadgeTone; label: string }> = {
  low: { tone: "success", label: "Low risk" },
  medium: { tone: "warning", label: "Medium risk" },
  high: { tone: "danger", label: "High risk" },
};

/** "● Low risk" pill in the same roomy style as the status column. */
export function RiskPill({ risk }: { risk: RiskLevel }) {
  const meta = RISK[risk] ?? RISK.high;
  return <StatusPill tone={meta.tone}>{meta.label}</StatusPill>;
}

/** "How sure we are" as a word instead of a raw score. */
export function sureness(value: number, threshold: number): { word: "High" | "Medium" | "Low"; tone: BadgeTone } {
  if (value < threshold) return { word: "Low", tone: "warning" };
  if (value >= Math.max(0.85, threshold)) return { word: "High", tone: "success" };
  return { word: "Medium", tone: "neutral" };
}

export function SurenessPill({ summary }: { summary: ConfidenceSummary }) {
  const { word, tone } = sureness(summary.overall, summary.threshold);
  const low = summary.low_confidence_count;
  return (
    <StatusPill tone={tone} title={low > 0 ? `${low} ${low === 1 ? "item needs" : "items need"} a second look` : undefined}>
      {word}
      {low > 0 ? ` · check ${low}` : ""}
    </StatusPill>
  );
}

function shortTable(qualified: string): string {
  return qualified.replace(/^public\./, "");
}

/** "Change 1 row in students", "Delete 3 rows from enrollments", "Add a row to courses". */
export function approvalSummary(approval: Pick<ApprovalSummary, "statement_type" | "target_table" | "affected_rows" | "affected_rows_estimate">): string {
  const rows = approval.affected_rows ?? approval.affected_rows_estimate;
  const table = shortTable(approval.target_table);
  const count = rows === null ? "rows" : `${formatNumber(rows)} ${rows === 1 ? "row" : "rows"}`;
  if (approval.statement_type === "insert") return rows === null || rows === 1 ? `Add a row to ${table}` : `Add ${count} to ${table}`;
  if (approval.statement_type === "delete") return `Delete ${count} from ${table}`;
  return `Change ${count} in ${table}`;
}
