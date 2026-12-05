import { QueryClient } from "@tanstack/react-query";
import { isApiError } from "./api/client";

function shouldRetry(failureCount: number, error: unknown): boolean {
  // Never retry client errors (validation, policy, auth); retry transient failures once.
  if (isApiError(error) && error.status >= 400 && error.status < 500) return false;
  return failureCount < 1;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: shouldRetry,
      refetchOnWindowFocus: false,
    },
    mutations: { retry: false },
  },
});
