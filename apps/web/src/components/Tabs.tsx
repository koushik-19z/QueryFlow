import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "./cn";

export interface TabItem {
  id: string;
  label: ReactNode;
  badge?: ReactNode;
  disabled?: boolean;
}

export interface TabsProps {
  tabs: TabItem[];
  value: string;
  onChange(id: string): void;
  className?: string;
  /** Accessible name of the tab list. */
  label?: string;
}

function nextIndex(key: string, index: number, count: number): number {
  if (key === "ArrowRight") return (index + 1) % count;
  if (key === "ArrowLeft") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return -1;
}

/** Accessible tab list styled as a pill segmented control (roving tabindex, arrow keys, Home/End). Render the active panel yourself. */
export function Tabs({ tabs, value, onChange, className, label }: TabsProps) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const enabled = tabs.filter((t) => !t.disabled);
    if (enabled.length === 0) return;
    const next = nextIndex(event.key, enabled.findIndex((t) => t.id === value), enabled.length);
    if (next < 0) return;
    event.preventDefault();
    const target = enabled[next];
    if (!target) return;
    onChange(target.id);
    refs.current[target.id]?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={cn("flex w-fit max-w-full items-center gap-1 overflow-x-auto overflow-y-hidden rounded-full bg-sunken p-1 ring-1 ring-line/70", className)}
    >
      {tabs.map((tab) => {
        const selected = tab.id === value;
        return (
          <button
            key={tab.id}
            ref={(el) => {
              refs.current[tab.id] = el;
            }}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`tabpanel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            disabled={tab.disabled}
            onClick={() => onChange(tab.id)}
            className={cn(
              "inline-flex h-8 items-center gap-2 whitespace-nowrap rounded-full px-3.5 text-sm font-medium transition-colors",
              selected ? "bg-surface text-fg shadow-soft" : "text-muted hover:text-fg",
              tab.disabled && "cursor-not-allowed opacity-50",
            )}
          >
            {tab.label}
            {tab.badge !== undefined && tab.badge !== null && (
              <span className={cn("rounded-full px-1.5 text-2xs font-semibold leading-4", selected ? "bg-accent-soft text-accent" : "bg-line text-muted")}>
                {tab.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Optional wrapper that wires aria attributes for the panel of tab `id`. */
export function TabPanel({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
  return (
    <div role="tabpanel" id={`tabpanel-${id}`} aria-labelledby={`tab-${id}`} className={className}>
      {children}
    </div>
  );
}

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  /** Accessible name when the label is icon-only. */
  ariaLabel?: string;
}

export interface SegmentedControlProps<T extends string = string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange(value: T): void;
  /** Accessible name of the group (required: the group is a radiogroup). */
  label: string;
  size?: "sm" | "md";
  className?: string;
}

/** Pill segmented control for switching a view or a mode (Table | Chart, Bar | Line, 7 days | 30 days). */
export function SegmentedControl<T extends string = string>({ options, value, onChange, label, size = "md", className }: SegmentedControlProps<T>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const enabled = options.map((o, i) => ({ o, i })).filter(({ o }) => !o.disabled);
    if (enabled.length === 0) return;
    const position = enabled.findIndex(({ o }) => o.value === value);
    const key = event.key === "ArrowDown" ? "ArrowRight" : event.key === "ArrowUp" ? "ArrowLeft" : event.key;
    const next = nextIndex(key, position, enabled.length);
    if (next < 0) return;
    event.preventDefault();
    const target = enabled[next];
    if (!target) return;
    onChange(target.o.value);
    refs.current[target.i]?.focus();
  }

  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className={cn("inline-flex items-center gap-0.5 rounded-full bg-sunken p-1 ring-1 ring-line/70", className)}>
      {options.map((option, i) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={option.ariaLabel}
            tabIndex={selected ? 0 : -1}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
              size === "sm" ? "h-7 px-2.5 text-xs [&_svg]:h-3.5 [&_svg]:w-3.5" : "h-8 px-3.5 text-sm [&_svg]:h-4 [&_svg]:w-4",
              selected ? "bg-surface text-fg shadow-soft" : "text-muted hover:text-fg",
            )}
          >
            {option.icon !== undefined && (
              <span className="inline-flex items-center" aria-hidden="true">
                {option.icon}
              </span>
            )}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
