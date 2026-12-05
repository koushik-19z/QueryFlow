import { ChevronDown } from "lucide-react";
import { cn, Dropdown } from "@/components";

export interface FilterOption<T extends string> {
  value: T;
  label: string;
}

/** Pill dropdown filter ("Status: Any ⌄"). The empty-string value means "no filter". */
export function FilterPill<T extends string>({
  name,
  value,
  options,
  anyLabel,
  onChange,
}: {
  name: string;
  value: T | "";
  options: FilterOption<T>[];
  anyLabel: string;
  onChange(value: T | ""): void;
}) {
  const current = options.find((o) => o.value === value);
  const active = value !== "";
  return (
    <Dropdown
      align="right"
      label={`${name}: ${current?.label ?? anyLabel}. Change filter`}
      triggerClassName={cn(
        "h-9 border px-3.5 font-medium shadow-soft",
        active ? "border-brand/40 bg-accent-soft text-accent hover:bg-accent-tint" : "border-line-strong bg-surface text-fg hover:bg-sunken",
      )}
      trigger={
        <>
          <span className={cn("text-xs", active ? "text-accent" : "text-muted")}>{name}:</span>
          <span className="max-w-[10rem] truncate">{current?.label ?? anyLabel}</span>
          <ChevronDown className="h-4 w-4 opacity-70" aria-hidden="true" />
        </>
      }
      items={[
        { id: "__any", label: anyLabel, selected: !active, onSelect: () => onChange("") },
        ...options.map((o, i) => ({ id: o.value, label: o.label, selected: o.value === value, separatorBefore: i === 0, onSelect: () => onChange(o.value) })),
      ]}
    />
  );
}
