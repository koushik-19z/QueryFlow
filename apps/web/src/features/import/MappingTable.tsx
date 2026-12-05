import { AlertTriangle, RotateCcw, XCircle } from "lucide-react";
import { Badge, Checkbox, cn, IconButton, Input, Select } from "@/components";
import type { ImportColumnType } from "@/lib/api/types";
import { toIdentifier, type ColumnDraft, type MappingCheck } from "./model";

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
      <table className="w-full min-w-[820px] border-collapse text-left text-sm" aria-label="Column mapping">
        <thead className="bg-sunken text-xs text-muted">
          <tr>
            <th scope="col" className="w-10 px-3 py-2">
              <Checkbox
                aria-label={allIncluded ? "Exclude all columns" : "Include all columns"}
                checked={allIncluded}
                ref={(el) => {
                  if (el) el.indeterminate = !allIncluded && !noneIncluded;
                }}
                disabled={disabled}
                onChange={(e) => onToggleAll(e.target.checked)}
              />
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Column in file
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Column name
            </th>
            <th scope="col" className="w-52 px-3 py-2 font-medium">
              Type
            </th>
            <th scope="col" className="w-28 px-3 py-2 font-medium">
              Allow NULL
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Sample values
            </th>
            <th scope="col" className="w-10 px-3 py-2">
              <span className="sr-only">Reset</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {columns.map((c) => {
            const issues = check.columns.get(c.index);
            const errors = issues?.errors ?? [];
            const warnings = issues?.warnings ?? [];
            const label = c.sourceName || `column ${c.index + 1}`;
            const nameInvalid = c.include && !!issues?.nameInvalid;
            return (
              <tr key={c.index} className={cn("align-top", !c.include && "bg-sunken/40")}>
                <td className="px-3 py-2.5">
                  <Checkbox aria-label={`Include ${label}`} checked={c.include} disabled={disabled} onChange={(e) => onChange(c.index, { include: e.target.checked })} />
                </td>
                <td className={cn("max-w-[14rem] px-3 py-2.5", !c.include && "text-subtle")}>
                  <p className="break-words font-medium">{c.sourceName || <span className="italic text-subtle">(no header)</span>}</p>
                  <p className="mt-0.5 text-2xs text-subtle">
                    position {c.index + 1}
                    {c.nullCount > 0 ? ` · ${c.nullCount} empty` : ""}
                  </p>
                </td>
                <td className="px-3 py-2">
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
                <td className="px-3 py-2">
                  <Select
                    aria-label={`Type for ${label}`}
                    value={c.type}
                    disabled={disabled || !c.include}
                    onChange={(e) => {
                      const next = allowedTypes.find((t) => t === e.target.value);
                      if (next) onChange(c.index, { type: next });
                    }}
                  >
                    {allowedTypes.map((t) => (
                      <option key={t} value={t}>
                        {t}
                        {t === c.inferredType ? " (detected)" : ""}
                      </option>
                    ))}
                  </Select>
                </td>
                <td className="px-3 py-2.5">
                  <Checkbox
                    aria-label={`Allow NULL in ${label}`}
                    checked={c.nullable}
                    disabled={disabled || !c.include}
                    onChange={(e) => onChange(c.index, { nullable: e.target.checked })}
                    label={<span className="text-xs text-muted">{c.nullable ? "nullable" : "not null"}</span>}
                  />
                </td>
                <td className={cn("max-w-[18rem] px-3 py-2.5", !c.include && "opacity-60")}>
                  <div className="flex flex-wrap gap-1">
                    {c.sampleValues.length === 0 && <span className="text-xs text-subtle">no samples</span>}
                    {c.sampleValues.slice(0, 4).map((v, i) =>
                      v === null ? (
                        <Badge key={i} className="font-mono">
                          NULL
                        </Badge>
                      ) : (
                        <span key={i} title={v} className="max-w-[9rem] truncate rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-2xs text-fg">
                          {v === "" ? " " : v}
                        </span>
                      ),
                    )}
                  </div>
                </td>
                <td className="px-3 py-2">
                  {isEdited(c) && (
                    <IconButton
                      size="sm"
                      label={`Reset ${label} to the detected settings`}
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
