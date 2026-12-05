// Small presentational pieces of an answer turn: plain-words summary, explanations, safety line, save dialog.
import { useEffect, useId, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, GraduationCap, ShieldAlert, ShieldCheck } from "lucide-react";
import { Badge, Button, cn, ErrorBanner, Field, Input, Modal, productVoice, Spinner, Textarea, useToast, ValidationPanel } from "@/components";
import type { ApiError } from "@/lib/api/client";
import { createSavedQuery } from "@/lib/api/endpoints";
import type { DraftValidation, ExplanationStep, PolicyResult, SavedQuery, SqlExplanation, SqlIntent } from "@/lib/api/types";
import { formatCell, truncateText } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";

/** Small rounded pill used for table and column names. */
export function NamePill({ children, mono = true }: { children: ReactNode; mono?: boolean }) {
  return <span className={cn("inline-flex items-center rounded-full bg-sunken px-2.5 py-0.5 text-xs text-fg ring-1 ring-line/70", mono && "font-mono")}>{children}</span>;
}

/** Section heading inside an answer card. */
export function TurnHeading({ children, className }: { children: ReactNode; className?: string }) {
  return <h3 className={cn("mb-1.5 text-xs font-semibold text-muted", className)}>{children}</h3>;
}

const OPERATOR_WORDS: Record<string, string> = {
  "=": "is",
  "==": "is",
  "!=": "is not",
  "<>": "is not",
  ">": "is more than",
  ">=": "is at least",
  "<": "is less than",
  "<=": "is at most",
  like: "looks like",
  ilike: "looks like",
  in: "is one of",
  "not in": "is not one of",
  "is null": "is empty",
  "is not null": "is not empty",
};

const FUNCTION_WORDS: Record<string, string> = { count: "Count of", sum: "Total", avg: "Average", min: "Lowest", max: "Highest" };

function shortName(name: string): string {
  const parts = name.split(".");
  return parts[parts.length - 1] || name;
}

function filterPhrase(filter: SqlIntent["filters"][number]): string {
  const op = OPERATOR_WORDS[filter.operator.trim().toLowerCase()] ?? filter.operator;
  const value = filter.value === null || filter.value === undefined || op.startsWith("is empty") || op.startsWith("is not empty") ? "" : ` ${formatCell(filter.value)}`;
  return `${shortName(filter.field)} ${op}${value}`;
}

/** Plain-words lines that describe the structured reading of a question ("How we read your question"). */
export function intentLines(intent: SqlIntent): { label: string; value: ReactNode }[] {
  const lines: { label: string; value: ReactNode }[] = [];
  const action =
    intent.intent === "select" ? "Looks up data" : intent.intent === "insert" ? "Adds a row" : intent.intent === "update" ? "Changes existing rows" : intent.intent === "delete" ? "Removes rows" : "Works with data";
  lines.push({ label: "Action", value: action + (intent.entities.length > 0 ? ` in ${intent.entities.map(shortName).join(", ")}` : "") });
  if (intent.fields.length > 0) lines.push({ label: "Shows", value: intent.fields.map(shortName).join(", ") });
  if (intent.aggregations.length > 0) lines.push({ label: "Calculates", value: intent.aggregations.map((a) => `${FUNCTION_WORDS[a.function.toLowerCase()] ?? a.function} ${shortName(a.field)}`.trim()).join(", ") });
  if (intent.filters.length > 0) lines.push({ label: "Only where", value: intent.filters.map(filterPhrase).join(" and ") });
  if (intent.group_by.length > 0) lines.push({ label: "Grouped by", value: intent.group_by.map(shortName).join(", ") });
  if (intent.order_by.length > 0)
    lines.push({ label: "Sorted by", value: intent.order_by.map((o) => `${shortName(o.field)} (${o.direction === "desc" ? "highest first" : "lowest first"})`).join(", ") });
  lines.push({ label: "How many", value: intent.limit === null ? "All matching rows" : `Up to ${intent.limit} ${intent.limit === 1 ? "row" : "rows"}` });
  return lines;
}

