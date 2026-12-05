import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "./cn";

/**
 * primary   vivid orange pill (one per view: the main action, rightmost)
 * dark      near-black pill (strong secondary, e.g. "Add widget")
 * secondary white outline pill (default)  - `outline` is an alias
 * ghost     no background until hover
 * danger    red pill for destructive confirmations
 */
export type ButtonVariant = "primary" | "dark" | "secondary" | "outline" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
  /** Icon after the label (for example a chevron or an arrow). */
  iconRight?: ReactNode;
}

const OUTLINE = "bg-surface text-fg border border-line-strong hover:border-subtle/60 hover:bg-sunken shadow-soft";

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-brand-solid text-brand-fg hover:bg-brand-solid-hover border border-transparent shadow-soft font-semibold",
  dark: "bg-ink text-ink-fg hover:bg-ink-hover border border-transparent shadow-soft",
  secondary: OUTLINE,
  outline: OUTLINE,
  ghost: "bg-transparent text-muted hover:text-fg hover:bg-sunken border border-transparent",
  danger: "bg-danger text-white dark:text-[rgb(40_8_10)] hover:opacity-90 border border-transparent shadow-soft font-semibold",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "h-8 px-3 text-xs gap-1.5",
  md: "h-10 px-4 text-sm gap-2",
  lg: "h-12 px-6 text-[15px] gap-2",
};

const ICON_SIZES: Record<ButtonSize, string> = { sm: "h-3.5 w-3.5", md: "h-4 w-4", lg: "h-[18px] w-[18px]" };

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", loading = false, icon, iconRight, className, children, disabled, type, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type ?? "button"}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-full font-medium transition-colors",
        "disabled:cursor-not-allowed disabled:opacity-50",
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...rest}
    >
      {loading ? (
        <Loader2 className={cn("animate-spin", ICON_SIZES[size])} aria-hidden="true" />
      ) : icon ? (
        <span className={cn("inline-flex shrink-0 items-center [&>svg]:h-full [&>svg]:w-full", ICON_SIZES[size])} aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {children}
      {iconRight && (
        <span className={cn("inline-flex shrink-0 items-center [&>svg]:h-full [&>svg]:w-full", ICON_SIZES[size])} aria-hidden="true">
          {iconRight}
        </span>
      )}
    </button>
  );
});

export type IconButtonVariant = "ghost" | "circle" | "dark" | "primary";

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Accessible name (also used as the native tooltip). */
  label: string;
  size?: ButtonSize;
  /**
   * ghost (default): transparent round button.
   * circle: white circle with a hairline border (the round icon buttons of the top bar and cards).
   * dark / primary: filled circles.
   */
  variant?: IconButtonVariant;
  active?: boolean;
}

const ICON_VARIANTS: Record<IconButtonVariant, string> = {
  ghost: "text-muted hover:bg-sunken hover:text-fg",
  circle: "border border-line bg-surface text-fg shadow-soft hover:bg-sunken",
  dark: "bg-ink text-ink-fg hover:bg-ink-hover",
  primary: "bg-brand-solid text-brand-fg hover:bg-brand-solid-hover",
};

const ICON_BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: "h-8 w-8 [&>svg]:h-3.5 [&>svg]:w-3.5",
  md: "h-9 w-9 [&>svg]:h-4 [&>svg]:w-4",
  lg: "h-11 w-11 [&>svg]:h-[18px] [&>svg]:w-[18px]",
};

/** Round icon-only button with a required accessible label. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, size = "md", variant = "ghost", active = false, className, children, type, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type ?? "button"}
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full transition-colors",
        "disabled:cursor-not-allowed disabled:opacity-50",
        ICON_VARIANTS[variant],
        active && "bg-accent-soft text-accent",
        ICON_BUTTON_SIZES[size],
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});
