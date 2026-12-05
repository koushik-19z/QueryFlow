import { useEffect, useId, useState, type ReactNode } from "react";
import { ShieldAlert } from "lucide-react";
import type { RiskLevel } from "@/lib/api/types";
import { formatNumber } from "@/lib/format";
import { RiskBadge } from "./Badge";
import { Button } from "./Button";
import { CodeBlock } from "./CodeBlock";
import { ErrorBanner } from "./Feedback";
import { Input, Textarea } from "./Form";
import { Modal } from "./Modal";

export interface ApprovalModalProps {
  open: boolean;
  onClose(): void;
  /** For example "Request approval", "Approve mutation", "Approve DDL". */
  title: string;
  sql: string;
  /** The requester's stated purpose (shown read-only when reviewing). */
  purpose?: string;
  targetObjects: string[];
  /** Estimated affected rows; null = unavailable; undefined = not applicable (hidden). */
  affectedRows?: number | null;
  risk: RiskLevel;
  riskReasons?: string[];
  /** When set, confirm stays disabled until this phrase is typed exactly (case-insensitive, trimmed). */
  confirmationPhrase?: string | null;
  /** Shows a required reason / purpose textarea (3..500 characters). */
  requireReason?: boolean;
  reasonLabel?: string;
  confirmLabel?: string;
  confirmTone?: "primary" | "danger";
  busy?: boolean;
  error?: unknown;
  onConfirm(input: { reason: string; confirmationText: string }): void;
  /** Shows a Reject button; rejecting always requires a reason. */
  onReject?(input: { reason: string }): void;
  /** Extra preview content (before-image grid, change list, DDL statements). */
  children?: ReactNode;
}

const REASON_MIN = 3;
const REASON_MAX = 500;

/**
 * The single confirmation surface for consequential changes (plan 3.2 "Approval modal"):
 * SQL, purpose, target objects, affected-row estimate, risk level, typed confirmation for high risk,
 * explicit approve / reject. It only collects the decision - the server re-validates and executes.
 */
