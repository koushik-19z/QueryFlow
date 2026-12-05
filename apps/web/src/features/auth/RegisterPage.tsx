import { useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { Button, ErrorBanner, Field, Input } from "@/components";
import type { RegisterRequest } from "@/lib/api/types";
import { useAuth } from "@/lib/auth";
import { useDocumentTitle } from "@/lib/hooks";
import { AuthLayout } from "./AuthLayout";
import { isServerProblem, ServerStatusNotice, useServerStatus } from "./ServerStatus";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function RegisterPage() {
  useDocumentTitle("Create account");
  const { register } = useAuth();
  const location = useLocation();
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const server = useServerStatus();
  const serverProblem = error && isServerProblem(error) ? error : !error ? server.problem : null;

  const emailError =!email.trim() ? "Enter your email address." : !EMAIL_PATTERN.test(email.trim()) ? "Enter a valid email address." : null;
  const passwordError = password.length < 8 ? "Use at least 8 characters." : password.length > 128 ? "Use at most 128 characters." : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    if (busy || emailError || passwordError) return;
    setBusy(true);
    setError(null);
    const body: RegisterRequest = { email: email.trim(), password };
    if (displayName.trim()) body.display_name = displayName.trim();
    if (workspaceName.trim()) body.workspace_name = workspaceName.trim();
    try {
      await register(body);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title="Create your account"
      subtitle="You get your own workspace with a sample University database, so you can try everything right away."
      footer={
        <>
          Already have an account?{" "}
          <Link to="/login" state={location.state} className="qf-link">
            Sign in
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
      <form onSubmit={submit} className="space-y-4" noValidate>
        <ErrorBanner error={error && !isServerProblem(error) ? error : null} />
        <Field label="Name" htmlFor="reg-name" hint="Optional. We use it to greet you.">
          <Input id="reg-name" autoComplete="name" value={displayName} maxLength={120} onChange={(e) => setDisplayName(e.target.value)} placeholder="Ayesha Rahman" autoFocus />
        </Field>
        <Field label="Email" htmlFor="reg-email" required error={submitted ? emailError : null}>
          <Input id="reg-email" type="email" autoComplete="username" required value={email} invalid={submitted && !!emailError} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
        </Field>
        <Field label="Password" htmlFor="reg-password" required error={submitted ? passwordError : null} hint="At least 8 characters.">
          <Input id="reg-password" type="password" autoComplete="new-password" required value={password} invalid={submitted && !!passwordError} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Workspace name" htmlFor="reg-workspace" hint="Optional. You can create more workspaces later.">
          <Input id="reg-workspace" value={workspaceName} maxLength={80} onChange={(e) => setWorkspaceName(e.target.value)} placeholder={displayName.trim() ? `${displayName.trim()}'s Workspace` : "My Workspace"} autoComplete="off" />
        </Field>
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>
          Create account
        </Button>
      </form>
    </AuthLayout>
  );
}
