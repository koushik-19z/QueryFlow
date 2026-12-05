// TanStack Query hooks for shared resources. Query keys start with the resource name (ARCHITECTURE 8.2).
import { useEffect, useState } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { getConnectionHealth, getMe, getReadiness, getSettings, listMembers, listTargets, type ReadinessResponse } from "./api/endpoints";
import type { AppSettings, ConnectionHealth, MeResponse, TargetInfo, WorkspaceMember } from "./api/types";
import { ME_QUERY_KEY } from "./auth";

export { useSchema, useRefreshSchema } from "./schema";

/** Current user + workspaces. Key ["me"]. */
export function useMe(): UseQueryResult<MeResponse> {
  return useQuery({ queryKey: ME_QUERY_KEY, queryFn: getMe, staleTime: 60_000 });
}

/** Server limits, model info, retention and security summary. Key ["settings"]. Never contains secrets. */
export function useSettings(): UseQueryResult<AppSettings> {
  return useQuery({ queryKey: ["settings"], queryFn: getSettings, staleTime: 10 * 60_000 });
}

/** Live health of one connection (reader role). Key ["connection-health", id]; polls every 60 s. */
export function useConnectionHealth(connectionId?: string | null, options?: { poll?: boolean }): UseQueryResult<ConnectionHealth> {
  return useQuery({
    queryKey: ["connection-health", connectionId ?? null],
    queryFn: () => getConnectionHealth(connectionId as string),
    enabled: !!connectionId,
    staleTime: 30_000,
    refetchInterval: options?.poll === false ? false : 60_000,
  });
}

/** Preconfigured server-side targets. Key ["targets"]. */
export function useTargets(): UseQueryResult<TargetInfo[]> {
  return useQuery({ queryKey: ["targets"], queryFn: async () => (await listTargets()).items, staleTime: 10 * 60_000 });
}

/** Members of a workspace. Key ["members", workspaceId]. */
export function useMembers(workspaceId?: string | null): UseQueryResult<WorkspaceMember[]> {
  return useQuery({
    queryKey: ["members", workspaceId ?? null],
    queryFn: async () => (await listMembers(workspaceId as string)).items,
    enabled: !!workspaceId,
  });
}

/** API readiness (platform DB, target DB, migrations, model configured). Key ["readiness"]. */
export function useReadiness(): UseQueryResult<ReadinessResponse> {
  return useQuery({ queryKey: ["readiness"], queryFn: getReadiness, staleTime: 30_000 });
}

/** Debounces a fast-changing value (search boxes, editor text for /sql/validate). */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/** Sets document.title while a page is mounted. */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    const previous = document.title;
    document.title = title ? `${title} · QueryFlow` : "QueryFlow";
    return () => {
      document.title = previous;
    };
  }, [title]);
}