export function ApprovalModal({
  open,
  onClose,
  title,
  sql,
  purpose,
  targetObjects,
  affectedRows,
  risk,
  riskReasons,
  confirmationPhrase,
  requireReason = false,
  reasonLabel,
  confirmLabel = "Approve",
  confirmTone,
  busy = false,
  error,
  onConfirm,
  onReject,
  children,
}: ApprovalModalProps) {
  const [reason, setReason] = useState("");
  const [confirmationText, setConfirmationText] = useState("");
  const [rejectAttempted, setRejectAttempted] = useState(false);
  const reasonId = useId();
  const confirmId = useId();
  const phraseHintId = useId();

  useEffect(() => {
    if (open) {
      setReason("");
      setConfirmationText("");
      setRejectAttempted(false);
    }
  }, [open]);

  const trimmedReason = reason.trim();
  const reasonValid = trimmedReason.length >= REASON_MIN && trimmedReason.length <= REASON_MAX;
  const reasonTooLong = trimmedReason.length > REASON_MAX;
  const phraseRequired = !!confirmationPhrase;
  const phraseMatches = !phraseRequired || confirmationText.trim().toLowerCase() === (confirmationPhrase ?? "").trim().toLowerCase();
  const canConfirm = !busy && phraseMatches && !reasonTooLong && (!requireReason || reasonValid);
  const showReason = requireReason || !!onReject;
  const tone = confirmTone ?? (risk === "high" ? "danger" : "primary");
  const label = reasonLabel ?? (requireReason ? "Purpose" : "Reason");

  function reject() {
    if (!onReject) return;
    if (!reasonValid) {
      setRejectAttempted(true);
      document.getElementById(reasonId)?.focus();
      return;
    }
    onReject({ reason: trimmedReason });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="lg"
      dismissable={!busy}
      description="Check exactly what will change. Nothing happens until you confirm, and the server checks everything again right before it runs."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {onReject && (
            <Button variant="secondary" onClick={reject} disabled={busy}>
              Reject
            </Button>
          )}
          <Button
            variant={tone}
            loading={busy}
            disabled={!canConfirm}
            onClick={() => onConfirm({ reason: trimmedReason, confirmationText: confirmationText.trim() })}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={error} />

        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
          <div className="rounded-xl bg-sunken px-3.5 py-3">
            <dt className="text-xs font-medium text-muted">Risk level</dt>
            <dd className="mt-1">
              <RiskBadge risk={risk} />
            </dd>
          </div>
          <div className="rounded-xl bg-sunken px-3.5 py-3">
            <dt className="text-xs font-medium text-muted">Tables affected</dt>
            <dd className="mt-1 break-words font-mono text-xs text-fg">{targetObjects.length > 0 ? targetObjects.join(", ") : "-"}</dd>
          </div>
          {affectedRows !== undefined && (
            <div className="rounded-xl bg-sunken px-3.5 py-3">
              <dt className="text-xs font-medium text-muted">Rows affected (estimate)</dt>
              <dd className="mt-1 text-base font-semibold tabular-nums text-fg">{affectedRows === null ? "Not known yet" : formatNumber(affectedRows)}</dd>
            </div>
          )}
        </dl>

        {riskReasons && riskReasons.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted" aria-label="Why this risk level">
            {riskReasons.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        )}

        {purpose && (
          <div>
            <p className="text-xs font-medium text-muted">Why it was requested</p>
            <p className="mt-1 whitespace-pre-wrap break-words rounded-xl border border-line bg-sunken px-3.5 py-2.5 text-sm text-fg">{purpose}</p>
          </div>
        )}

        <div>
          <p className="mb-1 text-xs font-medium text-muted">SQL that will run</p>
          <CodeBlock code={sql} language="sql" maxHeight={220} />
        </div>

        {children}

        {showReason && (
          <div>
            <label htmlFor={reasonId} className="mb-1 block text-xs font-medium text-muted">
              {label}
              {requireReason ? <span className="ml-0.5 text-danger" aria-hidden="true">*</span> : onReject ? " (required to reject)" : ""}
            </label>
            <Textarea
              id={reasonId}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              maxLength={REASON_MAX + 50}
              disabled={busy}
              invalid={reasonTooLong || (rejectAttempted && !reasonValid)}
              placeholder={requireReason ? "Why is this change needed?" : "Optional note, saved with the decision"}
              data-autofocus={requireReason ? "" : undefined}
            />
            <p className={`mt-1 text-xs ${reasonTooLong || (rejectAttempted && !reasonValid) ? "text-danger" : "text-subtle"}`} role={rejectAttempted && !reasonValid ? "alert" : undefined}>
              {reasonTooLong
                ? `At most ${REASON_MAX} characters.`
                : rejectAttempted && !reasonValid
                  ? `Enter a reason of at least ${REASON_MIN} characters to reject.`
                  : requireReason
                    ? `${REASON_MIN}-${REASON_MAX} characters. Saved with the request and shown to the reviewer.`
                    : "Saved in the activity log."}
            </p>
          </div>
        )}

        {phraseRequired && (
          <div className="rounded-xl border border-danger/20 bg-danger-soft px-4 py-3">
            <div className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <label htmlFor={confirmId} className="block text-sm font-medium text-fg">
                  Type to confirm
                </label>
                <p id={phraseHintId} className="mt-0.5 text-xs text-muted">
                  This change is hard to undo. To go ahead, type <span className="select-all rounded-md bg-surface px-1.5 py-0.5 font-mono font-semibold text-fg">{confirmationPhrase}</span>
                </p>
                <Input
                  id={confirmId}
                  className="mt-2 font-mono"
                  value={confirmationText}
                  onChange={(e) => setConfirmationText(e.target.value)}
                  aria-describedby={phraseHintId}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                  invalid={confirmationText.length > 0 && !phraseMatches}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && canConfirm) onConfirm({ reason: trimmedReason, confirmationText: confirmationText.trim() });
                  }}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
