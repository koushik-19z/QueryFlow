import { useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { Info, UserRound } from "lucide-react";
import { Button, ErrorBanner, Field, Input } from "@/components";
import { useAuth } from "@/lib/auth";
import { useDocumentTitle } from "@/lib/hooks";
import { AuthLayout } from "./AuthLayout";

// Seeded local test accounts (documented in README / .env.example). They are not real credentials.
const DEMO_ACCOUNTS = [
  { label: "Use demo account", hint: "Owner of Demo Workspace", email: "demo@queryflow.test", password: "demo-password-123" },
  { label: "Use viewer account", hint: "Read-only member", email: "viewer@queryflow.test", password: "viewer-password-123" },
] as const;

export default function LoginPage() {
  useDocumentTitle("Sign in");
  const { login, sessionExpired } = useAuth();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
      // PublicOnly redirects to the page the user came from once the session is set.
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title="Sign in"
      subtitle="Welcome back. Sign in to your QueryFlow workspace."
      footer={
        <>
          New here?{" "}
          <Link to="/register" state={location.state} className="qf-link">
            Create an account
          </Link>
        </>
      }
    >
      {sessionExpired && !error && (
        <div role="status" className="mb-4 flex items-start gap-2 rounded-md border border-info/30 bg-info-soft px-3 py-2 text-sm text-fg">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden="true" />
          Your session expired. Please sign in again.
        </div>
      )}
      <form onSubmit={submit} className="space-y-4" noValidate>
        <ErrorBanner error={error} />
        <Field label="Email" htmlFor="login-email" required>
          <Input id="login-email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoFocus />
        </Field>
        <Field label="Password" htmlFor="login-password" required>
          <Input id="login-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!email.trim() || !password}>
          Sign in
        </Button>
      </form>

      <div className="mt-6 rounded-lg border border-line bg-surface p-3">
        <p className="text-xs font-medium text-muted">Try it with the seeded demo data</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {DEMO_ACCOUNTS.map((account) => (
            <button
              key={account.email}
              type="button"
              disabled={busy}
              onClick={() => {
                setEmail(account.email);
                setPassword(account.password);
                setError(null);
              }}
              className="flex items-start gap-2 rounded-md border border-line-strong px-2.5 py-2 text-left transition-colors hover:bg-sunken disabled:opacity-60"
            >
              <UserRound className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-fg">{account.label}</span>
                <span className="block truncate text-xs text-muted">{account.hint}</span>
              </span>
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-subtle">Fills the form with a local test account; then choose Sign in.</p>
      </div>
    </AuthLayout>
  );
}
