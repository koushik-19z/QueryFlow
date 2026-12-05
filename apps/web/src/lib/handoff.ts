// Cross-feature navigation payloads carried in react-router location state (never in the URL).
import { useRef } from "react";
import { useLocation, type NavigateFunction } from "react-router-dom";
import type { ExecuteSource } from "@/lib/api/types";

export interface StudioHandoff {
  sql: string;
  title?: string;
  draftId?: string;
  savedQueryId?: string;
  /** Where the SQL came from; recorded as the run source in history and audit. Default: "studio". */
  source?: ExecuteSource;
  /** Ask SQL Studio to validate and, only if the server allows it, run. Never set for mutations. */
  autoRun?: boolean;
}

export interface AskHandoff {
  prompt: string;
}

/** Opens SQL Studio with SQL loaded into the editor. Studio always re-validates before any run. */
export function openInStudio(navigate: NavigateFunction, handoff: StudioHandoff): void {
  navigate("/studio", { state: { handoff } });
}

/** Opens Ask QueryFlow with the prompt pre-filled. */
export function openInAsk(navigate: NavigateFunction, handoff: AskHandoff): void {
  navigate("/ask", { state: { handoff } });
}

function readHandoff(state: unknown): Record<string, unknown> | null {
  if (!state || typeof state !== "object") return null;
  const handoff = (state as { handoff?: unknown }).handoff;
  return handoff && typeof handoff === "object" ? (handoff as Record<string, unknown>) : null;
}

/**
 * Returns the handoff this navigation carried, once: the value is stable for the lifetime of the
 * component and the history entry is cleared so a reload or Back does not replay it.
 */
function useHandoffOnce<T>(isValid: (h: Record<string, unknown>) => boolean): T | null {
  const location = useLocation();
  const taken = useRef<{ done: boolean; value: T | null }>({ done: false, value: null });
  if (!taken.current.done) {
    taken.current.done = true;
    const handoff = readHandoff(location.state);
    if (handoff && isValid(handoff)) {
      taken.current.value = handoff as unknown as T;
      try {
        const current: unknown = window.history.state;
        if (current && typeof current === "object") {
          window.history.replaceState({ ...(current as Record<string, unknown>), usr: null }, "");
        }
      } catch {
        // ignore: worst case the handoff replays on reload
      }
    }
  }
  return taken.current.value;
}

/** Read once in features/sql-studio. */
export function useStudioHandoff(): StudioHandoff | null {
  return useHandoffOnce<StudioHandoff>((h) => typeof h.sql === "string");
}

/** Read once in features/ask. */
export function useAskHandoff(): AskHandoff | null {
  return useHandoffOnce<AskHandoff>((h) => typeof h.prompt === "string");
}
