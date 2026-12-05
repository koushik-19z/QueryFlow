import { lazy, Suspense, type MutableRefObject } from "react";
import type { SchemaSnapshot } from "@/lib/api/types";
import { Spinner } from "./Feedback";
import { cn } from "./cn";

export interface SqlEditorMarker {
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  message: string;
  severity: "error" | "warning" | "info";
}

export interface SqlEditorHandle {
  /** Inserts at the cursor (replacing the selection) and focuses the editor. */
  insertText(text: string): void;
  /** The selected text when there is a non-empty selection, else the whole document. */
  getSelectionOrValue(): string;
  focus(): void;
}

export interface SqlEditorProps {
  value: string;
  onChange?(value: string): void;
  readOnly?: boolean;
  /** Default "100%" (the parent must have a height). */
  height?: number | string;
  /** Enables table / column autocomplete. */
  snapshot?: SchemaSnapshot;
  markers?: SqlEditorMarker[];
  /** Ctrl/Cmd+Enter: receives the selection if any, else the whole text. */
  onRun?(sql: string): void;
  /** Shift+Alt+F. */
  onFormat?(): void;
  editorRef?: MutableRefObject<SqlEditorHandle | null>;
  /** Accessible name of the editor. Default "SQL editor". */
  ariaLabel?: string;
  className?: string;
}

// Monaco (about 3 MB) is loaded on demand, from the local bundle - never from a CDN.
const SqlEditorImpl = lazy(() => import("./SqlEditorImpl"));

/** Monaco editor for PostgreSQL with schema-aware autocomplete, validation markers and run / format shortcuts. */
export function SqlEditor(props: SqlEditorProps) {
  const height = props.height ?? "100%";
  return (
    <div className={cn("min-h-0 overflow-hidden", props.className)} style={{ height }}>
      <Suspense
        fallback={
          <div className="flex h-full min-h-[80px] items-center justify-center bg-surface">
            <Spinner label="Loading editor…" />
          </div>
        }
      >
        <SqlEditorImpl {...props} />
      </Suspense>
    </div>
  );
}
