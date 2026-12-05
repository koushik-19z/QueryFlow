import { useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { Info, UserRound } from "lucide-react";
import { Button, ErrorBanner, Field, Input } from "@/components";
import { useAuth } from "@/lib/auth";
import { useDocumentTitle } from "@/lib/hooks";
import { AuthLayout } from "./AuthLayout";
import { isServerProblem, ServerStatusNotice, useServerStatus } from "./ServerStatus";

// Seeded test accounts (documented in README / .env.example). They are not real credentials.
const DEMO_ACCOUNTS = [
  { label: "Use demo account", hint: "Owner of Demo Workspace", email: "demo@queryflow.test", password: "demo-password-123" },
  { label: "Use viewer account", hint: "Can look, can't change data", email: "viewer@queryflow.test", password: "viewer-password-123" },
] as const;

export default function LoginPage() {
  useDocumentTitle("Sign in");
  const { login, sessionExpired } = useAuth();
  const location = useLocation();
  const server = useServerStatus();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  async function signIn(nextEmail: string, nextPassword: string, which: string) {
    if (busy) return;
    setBusy(which);
    setError(null);
    try {
      await login(nextEmail, nextPassword);
      // PublicOnly redirects to the page the user came from once the session is set.
    } catch (err) {
      setError(err);
      setBusy(null);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void signIn(email, password, "form");
  }

  // Server-wide problems (no server at this address, database not set up) get one friendly notice.
  const serverProblem = error && isServerProblem(error) ? error : !error ? server.problem : null;
  const formError = error && !isServerProblem(error) ? error : null;

  return (
    <AuthLayout
      title="Welcome back"
      subtitle="Sign in to your QueryFlow workspace."
      footer={
        <>
          New here?{" "}
          <Link to="/register" state={location.state} className="qf-link">
            Create an account
          </Link>
        </>
      }
    >
      <ServerStatusNotice
        error={serverProblem}
        retrying={server.checking}
        onRetry={() => {
          setError(null);
          server.recheck();
        }}
      />
      {sessionExpired && !error && !serverProblem && (
        <div role="status" className="mb-4 flex items-start gap-2 rounded-xl border border-info/20 bg-info-soft px-3.5 py-2.5 text-sm text-fg">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden="true" />
          Your session expired. Please sign in again.
        </div>
      )}
      <form onSubmit={submit} className="space-y-4" noValidate>
        <ErrorBanner error={formError} />
        <Field label="Email" htmlFor="login-email" required>
          <Input id="login-email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoFocus />
        </Field>
        <Field label="Password" htmlFor="login-password" required>
          <Input id="login-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy === "form"} disabled={!email.trim() || !password || (busy !== null && busy !== "form")}>
          Sign in
        </Button>
      </form>

      <div className="mt-6 rounded-2xl bg-sunken p-4 ring-1 ring-line/70">
        <p className="text-xs font-semibold text-fg">Just looking around? Use a demo account</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {DEMO_ACCOUNTS.map((account) => (
            <button
              key={account.email}
              type="button"
              disabled={busy !== null}
              aria-busy={busy === account.email}
              onClick={() => {
                setEmail(account.email);
                setPassword(account.password);
                void signIn(account.email, account.password, account.email);
              }}
              className="flex items-start gap-2.5 rounded-xl bg-surface px-3 py-2.5 text-left shadow-soft ring-1 ring-line/80 transition-colors hover:ring-brand/40 disabled:opacity-60"
            >
              <UserRound className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-fg">{busy === account.email ? "Signing in…" : account.label}</span>
                <span className="block text-xs leading-4 text-muted">{account.hint}</span>
              </span>
            </button>
          ))}
        </div>
        <p className="mt-2.5 text-xs text-muted">One click signs you in with a shared test account. Anyone can use these, so don't store anything private.</p>
      </div>
    </AuthLayout>
  );
}
