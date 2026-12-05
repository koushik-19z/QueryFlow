// Small presentational pieces shared by the Image to SQL screens.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ImageOff, Maximize2 } from "lucide-react";
import { Badge, Button, cn, ErrorBanner, LoadingBlock, Modal } from "@/components";
import { isApiError } from "@/lib/api/client";
import { getAssetBlob } from "@/lib/api/endpoints";
import type { ReviewState } from "@/lib/api/types";
import { percent } from "./proposalModel";

export const STATE_LABEL: Record<ReviewState, string> = { draft: "Draft (awaiting approval)", approved: "Approved", rejected: "Rejected" };

export function ReviewStateBadge({ state }: { state: ReviewState }) {
  return <Badge tone={state === "draft" ? "warning" : state === "approved" ? "success" : "danger"}>{STATE_LABEL[state]}</Badge>;
}

/** Confidence as a small meter. Values under the threshold are highlighted and labelled "low". */
export function ConfidenceMeter({ value, threshold, className, label = "Confidence" }: { value: number; threshold: number; className?: string; label?: string }) {
  const clamped = Math.max(0, Math.min(1, value));
  const low = clamped < threshold;
  const reviewed = clamped >= 1;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5", className)} title={reviewed ? "Reviewed or edited by a person" : `Model confidence ${percent(clamped)}${low ? " (below the review threshold)" : ""}`}>
      <span
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped * 100)}
        aria-valuetext={`${percent(clamped)}${low ? ", low" : ""}`}
        className="relative block h-1.5 w-12 overflow-hidden rounded-full bg-sunken"
      >
        <span className={cn("absolute inset-y-0 left-0 rounded-full", low ? "bg-warning" : "bg-success")} style={{ width: `${clamped * 100}%` }} />
      </span>
      <span className={cn("w-12 text-2xs tabular-nums", low ? "font-semibold text-warning" : "text-subtle")}>
        {percent(clamped)}
        {low && " low"}
      </span>
    </span>
  );
}

export function WarningList({ warnings, className }: { warnings: string[]; className?: string }) {
  if (warnings.length === 0) return null;
  return (
    <ul className={cn("space-y-1", className)} aria-label="Warnings">
      {warnings.map((warning, index) => (
        <li key={index} className="flex items-start gap-2 text-xs text-fg">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span className="min-w-0 break-words">{warning}</span>
        </li>
      ))}
    </ul>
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

  if (asset.isLoading) return <LoadingBlock label="Loading image…" className={className} />;
  if (asset.error) {
    if (isApiError(asset.error) && asset.error.status === 404) {
      return (
        <div className={cn("flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted", className)}>
          <ImageOff className="h-6 w-6 text-subtle" aria-hidden="true" />
          The uploaded image is no longer stored (uploads are deleted after the retention period). The proposal itself is kept.
        </div>
      );
    }
    return (
      <div className={cn("p-3", className)}>
        <ErrorBanner error={asset.error} title="Could not load the image" onRetry={() => void asset.refetch()} />
      </div>
    );
  }
  if (!url) return <LoadingBlock label="Loading image…" className={className} />;
  return (
    <div className={cn("relative flex min-h-0 items-center justify-center", className)}>
      <img src={url} alt={`Uploaded image ${fileName}`} className="max-h-full max-w-full object-contain" />
      <Button size="sm" icon={<Maximize2 />} className="absolute right-2 top-2" onClick={() => setZoomed(true)}>
        Full size
      </Button>
      <Modal open={zoomed} onClose={() => setZoomed(false)} title={fileName} size="xl">
        <div className="max-h-[75vh] overflow-auto rounded-md border border-line bg-canvas">
          <img src={url} alt={`Uploaded image ${fileName}, full size`} className="max-w-none" />
        </div>
      </Modal>
    </div>
  );
}
