import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "./cn";

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/** Open overlays, bottom to top. The last entry is the top-most one. */
const overlayStack: symbol[] = [];
/** body.style.overflow from before the first overlay opened; restored when the last one closes. */
let overflowBeforeOverlays = "";

/**
 * Focus trap + Escape + scroll lock + focus restore for modal surfaces.
 * Only the top-most overlay reacts to Escape.
 */
function useOverlay(open: boolean, containerRef: RefObject<HTMLElement>, onClose: () => void, dismissable: boolean): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const dismissableRef = useRef(dismissable);
  dismissableRef.current = dismissable;

  useEffect(() => {
    if (!open) return;
    const container = containerRef.current;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const token = Symbol("overlay");
    if (overlayStack.length === 0) overflowBeforeOverlays = document.body.style.overflow;
    overlayStack.push(token);
    document.body.style.overflow = "hidden";

    const focusFirst = () => {
      if (!container) return;
      const auto = container.querySelector<HTMLElement>("[data-autofocus]");
      const first = auto ?? container.querySelector<HTMLElement>(FOCUSABLE);
      (first ?? container).focus({ preventScroll: true });
    };
    const raf = window.requestAnimationFrame(focusFirst);

    const onKeyDown = (event: KeyboardEvent) => {
      if (overlayStack[overlayStack.length - 1] !== token || !container) return;
      if (event.key === "Escape") {
        if (dismissableRef.current) {
          event.stopPropagation();
          onCloseRef.current();
        }
        return;
      }
      if (event.key !== "Tab") return;
      const items = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      );
      if (items.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = items[0] as HTMLElement;
      const last = items[items.length - 1] as HTMLElement;
      const active = document.activeElement;
      if (!container.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && (active === first || active === container)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);

    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKeyDown, true);
      const position = overlayStack.indexOf(token);
      if (position !== -1) overlayStack.splice(position, 1);
      if (overlayStack.length === 0) document.body.style.overflow = overflowBeforeOverlays;
      if (previouslyFocused && document.contains(previouslyFocused)) previouslyFocused.focus({ preventScroll: true });
    };
  }, [open, containerRef]);
}

export interface ModalProps {
  open: boolean;
  onClose(): void;
  title: string;
  description?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
  footer?: ReactNode;
  /** When false, Escape / backdrop / X do not close (use while a request is in flight). Default true. */
  dismissable?: boolean;
  children?: ReactNode;
}

const SIZES: Record<NonNullable<ModalProps["size"]>, string> = {
  sm: "max-w-md",
  md: "max-w-xl",
  lg: "max-w-3xl",
  xl: "max-w-5xl",
};

export function Modal({ open, onClose, title, description, size = "md", footer, dismissable = true, children }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  useOverlay(open, ref, onClose, dismissable);
  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 sm:items-center">
      <div
        className="fixed inset-0 animate-fade-in bg-[rgb(20_14_10/0.45)] backdrop-blur-[2px]"
        aria-hidden="true"
        onMouseDown={() => {
          if (dismissable) onClose();
        }}
      />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description !== undefined ? descId : undefined}
        tabIndex={-1}
        className={cn(
          "relative z-10 flex max-h-[calc(100vh-2rem)] w-full animate-pop-in flex-col rounded-3xl border border-line/70 bg-raised shadow-pop outline-none",
          SIZES[size],
        )}
      >
        <header className="flex items-start justify-between gap-4 px-6 pb-2 pt-6">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg leading-7">
              {title}
            </h2>
            {description !== undefined && (
              <p id={descId} className="mt-1 text-sm text-muted">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            aria-label="Close dialog"
            disabled={!dismissable}
            onClick={onClose}
            className="-mr-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-muted hover:bg-sunken hover:text-fg disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">{children}</div>
        {footer !== undefined && <footer className="flex flex-wrap items-center justify-end gap-2 rounded-b-[inherit] border-t border-line/70 bg-sunken/60 px-6 py-4">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

export interface DrawerProps {
  open: boolean;
  onClose(): void;
  title: string;
  description?: ReactNode;
  /** Tailwind max-width class of the panel. Default "max-w-2xl". */
  widthClassName?: string;
  footer?: ReactNode;
  children?: ReactNode;
}

/** Right-side panel with the same focus management as Modal (used for run / approval details). */
export function Drawer({ open, onClose, title, description, widthClassName = "max-w-2xl", footer, children }: DrawerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useOverlay(open, ref, onClose, true);
  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="fixed inset-0 animate-fade-in bg-[rgb(20_14_10/0.4)]" aria-hidden="true" onMouseDown={onClose} />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cn("relative z-10 flex h-full w-full animate-slide-in flex-col border-l border-line/70 bg-raised shadow-pop outline-none sm:my-2 sm:mr-2 sm:h-[calc(100%-1rem)] sm:rounded-3xl sm:border", widthClassName)}
      >
        <header className="flex items-start justify-between gap-4 px-6 pb-2 pt-6">
          <div className="min-w-0">
            <h2 id={titleId} className="truncate text-lg leading-7">
              {title}
            </h2>
            {description !== undefined && <div className="mt-1 text-sm text-muted">{description}</div>}
          </div>
          <button
            type="button"
            aria-label="Close panel"
            onClick={onClose}
            className="-mr-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-muted hover:bg-sunken hover:text-fg"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">{children}</div>
        {footer !== undefined && <footer className="flex flex-wrap items-center justify-end gap-2 rounded-b-[inherit] border-t border-line/70 bg-sunken/60 px-6 py-4">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}
