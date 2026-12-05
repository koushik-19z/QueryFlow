import { useId, useRef, useState, type DragEvent } from "react";
import { FileSpreadsheet, UploadCloud } from "lucide-react";
import { Button, cn, Spinner } from "@/components";
import { ACCEPTED_EXTENSIONS } from "./model";

export interface DropZoneProps {
  /** Called with the single file the user dropped or picked. */
  onFile(file: File): void;
  /** Called when the drop cannot be used (several files, a folder). */
  onReject(message: string): void;
  busy?: boolean;
  /** Name of the file being parsed while `busy`. */
  busyLabel?: string;
  disabled?: boolean;
  maxMb: number;
  maxRows: number | null;
}

/** File picker with drag and drop. The native file input stays in the tab order, so it works from the keyboard. */
export function DropZone({ onFile, onReject, busy = false, busyLabel, disabled = false, maxMb, maxRows }: DropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const hintId = useId();
  const [over, setOver] = useState(false);
  const inactive = disabled || busy;

  function take(files: FileList | null) {
    if (!files || files.length === 0) return;
    if (files.length > 1) {
      onReject("Import one file at a time.");
      return;
    }
    const file = files[0];
    if (file) onFile(file);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setOver(false);
    if (inactive) return;
    take(event.dataTransfer.files);
  }

  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        if (!inactive) setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={onDrop}
      aria-busy={busy || undefined}
      className={cn(
        "flex flex-col items-center justify-center rounded-lg border-2 border-dashed px-6 py-10 text-center transition-colors",
        over ? "border-accent bg-accent-soft/50" : "border-line-strong bg-sunken/40",
        inactive && "opacity-70",
      )}
    >
      {busy ? (
        <>
          <Spinner size="lg" />
          <p className="mt-3 text-sm font-medium text-fg" role="status">
            Reading {busyLabel ?? "the file"}…
          </p>
          <p className="mt-1 text-xs text-muted">The file is parsed on the server. Nothing is written to the database in this step.</p>
        </>
      ) : (
        <>
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-surface text-accent shadow-card">
            {over ? <FileSpreadsheet className="h-6 w-6" aria-hidden="true" /> : <UploadCloud className="h-6 w-6" aria-hidden="true" />}
          </span>
          <p className="mt-3 text-sm font-medium text-fg">{over ? "Drop the file to read it" : "Drag a CSV or Excel file here"}</p>
          <p id={hintId} className="mt-1 text-xs text-muted">
            {ACCEPTED_EXTENSIONS.join(", ")} · up to {maxMb} MB{maxRows ? ` and ${maxRows.toLocaleString()} rows` : ""} · one file
          </p>
          <label htmlFor={inputId} className="sr-only">
            Choose a file to import
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="file"
            accept={ACCEPTED_EXTENSIONS.join(",")}
            disabled={inactive}
            aria-describedby={hintId}
            className="sr-only"
            onChange={(event) => {
              take(event.target.files);
              // Allow picking the same file again after an error.
              event.target.value = "";
            }}
          />
          <Button className="mt-4" variant="primary" disabled={inactive} onClick={() => inputRef.current?.click()}>
            Choose file
          </Button>
        </>
      )}
    </div>
  );
}
