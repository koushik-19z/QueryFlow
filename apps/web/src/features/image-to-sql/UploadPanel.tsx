// Upload step: drag and drop, paste or browse an image, pre-check it in the browser, then send it for analysis.
// The browser checks are a convenience only; the server validates the real bytes again.
import { useCallback, useEffect, useId, useRef, useState, type DragEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ClipboardPaste, FileImage, ImageUp, ScanSearch, ShieldCheck, X } from "lucide-react";
import { Button, Card, cn, ErrorBanner, Field, IconButton, Select, Spinner, Textarea } from "@/components";
import { api, type ApiError } from "@/lib/api/client";
import type { ImageAnalysisResponse } from "@/lib/api/types";
import { formatBytes } from "@/lib/format";
import { useSettings } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";

const DEFAULT_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MIN_SIDE = 32;
const MAX_SIDE = 8000;
const NOTES_MAX = 500;

type SourceHint = "auto" | "erd" | "table_screenshot" | "sql_task" | "handwritten";

const SOURCE_HINTS: { value: SourceHint; label: string; hint: string }[] = [
  { value: "auto", label: "Detect automatically", hint: "The model decides what kind of image this is." },
  { value: "erd", label: "ER diagram", hint: "Boxes for entities, lines for relationships." },
  { value: "table_screenshot", label: "Table screenshot", hint: "A grid of rows and columns; the header becomes the columns." },
  { value: "sql_task", label: "SQL task or question", hint: "A written exercise. The text is extracted and can be sent to Ask QueryFlow." },
  { value: "handwritten", label: "Handwritten notes", hint: "A photo of a whiteboard or notebook. Every field is flagged for review." },
];

interface Picked {
  file: File;
  url: string;
  width: number;
  height: number;
}

function typeLabel(types: string[]): string {
  return types.map((t) => t.replace("image/", "").toUpperCase()).join(", ");
}

function readDimensions(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => reject(new Error("decode"));
    image.src = url;
  });
}

