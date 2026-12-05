import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "./cn";

export interface DropdownItem {
  id: string;
  label: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  onSelect?(): void;
  disabled?: boolean;
  danger?: boolean;
  /** Shows a check mark (for single-choice menus such as workspace / connection pickers). */
  selected?: boolean;
  /** Draws a divider above this item. */
  separatorBefore?: boolean;
}

export interface DropdownProps {
  /** Content of the trigger button. */
  trigger: ReactNode;
  /** Accessible name of the trigger when its content is not descriptive text. */
  label?: string;
  items: DropdownItem[];
  align?: "left" | "right";
  /** Non-interactive content above the items (for example the signed-in user). */
  header?: ReactNode;
  triggerClassName?: string;
  menuClassName?: string;
  disabled?: boolean;
}

/** Accessible menu button: click / Enter / ArrowDown opens, arrows move, Escape closes, click outside closes. */
export function Dropdown({ trigger, label, items, align = "left", header, triggerClassName, menuClassName, disabled }: DropdownProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    return () => document.removeEventListener("mousedown", onPointer);
  }, [open]);

  function focusItem(index: number) {
    const enabled = items.map((item, i) => ({ item, i })).filter(({ item }) => !item.disabled);
    if (enabled.length === 0) return;
    const wrapped = ((index % enabled.length) + enabled.length) % enabled.length;
    const target = enabled[wrapped];
    if (target) itemRefs.current[target.i]?.focus();
  }

  function currentEnabledIndex(): number {
    const enabled = items.map((item, i) => ({ item, i })).filter(({ item }) => !item.disabled);
    return enabled.findIndex(({ i }) => itemRefs.current[i] === document.activeElement);
  }

  function openAndFocus(index: number) {
    setOpen(true);
    window.requestAnimationFrame(() => focusItem(index));
  }

  function onTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openAndFocus(0);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      openAndFocus(-1);
    }
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      focusItem(currentEnabledIndex() + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusItem(currentEnabledIndex() - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusItem(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusItem(-1);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  }

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openAndFocus(Math.max(0, items.findIndex((i) => i.selected && !i.disabled))))}
        onKeyDown={onTriggerKeyDown}
        className={cn(
          "inline-flex items-center gap-2 rounded-full text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-60",
          triggerClassName ?? "h-10 border border-line-strong bg-surface px-4 font-medium text-fg shadow-soft hover:bg-sunken",
        )}
      >
        {trigger}
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className={cn(
            "absolute z-30 mt-2 max-h-[70vh] min-w-[13rem] animate-pop-in overflow-y-auto rounded-2xl border border-line/80 bg-raised p-1.5 shadow-pop",
            align === "right" ? "right-0" : "left-0",
            menuClassName,
          )}
        >
          {header !== undefined && <div className="mb-1 border-b border-line px-3 py-2.5 text-xs text-muted">{header}</div>}
          {items.map((item, index) => (
            <div key={item.id}>
              {item.separatorBefore && <div className="my-1 border-t border-line" role="separator" />}
              <button
                ref={(el) => {
                  itemRefs.current[index] = el;
                }}
                type="button"
                role={item.selected !== undefined ? "menuitemradio" : "menuitem"}
                aria-checked={item.selected !== undefined ? item.selected : undefined}
                disabled={item.disabled}
                tabIndex={-1}
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                  item.onSelect?.();
                }}
                className={cn(
                  "flex w-full items-start gap-2.5 rounded-xl px-3 py-2 text-left text-sm outline-none transition-colors",
                  // outline-none above, so focus gets its own clearly visible style: orange tint plus an inset orange ring.
                  "hover:bg-sunken focus:bg-accent-soft focus:ring-2 focus:ring-inset focus:ring-accent disabled:cursor-not-allowed disabled:opacity-50",
                  item.danger ? "text-danger" : "text-fg",
                )}
              >
                {item.icon !== undefined && (
                  <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center text-muted [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">
                    {item.icon}
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{item.label}</span>
                  {item.description !== undefined && <span className="block truncate text-xs text-muted">{item.description}</span>}
                </span>
                {item.selected && <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