/** The plain-words summary of how the question was understood. */
export function IntentSummary({ intent, assumptions }: { intent: SqlIntent; assumptions: string[] }) {
  const notes = assumptions.length > 0 ? assumptions : intent.assumptions;
  return (
    <section aria-label="How we read your question" className="rounded-xl bg-sunken/70 px-4 py-3 ring-1 ring-line/60">
      <dl className="grid gap-x-4 gap-y-1.5 sm:grid-cols-[7rem_minmax(0,1fr)]">
        {intentLines(intent).map((line) => (
          <div key={line.label} className="contents">
            <dt className="text-xs font-medium text-muted">{line.label}</dt>
            <dd className="min-w-0 break-words text-sm text-fg">{line.value}</dd>
          </div>
        ))}
      </dl>
      {notes.length > 0 && (
        <div className="mt-2.5 border-t border-line/70 pt-2.5">
          <p className="text-xs font-medium text-muted">Assumptions we made</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-fg">
            {notes.map((note, i) => (
              <li key={i} className="break-words">
                {productVoice(note)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** "Teach me": the query explained step by step. */
export function LearningSteps({ steps }: { steps: ExplanationStep[] }) {
  if (steps.length === 0) return null;
  return (
    <section aria-label="Step by step" className="rounded-xl bg-accent-soft/60 px-4 py-3 ring-1 ring-accent/15">
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-accent">
        <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
        Step by step
      </h3>
      <ol className="space-y-2">
        {steps.map((step, i) => (
          <li key={i} className="flex gap-2.5 text-sm">
            <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface text-2xs font-semibold text-accent ring-1 ring-accent/25" aria-hidden="true">
              {i + 1}
            </span>
            <span className="min-w-0">
              <span className="font-medium text-fg">{productVoice(step.title)}.</span> <span className="text-fg/90">{productVoice(step.detail)}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Result of "Explain more" for the SQL currently in the editor. */
export function ExplainMorePanel({ explanation }: { explanation: SqlExplanation }) {
  const rows: { label: string; items: string[] }[] = [
    { label: "Joins", items: explanation.joins },
    { label: "Filters", items: explanation.filters },
    { label: "Tables", items: explanation.tables_used },
  ];
  return (
    <section aria-label="Plain-English explanation" className="space-y-3 rounded-xl bg-surface px-4 py-3 ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto text-sm font-semibold">Plain-English explanation</h3>
        <Badge tone={explanation.changes_data ? "warning" : "success"} dot>
          {explanation.changes_data ? "Changes data" : "Read only"}
        </Badge>
      </div>
      <p className="text-sm text-fg">{productVoice(explanation.summary)}</p>
      {explanation.steps.length > 0 && (
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          {explanation.steps.map((step, i) => (
            <li key={i}>
              <span className="font-medium">{productVoice(step.title)}.</span> {productVoice(step.detail)}
            </li>
          ))}
        </ol>
      )}
      <dl className="space-y-1.5">
        {rows
          .filter((row) => row.items.length > 0)
          .map((row) => (
            <div key={row.label} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <dt className="w-16 shrink-0 text-xs font-medium text-muted">{row.label}</dt>
              <dd className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                {row.items.map((item, i) => (
                  <NamePill key={i}>{item}</NamePill>
                ))}
              </dd>
            </div>
          ))}
        {explanation.output_description && (
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <dt className="w-16 shrink-0 text-xs font-medium text-muted">Result</dt>
            <dd className="min-w-0 flex-1 text-sm text-fg">{productVoice(explanation.output_description)}</dd>
          </div>
        )}
      </dl>
      {explanation.warnings.length > 0 && (
        <ul className="space-y-1">
          {explanation.warnings.map((warning, i) => (
            <li key={i} className="flex items-start gap-2 text-xs text-fg">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
              {productVoice(warning)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type AnyPolicy = PolicyResult | DraftValidation;

export interface SafetyLineProps {
  policy: AnyPolicy | null;
  /** The server is still checking the current text. */
  checking: boolean;
  error?: unknown;
  /** Show the full check list right away (Teach me, or a blocked query). */
  defaultOpen?: boolean;
  /** Heading of the details panel. */
  detailsTitle: string;
}

/** One friendly line ("Checked by the server: read-only, 8 of 8 checks passed") that expands into the full check list. */
export function SafetyLine({ policy, checking, error, defaultOpen = false, detailsTitle }: SafetyLineProps) {
  const [open, setOpen] = useState(defaultOpen);
  const detailsId = useId();
  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);

  const checks = policy?.checks ?? [];
  const passed = checks.filter((c) => c.passed).length;
  const status = policy?.status ?? null;
  const tally = checks.length > 0 ? `${passed} of ${checks.length} checks passed` : "no checks were needed";
  let tone: "ok" | "warn" | "bad" | "busy" = "busy";
  let text: ReactNode = "Checking it with the server…";
  if (error && !checking) {
    tone = "bad";
    text = "The safety check could not run. Try again in a moment.";
  } else if (!checking && policy) {
    if (status === "allowed" || status === "passed") {
      tone = "ok";
      text = (
        <>
          <span className="font-medium">Checked by the server:</span> read-only, {tally}.
        </>
      );
    } else if (status === "requires_approval") {
      tone = "warn";
      text = (
        <>
          <span className="font-medium">Checked by the server:</span> this changes data, so it needs approval first ({tally}).
        </>
      );
    } else if (status === "denied" || status === "failed") {
      tone = "bad";
      text = (
        <>
          <span className="font-medium">Blocked by a safety rule.</span> This query can't run as it is.
        </>
      );
    } else {
      tone = "warn";
      text = "Not checked yet.";
    }
  } else if (!checking && !policy) {
    tone = "warn";
    text = "Not checked yet. The server checks every query before it can run.";
  }

  return (
    <div>
      <div
        className={cn(
          "flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl px-3.5 py-2.5 text-sm",
          tone === "ok" && "bg-success-soft text-fg",
          tone === "warn" && "bg-warning-soft text-fg",
          tone === "bad" && "bg-danger-soft text-fg",
          tone === "busy" && "bg-sunken text-muted",
        )}
        role="status"
        aria-live="polite"
      >
        {tone === "busy" ? (
          <Spinner size="sm" />
        ) : tone === "bad" ? (
          <ShieldAlert className="h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
        ) : (
          <ShieldCheck className={cn("h-4 w-4 shrink-0", tone === "ok" ? "text-success" : "text-warning")} aria-hidden="true" />
        )}
        <p className="min-w-0 flex-1">{text}</p>
        {(!!policy || !!error) && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((value) => !value)}
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-muted hover:bg-surface/70 hover:text-fg"
          >
            {open ? "Hide details" : "See details"}
            <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")} aria-hidden="true" />
          </button>
        )}
      </div>
      {open && (
        <div id={detailsId} className="mt-2">
          <ValidationPanel policy={policy} loading={checking} error={error} title={detailsTitle} />
        </div>
      )}
    </div>
  );
}

export interface SaveQueryModalProps {
  open: boolean;
  onClose(): void;
  sql: string;
  defaultName: string;
  description: string;
  connectionId: string;
}

export function SaveQueryModal({ open, onClose, sql, defaultName, description: defaultDescription, connectionId }: SaveQueryModalProps) {
  const { workspace } = useWorkspace();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const nameId = useId();
  const descId = useId();
  const tagsId = useId();

  const save = useMutation<SavedQuery, ApiError>({
    mutationFn: () =>
      createSavedQuery({
        workspace_id: workspace.id,
        connection_id: connectionId,
        name: name.trim(),
        description: description.trim() || null,
        sql_text: sql,
        tags: parsedTags,
      }),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ["saved-queries"] });
      toast.success(`Saved "${saved.name}". Find it under Saved queries in SQL Studio.`);
      onClose();
    },
  });

  useEffect(() => {
    if (open) {
      setName(truncateText(defaultName.replace(/\s+/g, " ").trim(), 100));
      setDescription(truncateText(defaultDescription, 480));
      setTags("ask");
      save.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const parsedTags = Array.from(
    new Set(
      tags
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  );
  const nameError = name.trim().length === 0 ? "Give the query a name." : name.trim().length > 120 ? "At most 120 characters." : null;
  const tagsError = parsedTags.length > 10 ? "At most 10 tags." : parsedTags.some((tag) => tag.length > 30) ? "Each tag can be at most 30 characters." : null;
  const descriptionError = description.trim().length > 500 ? "At most 500 characters." : null;
  const valid = !nameError && !tagsError && !descriptionError;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Save query"
      description="Keeps the SQL so you can run it again later. It is checked again every time it runs."
      dismissable={!save.isPending}
      footer={
        <>
          <Button onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!valid} onClick={() => save.mutate()}>
            Save query
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !save.isPending) save.mutate();
        }}
      >
        <Field label="Name" htmlFor={nameId} required error={name !== "" || save.isError ? nameError : undefined}>
          <Input id={nameId} data-autofocus value={name} onChange={(e) => setName(e.target.value)} maxLength={140} invalid={!!nameError && name !== ""} />
        </Field>
        <Field label="Description" htmlFor={descId} error={descriptionError}>
          <Textarea id={descId} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Tags" htmlFor={tagsId} hint="Separate tags with commas, up to 10." error={tagsError}>
          <Input id={tagsId} value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>
        <ErrorBanner error={save.error} title="The query was not saved" />
      </form>
    </Modal>
  );
}
