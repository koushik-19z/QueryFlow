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

/** Accessible tab list (roving tabindex, arrow keys, Home/End). Render the active panel yourself. */
export function Tabs({ tabs, value, onChange, className, label }: TabsProps) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const enabled = tabs.filter((t) => !t.disabled);
    const index = enabled.findIndex((t) => t.id === value);
    if (enabled.length === 0) return;
    let next = -1;
    if (event.key === "ArrowRight") next = (index + 1) % enabled.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + enabled.length) % enabled.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = enabled.length - 1;
    if (next < 0) return;
    event.preventDefault();
    const target = enabled[next];
    if (!target) return;
    onChange(target.id);
    refs.current[target.id]?.focus();
  }

  return (
    <div role="tablist" aria-label={label} onKeyDown={onKeyDown} className={cn("flex items-end gap-1 overflow-x-auto overflow-y-hidden border-b border-line", className)}>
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
              "-mb-px inline-flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors",
              selected ? "border-accent text-fg" : "border-transparent text-muted hover:border-line-strong hover:text-fg",
              tab.disabled && "cursor-not-allowed opacity-50",
            )}
          >
            {tab.label}
            {tab.badge !== undefined && tab.badge !== null && (
              <span className={cn("rounded-full px-1.5 text-2xs font-semibold leading-4", selected ? "bg-accent-soft text-accent" : "bg-sunken text-muted")}>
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
