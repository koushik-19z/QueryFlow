import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { Eye, KeyRound, Link2, Lock } from "lucide-react";
import { Badge, Button, ErrorBanner, Input, Modal, plainLanguage, Select, Textarea } from "@/components";
import type { JsonValue, MutationSpec, SchemaColumn, TableMeta } from "@/lib/api/types";
import { kindOfType, parseValue, sameValue, typeWord, valueToText, type ValueKind } from "./values";

type FieldMode = "value" | "null" | "default";

interface FieldState {
  mode: FieldMode;
  text: string;
}

export interface RowFormProps {
  open: boolean;
  mode: "update" | "insert";
  meta: TableMeta;
  /** Current row values by column name (update mode). */
  row?: Record<string, JsonValue>;
  /** True while POST /mutations/preview is running. */
  busy: boolean;
  /** Error of the last preview attempt. */
  error: unknown;
  onClose(): void;
  /** Called with the mutation to preview. Nothing is written by this form. */
  onPreview(spec: MutationSpec): void;
}

function lockReason(column: SchemaColumn, meta: TableMeta, mode: "update" | "insert"): string | null {
  if (mode === "insert") return column.is_identity ? "Filled in automatically by the database." : null;
  const rule = meta.column_rules.find((r) => r.column === column.name);
  if (rule && !rule.editable) return plainLanguage(rule.reason ?? "This field can't be changed.");
  if (!rule && (column.is_primary_key || column.is_identity)) return "This is the row ID, so it can't be changed.";
  return null;
}

function initialField(column: SchemaColumn, mode: "update" | "insert", value: JsonValue | undefined): FieldState {
  const kind = kindOfType(column.type);
  if (mode === "update") {
    if (value === null || value === undefined) return { mode: "null", text: "" };
    return { mode: "value", text: valueToText(value, kind) };
  }
  if (column.is_identity || column.default !== null) return { mode: "default", text: "" };
  if (column.nullable) return { mode: "null", text: "" };
  return { mode: "value", text: kind === "boolean" ? "false" : "" };
}

function modesFor(column: SchemaColumn, mode: "update" | "insert"): FieldMode[] {
  const modes: FieldMode[] = ["value"];
  if (column.nullable) modes.push("null");
  if (mode === "insert" && (column.default !== null || column.is_identity)) modes.push("default");
  return modes;
}

const MODE_LABEL: Record<FieldMode, string> = { value: "Type a value", null: "Leave empty", default: "Automatic" };

