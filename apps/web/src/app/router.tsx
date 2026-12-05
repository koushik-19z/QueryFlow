import { lazy, Suspense, type ReactNode } from "react";
import { Navigate, Outlet, Route, Routes, useLocation, useParams } from "react-router-dom";
import { Button, ErrorState, LoadingBlock } from "@/components";
import { useAuth } from "@/lib/auth";
import { WorkspaceProvider } from "@/lib/workspace";
import { AppShell } from "./AppShell";
import { ErrorBoundary } from "./ErrorBoundary";

// fe-shell pages
const Login = lazy(() => import("../features/auth/LoginPage"));
const Register = lazy(() => import("../features/auth/RegisterPage"));
const Home = lazy(() => import("../features/home"));
const Connections = lazy(() => import("../features/connections"));
const Settings = lazy(() => import("../features/settings"));
const History = lazy(() => import("../features/history"));
const Approvals = lazy(() => import("../features/approvals"));
const NotFound = lazy(() => import("../features/home/NotFoundPage"));

// Feature entry points (ARCHITECTURE 7.2). Each folder's index.tsx default-exports the whole page.
// Feature teams replace those files; nobody but fe-shell edits this router.
const Ask = lazy(() => import("../features/ask"));
const ImageToSql = lazy(() => import("../features/image-to-sql"));
const SqlStudio = lazy(() => import("../features/sql-studio"));
const DataBrowser = lazy(() => import("../features/data-browser"));
const QueryBuilder = lazy(() => import("../features/query-builder"));
const ImportData = lazy(() => import("../features/import"));
const Erd = lazy(() => import("../features/erd"));

// Development-only component gallery; the branch (and its chunk) is removed from production builds.
const DevGallery = import.meta.env.DEV ? lazy(() => import("./DevGallery")) : null;

function FullScreen({ children }: { children: ReactNode }) {
  return <div className="flex h-full items-center justify-center bg-canvas p-6">{children}</div>;
}

/** Gate for every authenticated route: verifies the session, then mounts workspace context + shell. */
function RequireAuth() {
  const auth = useAuth();
  const location = useLocation();

  if (auth.isLoading) {
    return (
      <FullScreen>
        <LoadingBlock label="Restoring your session…" />
      </FullScreen>
    );
  }
  if (auth.bootError && !auth.user) {
    return (
      <FullScreen>
        <div>
          <ErrorState error={auth.bootError} title="Could not verify your session" onRetry={auth.retryBoot} />
          <div className="flex justify-center">
            <Button variant="ghost" onClick={auth.logout}>
              Sign out
            </Button>
          </div>
        </div>
      </FullScreen>
    );
  }
  if (!auth.isAuthenticated) {
    const from = `${location.pathname}${location.search}`;
    return <Navigate to="/login" replace state={from !== "/" ? { from } : undefined} />;
  }
  return (
    <WorkspaceProvider>
      <AppShell>
        <ShellOutlet />
      </AppShell>
    </WorkspaceProvider>
  );
}

function ShellOutlet() {
  const location = useLocation();
  return (
    <ErrorBoundary resetKey={location.pathname}>
      <Suspense fallback={<LoadingBlock label="Loading page…" className="h-full" />}>
        <Outlet />
      </Suspense>
    </ErrorBoundary>
  );
}

/** /login and /register: bounce signed-in users back to where they came from. */
function PublicOnly({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const location = useLocation();
  if (auth.isAuthenticated) {
    const from = (location.state as { from?: unknown } | null)?.from;
    return <Navigate to={typeof from === "string" && from.startsWith("/") ? from : "/"} replace />;
  }
  return (
    <ErrorBoundary resetKey={location.pathname}>
      <Suspense
        fallback={
          <FullScreen>
            <LoadingBlock />
          </FullScreen>
        }
      >
        {children}
      </Suspense>
    </ErrorBoundary>
  );
}

/** Compatibility: /data/public.students (qualified name in one segment) -> canonical /data/public/students. */
function DataRoute() {
  const rest = useParams()["*"] ?? "";
  if (rest && !rest.includes("/")) {
    const dot = rest.indexOf(".");
    if (dot > 0 && dot < rest.length - 1) {
      return <Navigate to={`/data/${encodeURIComponent(rest.slice(0, dot))}/${encodeURIComponent(rest.slice(dot + 1))}`} replace />;
    }
  }
  return <DataBrowser />;
}

export function AppRouter() {
  return (
    <Routes>
      <Route
        path="/login"
        element={
          <PublicOnly>
            <Login />
          </PublicOnly>
        }
      />
      <Route
        path="/register"
        element={
          <PublicOnly>
            <Register />
          </PublicOnly>
        }
      />
      <Route element={<RequireAuth />}>
        <Route index element={<Home />} />
        <Route path="ask/*" element={<Ask />} />
        <Route path="image-to-sql/*" element={<ImageToSql />} />
        <Route path="image/*" element={<Navigate to="/image-to-sql" replace />} />
        <Route path="studio/*" element={<SqlStudio />} />
        <Route path="data/*" element={<DataRoute />} />
        <Route path="builder/*" element={<QueryBuilder />} />
        <Route path="import/*" element={<ImportData />} />
        <Route path="erd/*" element={<Erd />} />
        <Route path="history" element={<History />} />
        <Route path="history/:runId" element={<History />} />
        <Route path="approvals" element={<Approvals />} />
        <Route path="approvals/:approvalId" element={<Approvals />} />
        <Route path="connections" element={<Connections />} />
        <Route path="settings" element={<Settings />} />
        {DevGallery && <Route path="dev/components" element={<DevGallery />} />}
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