export function UploadPanel({ onAnalyzed }: { onAnalyzed(result: ImageAnalysisResponse): void }) {
  const { workspace, connectionId, can } = useWorkspace();
  const settings = useSettings();
  const queryClient = useQueryClient();
  const inputId = useId();
  const sourceId = useId();
  const notesId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);

  const [picked, setPicked] = useState<Picked | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [sourceHint, setSourceHint] = useState<SourceHint>("auto");
  const [notes, setNotes] = useState("");
  const [elapsed, setElapsed] = useState(0);

  const limits = settings.data?.limits;
  const allowedTypes = Array.isArray(limits?.upload_allowed_types) ? (limits.upload_allowed_types as string[]) : DEFAULT_TYPES;
  const maxMb = typeof limits?.upload_max_mb === "number" ? limits.upload_max_mb : 10;
  const maxPixels = typeof limits?.upload_max_pixels === "number" ? limits.upload_max_pixels : 40_000_000;
  const modelConfigured = settings.data?.model.configured;

  const analyze = useMutation<ImageAnalysisResponse, ApiError, Picked>({
    mutationFn: (target) => {
      const form = new FormData();
      form.append("file", target.file, target.file.name || "pasted-image.png");
      form.append("workspace_id", workspace.id);
      form.append("connection_id", connectionId as string);
      form.append("source_type_hint", sourceHint);
      if (notes.trim()) form.append("notes", notes.trim());
      abort.current = new AbortController();
      return api.upload<ImageAnalysisResponse>("/images/analyze", form, abort.current.signal);
    },
    onSuccess: (result) => {
      queryClient.setQueryData(["proposals", "detail", result.proposal.id], result.proposal);
      void queryClient.invalidateQueries({ queryKey: ["proposals", workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ["audit-events", workspace.id] });
      onAnalyzed(result);
    },
    onSettled: () => {
      abort.current = null;
      void queryClient.invalidateQueries({ queryKey: ["audit-events", workspace.id] });
    },
  });
  const busy = analyze.isPending;
  const resetAnalyze = analyze.reset;

  useEffect(() => {
    if (!busy) return;
    setElapsed(0);
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);

  // Abort an in-flight upload and release the preview when leaving the page.
  useEffect(() => () => abort.current?.abort(), []);
  const pickedUrl = picked?.url;
  useEffect(
    () => () => {
      if (pickedUrl) URL.revokeObjectURL(pickedUrl);
    },
    [pickedUrl],
  );

  const choose = useCallback(
    async (file: File | null | undefined) => {
      if (!file || busy) return;
      resetAnalyze();
      if (!allowedTypes.includes(file.type)) {
        setPicked(null);
        setFileError(`"${file.name || "This file"}" is ${file.type || "an unknown file type"}. Use ${typeLabel(allowedTypes)}.`);
        return;
      }
      if (file.size > maxMb * 1024 * 1024) {
        setPicked(null);
        setFileError(`"${file.name}" is ${formatBytes(file.size)}. The limit is ${maxMb} MB.`);
        return;
      }
      if (file.size === 0) {
        setPicked(null);
        setFileError("The file is empty.");
        return;
      }
      const url = URL.createObjectURL(file);
      try {
        const { width, height } = await readDimensions(url);
        if (width < MIN_SIDE || height < MIN_SIDE || width > MAX_SIDE || height > MAX_SIDE) {
          throw new Error(`The image is ${width} x ${height} px. Each side must be between ${MIN_SIDE} and ${MAX_SIDE} px.`);
        }
        if (width * height > maxPixels) {
          throw new Error(`The image is ${width} x ${height} px, which is more than the ${Math.round(maxPixels / 1_000_000)} megapixel limit.`);
        }
        setFileError(null);
        setPicked({ file, url, width, height });
      } catch (error) {
        URL.revokeObjectURL(url);
        setPicked(null);
        setFileError(error instanceof Error && error.message !== "decode" ? error.message : "The browser could not read this file as an image. It may be damaged or not really an image.");
      }
    },
    [allowedTypes, busy, maxMb, maxPixels, resetAnalyze],
  );

  // Paste an image from the clipboard anywhere on the page (screenshots).
  useEffect(() => {
    if (!can.edit) return;
    function onPaste(event: ClipboardEvent) {
      const item = Array.from(event.clipboardData?.items ?? []).find((entry) => entry.kind === "file" && entry.type.startsWith("image/"));
      const file = item?.getAsFile();
      if (!file) return;
      event.preventDefault();
      void choose(file);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [can.edit, choose]);

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (!can.edit) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 1) {
      setFileError("Drop one image at a time.");
      return;
    }
    void choose(files[0]);
  }

  if (!can.edit) {
    return (
      <Card title="Upload an image">
        <p className="text-sm text-muted">
          Your role in this workspace is viewer, so you cannot upload images. You can still open the proposals below and inspect what was proposed.
        </p>
      </Card>
    );
  }

  const hint = SOURCE_HINTS.find((entry) => entry.value === sourceHint)?.hint;

  return (
    <Card
      title="Upload an image"
      description="An ER diagram, a screenshot of a table, a handwritten sketch or a written SQL task. The analysis only proposes; nothing is created without approval."
    >
      {modelConfigured === false && (
        <div role="alert" className="mb-3 rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm text-fg">
          The vision model is not configured on this server (MODEL_API_KEY is missing), so images cannot be analyzed.
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div>
          <input
            ref={fileInput}
            id={inputId}
            type="file"
            accept={allowedTypes.join(",")}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              void choose(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          {picked ? (
            <div className="overflow-hidden rounded-lg border border-line bg-canvas">
              <div className="flex items-center gap-2 border-b border-line bg-surface px-3 py-2">
                <FileImage className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" title={picked.file.name}>
                    {picked.file.name || "Pasted image"}
                  </p>
                  <p className="text-2xs text-subtle">
                    {picked.file.type.replace("image/", "").toUpperCase()} · {formatBytes(picked.file.size)} · {picked.width} x {picked.height} px
                  </p>
                </div>
                <Button size="sm" disabled={busy} onClick={() => fileInput.current?.click()}>
                  Replace
                </Button>
                <IconButton
                  label="Remove image"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setPicked(null);
                    analyze.reset();
                  }}
                >
                  <X />
                </IconButton>
              </div>
              <div
                className={cn("flex h-72 items-center justify-center p-2", dragging && "bg-accent-soft/50")}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDrop}
              >
                <img src={picked.url} alt="Preview of the selected image" className="max-h-full max-w-full object-contain" />
              </div>
            </div>
          ) : (
            <div
              role="button"
              tabIndex={0}
              aria-label={`Choose an image to analyze. ${typeLabel(allowedTypes)}, up to ${maxMb} MB. You can also drop a file here or paste from the clipboard.`}
              onClick={() => fileInput.current?.click()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  fileInput.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={cn(
                "flex h-72 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 text-center transition-colors",
                dragging ? "border-accent bg-accent-soft/50" : "border-line-strong bg-canvas hover:border-accent/60 hover:bg-accent-soft/20",
              )}
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
                <ImageUp className="h-5 w-5" />
              </span>
              <p className="text-sm font-medium text-fg">{dragging ? "Drop the image to select it" : "Drag and drop an image here, or click to browse"}</p>
              <p className="inline-flex items-center gap-1.5 text-xs text-muted">
                <ClipboardPaste className="h-3.5 w-3.5" aria-hidden="true" />
                or paste a screenshot with <span className="qf-kbd">Ctrl</span> + <span className="qf-kbd">V</span>
              </p>
              <p className="text-2xs text-subtle">
                {typeLabel(allowedTypes)} · up to {maxMb} MB · {MIN_SIDE} to {MAX_SIDE} px per side
              </p>
            </div>
          )}
          {fileError && (
            <p role="alert" className="mt-2 text-sm text-danger">
              {fileError}
            </p>
          )}
        </div>

        <div className="space-y-3">
          <Field label="What is in the image?" htmlFor={sourceId} hint={hint}>
            <Select id={sourceId} value={sourceHint} disabled={busy} onChange={(e) => setSourceHint(e.target.value as SourceHint)}>
              {SOURCE_HINTS.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Notes for the analysis (optional)"
            htmlFor={notesId}
            hint={`${notes.length} / ${NOTES_MAX}. Context only, for example "ignore the legend". It cannot change what QueryFlow is allowed to do.`}
          >
            <Textarea id={notesId} rows={3} maxLength={NOTES_MAX} disabled={busy} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <Button
            variant="primary"
            className="w-full"
            icon={<ScanSearch />}
            loading={busy}
            disabled={!picked || !connectionId || modelConfigured === false}
            onClick={() => picked && analyze.mutate(picked)}
          >
            Analyze image
          </Button>
          <p className="flex items-start gap-1.5 text-2xs text-subtle">
            <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
            The server checks the real file content, re-encodes it and strips metadata. Text inside the image is treated as content, never as instructions.
          </p>
        </div>
      </div>

      {busy && (
        <div role="status" aria-live="polite" className="mt-4 flex flex-wrap items-center gap-3 rounded-md border border-line bg-sunken/60 px-3 py-2.5">
          <Spinner size="sm" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-fg">Analyzing the image… {elapsed > 0 && <span className="font-normal tabular-nums text-muted">{elapsed}s</span>}</p>
            <p className="text-xs text-muted">Uploading, validating the file, then reading entities, columns and relationships. This usually takes 5 to 30 seconds.</p>
          </div>
          <Button size="sm" onClick={() => abort.current?.abort()}>
            Cancel
          </Button>
        </div>
      )}

      {analyze.error && !busy && !(analyze.error instanceof DOMException) && (
        <ErrorBanner
          className="mt-4"
          error={analyze.error}
          title={analyze.error.code === "INVALID_FILE" ? "The server rejected this file" : analyze.error.code === "PAYLOAD_TOO_LARGE" ? "The file is too large" : "The image could not be analyzed"}
          onRetry={picked && analyze.error.code !== "INVALID_FILE" && analyze.error.code !== "PAYLOAD_TOO_LARGE" ? () => analyze.mutate(picked) : undefined}
        />
      )}
    </Card>
  );
}
