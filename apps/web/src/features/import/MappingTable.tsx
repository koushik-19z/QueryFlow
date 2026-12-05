import { AlertTriangle, RotateCcw, XCircle } from "lucide-react";
import { Checkbox, cn, IconButton, Input, Select } from "@/components";
import type { ImportColumnType } from "@/lib/api/types";
import { toIdentifier, TYPE_WORDS, typeLabel, type ColumnDraft, type MappingCheck } from "./model";

export interface MappingTableProps {
  columns: ColumnDraft[];
  allowedTypes: ImportColumnType[];
  check: MappingCheck;
  disabled?: boolean;
  onChange(index: number, patch: Partial<Pick<ColumnDraft, "name" | "type" | "nullable" | "include">>): void;
  onToggleAll(include: boolean): void;
}

function isEdited(c: ColumnDraft): boolean {
  return c.name !== c.suggestedName || c.type !== c.inferredType || c.nullable !== c.suggestedNullable || !c.include;
}

/** One row per file column: include, target name, type from the server's allow-list, nullability, samples. */
export function MappingTable({ columns, allowedTypes, check, disabled = false, onChange, onToggleAll }: MappingTableProps) {
  const allIncluded = columns.every((c) => c.include);
  const noneIncluded = columns.every((c) => !c.include);

  return (
    // "relative": the visually hidden header label is absolutely positioned and must be clipped by this scroller.
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[760px] border-collapse text-left text-sm" aria-label="Columns to import">
        <thead className="border-b border-line text-2xs uppercase tracking-wide text-subtle">
          <tr>
            <th scope="col" className="w-12 py-3 pl-5 pr-2">
              <Checkbox
                aria-label={allIncluded ? "Leave out every column" : "Include every column"}
                checked={allIncluded}
                ref={(el) => {
                  if (el) el.indeterminate = !allIncluded && !noneIncluded;
                }}
                disabled={disabled}
                onChange={(e) => onToggleAll(e.target.checked)}
              />
            </th>
            <th scope="col" className="px-3 py-3 font-semibold">
              In your file
            </th>
            <th scope="col" className="px-3 py-3 font-semibold">
              Column name
            </th>
            <th scope="col" className="w-56 px-3 py-3 font-semibold">
              Kind of data
            </th>
            <th scope="col" className="w-32 px-3 py-3 font-semibold">
              Can be empty
            </th>
            <th scope="col" className="px-3 py-3 font-semibold">
              Examples
            </th>
            <th scope="col" className="w-12 py-3 pl-2 pr-5">
              <span className="sr-only">Undo changes</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line/70">
          {columns.map((c) => {
            const issues = check.columns.get(c.index);
            const errors = issues?.errors ?? [];
            const warnings = issues?.warnings ?? [];
            const label = c.sourceName || `column ${c.index + 1}`;
            const nameInvalid = c.include && !!issues?.nameInvalid;
            const helpId = `type-help-${c.index}`;
            return (
              <tr key={c.index} className={cn("align-top transition-colors", !c.include && "bg-sunken/50")}>
                <td className="py-3 pl-5 pr-2">
                  <Checkbox aria-label={`Include ${label}`} checked={c.include} disabled={disabled} onChange={(e) => onChange(c.index, { include: e.target.checked })} />
                </td>
                <td className={cn("max-w-[13rem] px-3 py-3", !c.include && "text-subtle")}>
                  <p className="break-words font-medium">{c.sourceName || <span className="italic text-subtle">(no heading)</span>}</p>
                  <p className="mt-0.5 text-2xs text-muted">
                    Column {c.index + 1}
                    {c.nullCount > 0 ? ` · ${c.nullCount} empty` : ""}
                    {!c.include ? " · left out" : ""}
                  </p>
                </td>
                <td className="px-3 py-2.5">
                  <Input
                    aria-label={`Column name for ${label}`}
                    className="font-mono text-xs"
                    value={c.name}
                    disabled={disabled || !c.include}
                    invalid={nameInvalid}
                    spellCheck={false}
                    autoComplete="off"
                    maxLength={63}
                    onChange={(e) => onChange(c.index, { name: e.target.value })}
                    onBlur={(e) => {
                      const cleaned = toIdentifier(e.target.value);
                      if (cleaned !== c.name) onChange(c.index, { name: cleaned });
                    }}
                  />
                  {c.include && (errors.length > 0 || warnings.length > 0) && (
                    <ul className="mt-1.5 space-y-1 text-xs">
                      {errors.map((message, i) => (
                        <li key={`e${i}`} className="flex items-start gap-1.5 text-danger" role="alert">
                          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          {message}
                        </li>
                      ))}
                      {warnings.map((message, i) => (
                        <li key={`w${i}`} className="flex items-start gap-1.5 text-muted">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
                          {message}
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
                <td className="px-3 py-2.5">
                  <Select
                    aria-label={`Kind of data in ${label}`}
                    aria-describedby={helpId}
                    value={c.type}
                    disabled={disabled || !c.include}
                    onChange={(e) => {
                      const next = allowedTypes.find((t) => t === e.target.value);
                      if (next) onChange(c.index, { type: next });
                    }}
                  >
                    {allowedTypes.map((t) => (
                      <option key={t} value={t}>
                        {typeLabel(t)}
                        {t === c.inferredType ? " (suggested)" : ""}
                      </option>
                    ))}
                  </Select>
                  <p id={helpId} className="mt-1 text-2xs text-muted">
                    {TYPE_WORDS[c.type]?.help ?? ""}
                  </p>
                </td>
                <td className="px-3 py-3">
                  <Checkbox
                    aria-label={`${label} can be empty`}
                    checked={c.nullable}
                    disabled={disabled || !c.include}
                    onChange={(e) => onChange(c.index, { nullable: e.target.checked })}
                    label={<span className="text-xs text-muted">{c.nullable ? "Yes" : "No, required"}</span>}
                  />
                </td>
                <td className={cn("max-w-[16rem] px-3 py-3", !c.include && "opacity-60")}>
                  <div className="flex flex-wrap gap-1">
                    {c.sampleValues.length === 0 && <span className="text-xs text-subtle">No examples</span>}
                    {c.sampleValues.slice(0, 4).map((v, i) =>
                      v === null ? (
                        <span key={i} className="rounded-full bg-sunken px-2 py-0.5 text-2xs italic text-muted">
                          empty
                        </span>
                      ) : (
                        <span key={i} title={v} className="max-w-[9rem] truncate rounded-full bg-sunken px-2 py-0.5 font-mono text-2xs text-fg ring-1 ring-line/70">
                          {v === "" ? " " : v}
                        </span>
                      ),
                    )}
                  </div>
                </td>
                <td className="py-2.5 pl-2 pr-5">
                  {isEdited(c) && (
                    <IconButton
                      size="sm"
                      variant="circle"
                      label={`Undo your changes to ${label}`}
                      disabled={disabled}
                      onClick={() => onChange(c.index, { name: c.suggestedName, type: c.inferredType, nullable: c.suggestedNullable, include: true })}
                    >
                      <RotateCcw aria-hidden="true" />
                    </IconButton>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
