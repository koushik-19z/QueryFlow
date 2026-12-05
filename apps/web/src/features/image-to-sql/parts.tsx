// Small presentational pieces shared by the Image to SQL screens.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Check, ChevronRight, ImageOff, Maximize2 } from "lucide-react";
import { Badge, Button, cn, ErrorBanner, Modal, plainLanguage, Skeleton, StatusPill, type BadgeTone } from "@/components";
import { isApiError } from "@/lib/api/client";
import { getAssetBlob } from "@/lib/api/endpoints";
import type { ReviewState } from "@/lib/api/types";
import { CONFIDENCE_LABEL, confidenceLevel, type ConfidenceLevel } from "./proposalModel";

export const STATE_LABEL: Record<ReviewState, string> = { draft: "Waiting for approval", approved: "Approved, tables created", rejected: "Rejected" };

export function ReviewStateBadge({ state, roomy = false }: { state: ReviewState; roomy?: boolean }) {
  const tone = state === "draft" ? "warning" : state === "approved" ? "success" : "danger";
  if (roomy) return <StatusPill tone={tone}>{STATE_LABEL[state]}</StatusPill>;
  return (
    <Badge tone={tone} dot>
      {STATE_LABEL[state]}
    </Badge>
  );
}

const LEVEL_TONE: Record<ConfidenceLevel, BadgeTone> = { high: "success", medium: "neutral", low: "warning" };

/** "How sure we are: High / Medium / Low" as a small pill. Low values are highlighted so people check them. */
export function ConfidenceChip({ value, threshold, className, subject, compact = false }: { value: number; threshold: number; className?: string; subject?: string; compact?: boolean }) {
  const level = confidenceLevel(value, threshold);
  const words = CONFIDENCE_LABEL[level];
  return (
    <Badge
      tone={LEVEL_TONE[level]}
      dot
      className={cn("shrink-0", className)}
      title={level === "low" ? "We're not sure we read this correctly. Please check it against the picture." : "How sure we are that this was read correctly"}
    >
      <span className={compact ? "sr-only" : undefined}>{subject ? <span className="sr-only">{subject}: </span> : null}How sure we are: </span>
      {words}
    </Badge>
  );
}

export function WarningList({ warnings, className }: { warnings: string[]; className?: string }) {
  if (warnings.length === 0) return null;
  return (
    <ul className={cn("space-y-1", className)} aria-label="Warnings">
      {warnings.map((warning, index) => (
        <li key={index} className="flex items-start gap-2 text-xs text-fg">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span className="min-w-0 break-words">{plainLanguage(warning)}</span>
        </li>
      ))}
    </ul>
  );
}

function ImageSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center justify-center", className)} role="status" aria-label="Loading the picture">
      <Skeleton className="h-full min-h-[160px] w-full" />
    </div>
  );
}

/** The stored (re-encoded) upload. It needs the bearer token, so it is fetched as a blob and shown through an object URL. */
export function AssetImage({ assetId, fileName, className }: { assetId: string; fileName: string; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const asset = useQuery({
    queryKey: ["asset", assetId],
    queryFn: () => getAssetBlob(assetId),
    staleTime: 5 * 60_000,
    retry: (count, error) => !(isApiError(error) && error.status === 404) && count < 2,
  });

  useEffect(() => {
    if (!asset.data) {
      setUrl(null);
      return;
    }
    const objectUrl = URL.createObjectURL(asset.data);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [asset.data]);

  if (asset.isLoading) return <ImageSkeleton className={className} />;
  if (asset.error) {
    if (isApiError(asset.error) && asset.error.status === 404) {
      return (
        <div className={cn("flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted", className)}>
          <ImageOff className="h-6 w-6 text-subtle" aria-hidden="true" />
          The picture is no longer stored (uploads are deleted after a while). The tables read from it are still here.
        </div>
      );
    }
    return (
      <div className={cn("p-3", className)}>
        <ErrorBanner error={asset.error} title="Couldn't load the picture" onRetry={() => void asset.refetch()} />
      </div>
    );
  }
  if (!url) return <ImageSkeleton className={className} />;
  return (
    <div className={cn("relative flex min-h-0 items-center justify-center", className)}>
      <img src={url} alt={`Uploaded picture ${fileName}`} className="max-h-full max-w-full object-contain" />
      <Button size="sm" icon={<Maximize2 />} className="absolute right-2 top-2" onClick={() => setZoomed(true)}>
        Full size
      </Button>
      <Modal open={zoomed} onClose={() => setZoomed(false)} title={fileName} size="xl">
        <div className="max-h-[75vh] overflow-auto rounded-xl bg-canvas ring-1 ring-line">
          <img src={url} alt={`Uploaded picture ${fileName}, full size`} className="max-w-none" />
        </div>
      </Modal>
    </div>
  );
}

export const STEPS = ["Upload", "Review", "Preview SQL", "Approve"] as const;

/**
 * The four steps as pills. `current` is the 0-based step in progress; steps before it are done.
 * `finished` marks every step done (tables created). `stopped` labels a rejected proposal.
 */
export function Stepper({ current, finished = false, stopped = false, className }: { current: number; finished?: boolean; stopped?: boolean; className?: string }) {
  return (
    <ol className={cn("flex flex-wrap items-center gap-1.5", className)} aria-label="Steps">
      {STEPS.map((step, index) => {
        const done = finished || index < current;
        const active = !finished && !stopped && index === current;
        return (
          <li key={step} className="flex items-center gap-1.5" aria-current={active ? "step" : undefined}>
            <span
              className={cn(
                "inline-flex h-9 items-center gap-2 rounded-full pl-1.5 pr-3.5 text-sm font-medium shadow-soft ring-1",
                active ? "bg-ink text-ink-fg ring-transparent" : done ? "bg-surface text-fg ring-line/70" : "bg-surface/70 text-muted ring-line/60",
              )}
            >
              <span
                className={cn(
                  "flex h-6 w-6 items-center justify-center rounded-full text-2xs font-semibold",
                  done ? "bg-brand-solid text-brand-fg" : active ? "bg-surface text-fg" : "bg-sunken text-muted",
                )}
                aria-hidden="true"
              >
                {done ? <Check className="h-3.5 w-3.5" /> : index + 1}
              </span>
              {step}
              <span className="sr-only">{done ? " (done)" : active ? " (current step)" : stopped ? " (stopped)" : " (not started)"}</span>
            </span>
            {index < STEPS.length - 1 && <ChevronRight className="h-4 w-4 text-subtle" aria-hidden="true" />}
          </li>
        );
      })}
    </ol>
  );
}