import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  /** Preferred side; flips automatically when there is no room. Default "top". */
  side?: "top" | "bottom";
  className?: string;
}

interface Position {
  left: number;
  top: number;
  placement: "top" | "bottom";
}

/** Hover / focus tooltip rendered in a portal (so it is never clipped by scroll containers). */
export function Tooltip({ content, children, side = "top", className }: TooltipProps) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [position, setPosition] = useState<Position | null>(null);
  const timer = useRef<number | null>(null);
  const id = useId();

  const hide = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    setPosition(null);
  }, []);

  const show = useCallback(
    (delay: number) => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        const rect = anchorRef.current?.getBoundingClientRect();
        if (!rect) return;
        const placement = side === "top" ? (rect.top > 48 ? "top" : "bottom") : window.innerHeight - rect.bottom > 48 ? "bottom" : "top";
        const left = Math.min(Math.max(rect.left + rect.width / 2, 12), window.innerWidth - 12);
        setPosition({ left, top: placement === "top" ? rect.top - 6 : rect.bottom + 6, placement });
      }, delay);
    },
    [side],
  );

  useEffect(() => {
    if (!position) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hide, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hide, true);
    };
  }, [position, hide]);

  useEffect(() => hide, [hide]);

  if (content === null || content === undefined || content === "") return <>{children}</>;

  return (
    <>
      <span
        ref={anchorRef}
        className={className ?? "inline-flex"}
        aria-describedby={position ? id : undefined}
        onMouseEnter={() => show(250)}
        onMouseLeave={hide}
        onFocus={() => show(0)}
        onBlur={hide}
      >
        {children}
      </span>
      {position &&
        createPortal(
          <div
            id={id}
            role="tooltip"
            style={{
              left: position.left,
              top: position.top,
              transform: position.placement === "top" ? "translate(-50%, -100%)" : "translate(-50%, 0)",
            }}
            className="pointer-events-none fixed z-[70] max-w-xs animate-fade-in rounded-md bg-[rgb(23_27_38)] px-2 py-1 text-xs leading-snug text-white shadow-pop dark:bg-[rgb(231_234_240)] dark:text-[rgb(23_27_38)]"
          >
            {content}
          </div>,
          document.body,
        )}
    </>
  );
}
