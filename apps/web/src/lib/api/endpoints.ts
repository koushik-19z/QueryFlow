// One typed function per route in docs/API.md section 3 (names from section 7).
import { api, API_BASE, type QueryParams } from "./client";
import type {
  AppSettings,
  Approval,
  ApprovalCreateRequest,
  ApprovalDecisionRequest,
  ApprovalExecutionResponse,
  ApprovalStatus,
  ApprovalSummary,
  AuditEvent,
  AuditParams,
  AuthResponse,
  Connection,
  ConnectionHealth,
  ConnectionTestResult,
  DdlPreview,
  ExecuteRequest,
  ExecuteResult,
  ExplainRequest,
  ExplainResult,
  FormatResponse,
  HealthResponse,
  HistoryParams,
  ImageAnalysisResponse,
  ImportCommitRequest,
  ImportCommitResult,
  ImportPreview,
  ItemList,
  LoginRequest,
  MeResponse,
  MutationPreview,
  MutationRequest,
  Paginated,
  PolicyResult,
  Proposal,
  ProposalApproveRequest,
  ProposalApproveResponse,
  ProposalBody,
  ProposalSummary,
  QueryBuilderRequest,
  QueryBuilderResponse,
  RegisterRequest,
  ReviewState,
  RunDetail,
  RunSummary,
  SavedQuery,
  SavedQueryInput,
  SavedQueryUpdate,
  SchemaRefreshResult,
  SchemaSnapshot,
  SqlDraft,
  SqlDraftRequest,
  SqlExplanation,
  TableMeta,
  TableRowsParams,
  TableRowsResponse,
  TargetInfo,
  ValidateRequest,
  Workspace,
  WorkspaceMember,
  WorkspaceRole,
} from "./types";

const enc = encodeURIComponent;

// ---- auth / workspaces ---------------------------------------------------------------------
export const register = (body: RegisterRequest) => api.post<AuthResponse>("/auth/register", body);
export const login = (body: LoginRequest) => api.post<AuthResponse>("/auth/login", body);
export const getMe = () => api.get<MeResponse>("/auth/me");

export const listWorkspaces = () => api.get<ItemList<Workspace>>("/workspaces");
export const createWorkspace = (name: string) => api.post<Workspace>("/workspaces", { name });
export const getWorkspace = (id: string) => api.get<Workspace>(`/workspaces/${enc(id)}`);
export const listMembers = (workspaceId: string) => api.get<ItemList<WorkspaceMember>>(`/workspaces/${enc(workspaceId)}/members`);
export const addMember = (workspaceId: string, body: { email: string; role: Exclude<WorkspaceRole, "owner"> }) =>
  api.post<WorkspaceMember>(`/workspaces/${enc(workspaceId)}/members`, body);
export const updateMemberRole = (workspaceId: string, userId: string, role: Exclude<WorkspaceRole, "owner">) =>
  api.patch<WorkspaceMember>(`/workspaces/${enc(workspaceId)}/members/${enc(userId)}`, { role });
export const removeMember = (workspaceId: string, userId: string) =>
  api.delete<void>(`/workspaces/${enc(workspaceId)}/members/${enc(userId)}`);

// ---- connections / schema / settings ----------------------------------------------------------
export const listTargets = () => api.get<ItemList<TargetInfo>>("/connections/targets");
export const listConnections = (workspaceId: string) => api.get<ItemList<Connection>>("/connections", { workspace_id: workspaceId });
export const testConnection = (body: { workspace_id: string; target_key: string }) =>
  api.post<ConnectionTestResult>("/connections/test", body);
export const createConnection = (body: { workspace_id: string; target_key: string; display_name: string }) =>
  api.post<Connection>("/connections", body);
export const renameConnection = (id: string, display_name: string) =>
  api.patch<Connection>(`/connections/${enc(id)}`, { display_name });
