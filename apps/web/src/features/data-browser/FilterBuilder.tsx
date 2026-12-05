import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
import { Button, cn, Input, Select } from "@/components";
import type { FilterOp, JsonValue } from "@/lib/api/types";
import { filterValueText, kindOfType, OP_LABELS, OP_SYMBOLS, opNeedsValue, opsForKind, parseFilterValue, typeWord, type ValueKind } from "./values";

/** A column the user may filter on. `id` is opaque to this component ("cgpa" or "public.students.cgpa"). */
export interface FilterColumn {
  id: string;
  label: string;
  type: string;
  /** Optional <optgroup> label (the table name in the query builder). */
  group?: string;
}

export interface FilterDraft {
  columnId: string;
  op: FilterOp;
  value?: JsonValue;
}

export interface FilterBuilderProps {
  columns: FilterColumn[];
  onAdd(filter: FilterDraft): void;
  disabled?: boolean;
  /** Reason the Add button is disabled (for example the 20-filter limit). */
  disabledReason?: string;
  className?: string;
}

function placeholderFor(kind: ValueKind, op: FilterOp): string {
  if (op === "in") return "Values separated by commas";
  switch (kind) {
    case "integer":
      return "Whole number";
    case "number":
      return "Number";
    case "date":
      return "YYYY-MM-DD";
    case "datetime":
      return "YYYY-MM-DD HH:MM:SS";
    case "time":
      return "HH:MM:SS";
    case "uuid":
      return "Unique ID";
    default:
      return "Type a value";
  }
}

/** One-row form: column, operator (from the server allow-list, narrowed by column type), value. */
export function FilterBuilder({ columns, onAdd, disabled = false, disabledReason, className }: FilterBuilderProps) {
  const [columnId, setColumnId] = useState<string>(columns[0]?.id ?? "");
  const [op, setOp] = useState<FilterOp>("eq");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const columnInputId = useId();
  const opInputId = useId();
  const valueInputId = useId();
  const errorId = useId();

  const column = columns.find((c) => c.id === columnId) ?? columns[0];
  const kind = kindOfType(column?.type);
  const ops = useMemo(() => opsForKind(kind), [kind]);

  // Keep the selection valid when the column list changes (table switch, join removed).
  useEffect(() => {
    if (!columns.some((c) => c.id === columnId)) setColumnId(columns[0]?.id ?? "");
  }, [columns, columnId]);
  useEffect(() => {
    if (!ops.includes(op)) setOp(ops[0] ?? "eq");
  }, [ops, op]);

  const groups = useMemo(() => {
    const map = new Map<string, FilterColumn[]>();
    for (const c of columns) {
      const key = c.group ?? "";
      const list = map.get(key);
      if (list) list.push(c);
      else map.set(key, [c]);
    }
    return Array.from(map.entries());
  }, [columns]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!column || disabled) return;
    // The boolean picker shows "true" before the user touches it.
    const raw = kind === "boolean" && opNeedsValue(op) && op !== "in" && text === "" ? "true" : text;
    const parsed = parseFilterValue(kind, op, raw);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    setError(null);
    onAdd(opNeedsValue(op) ? { columnId: column.id, op, value: parsed.value } : { columnId: column.id, op });
    setText("");
  }

  const needsValue = opNeedsValue(op);
  const booleanChoice = kind === "boolean" && needsValue && op !== "in";

  return (
    <form onSubmit={submit} className={cn("flex flex-wrap items-end gap-2", className)} noValidate>
      <div className="min-w-[10rem] flex-1 sm:max-w-[16rem]">
        <label htmlFor={columnInputId} className="mb-1 block text-xs font-medium text-muted">
          Column
        </label>
        <Select
          id={columnInputId}
          value={column?.id ?? ""}
          disabled={disabled || columns.length === 0}
          onChange={(e) => {
            setColumnId(e.target.value);
            setError(null);
          }}
        >
          {groups.map(([group, items]) =>
            group ? (
              <optgroup key={group} label={group}>
                {items.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </optgroup>
            ) : (
              items.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))
            ),
          )}
        </Select>
      </div>
      <div className="min-w-[9rem] flex-1 sm:max-w-[14rem]">
        <label htmlFor={opInputId} className="mb-1 block text-xs font-medium text-muted">
          Condition
        </label>
        <Select
          id={opInputId}
          value={op}
          disabled={disabled || !column}
          onChange={(e) => {
            setOp(e.target.value as FilterOp);
            setError(null);
          }}
        >
          {ops.map((o) => (
            <option key={o} value={o}>
              {OP_LABELS[o]}
            </option>
          ))}
        </Select>
      </div>
      {needsValue && (
        <div className="min-w-[10rem] flex-[2]">
          <label htmlFor={valueInputId} className="mb-1 block text-xs font-medium text-muted">
            Value{column ? <span className="ml-1 font-normal text-muted">({typeWord(kind)})</span> : null}
          </label>
          {booleanChoice ? (
            <Select id={valueInputId} value={text || "true"} disabled={disabled} onChange={(e) => setText(e.target.value)}>
              <option value="true">Yes (true)</option>
              <option value="false">No (false)</option>
            </Select>
          ) : (
            <Input
              id={valueInputId}
              type={kind === "date" && op !== "in" ? "date" : "text"}
              inputMode={op === "in" ? undefined : kind === "integer" ? "numeric" : kind === "number" ? "decimal" : undefined}
              value={text}
              disabled={disabled}
              invalid={!!error}
              aria-describedby={error ? errorId : undefined}
              placeholder={placeholderFor(kind, op)}
              onChange={(e) => {
                setText(e.target.value);
                if (error) setError(null);
              }}
            />
          )}
        </div>
      )}
      <Button type="submit" variant="dark" icon={<Plus />} disabled={disabled || !column} title={disabled ? disabledReason : undefined}>
        Add filter
      </Button>
      {(error || (disabled && disabledReason)) && (
        <p id={errorId} role={error ? "alert" : undefined} className={cn("basis-full text-xs", error ? "text-danger" : "text-subtle")}>
          {error ?? disabledReason}
        </p>
      )}
    </form>
  );
}

