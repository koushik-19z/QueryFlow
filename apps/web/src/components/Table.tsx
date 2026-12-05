import type { HTMLAttributes, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { formatNumber } from "@/lib/format";
import { Button } from "./Button";
import { cn } from "./cn";

// Styled semantic table primitives for hand-built lists (history, members, approvals...).
// For query results use ResultGrid.

export function Table({ className, children, ...rest }: HTMLAttributes<HTMLTableElement>) {
  return (
    <div className="w-full overflow-x-auto">
      <table className={cn("w-full border-collapse text-left text-sm", className)} {...rest}>
        {children}
      </table>
    </div>
  );
}

export function THead({ className, children, ...rest }: HTMLAttributes<HTMLTableSectionElement>) {
  return (
    <thead className={cn("border-b border-line text-2xs uppercase tracking-wide text-subtle", className)} {...rest}>
      {children}
    </thead>
  );
}

export function TBody({ className, children, ...rest }: HTMLAttributes<HTMLTableSectionElement>) {
  return (
    <tbody className={cn("divide-y divide-line/70", className)} {...rest}>
      {children}
    </tbody>
  );
}

export interface TRProps extends HTMLAttributes<HTMLTableRowElement> {
  /** Adds hover styling and a pointer cursor; pair with onClick + keyboard handling via `onActivate`. */
  interactive?: boolean;
  selected?: boolean;
  /** Called on click and on Enter/Space when `interactive`. */
  onActivate?(): void;
}

export function TR({ className, interactive, selected, onActivate, children, onClick, onKeyDown, ...rest }: TRProps) {
  const clickable = interactive || !!onActivate;
  return (
    <tr
      tabIndex={clickable ? 0 : undefined}
      aria-selected={selected || undefined}
      onClick={(event) => {
        onClick?.(event);
        onActivate?.();
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (onActivate && event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onActivate();
        }
      }}
      className={cn(clickable && "cursor-pointer transition-colors hover:bg-sunken/80 focus-visible:bg-sunken/80", selected && "bg-accent-soft/70", className)}
      {...rest}
    >
      {children}
    </tr>
  );
}

export function TH({ className, children, ...rest }: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th scope="col" className={cn("whitespace-nowrap px-4 py-3 font-semibold first:pl-5 last:pr-5", className)} {...rest}>
      {children}
    </th>
  );
}

export function TD({ className, children, ...rest }: TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td className={cn("px-4 py-3 align-middle first:pl-5 last:pr-5", className)} {...rest}>
      {children}
    </td>
  );
}

export interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange(page: number): void;
  /** Noun for the summary ("runs", "events"). Default "items". */
  noun?: string;
  disabled?: boolean;
  className?: string;
  children?: ReactNode;
}

/** "1-25 of 137 runs" with previous / next buttons (1-based pages, matching the API). */
export function Pagination({ page, pageSize, total, onPageChange, noun = "items", disabled, className, children }: PaginationProps) {
  const pageCount = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs text-muted", className)}>
      <span>
        {total === 0 ? `No ${noun}` : `${formatNumber(from)}-${formatNumber(to)} of ${formatNumber(total)} ${noun}`}
      </span>
      <div className="flex items-center gap-2">
        {children}
        <span aria-live="polite">
          Page {formatNumber(page)} of {formatNumber(pageCount)}
        </span>
        <Button size="sm" icon={<ChevronLeft />} disabled={disabled || page <= 1} onClick={() => onPageChange(page - 1)} aria-label="Previous page">
          Prev
        </Button>
        <Button size="sm" disabled={disabled || page >= pageCount} onClick={() => onPageChange(page + 1)} aria-label="Next page">
          Next
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