function ValueInput({
  id,
  kind,
  field,
  disabled,
  invalid,
  describedBy,
  onChange,
}: {
  id: string;
  kind: ValueKind;
  field: FieldState;
  disabled: boolean;
  invalid: boolean;
  describedBy?: string;
  onChange(text: string): void;
}) {
  if (field.mode !== "value") {
    return (
      <Input
        id={id}
        value=""
        disabled
        readOnly
        placeholder={field.mode === "null" ? "Empty" : "Filled in automatically"}
        aria-describedby={describedBy}
        className="italic"
      />
    );
  }
  if (kind === "boolean") {
    return (
      <Select id={id} value={field.text === "true" ? "true" : "false"} disabled={disabled} invalid={invalid} aria-describedby={describedBy} onChange={(e) => onChange(e.target.value)}>
        <option value="true">Yes (true)</option>
        <option value="false">No (false)</option>
      </Select>
    );
  }
  if (kind === "json" || (kind === "text" && (field.text.length > 80 || field.text.includes("\n")))) {
    return (
      <Textarea
        id={id}
        value={field.text}
        rows={kind === "json" ? 5 : 3}
        disabled={disabled}
        invalid={invalid}
        aria-describedby={describedBy}
        spellCheck={kind !== "json"}
        className={kind === "json" ? "font-mono text-xs" : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  return (
    <Input
      id={id}
      type={kind === "date" ? "date" : "text"}
      inputMode={kind === "integer" ? "numeric" : kind === "number" ? "decimal" : undefined}
      value={field.text}
      disabled={disabled}
      invalid={invalid}
      aria-describedby={describedBy}
      autoComplete="off"
      placeholder={kind === "datetime" ? "YYYY-MM-DD HH:MM:SS+00:00" : kind === "time" ? "HH:MM:SS" : undefined}
      className={kind === "integer" || kind === "number" || kind === "uuid" || kind === "datetime" ? "font-mono" : undefined}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/**
 * Guided row form (F-017). Inputs follow the column type, primary-key and identity columns are locked,
 * and the only action is "Preview change": the server builds the statement and nothing is written here.
 */
export function RowForm({ open, mode, meta, row, busy, error, onClose, onPreview }: RowFormProps) {
  const table = meta.table;
  const formId = useId();
  const [fields, setFields] = useState<Record<string, FieldState>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  // Reset whenever the dialog opens for a (possibly different) row.
  useEffect(() => {
    if (!open) return;
    const next: Record<string, FieldState> = {};
    for (const column of table.columns) next[column.name] = initialField(column, mode, row?.[column.name]);
    setFields(next);
    setErrors({});
    setFormError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, table.qualified_name, row]);

  const fkByColumn = useMemo(() => {
    const map = new Map<string, string>();
    for (const fk of table.foreign_keys) {
      fk.columns.forEach((name, i) => map.set(name, `${fk.ref_schema}.${fk.ref_table}.${fk.ref_columns[i] ?? "?"}`));
    }
    return map;
  }, [table.foreign_keys]);

  const changedCount = useMemo(() => {
    if (mode !== "update" || !row) return 0;
    let count = 0;
    for (const column of table.columns) {
      if (lockReason(column, meta, mode)) continue;
      const field = fields[column.name];
      if (!field) continue;
      const original = row[column.name] ?? null;
      if (field.mode === "null") {
        if (original !== null) count += 1;
      } else if (field.text !== valueToText(original, kindOfType(column.type)) || original === null) {
        count += 1;
      }
    }
    return count;
  }, [fields, meta, mode, row, table.columns]);

  function setField(name: string, patch: Partial<FieldState>) {
    setFields((current) => ({ ...current, [name]: { ...(current[name] ?? { mode: "value", text: "" }), ...patch } }));
    if (errors[name]) setErrors((current) => ({ ...current, [name]: "" }));
    if (formError) setFormError(null);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const nextErrors: Record<string, string> = {};
    const out: Record<string, JsonValue> = {};

    for (const column of table.columns) {
      if (lockReason(column, meta, mode)) continue;
      const field = fields[column.name];
      if (!field || field.mode === "default") continue;
      const kind = kindOfType(column.type);
      let value: JsonValue;
      if (field.mode === "null") {
        value = null;
      } else {
        if (kind !== "text" && field.text.trim() === "") {
          nextErrors[column.name] = column.nullable ? "Type a value, or choose Leave empty." : "This field is required.";
          continue;
        }
        const parsed = parseValue(kind, field.text);
        if (!parsed.ok) {
          nextErrors[column.name] = parsed.message;
          continue;
        }
        value = parsed.value;
      }
      if (mode === "update") {
        const original = row?.[column.name] ?? null;
        const unchangedText = field.mode === "value" && original !== null && field.text === valueToText(original, kind);
        if (unchangedText || sameValue(original, value)) continue;
      }
      out[column.name] = value;
    }

    setErrors(nextErrors);
    const firstInvalid = table.columns.find((c) => nextErrors[c.name]);
    if (firstInvalid) {
      document.getElementById(`${formId}-${firstInvalid.name}`)?.focus();
      return;
    }
    if (mode === "update") {
      if (Object.keys(out).length === 0) {
        setFormError("You haven't changed anything yet. Change at least one field, then review.");
        return;
      }
      const primaryKey: Record<string, JsonValue> = {};
      for (const name of table.primary_key) primaryKey[name] = row?.[name] ?? null;
      onPreview({ kind: "row_update", table: table.qualified_name, primary_key: primaryKey, changes: out });
    } else {
      onPreview({ kind: "row_insert", table: table.qualified_name, values: out });
    }
  }

  const title = mode === "update" ? `Edit a row in ${table.name}` : `Add a row to ${table.name}`;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="lg"
      dismissable={!busy}
      description="Nothing is saved yet. Next you'll see a before-and-after check of exactly what will change."
      footer={
        <>
          {mode === "update" && (
            <span className="mr-auto text-xs text-muted" aria-live="polite">
              {changedCount === 0 ? "No changes yet" : `${changedCount} ${changedCount === 1 ? "field" : "fields"} changed`}
            </span>
          )}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} icon={<Eye />} loading={busy}>
            Review change
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-4">
        <ErrorBanner error={error} />
        {formError && (
          <p role="alert" className="rounded-xl bg-warning-soft px-4 py-3 text-sm text-fg ring-1 ring-warning/25">
            {formError}
          </p>
        )}
        <div className="grid grid-cols-1 gap-x-5 gap-y-4 md:grid-cols-2">
          {table.columns.map((column) => {
            const field = fields[column.name] ?? { mode: "value" as FieldMode, text: "" };
            const kind = kindOfType(column.type);
            const locked = lockReason(column, meta, mode);
            const modes = modesFor(column, mode);
            const inputId = `${formId}-${column.name}`;
            const hintId = `${inputId}-hint`;
            const fieldError = errors[column.name];
            const fk = fkByColumn.get(column.name);
            const wide = kind === "json";
            return (
              <div key={column.name} className={wide ? "md:col-span-2" : undefined}>
                <div className="mb-1 flex flex-wrap items-center gap-1.5">
                  <label htmlFor={inputId} className="font-mono text-xs font-medium text-fg">
                    {column.name}
                  </label>
                  {!column.nullable && !locked && !(mode === "insert" && column.default !== null) && (
                    <span className="text-danger" title="Required" aria-label="required">
                      *
                    </span>
                  )}
                  <span className="text-2xs text-muted">{typeWord(kind)}</span>
                  {column.is_primary_key && (
                    <Badge tone="accent" icon={<KeyRound />}>
                      Row ID
                    </Badge>
                  )}
                  {fk && (
                    <Badge icon={<Link2 />} title={`Must match ${fk}`}>
                      Link
                    </Badge>
                  )}
                </div>
                {locked ? (
                  <div className="relative">
                    <Input
                      id={inputId}
                      value={mode === "update" ? valueToText(row?.[column.name], kind) : ""}
                      placeholder={mode === "insert" ? "Automatic" : undefined}
                      readOnly
                      disabled
                      aria-describedby={hintId}
                      className="pr-8 font-mono"
                    />
                    <Lock className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" aria-hidden="true" />
                  </div>
                ) : (
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <ValueInput
                        id={inputId}
                        kind={kind}
                        field={field}
                        disabled={busy}
                        invalid={!!fieldError}
                        describedBy={hintId}
                        onChange={(text) => setField(column.name, { text })}
                      />
                    </div>
                    {modes.length > 1 && (
                      <Select
                        wrapperClassName="w-[8.5rem] shrink-0"
                        aria-label={`How to set ${column.name}`}
                        value={field.mode}
                        disabled={busy}
                        onChange={(e) => {
                          const next = e.target.value as FieldMode;
                          setField(column.name, { mode: next, text: next === "value" && kind === "boolean" && field.text === "" ? "false" : field.text });
                        }}
                      >
                        {modes.map((m) => (
                          <option key={m} value={m}>
                            {MODE_LABEL[m]}
                          </option>
                        ))}
                      </Select>
                    )}
                  </div>
                )}
                <p id={hintId} role={fieldError ? "alert" : undefined} className={`mt-1 text-xs ${fieldError ? "text-danger" : "text-subtle"}`}>
                  {fieldError
                    ? fieldError
                    : locked
                      ? locked
                      : [fk ? `Must match a ${fk.split(".").slice(-2).join(".")} value.` : null, mode === "insert" && column.default !== null ? "Filled in automatically if you leave it." : null, column.comment ? plainLanguage(column.comment) : null]
                          .filter(Boolean)
                          .join(" ") || " "}
                </p>
              </div>
            );
          })}
        </div>
      </form>
    </Modal>
  );
}
