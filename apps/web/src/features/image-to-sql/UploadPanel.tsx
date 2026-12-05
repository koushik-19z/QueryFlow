// Upload step: try a bundled sample, drag and drop, paste or browse a picture, pre-check it in the browser,
// then send it to be read. The browser checks are a convenience only; the server checks the real bytes again.
import { useCallback, useEffect, useId, useRef, useState, type DragEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, ClipboardPaste, FileImage, ImageUp, ScanSearch, ShieldCheck, X } from "lucide-react";
import { Button, cn, ErrorBanner, Field, IconButton, SectionCard, Select, Skeleton, Textarea } from "@/components";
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
  { value: "auto", label: "Figure it out for me", hint: "QueryFlow works out what kind of picture this is." },
  { value: "erd", label: "Database diagram (ER diagram)", hint: "Boxes for tables, lines for how they connect." },
  { value: "table_screenshot", label: "Screenshot of a table", hint: "A grid of rows and columns. The header row becomes the columns." },
  { value: "sql_task", label: "Written SQL task or question", hint: "A written exercise. Its text can be sent to Ask QueryFlow." },
  { value: "handwritten", label: "Handwritten sketch or whiteboard", hint: "A photo of a whiteboard or notebook. Every field is marked for you to check." },
];

export interface Sample {
  id: string;
  title: string;
  caption: string;
  file: string;
  hint: SourceHint;
}

/** Bundled demo pictures (apps/web/public/samples). They go through exactly the same analysis as an upload. */
export const SAMPLES: Sample[] = [
  { id: "erd", title: "University diagram", caption: "A clean ER diagram: 4 tables with keys", file: "university-er-diagram.png", hint: "erd" },
  { id: "whiteboard", title: "Library whiteboard", caption: "A hand-drawn sketch of books and loans", file: "library-whiteboard.png", hint: "handwritten" },
  { id: "products", title: "Products spreadsheet", caption: "A screenshot of a product list", file: "products-table.png", hint: "table_screenshot" },
];

function sampleUrl(file: string): string {
  return `${import.meta.env.BASE_URL}samples/${file}`;
}

interface Picked {
  file: File;
  url: string;
  width: number;
  height: number;
  sampleId?: string;
}

