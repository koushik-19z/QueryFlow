import { useId, useRef, useState, type DragEvent } from "react";
import { FileSpreadsheet, FileUp, UploadCloud } from "lucide-react";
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
        "flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-12 text-center transition-colors",
        over ? "border-brand bg-accent-soft" : "border-line-strong bg-sunken/50",
        inactive && "opacity-70",
      )}
    >
      {busy ? (
        <>
          <Spinner size="lg" />
          <p className="mt-3 text-sm font-semibold text-fg" role="status">
            Reading {busyLabel ?? "your file"}…
          </p>
          <p className="mt-1 text-xs text-muted">We're looking at the columns. Nothing is saved in this step.</p>
        </>
      ) : (
        <>
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-surface text-accent shadow-soft ring-1 ring-line">
            {over ? <FileSpreadsheet className="h-6 w-6" aria-hidden="true" /> : <UploadCloud className="h-6 w-6" aria-hidden="true" />}
          </span>
          <p className="mt-4 text-base font-semibold text-fg">{over ? "Drop it here" : "Drag a spreadsheet here"}</p>
          <p className="mt-1 text-sm text-muted">or choose one from your computer</p>
          <p id={hintId} className="mt-3 flex flex-wrap items-center justify-center gap-1.5 text-xs text-muted">
            {ACCEPTED_EXTENSIONS.map((ext) => (
              <span key={ext} className="rounded-full bg-surface px-2 py-0.5 font-medium text-fg ring-1 ring-line">
                {ext}
              </span>
            ))}
            <span>
              up to {maxMb} MB{maxRows ? ` and ${maxRows.toLocaleString()} rows` : ""}, one file at a time
            </span>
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
          <Button className="mt-5" variant="primary" icon={<FileUp />} disabled={inactive} onClick={() => inputRef.current?.click()}>
            Choose a file
          </Button>
        </>
      )}
    </div>
  );
}