export interface FilterChip {
  key: string;
  label: string;
  op: FilterOp;
  value?: JsonValue;
}

/** Active filters as removable chips. Filters are combined with AND by the server. */
export function FilterChips({ chips, onRemove, onClear, className }: { chips: FilterChip[]; onRemove(index: number): void; onClear?(): void; className?: string }) {
  if (chips.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap items-center gap-1.5", className)} aria-label="Active filters">
      {chips.map((chip, index) => (
        <li
          key={chip.key}
          title={`${chip.label} ${OP_LABELS[chip.op]} ${filterValueText(chip.value)}`.trim()}
          className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-accent-soft py-1 pl-3 pr-1 text-xs text-fg ring-1 ring-accent/20"
        >
          <span className="truncate">
            <span className="font-mono font-semibold">{chip.label}</span> <span className="font-semibold text-accent">{OP_SYMBOLS[chip.op]}</span>{" "}
            {opNeedsValue(chip.op) && <span className="font-mono">{filterValueText(chip.value)}</span>}
          </span>
          <button
            type="button"
            onClick={() => onRemove(index)}
            aria-label={`Remove filter ${chip.label} ${OP_LABELS[chip.op]} ${filterValueText(chip.value)}`}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface/70 text-muted transition-colors hover:bg-surface hover:text-fg"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </li>
      ))}
      {onClear && chips.length > 1 && (
        <li>
          <button type="button" onClick={onClear} className="rounded-full px-2.5 py-1 text-xs font-medium text-muted hover:bg-sunken hover:text-fg">
            Clear all
          </button>
        </li>
      )}
    </ul>
  );
}