interface AnalyzeInput {
  picked: Picked;
  hint: SourceHint;
  notes: string;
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

function AnalyzingCard({ picked, elapsed, onCancel }: { picked: Picked; elapsed: number; onCancel(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Bring the progress into view: a sample is started from the top of the page.
  // Braces matter: scrollIntoView may return a Promise in newer browsers, and React would call it as cleanup.
  useEffect(() => {
    ref.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, []);
  const steps = ["Uploading and checking the file", "Reading your diagram", "Finding tables, columns and links"];
  const active = elapsed < 2 ? 0 : elapsed < 6 ? 1 : 2;
  return (
    <div ref={ref} role="status" aria-live="polite" className="mt-5 grid gap-4 rounded-2xl bg-sunken/70 p-4 ring-1 ring-line/70 sm:grid-cols-[9rem_minmax(0,1fr)]">
      <div className="relative hidden h-28 overflow-hidden rounded-xl bg-surface ring-1 ring-line sm:block">
        <img src={picked.url} alt="" className="h-full w-full object-contain p-1.5" />
        <span className="absolute inset-x-0 top-0 h-1/3 animate-pulse bg-gradient-to-b from-brand/20 to-transparent" aria-hidden="true" />
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto text-base font-semibold">
            Reading your diagram… {elapsed > 0 && <span className="text-sm font-normal tabular-nums text-muted">{elapsed}s</span>}
          </p>
          <Button size="sm" onClick={onCancel}>
            Cancel
          </Button>
        </div>
        <p className="mt-0.5 text-xs text-muted">This usually takes 5 to 30 seconds. Nothing is created in your database.</p>
        <ol className="mt-3 space-y-1.5">
          {steps.map((step, i) => (
            <li key={step} className="flex items-center gap-2 text-sm">
              <span
                className={cn(
                  "flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-2xs font-semibold",
                  i < active ? "bg-brand-solid text-brand-fg" : i === active ? "animate-pulse bg-accent-soft text-accent ring-1 ring-brand/40" : "bg-surface text-muted ring-1 ring-line",
                )}
                aria-hidden="true"
              >
                {i + 1}
              </span>
              <span className={i <= active ? "text-fg" : "text-muted"}>{step}</span>
              <span className="sr-only">{i < active ? "(done)" : i === active ? "(in progress)" : "(waiting)"}</span>
            </li>
          ))}
        </ol>
        <div className="mt-3 space-y-2" aria-hidden="true">
          <Skeleton className="h-3 w-3/4" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      </div>
    </div>
  );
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
  const [loadingSample, setLoadingSample] = useState<string | null>(null);

  const limits = settings.data?.limits;
  const allowedTypes = Array.isArray(limits?.upload_allowed_types) ? (limits.upload_allowed_types as string[]) : DEFAULT_TYPES;
  const maxMb = typeof limits?.upload_max_mb === "number" ? limits.upload_max_mb : 10;
  const maxPixels = typeof limits?.upload_max_pixels === "number" ? limits.upload_max_pixels : 40_000_000;
  const readerReady = settings.data?.model.configured;

  const analyze = useMutation<ImageAnalysisResponse, ApiError, AnalyzeInput>({
    mutationFn: ({ picked: target, hint, notes: text }) => {
      const form = new FormData();
      form.append("file", target.file, target.file.name || "pasted-image.png");
      form.append("workspace_id", workspace.id);
      form.append("connection_id", connectionId as string);
      form.append("source_type_hint", hint);
      if (text.trim()) form.append("notes", text.trim());
      abort.current = new AbortController();
      return api.upload<ImageAnalysisResponse>("/images/analyze", form, abort.current.signal);
    },
    onSuccess: (result) => {
      queryClient.setQueryData(["proposals", "detail", result.proposal.id], result.proposal);
      void queryClient.invalidateQueries({ queryKey: ["proposals", workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ["audit-events", workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ["overview", workspace.id] });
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
    async (file: File | null | undefined, sampleId?: string): Promise<Picked | null> => {
      if (!file || busy) return null;
      resetAnalyze();
      if (!allowedTypes.includes(file.type)) {
        setPicked(null);
        setFileError(`"${file.name || "This file"}" is ${file.type || "an unknown file type"}. Use ${typeLabel(allowedTypes)}.`);
        return null;
      }
      if (file.size > maxMb * 1024 * 1024) {
        setPicked(null);
        setFileError(`"${file.name}" is ${formatBytes(file.size)}. The limit is ${maxMb} MB.`);
        return null;
      }
      if (file.size === 0) {
        setPicked(null);
        setFileError("The file is empty.");
        return null;
      }
      const url = URL.createObjectURL(file);
      try {
        const { width, height } = await readDimensions(url);
        if (width < MIN_SIDE || height < MIN_SIDE || width > MAX_SIDE || height > MAX_SIDE) {
          throw new Error(`The picture is ${width} x ${height} px. Each side must be between ${MIN_SIDE} and ${MAX_SIDE} px.`);
        }
        if (width * height > maxPixels) {
          throw new Error(`The picture is ${width} x ${height} px, which is more than the ${Math.round(maxPixels / 1_000_000)} megapixel limit.`);
        }
        const next: Picked = { file, url, width, height, sampleId };
        setFileError(null);
        setPicked(next);
        return next;
      } catch (error) {
        URL.revokeObjectURL(url);
        setPicked(null);
        setFileError(error instanceof Error && error.message !== "decode" ? error.message : "This file couldn't be opened as a picture. It may be damaged.");
        return null;
      }
    },
    [allowedTypes, busy, maxMb, maxPixels, resetAnalyze],
  );

  async function trySample(sample: Sample) {
    if (busy || loadingSample) return;
    setLoadingSample(sample.id);
    try {
      const response = await fetch(sampleUrl(sample.file));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const file = new File([blob], sample.file, { type: blob.type || "image/png" });
      const next = await choose(file, sample.id);
      if (!next) return;
      setSourceHint(sample.hint);
      setNotes("");
      if (readerReady !== false) analyze.mutate({ picked: next, hint: sample.hint, notes: "" });
    } catch {
      setFileError("The sample picture couldn't be loaded. Check your connection and try again.");
    } finally {
      setLoadingSample(null);
    }
  }

  // Paste a picture from the clipboard anywhere on the page (screenshots).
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
      setFileError("Drop one picture at a time.");
      return;
    }
    void choose(files[0]);
  }

  if (!can.edit) {
    return (
      <SectionCard title="Upload a picture" subtitle="Read-only: you can look at earlier results below, but not upload new pictures." icon={<ImageUp />}>
        <p className="text-sm text-muted">Turning pictures into tables needs the editor role. Ask an admin of this workspace if you need it.</p>
      </SectionCard>
    );
  }

  const hint = SOURCE_HINTS.find((entry) => entry.value === sourceHint)?.hint;

  return (
    <div className="space-y-5">
      <SectionCard
        title="Try a sample"
        subtitle="No picture handy? Pick one of these. It goes through exactly the same steps as your own upload."
        tone="muted"
        bodyClassName="px-5 pb-5 pt-4"
      >
        <ul className="grid gap-3 sm:grid-cols-3" aria-label="Sample pictures">
          {SAMPLES.map((sample) => {
            const loading = loadingSample === sample.id || (busy && picked?.sampleId === sample.id);
            return (
              <li key={sample.id}>
                <button
                  type="button"
                  disabled={busy || !!loadingSample || readerReady === false}
                  onClick={() => void trySample(sample)}
                  className={cn(
                    "group flex h-full w-full flex-col overflow-hidden rounded-2xl bg-surface text-left shadow-soft ring-1 ring-line/70 transition hover:-translate-y-0.5 hover:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:translate-y-0",
                    picked?.sampleId === sample.id && "ring-2 ring-brand",
                  )}
                  aria-label={`Try the sample: ${sample.title}. ${sample.caption}`}
                >
                  <span className="block h-28 overflow-hidden bg-sunken">
                    <img src={sampleUrl(sample.file)} alt="" loading="lazy" className="h-full w-full object-cover object-top transition-transform group-hover:scale-[1.03]" />
                  </span>
                  <span className="flex flex-1 items-start gap-2 px-3.5 py-3">
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-fg">{sample.title}</span>
                      <span className="block text-xs text-muted">{sample.caption}</span>
                    </span>
                    <span
                      className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-sunken text-muted ring-1 ring-line transition-colors group-hover:bg-brand-solid group-hover:text-brand-fg"
                      aria-hidden="true"
                    >
                      {loading ? <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" /> : <ArrowRight className="h-3.5 w-3.5" />}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </SectionCard>

      <SectionCard
        title="Upload your own picture"
        subtitle="A database diagram, a screenshot of a table, a whiteboard sketch or a written SQL task. We only suggest tables; nothing is created until it's approved."
        icon={<ImageUp />}
      >
        {readerReady === false && (
          <div role="alert" className="mb-4 rounded-xl bg-warning-soft px-4 py-3 text-sm text-fg ring-1 ring-warning/25">
            Reading pictures isn't set up on this server yet, so nothing can be analyzed right now. Ask an administrator to turn it on.
          </div>
        )}

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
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
              <div className="overflow-hidden rounded-2xl bg-canvas ring-1 ring-line">
                <div className="flex items-center gap-2 bg-surface px-3 py-2.5 ring-1 ring-line/70">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
                    <FileImage className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium" title={picked.file.name}>
                      {picked.file.name || "Pasted picture"}
                    </p>
                    <p className="text-2xs text-muted">
                      {picked.file.type.replace("image/", "").toUpperCase()} · {formatBytes(picked.file.size)} · {picked.width} x {picked.height} px
                    </p>
                  </div>
                  <Button size="sm" disabled={busy} onClick={() => fileInput.current?.click()}>
                    Replace
                  </Button>
                  <IconButton
                    label="Remove picture"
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
                  className={cn("flex h-72 items-center justify-center p-3", dragging && "bg-accent-soft/50")}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={onDrop}
                >
                  <img src={picked.url} alt="Preview of the selected picture" className="max-h-full max-w-full rounded-lg object-contain" />
                </div>
              </div>
            ) : (
              <div
                role="button"
                tabIndex={0}
                aria-label={`Choose a picture. ${typeLabel(allowedTypes)}, up to ${maxMb} MB. You can also drop a file here or paste a screenshot.`}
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
                  "flex h-72 cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 text-center transition-colors",
                  dragging ? "border-brand bg-accent-soft/50" : "border-line-strong bg-sunken/50 hover:border-brand/60 hover:bg-accent-soft/30",
                )}
              >
                <span className="flex h-12 w-12 items-center justify-center rounded-full bg-surface text-accent shadow-soft ring-1 ring-line" aria-hidden="true">
                  <ImageUp className="h-5 w-5" />
                </span>
                <p className="text-sm font-medium text-fg">{dragging ? "Drop the picture to use it" : "Drag a picture here, or click to choose one"}</p>
                <p className="inline-flex items-center gap-1.5 text-xs text-muted">
                  <ClipboardPaste className="h-3.5 w-3.5" aria-hidden="true" />
                  or paste a screenshot with <span className="qf-kbd">Ctrl</span> + <span className="qf-kbd">V</span>
                </p>
                <p className="text-2xs text-muted">
                  {typeLabel(allowedTypes)} · up to {maxMb} MB
                </p>
              </div>
            )}
            {fileError && (
              <p role="alert" className="mt-2 text-sm text-danger">
                {fileError}
              </p>
            )}
          </div>

          <div className="space-y-4">
            <Field label="What's in the picture?" htmlFor={sourceId} hint={hint}>
              <Select id={sourceId} value={sourceHint} disabled={busy} onChange={(e) => setSourceHint(e.target.value as SourceHint)}>
                {SOURCE_HINTS.map((entry) => (
                  <option key={entry.value} value={entry.value}>
                    {entry.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Anything we should know? (optional)" htmlFor={notesId} hint={`${notes.length} / ${NOTES_MAX}. For example: "ignore the legend in the corner".`}>
              <Textarea id={notesId} rows={3} maxLength={NOTES_MAX} disabled={busy} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
            <Button
              variant="primary"
              className="w-full"
              icon={<ScanSearch />}
              loading={busy}
              disabled={!picked || !connectionId || readerReady === false}
              onClick={() => picked && analyze.mutate({ picked, hint: sourceHint, notes })}
            >
              Find the tables
            </Button>
            <p className="flex items-start gap-1.5 text-2xs text-muted">
              <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
              The server checks the file, removes hidden metadata, and treats any text in the picture as content, never as a command.
            </p>
          </div>
        </div>

        {busy && picked && <AnalyzingCard picked={picked} elapsed={elapsed} onCancel={() => abort.current?.abort()} />}

        {analyze.error && !busy && !(analyze.error instanceof DOMException) && (
          <ErrorBanner
            className="mt-4"
            error={analyze.error}
            title={analyze.error.code === "INVALID_FILE" ? "The server couldn't use this file" : analyze.error.code === "PAYLOAD_TOO_LARGE" ? "The file is too large" : "We couldn't read this picture"}
            onRetry={
              picked && analyze.error.code !== "INVALID_FILE" && analyze.error.code !== "PAYLOAD_TOO_LARGE" ? () => analyze.mutate({ picked, hint: sourceHint, notes }) : undefined
            }
          />
        )}
      </SectionCard>
    </div>
  );
}