export const deleteConnection = (id: string) => api.delete<void>(`/connections/${enc(id)}`);
export const getConnectionHealth = (id: string) => api.get<ConnectionHealth>(`/connections/${enc(id)}/health`);
export const getSchema = (connectionId: string) => api.get<SchemaSnapshot>(`/connections/${enc(connectionId)}/schema`);
export const refreshSchema = (connectionId: string) =>
  api.post<SchemaRefreshResult>(`/connections/${enc(connectionId)}/schema/refresh`, {});
export const getSettings = () => api.get<AppSettings>("/settings");

// ---- sql ----------------------------------------------------------------------------------------
export const validateSql = (body: ValidateRequest, signal?: AbortSignal) => api.post<PolicyResult>("/sql/validate", body, signal);
export const executeSql = (body: ExecuteRequest, signal?: AbortSignal) => api.post<ExecuteResult>("/sql/execute", body, signal);
export const explainSql = (body: ExplainRequest) => api.post<ExplainResult>("/sql/explain", body);
export const formatSql = (sql: string) => api.post<FormatResponse>("/sql/format", { sql, dialect: "postgres" });

// ---- tables / builder -----------------------------------------------------------------------------
function tableParams(params: Omit<TableRowsParams, "page" | "page_size"> & { page?: number; page_size?: number }): QueryParams {
  return {
    connection_id: params.connection_id,
    page: params.page,
    page_size: params.page_size,
    sort: params.sort,
    dir: params.dir,
    filters: params.filters && params.filters.length > 0 ? JSON.stringify(params.filters) : undefined,
    search: params.search,
  };
}
export const getTableRows = (table: string, params: TableRowsParams, signal?: AbortSignal) =>
  api.get<TableRowsResponse>(`/tables/${enc(table)}/rows`, tableParams(params), signal);
export const getTableMeta = (table: string, connectionId: string) =>
  api.get<TableMeta>(`/tables/${enc(table)}/meta`, { connection_id: connectionId });
export const exportTableCsv = (table: string, params: Omit<TableRowsParams, "page" | "page_size">) =>
  api.blob(`/tables/${enc(table)}/export`, tableParams(params));
export const buildQuery = (body: QueryBuilderRequest, signal?: AbortSignal) =>
  api.post<QueryBuilderResponse>("/query-builder/sql", body, signal);

// ---- mutations / approvals --------------------------------------------------------------------------
export const previewMutation = (body: MutationRequest) => api.post<MutationPreview>("/mutations/preview", body);
export const createApproval = (body: ApprovalCreateRequest) => api.post<Approval>("/approvals", body);
export const listApprovals = (params: { workspace_id: string; status?: ApprovalStatus; page?: number; page_size?: number }) =>
  api.get<Paginated<ApprovalSummary>>("/approvals", params);
export const getApproval = (id: string) => api.get<Approval>(`/approvals/${enc(id)}`);
export const approveApproval = (id: string, body: ApprovalDecisionRequest) =>
  api.post<ApprovalExecutionResponse>(`/approvals/${enc(id)}/approve`, body);
export const rejectApproval = (id: string, reason: string) => api.post<Approval>(`/approvals/${enc(id)}/reject`, { reason });
export const cancelApproval = (id: string) => api.post<Approval>(`/approvals/${enc(id)}/cancel`, {});

// ---- history / audit / saved queries ------------------------------------------------------------------
export const listHistory = (params: HistoryParams) => api.get<Paginated<RunSummary>>("/history", { ...params });
export const getRun = (runId: string) => api.get<RunDetail>(`/history/${enc(runId)}`);
export const listAuditEvents = (params: AuditParams) => api.get<Paginated<AuditEvent>>("/audit-events", { ...params });
export const listSavedQueries = (params: { workspace_id: string; search?: string; tag?: string }) =>
  api.get<ItemList<SavedQuery>>("/saved-queries", params);
