import { cn } from "./cn";

/** "Ayesha Rahman" -> "AR", "demo@queryflow.test" -> "DQ". */
export function initialsOf(nameOrEmail: string | null | undefined): string {
  const parts = (nameOrEmail ?? "")
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2);
  return parts.map((part) => part.charAt(0).toUpperCase()).join("") || "?";
}

// Warm, theme-safe pairs (background tint + readable text) picked by a stable hash of the name.
const PALETTE = [
  "bg-accent-soft text-accent",
  "bg-[rgb(232_225_215)] text-[rgb(74_52_38)] dark:bg-[rgb(86_74_64)] dark:text-[rgb(244_239_235)]",
  "bg-[rgb(58_36_24)] text-[rgb(255_246_239)]",
  "bg-success-soft text-success",
  "bg-info-soft text-info",
  "bg-warning-soft text-warning",
];

function hash(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export interface AvatarProps {
  /** Display name or email; drives the initials and the color. */
  name: string | null | undefined;
  size?: "xs" | "sm" | "md" | "lg";
  /** Force the orange accent color instead of the hashed one (for "you"). */
  accent?: boolean;
  className?: string;
  /** Accessible name; omit when the name is printed next to the avatar (it is then decorative). */
  label?: string;
}

const SIZES: Record<NonNullable<AvatarProps["size"]>, string> = {
  xs: "h-6 w-6 text-[10px]",
  sm: "h-8 w-8 text-xs",
  md: "h-10 w-10 text-sm",
  lg: "h-12 w-12 text-base",
};

/** Initials in a circle (there are no profile photos). */
export function Avatar({ name, size = "sm", accent = false, className, label }: AvatarProps) {
  const color = accent ? "bg-brand-solid text-brand-fg" : PALETTE[hash(name ?? "") % PALETTE.length];
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold", SIZES[size], color, className)}
    >
      {initialsOf(name)}
    </span>
  );
}

/** True on Apple platforms (for showing the Cmd symbol instead of Ctrl). */
export function isMacLike(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export interface KeyHintProps {
  /** Keys in order. Use "Mod" for Ctrl / Cmd (resolved per platform). */
  keys: string[];
  className?: string;
}

/** Keyboard shortcut hint: <KeyHint keys={["Mod", "K"]} /> renders "Ctrl K" (or "⌘ K" on a Mac). */
export function KeyHint({ keys, className }: KeyHintProps) {
  const mac = isMacLike();
  const labels = keys.map((key) => (key === "Mod" ? (mac ? "⌘" : "Ctrl") : key));
  return (
    <span className={cn("inline-flex items-center gap-1", className)}>
      <span className="sr-only">{labels.map((l) => (l === "⌘" ? "Command" : l)).join(" plus ")}</span>
      {labels.map((label, i) => (
        <kbd key={`${label}-${i}`} className="qf-kbd" aria-hidden="true">
          {label}
        </kbd>
      ))}
    </span>
  );
}
