import type { ReactNode } from "react";
import { cn } from "./cn";

export interface CardProps {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  /** Replaces the default body padding when given; pass "p-0" for edge-to-edge content such as tables. */
  bodyClassName?: string;
  children?: ReactNode;
}

/** White rounded card. Same API as before; the header no longer draws a divider line. */
export function Card({ title, description, actions, className, bodyClassName, children }: CardProps) {
  const hasHeader = title !== undefined || description !== undefined || actions !== undefined;
  return (
    <section className={cn("qf-card min-w-0", className)}>
      {hasHeader && (
        <header className="flex flex-wrap items-start justify-between gap-3 px-5 pb-1 pt-5">
          <div className="min-w-0 flex-1">
            {title !== undefined && <h2 className="text-[15px] font-semibold leading-6">{title}</h2>}
            {description !== undefined && <p className="mt-0.5 text-xs leading-5 text-muted">{description}</p>}
          </div>
          {actions !== undefined && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={bodyClassName ?? (hasHeader ? "px-5 pb-5 pt-3" : "p-5")}>{children}</div>
    </section>
  );
}

export interface SectionCardProps {
  title?: ReactNode;
  /** One muted line under the title ("Track your activity."). */
  subtitle?: ReactNode;
  /** Right side of the header: SegmentedControl, pill Dropdown, round IconButtons... */
  actions?: ReactNode;
  /** Optional icon in a small circle before the title. */
  icon?: ReactNode;
  /**
   * default: white card.
   * muted: light-gray tray (like the "Activity" group in the reference) that holds white StatCards.
   */
  tone?: "default" | "muted";
  className?: string;
  /** Replaces the default body padding when given (so "px-0 pt-2" etc. always win). */
  bodyClassName?: string;
  /** Accessible name when `title` is not plain text. */
  ariaLabel?: string;
  children?: ReactNode;
}

/** Title + subtitle + right-aligned actions + body. The standard dashboard block. */
export function SectionCard({ title, subtitle, actions, icon, tone = "default", className, bodyClassName, ariaLabel, children }: SectionCardProps) {
  const hasHeader = title !== undefined || subtitle !== undefined || actions !== undefined;
  return (
    <section
      aria-label={ariaLabel}
      className={cn(
        "min-w-0 rounded-2xl",
        tone === "muted" ? "bg-sunken/90 ring-1 ring-line/60 dark:bg-sunken" : "qf-card",
        className,
      )}
    >
      {hasHeader && (
        <header className="flex flex-wrap items-start justify-between gap-3 px-5 pt-5">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            {icon !== undefined && (
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface text-fg shadow-soft ring-1 ring-line [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">
                {icon}
              </span>
            )}
            <div className="min-w-0">
              {title !== undefined && <h2 className="text-base font-semibold leading-6">{title}</h2>}
              {subtitle !== undefined && <p className="mt-0.5 text-xs leading-5 text-muted">{subtitle}</p>}
            </div>
          </div>
          {actions !== undefined && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={bodyClassName ?? (hasHeader ? "px-5 pb-5 pt-4" : "p-5")}>{children}</div>
    </section>
  );
}

export interface PageHeaderProps {
  title: ReactNode;
  /** One plain-language line: what this page is for. */
  description?: ReactNode;
  /** Buttons on the right. Order: secondary (outline) first, the primary orange action last. */
  actions?: ReactNode;
  /** Small label above the title (for example the workspace name). */
  eyebrow?: ReactNode;
  className?: string;
}

export function PageHeader({ title, description, actions, eyebrow, className }: PageHeaderProps) {
  return (
    <div className={cn("mb-6 flex flex-wrap items-end justify-between gap-4", className)}>
      <div className="min-w-0">
        {eyebrow !== undefined && <p className="mb-1 text-xs font-medium text-muted">{eyebrow}</p>}
        <h1 className="text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]">{title}</h1>
        {description !== undefined && <p className="mt-1.5 max-w-3xl text-sm text-muted">{description}</p>}
      </div>
      {actions !== undefined && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Standard page container: scrolls inside the shell content area with consistent padding and max width. */
export function Page({ children, className, wide = false }: { children: ReactNode; className?: string; wide?: boolean }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className={cn("mx-auto w-full px-4 py-6 sm:px-6 lg:px-8", wide ? "max-w-[1600px]" : "max-w-[1240px]", className)}>{children}</div>
    </div>
  );
}
