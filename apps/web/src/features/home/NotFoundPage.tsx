import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, History as HistoryIcon, House, MessageSquareText, Table2 } from "lucide-react";
import { Button } from "@/components";
import { useDocumentTitle } from "@/lib/hooks";

const SHORTCUTS = [
  { to: "/ask", label: "Ask a question", icon: <MessageSquareText /> },
  { to: "/data", label: "Browse tables", icon: <Table2 /> },
  { to: "/history", label: "See your history", icon: <HistoryIcon /> },
];

export default function NotFoundPage() {
  useDocumentTitle("Page not found");
  const navigate = useNavigate();
  const canGoBack = typeof window !== "undefined" && window.history.length > 1;

  return (
    <div className="flex h-full items-center justify-center overflow-y-auto px-4 py-10">
      <section aria-labelledby="qf-404-title" className="qf-card w-full max-w-lg p-8 text-center sm:p-10">
        <p className="text-[64px] font-semibold leading-none tracking-tight text-brand" aria-hidden="true">
          404
        </p>
        <h1 id="qf-404-title" className="mt-4 text-2xl font-semibold tracking-tight text-fg">
          We couldn't find that page
        </h1>
        <p className="mx-auto mt-2 max-w-sm text-sm text-muted">The link may be old or mistyped. Nothing is wrong with your data. Pick where you'd like to go next.</p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          {canGoBack && (
            <Button icon={<ArrowLeft />} onClick={() => navigate(-1)}>
              Go back
            </Button>
          )}
          <Button variant="primary" icon={<House />} onClick={() => navigate("/")}>
            Go to Home
          </Button>
        </div>

        <ul className="mt-8 grid gap-2 border-t border-line/70 pt-6 sm:grid-cols-3">
          {SHORTCUTS.map((item) => (
            <li key={item.to}>
              <Link
                to={item.to}
                className="group flex h-full flex-col items-center gap-2 rounded-2xl bg-sunken/70 px-3 py-4 text-sm font-medium text-fg ring-1 ring-line/60 transition-colors hover:bg-accent-soft"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-surface text-muted shadow-soft ring-1 ring-line group-hover:text-accent [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">
                  {item.icon}
                </span>
                <span className="inline-flex items-center gap-1">
                  {item.label}
                  <ArrowUpRight className="h-3.5 w-3.5 text-subtle group-hover:text-accent" aria-hidden="true" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