export const getSavedQuery = (id: string) => api.get<SavedQuery>(`/saved-queries/${enc(id)}`);
export const createSavedQuery = (body: SavedQueryInput) => api.post<SavedQuery>("/saved-queries", body);
export const updateSavedQuery = (id: string, body: SavedQueryUpdate) => api.put<SavedQuery>(`/saved-queries/${enc(id)}`, body);
export const deleteSavedQuery = (id: string) => api.delete<void>(`/saved-queries/${enc(id)}`);

// ---- imports ------------------------------------------------------------------------------------------
export const previewImport = (form: FormData) => api.upload<ImportPreview>("/imports/csv/preview", form);
export const commitImport = (body: ImportCommitRequest) => api.post<ImportCommitResult>("/imports/csv/commit", body);

// ---- ai -----------------------------------------------------------------------------------------------
export const createSqlDraft = (body: SqlDraftRequest, signal?: AbortSignal) => api.post<SqlDraft>("/ai/sql-drafts", body, signal);
export const regenerateSqlDraft = (draftId: string, feedback?: string) =>
  api.post<SqlDraft>(`/ai/sql-drafts/${enc(draftId)}/regenerate`, feedback ? { feedback } : {});
export const listSqlDrafts = (params: { workspace_id: string; conversation_id?: string; page?: number; page_size?: number }) =>
  api.get<Paginated<SqlDraft>>("/ai/sql-drafts", params);
export const getSqlDraft = (draftId: string) => api.get<SqlDraft>(`/ai/sql-drafts/${enc(draftId)}`);
export const explainSqlText = (body: { connection_id: string; sql: string; language?: string }) =>
  api.post<SqlExplanation>("/ai/explain", body);

// ---- images / proposals ---------------------------------------------------------------------------------
export const analyzeImage = (form: FormData) => api.upload<ImageAnalysisResponse>("/images/analyze", form);
export const getAssetBlob = (assetId: string) => api.blob(`/assets/${enc(assetId)}/content`);
export const listProposals = (params: { workspace_id: string; review_state?: ReviewState; page?: number; page_size?: number }) =>
  api.get<Paginated<ProposalSummary>>("/proposals", params);
export const getProposal = (id: string) => api.get<Proposal>(`/proposals/${enc(id)}`);
export const updateProposal = (id: string, proposal: ProposalBody) => api.put<Proposal>(`/proposals/${enc(id)}`, { proposal });
export const previewProposalDdl = (id: string) => api.post<DdlPreview>(`/proposals/${enc(id)}/ddl-preview`, {});
export const approveProposal = (id: string, body: ProposalApproveRequest) =>
  api.post<ProposalApproveResponse>(`/proposals/${enc(id)}/approve`, body);
export const rejectProposal = (id: string, reason: string) => api.post<Proposal>(`/proposals/${enc(id)}/reject`, { reason });

// ---- health ---------------------------------------------------------------------------------------------
export const getHealth = () => api.get<HealthResponse>("/health");

/** Body of GET /health/ready (API.md 3.1). Answered with 200 (ready) or 503 (degraded) and the same shape. */
export interface ReadinessResponse {
  status: "ready" | "degraded";
  checks: {
    platform_db?: { ok: boolean; latency_ms?: number | null };
    target_db?: { ok: boolean; latency_ms?: number | null; target_key?: string };
    migrations?: { ok: boolean; revision?: string | null };
    model?: { configured: boolean; provider?: string };
  };
}

/** Readiness uses a raw fetch because 503 carries a normal body here, not the error envelope. */
export async function getReadiness({ signal }: { signal?: AbortSignal } = {}): Promise<ReadinessResponse> {
  const response = await fetch(`${API_BASE}/health/ready`, { headers: { Accept: "application/json" }, signal });
  const body: unknown = await response.json().catch(() => null);
  if (body && typeof body === "object" && "status" in body && "checks" in body) return body as ReadinessResponse;
  return { status: "degraded", checks: {} };
}
