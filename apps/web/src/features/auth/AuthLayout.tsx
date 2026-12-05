import type { ReactNode } from "react";
import { ArrowUpRight, Eye, FileCheck2, Moon, ShieldCheck, Sun } from "lucide-react";
import { IconButton, StatusPill } from "@/components";
import { useTheme } from "@/lib/theme";

const POINTS: { icon: ReactNode; title: string; text: string }[] = [
  { icon: <Eye />, title: "See the query before it runs", text: "Every suggested query comes with a plain-English explanation, and you can edit it first." },
  { icon: <ShieldCheck />, title: "Checked by the server", text: "Each query is checked against safety rules and runs with read-only access." },
  { icon: <FileCheck2 />, title: "Changes need approval", text: "Adding, changing or deleting data only happens after someone approves it." },
];

function LogoMark() {
  return (
    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-ink shadow-soft" aria-hidden="true">
      <svg viewBox="0 0 24 24" className="h-5 w-5">
        <rect x="3" y="12" width="4.5" height="8" rx="2.25" fill="rgb(var(--qf-brand))" />
        <rect x="9.75" y="7" width="4.5" height="13" rx="2.25" fill="rgb(var(--qf-brand))" />
        <rect x="16.5" y="3.5" width="4.5" height="16.5" rx="2.25" fill="rgb(var(--qf-chart-2))" />
      </svg>
    </span>
  );
}

/** Illustration of the product (not live data): a question, the query it becomes, and the checks it passes. */
function ProductPreview() {
  const bars = [38, 62, 48, 86, 70, 54, 92];
  return (
    <div className="relative mx-auto w-full max-w-md" aria-hidden="true">
      <div className="rounded-3xl bg-surface p-5 shadow-pop ring-1 ring-line/70">
        <p className="text-xs font-medium text-muted">Your question</p>
        <p className="mt-1 text-[15px] font-semibold text-fg">How many students are enrolled in each course?</p>
        <div className="mt-4 rounded-2xl bg-sunken p-3.5 font-mono text-[11.5px] leading-relaxed text-fg ring-1 ring-line/70">
          <span className="font-semibold text-accent">SELECT</span> c.course_name, <span className="font-semibold text-accent">COUNT</span>(*)
          <br />
          <span className="font-semibold text-accent">FROM</span> enrollments e <span className="font-semibold text-accent">JOIN</span> courses c
          <br />
          <span className="font-semibold text-accent">GROUP BY</span> c.course_name;
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <StatusPill tone="success">Safety checks passed</StatusPill>
          <StatusPill tone="accent">Read-only</StatusPill>
        </div>
      </div>
      <div className="absolute -bottom-10 -right-4 hidden w-56 rounded-3xl bg-surface p-4 shadow-pop ring-1 ring-line/70 xl:block">
        <div className="flex items-center justify-between">
          <p className="text-xs font-semibold text-fg">Result</p>
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-sunken text-muted">
            <ArrowUpRight className="h-3.5 w-3.5" />
          </span>
        </div>
        <div className="mt-3 flex h-20 items-end gap-1.5">
          {bars.map((h, i) => (
            <div key={i} className={i % 3 === 2 ? "flex-1 rounded-full bg-chart-2" : "flex-1 rounded-full bg-chart-1"} style={{ height: `${h}%` }} />
          ))}
        </div>
      </div>
    </div>
  );
}

export function AuthLayout({ title, subtitle, children, footer }: { title: string; subtitle: string; children: ReactNode; footer: ReactNode }) {
  const { theme, toggleTheme } = useTheme();
  return (
    <div className="min-h-full bg-canvas p-3 sm:p-5">
      <div className="mx-auto flex min-h-[calc(100vh-1.5rem)] max-w-6xl gap-5 sm:min-h-[calc(100vh-2.5rem)]">
        {/* Form card */}
        <main className="relative flex w-full flex-col rounded-[28px] bg-surface px-6 py-6 shadow-card ring-1 ring-line/70 sm:px-10 lg:w-[46%] lg:max-w-xl">
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-3">
              <LogoMark />
              <span className="text-lg font-bold tracking-tight text-fg">QueryFlow</span>
            </span>
            <IconButton label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} variant="circle" onClick={toggleTheme}>
              {theme === "dark" ? <Sun /> : <Moon />}
            </IconButton>
          </div>
          <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-10">
            <h1 className="text-[28px] font-semibold leading-tight tracking-tight">{title}</h1>
            <p className="mt-1.5 text-sm text-muted">{subtitle}</p>
            <div className="mt-7">{children}</div>
            <div className="mt-6 text-sm text-muted">{footer}</div>
          </div>
          <p className="text-center text-xs text-muted">Your database stays read-only unless a change is approved.</p>
        </main>

        {/* Product preview */}
        <aside className="relative hidden flex-1 flex-col justify-between overflow-hidden rounded-[28px] bg-accent-soft p-10 ring-1 ring-line/60 lg:flex dark:bg-sunken" aria-label="About QueryFlow">
          <div>
            <h2 className="max-w-md text-[28px] font-semibold leading-tight tracking-tight text-fg">Ask your database in plain language. Stay in control of what runs.</h2>
            <ul className="mt-7 grid max-w-lg gap-4">
              {POINTS.map((point) => (
                <li key={point.title} className="flex gap-3">
                  <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface text-accent shadow-soft ring-1 ring-line/70 [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">
                    {point.icon}
                  </span>
                  <span>
                    <span className="block text-sm font-semibold text-fg">{point.title}</span>
                    <span className="block text-sm text-muted">{point.text}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div className="pb-12 pt-10">
            <ProductPreview />
          </div>
        </aside>
      </div>
    </div>
  );
}
