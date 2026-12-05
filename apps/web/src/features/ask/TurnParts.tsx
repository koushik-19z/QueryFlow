// Small presentational pieces of an assistant turn: intent summary, explanations, model footer, save dialog.
import { useEffect, useId, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, GraduationCap } from "lucide-react";
import { Badge, Button, ErrorBanner, Field, Input, Modal, Textarea, useToast } from "@/components";
import type { ApiError } from "@/lib/api/client";
import { createSavedQuery } from "@/lib/api/endpoints";
import type { ExplanationStep, SavedQuery, SqlDraft, SqlExplanation, SqlIntent } from "@/lib/api/types";
import { formatCell, formatDateTime, formatDuration, formatNumber, truncateText } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <dt className="w-24 shrink-0 text-2xs font-semibold uppercase tracking-wide text-subtle">{label}</dt>
      <dd className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-xs text-fg">{children}</dd>
    </div>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return <span className="rounded border border-line bg-sunken px-1.5 py-0.5 font-mono text-2xs text-fg">{children}</span>;
}

/** The model's structured reading of the request (API.md 3.13 `intent`). */
export function IntentSummary({ intent, assumptions }: { intent: SqlIntent; assumptions: string[] }) {
  const notes = assumptions.length > 0 ? assumptions : intent.assumptions;
  return (
    <section aria-label="How the request was understood" className="rounded-md border border-line bg-surface px-3 py-2.5">
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">How I read your request</h3>
      <dl className="space-y-1.5">
        <Row label="Intent">
          <Badge tone={intent.intent === "select" ? "info" : "warning"}>{intent.intent.toUpperCase()}</Badge>
        </Row>
        {intent.entities.length > 0 && (
          <Row label="Entities">
            {intent.entities.map((entity) => (
              <Chip key={entity}>{entity}</Chip>
            ))}
          </Row>
        )}
        {intent.fields.length > 0 && (
          <Row label="Fields">
            {intent.fields.map((field) => (
              <Chip key={field}>{field}</Chip>
            ))}
          </Row>
        )}
        {intent.filters.length > 0 && (
          <Row label="Filters">
            {intent.filters.map((filter, i) => (
              <Chip key={i}>
                {filter.field} {filter.operator} {formatCell(filter.value)}
              </Chip>
            ))}
          </Row>
        )}
        {intent.aggregations.length > 0 && (
          <Row label="Aggregates">
            {intent.aggregations.map((aggregation, i) => (
              <Chip key={i}>
                {aggregation.function}({aggregation.field})
              </Chip>
            ))}
          </Row>
        )}
        {intent.group_by.length > 0 && (
          <Row label="Group by">
            {intent.group_by.map((field) => (
              <Chip key={field}>{field}</Chip>
            ))}
          </Row>
        )}
        {intent.order_by.length > 0 && (
          <Row label="Order">
            {intent.order_by.map((order, i) => (
              <Chip key={i}>
                {order.field} {order.direction}
              </Chip>
            ))}
          </Row>
        )}
        <Row label="Limit">{intent.limit === null ? <span className="text-muted">none stated</span> : <Chip>{intent.limit}</Chip>}</Row>
        {notes.length > 0 && (
          <Row label="Assumptions">
            <ul className="w-full list-disc space-y-0.5 pl-4 text-xs text-fg">
              {notes.map((note, i) => (
                <li key={i} className="break-words">
                  {note}
                </li>
              ))}
            </ul>
          </Row>
        )}
      </dl>
    </section>
  );
}

/** Learning mode: the SQL explained clause by clause. */
export function LearningSteps({ steps }: { steps: ExplanationStep[] }) {
  if (steps.length === 0) return null;
  return (
    <section aria-label="Clause by clause explanation" className="rounded-md border border-accent/25 bg-accent-soft/50 px-3 py-2.5">
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-accent">
        <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
        Clause by clause
      </h3>
      <ol className="space-y-1.5">
        {steps.map((step, i) => (
          <li key={i} className="flex gap-2 text-sm">
            <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent text-2xs font-semibold text-accent-fg" aria-hidden="true">
              {i + 1}
            </span>
            <span className="min-w-0">
              <span className="font-medium text-fg">{step.title}.</span> <span className="text-fg/90">{step.detail}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Result of POST /ai/explain for the SQL currently in the editor. */
export function ExplainMorePanel({ explanation }: { explanation: SqlExplanation }) {
  return (
    <section aria-label="Detailed explanation" className="space-y-2.5 rounded-md border border-line bg-surface px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto text-xs font-semibold uppercase tracking-wide text-muted">Detailed explanation of the SQL in the editor</h3>
        <Badge tone={explanation.changes_data ? "warning" : "success"}>{explanation.changes_data ? "Changes data" : "Read only"}</Badge>
      </div>
      <p className="text-sm text-fg">{explanation.summary}</p>
      {explanation.steps.length > 0 && (
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          {explanation.steps.map((step, i) => (
            <li key={i}>
              <span className="font-medium">{step.title}.</span> {step.detail}
            </li>
          ))}
        </ol>
      )}
      <dl className="space-y-1.5">
        {explanation.joins.length > 0 && (
          <Row label="Joins">
            {explanation.joins.map((join, i) => (
              <Chip key={i}>{join}</Chip>
            ))}
          </Row>
        )}
        {explanation.filters.length > 0 && (
          <Row label="Filters">
            {explanation.filters.map((filter, i) => (
              <Chip key={i}>{filter}</Chip>
            ))}
          </Row>
        )}
        {explanation.tables_used.length > 0 && (
          <Row label="Tables">
            {explanation.tables_used.map((table) => (
              <Chip key={table}>{table}</Chip>
            ))}
          </Row>
        )}
        {explanation.output_description && <Row label="Output">{explanation.output_description}</Row>}
      </dl>
      {explanation.warnings.length > 0 && (
        <ul className="space-y-1">
          {explanation.warnings.map((warning, i) => (
            <li key={i} className="flex items-start gap-2 text-xs text-fg">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
              {warning}
            </li>
          ))}
        </ul>
      )}
      <p className="text-2xs text-subtle">Explanations are written by the model. The tables and the policy verdict come from the server's SQL parser.</p>
    </section>
  );
}

export function ModelFooter({ draft }: { draft: SqlDraft }) {
  const { model } = draft;
  const tokens = model.input_tokens !== null && model.output_tokens !== null ? ` · ${formatNumber(model.input_tokens)} in / ${formatNumber(model.output_tokens)} out tokens` : "";
  return (
    <p className="text-2xs text-subtle">
      {model.model} · {formatDuration(model.latency_ms)}
      {tokens}
      {model.attempts > 1 ? ` · ${model.attempts} attempts` : ""} · schema v{draft.schema_version} · {formatDateTime(draft.created_at)}
    </p>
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
      description="Stores the SQL text only. A saved query is validated again every time it is run."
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
        <Field label="Tags" htmlFor={tagsId} hint="Comma separated, up to 10." error={tagsError}>
          <Input id={tagsId} value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>
        <ErrorBanner error={save.error} title="The query was not saved" />
      </form>
    </Modal>
  );
}
