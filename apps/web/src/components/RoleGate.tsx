import type { ReactNode } from "react";
import type { WorkspaceRole } from "@/lib/api/types";
import { roleAtLeast, useWorkspace } from "@/lib/workspace";

export interface RoleGateProps {
  min: WorkspaceRole;
  fallback?: ReactNode;
  children: ReactNode;
}

/**
 * Renders children only when the caller's role in the current workspace is at least `min`.
 * This is a UI convenience; the server enforces roles on every request.
 */
export function RoleGate({ min, fallback = null, children }: RoleGateProps) {
  const { role } = useWorkspace();
  return <>{roleAtLeast(role, min) ? children : fallback}</>;
}
