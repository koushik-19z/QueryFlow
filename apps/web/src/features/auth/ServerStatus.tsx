import { useCallback, useEffect, useState } from "react";
import { CloudOff, DatabaseZap, RotateCw } from "lucide-react";
import { Button, SupportDetails, supportLines } from "@/components";
import { isApiError } from "@/lib/api/client";
import { getHealth, getReadiness } from "@/lib/api/endpoints";
import { databaseDown, isServerProblem, noticeFor } from "./serverNotice";

export { isServerProblem } from "./serverNotice";

const READINESS_TIMEOUT_MS = 8000;

/** Checks once on mount (and on demand) that the QueryFlow server answers at this address. */
export function useServerStatus() {
  const [problem, setProblem] = useState<unknown>(null);
  const [checking, setChecking] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setChecking(true);
    getHealth()
      .then(async () => {
        // /health only says the server is up. Ask readiness too, so a database that stopped
        // answering after the server started is explained before anyone tries to sign in.
        // Readiness can take long while the database is unreachable; give up after a few
        // seconds (a sign-in attempt then explains the problem itself).
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), READINESS_TIMEOUT_MS);
        const ready = await getReadiness({ signal: controller.signal }).catch(() => null);
        clearTimeout(timer);
        if (cancelled) return;
        setProblem(ready?.checks.platform_db?.ok === false ? databaseDown() : null);
      })
      .catch((error: unknown) => {
        if (!cancelled) setProblem(isServerProblem(error) ? error : null);
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const recheck = useCallback(() => setAttempt((n) => n + 1), []);
  return { problem, checking, recheck };
}

/** Friendly explanation for the sign-in pages when the server (or its database) isn't available. */
export function ServerStatusNotice({ error, onRetry, retrying = false }: { error: unknown; onRetry?(): void; retrying?: boolean }) {
  if (!error) return null;
  const text = noticeFor(error);
  const Icon = text.icon === "database" ? DatabaseZap : CloudOff;
  const code = isApiError(error) ? error.code : null;
  const support = isApiError(error) ? supportLines({ status: error.status, ...error.details }) : [];
  return (
    <div role="alert" className="mb-4 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm">
      <div className="flex items-start gap-3">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-fg">{text.title}</p>
          <p className="mt-0.5 text-fg/90">{text.body}</p>
          {text.owner && <p className="mt-1.5 text-xs text-muted">{text.owner}</p>}
          <SupportDetails code={code} support={support} />
        </div>
        {onRetry && (
          <Button size="sm" variant="secondary" icon={<RotateCw />} onClick={onRetry} loading={retrying}>
            Try again
          </Button>
        )}
      </div>
    </div>
  );
}
