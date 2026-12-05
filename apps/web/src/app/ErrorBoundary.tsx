import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, ErrorState } from "@/components";

interface Props {
  children: ReactNode;
  /** Changing this value resets the boundary (the router passes the current path). */
  resetKey?: string;
}

interface State {
  error: unknown;
}

/** Keeps a crash inside one page from taking down the shell. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error("QueryFlow page error", error, info.componentStack);
  }

  componentDidUpdate(previous: Props): void {
    if (this.state.error !== null && previous.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    const error = this.state.error;
    const chunkFailed = error instanceof Error && /dynamically imported module|Loading chunk|Importing a module script failed/i.test(error.message);
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="max-w-lg">
          <ErrorState
            error={chunkFailed ? new Error("This page could not be loaded. The app may have been updated; reload to get the latest version.") : error}
            title={chunkFailed ? "Page failed to load" : "This page hit an unexpected error"}
          />
          <div className="flex justify-center gap-2">
            <Button onClick={() => this.setState({ error: null })}>Try again</Button>
            <Button variant="primary" onClick={() => window.location.reload()}>
              Reload app
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
