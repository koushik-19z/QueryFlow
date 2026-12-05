import { useMutation, useQuery, useQueryClient, type UseMutationResult, type UseQueryResult } from "@tanstack/react-query";
import type { ApiError } from "./api/client";
import { getSchema, refreshSchema } from "./api/endpoints";
import type { SchemaRefreshResult, SchemaSnapshot, SchemaTable } from "./api/types";

/** Latest stored schema snapshot of a connection. Query key ["schema", connectionId]. */
export function useSchema(connectionId?: string | null): UseQueryResult<SchemaSnapshot> {
  return useQuery({
    queryKey: ["schema", connectionId ?? null],
    queryFn: () => getSchema(connectionId as string),
    enabled: !!connectionId,
    staleTime: 5 * 60_000,
  });
}

/** Re-introspects the target. `mutate(connectionId)`; updates ["schema", id] and refreshes connection lists. */
export function useRefreshSchema(): UseMutationResult<SchemaRefreshResult, ApiError, string> {
  const queryClient = useQueryClient();
  return useMutation<SchemaRefreshResult, ApiError, string>({
    mutationFn: (connectionId: string) => refreshSchema(connectionId),
    onSuccess: (result, connectionId) => {
      queryClient.setQueryData(["schema", connectionId], result.snapshot);
      void queryClient.invalidateQueries({ queryKey: ["schema", connectionId] });
      void queryClient.invalidateQueries({ queryKey: ["connections"] });
    },
  });
}

/** Flat list of every table in the snapshot (public first, then sandbox). */
export function allTables(snapshot: SchemaSnapshot | undefined | null): SchemaTable[] {
  if (!snapshot) return [];
  return snapshot.schemas.flatMap((ns) => ns.tables);
}

/** Finds a table by qualified name ("public.students") or bare name (public first, then sandbox). */
export function findTable(snapshot: SchemaSnapshot | undefined | null, name: string): SchemaTable | undefined {
  const tables = allTables(snapshot);
  const lower = name.toLowerCase();
  return tables.find((t) => t.qualified_name.toLowerCase() === lower) ?? tables.find((t) => t.name.toLowerCase() === lower);
}

/** Name to type in SQL for a table: bare for `public`, qualified otherwise. */
export function sqlTableName(table: Pick<SchemaTable, "schema" | "name" | "qualified_name">): string {
  return table.schema === "public" ? table.name : table.qualified_name;
}
