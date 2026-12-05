import type { ReactNode } from "react";
import { Database, Eye, FileCheck2, Moon, ShieldCheck, Sun } from "lucide-react";
import { IconButton } from "@/components";
import { useTheme } from "@/lib/theme";

const POINTS: { icon: ReactNode; title: string; text: string }[] = [
  { icon: <Eye />, title: "See the SQL before it runs", text: "Every AI suggestion is shown with a plain-language explanation and can be edited first." },
  { icon: <ShieldCheck />, title: "Checked by the server, enforced by the database", text: "Statements are parsed and policy-checked server-side, then run with a read-only database role." },
  { icon: <FileCheck2 />, title: "Changes need approval", text: "Inserts, updates, deletes and new tables only happen after an explicit, audited approval." },
];

export function AuthLayout({ title, subtitle, children, footer }: { title: string; subtitle: string; children: ReactNode; footer: ReactNode }) {
  const { theme, toggleTheme } = useTheme();
  return (
    <div className="flex min-h-full bg-canvas">
      <aside className="relative hidden w-[44%] max-w-xl flex-col justify-between overflow-hidden bg-[rgb(30_27_75)] p-10 text-white lg:flex">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/15" aria-hidden="true">
            <Database className="h-5 w-5" />
          </span>
          <span className="text-lg font-semibold tracking-tight">QueryFlow</span>
        </div>
        <div>
          <h2 className="text-3xl font-semibold leading-tight tracking-tight text-white">Ask your database in plain language. Stay in control of what runs.</h2>
          <ul className="mt-8 space-y-5">
            {POINTS.map((point) => (
              <li key={point.title} className="flex gap-3">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-white/10 [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">
                  {point.icon}
                </span>
                <span>
                  <span className="block text-sm font-semibold">{point.title}</span>
                  <span className="block text-sm text-indigo-100/80">{point.text}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs text-indigo-100/60">PostgreSQL workspace · AI-assisted, policy-gated</p>
      </aside>

      <main className="relative flex flex-1 items-center justify-center px-4 py-10">
        <div className="absolute right-3 top-3">
          <IconButton label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} onClick={toggleTheme}>
            {theme === "dark" ? <Sun /> : <Moon />}
          </IconButton>
        </div>
        <div className="w-full max-w-sm">
          <div className="mb-6 flex items-center gap-2.5 lg:hidden">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent text-accent-fg" aria-hidden="true">
              <Database className="h-5 w-5" />
            </span>
            <span className="text-lg font-semibold tracking-tight">QueryFlow</span>
          </div>
          <h1 className="text-2xl">{title}</h1>
          <p className="mt-1 text-sm text-muted">{subtitle}</p>
          <div className="mt-6">{children}</div>
          <div className="mt-6 text-sm text-muted">{footer}</div>
        </div>
      </main>
    </div>
  );
}
