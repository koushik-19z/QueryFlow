// QueryFlow API types. Mirrors docs/API.md section 7 exactly (snake_case JSON field names, no conversion layer).
// Do not edit by hand without changing docs/API.md in the same change.

export type WorkspaceRole = "viewer" | "editor" | "admin" | "owner";
export type RiskLevel = "low" | "medium" | "high";
export type PolicyStatus = "allowed" | "requires_approval" | "denied";
export type StatementType = "select" | "explain" | "insert" | "update" | "delete" | "create" | "alter" | "drop" | "truncate"
  | "grant" | "revoke" | "copy" | "call" | "do" | "set" | "other" | "unknown";
export type TruncationReason = "row_limit" | "byte_limit";
export type RunType = "select" | "explain" | "mutation" | "ddl" | "import";
export type RunStatus = "succeeded" | "failed" | "denied" | "timeout" | "rolled_back" | "unknown";
export type RunSource = "studio" | "ask" | "builder" | "history_replay" | "saved_query" | "image" | "data_browser" | "import";
export type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };

export interface ApiErrorBody { error: { code: string; message: string; details: Record<string, unknown> } }
export interface Paginated<T> { items: T[]; total: number; page: number; page_size: number }
export interface ItemList<T> { items: T[] }
export interface UserRef { id: string; email: string; display_name: string }

// Auth / workspaces
export interface User { id: string; email: string; display_name: string; status: "active" | "disabled"; created_at: string }
export interface Workspace { id: string; name: string; owner_user_id: string; role: WorkspaceRole; member_count: number; created_at: string }
export interface WorkspaceMember { user_id: string; email: string; display_name: string; role: WorkspaceRole; joined_at: string }
export interface RegisterRequest { email: string; password: string; display_name?: string; workspace_name?: string }
export interface LoginRequest { email: string; password: string }
export interface MeResponse { user: User; workspaces: Workspace[]; default_workspace_id: string | null }
export interface AuthResponse extends MeResponse { access_token: string; token_type: "bearer"; expires_in: number }

// Connections / schema
export interface TargetInfo { target_key: string; display_name: string; dialect: "postgres"; database_name: string; description: string }
export type ConnectionStatus = "healthy" | "unreachable" | "unknown";
export interface Connection { id: string; workspace_id: string; display_name: string; dialect: "postgres"; target_key: string; database_name: string;
  status: ConnectionStatus; read_only_default: boolean; last_checked_at: string | null; last_schema_sync_at: string | null; schema_version: number | null;
  created_by: string | null; created_at: string }
export interface RoleCheck { ok: boolean; read_only: boolean; message: string | null }
export interface ConnectionTestResult { ok: boolean; target_key: string; database_name: string; server_version: string | null; latency_ms: number | null;
  roles: { reader: RoleCheck; writer: RoleCheck; owner: RoleCheck }; message: string }
export interface ConnectionHealth { connection_id: string; status: ConnectionStatus; latency_ms: number | null; server_version: string | null;
  reader_read_only: boolean | null; checked_at: string; message: string | null }
export interface SchemaColumn { name: string; type: string; nullable: boolean; default: string | null; is_primary_key: boolean; is_foreign_key: boolean;
  is_unique: boolean; is_identity: boolean; ordinal: number; comment: string | null }
export interface SchemaForeignKey { name: string; columns: string[]; ref_schema: string; ref_table: string; ref_columns: string[]; on_update: string; on_delete: string }
export interface SchemaUniqueConstraint { name: string; columns: string[] }
export interface SchemaCheckConstraint { name: string; definition: string }
export interface SchemaIndex { name: string; columns: string[]; unique: boolean; primary: boolean; definition: string }
export interface SchemaTable { schema: string; name: string; qualified_name: string; kind: "table" | "view"; comment: string | null; row_estimate: number | null;
  columns: SchemaColumn[]; primary_key: string[]; foreign_keys: SchemaForeignKey[]; unique_constraints: SchemaUniqueConstraint[];
  check_constraints: SchemaCheckConstraint[]; indexes: SchemaIndex[] }
export interface SchemaNamespace { name: string; tables: SchemaTable[] }
export interface SchemaSnapshot { id: string; connection_id: string; version: number; hash: string; captured_at: string; dialect: "postgres";
  table_count: number; column_count: number; schemas: SchemaNamespace[] }
export interface SchemaRefreshResult { changed: boolean; previous_version: number | null; snapshot: SchemaSnapshot }
export interface AppSettings { app_env: string; version: string; limits: Record<string, number | string[]>;
  model: { provider: string; text_model: string; vision_model: string; fallback_model: string | null; configured: boolean; prompt_version: string };
  retention: { store_sql_text: boolean; store_prompts: boolean; store_result_rows: false; upload_retention_days: number };
  security: { read_only_default: boolean; mutation_approval_required: boolean; ddl_target_schema: string; allowed_schemas: string[];
    arbitrary_hosts_allowed: boolean; supported_dialects: string[] } }

// SQL policy / execution
export interface PolicyCheck { name: string; passed: boolean; message: string }
export interface PolicyViolation { code: string; message: string; detail: Record<string, unknown> }
export interface PolicyResult { status: PolicyStatus; statement_type: StatementType; risk: RiskLevel; requires_approval: boolean; tables_used: string[];
  columns_used: string[]; normalized_sql: string; query_hash: string; has_where: boolean; checks: PolicyCheck[]; violations: PolicyViolation[];
  warnings: string[]; schema_version: number }
export interface ValidateRequest { connection_id: string; sql: string; mode?: "read_only" | "read_write" }
/** Sources a client may send to POST /sql/execute (the server sets data_browser / import itself). */
export type ExecuteSource = Exclude<RunSource, "data_browser" | "import">;
export interface ExecuteRequest { connection_id: string; sql: string; source?: ExecuteSource; draft_id?: string | null; max_rows?: number | null }
export interface ResultColumn { name: string; type: string }
export interface ExecutionLimits { max_rows: number; max_bytes: number; statement_timeout_ms: number }
export interface ExecuteResult { run_id: string; status: "succeeded"; statement_type: "select"; columns: ResultColumn[]; rows: JsonValue[][]; row_count: number;
  truncated: boolean; truncation_reason: TruncationReason | null; duration_ms: number; executed_at: string; limits: ExecutionLimits; policy: PolicyResult }
export interface ExplainRequest { connection_id: string; sql: string; analyze?: boolean }
export interface ExplainHint { severity: "info" | "warning"; title: string; detail: string; evidence: string }
export interface ExplainSummary { startup_cost: number | null; total_cost: number | null; plan_rows: number | null; node_types: string[]; relations: string[];
  analyzed: boolean; execution_time_ms: number | null; planning_time_ms: number | null }
export interface ExplainResult { run_id: string; plan: JsonValue; plan_text: string; summary: ExplainSummary; hints: ExplainHint[]; policy: PolicyResult; duration_ms: number }
export interface FormatResponse { sql: string }

// Tables / builder
export type FilterOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains" | "starts_with" | "ends_with" | "in" | "is_null" | "is_not_null";
export interface TableFilter { column: string; op: FilterOp; value?: JsonValue }
export interface TableColumnRef { name: string; type: string; nullable: boolean; is_primary_key: boolean }
export interface TableRowsParams { connection_id: string; page?: number; page_size?: number; sort?: string; dir?: "asc" | "desc"; filters?: TableFilter[]; search?: string }
export interface TableRowsResponse { table: string; columns: TableColumnRef[]; primary_key: string[]; rows: JsonValue[][]; page: number; page_size: number;
  total_rows: number; has_more: boolean; sort: string | null; dir: "asc" | "desc"; filters: TableFilter[]; sql_preview: string; duration_ms: number }
export interface TableMeta { table: SchemaTable; row_count: number;
  referenced_by: { schema: string; table: string; columns: string[]; ref_columns: string[]; constraint: string }[];
  permissions: { can_browse: boolean; can_request_mutation: boolean; can_approve: boolean };
  editable: boolean; editable_reason: string | null; column_rules: { column: string; editable: boolean; reason: string | null }[] }
export type Aggregate = "count" | "count_distinct" | "sum" | "avg" | "min" | "max";
export interface BuilderColumnRef { table: string; column: string }
export interface BuilderColumn extends BuilderColumnRef { aggregate?: Aggregate | null; alias?: string | null }
export interface BuilderJoin { type: "inner" | "left"; table: string; on: { left: BuilderColumnRef; right: BuilderColumnRef }[] }
export interface BuilderFilter extends BuilderColumnRef { op: FilterOp; value?: JsonValue }
export type BuilderOrder = (BuilderColumnRef & { dir: "asc" | "desc" }) | { alias: string; dir: "asc" | "desc" };
export interface QueryBuilderRequest { connection_id: string; base_table: string; distinct?: boolean; columns: BuilderColumn[]; joins?: BuilderJoin[];
  filters?: BuilderFilter[]; group_by?: BuilderColumnRef[]; order_by?: BuilderOrder[]; limit?: number }
export interface QueryBuilderResponse { sql: string; policy: PolicyResult; tables_used: string[]; warnings: string[] }

// Mutations / approvals
export type MutationKind = "row_update" | "row_insert" | "row_delete" | "sql";
export interface MutationSpec { kind: MutationKind; table?: string; primary_key?: Record<string, JsonValue>; changes?: Record<string, JsonValue>;
  values?: Record<string, JsonValue>; sql?: string }
export interface MutationRequest extends MutationSpec { connection_id: string }
export interface MutationParameter { name: string; value: JsonValue; type: string }
export interface RowsPreview { columns: ResultColumn[]; rows: JsonValue[][]; truncated: boolean }
export interface MutationPreview { kind: MutationKind; statement_type: "insert" | "update" | "delete"; target_table: string; sql: string; parameterized_sql: string;
  parameters: MutationParameter[]; affected_rows_estimate: number | null; estimate_method: "exact_count" | "values_count" | "unavailable";
  risk: RiskLevel; risk_reasons: string[]; requires_typed_confirmation: boolean; confirmation_phrase: string | null; before_rows: RowsPreview;
  changes?: { column: string; before: JsonValue; after: JsonValue }[]; policy: PolicyResult; warnings: string[]; mutation_hash: string; schema_version: number }
export type ApprovalStatus = "pending" | "executed" | "failed" | "rejected" | "cancelled" | "unknown";
export interface ApprovalCreateRequest { workspace_id: string; connection_id: string; purpose: string; mutation: MutationSpec; mutation_hash: string; draft_id?: string | null }
export interface ApprovalSummary { id: string; workspace_id: string; connection_id: string | null; kind: "mutation"; status: ApprovalStatus;
  statement_type: "insert" | "update" | "delete"; target_table: string; sql: string; purpose: string; risk: RiskLevel; risk_reasons: string[];
  affected_rows_estimate: number | null; requires_typed_confirmation: boolean; confirmation_phrase: string | null; requested_by: UserRef | null;
  reviewer: UserRef | null; decision: "approved" | "rejected" | null; decision_reason: string | null; decided_at: string | null; executed_at: string | null;
  affected_rows: number | null; run_id: string | null; error_message: string | null; rolled_back: boolean | null; schema_version: number;
  draft_id: string | null; created_at: string }
export interface Approval extends ApprovalSummary { parameterized_sql: string; parameters: MutationParameter[]; preview: MutationPreview | null; preview_error: string | null }
export interface ApprovalDecisionRequest { reason?: string; confirmation_text?: string | null; expected_affected_rows?: number | null }
export interface ApprovalExecution { status: "succeeded" | "failed" | "unknown"; run_id: string | null; affected_rows: number | null; duration_ms: number | null;
  rolled_back: boolean | null; outcome_known: boolean; error: { code: string; message: string; pg_code?: string | null } | null }
export interface ApprovalExecutionResponse { approval: Approval; execution: ApprovalExecution }

// History / audit / saved queries
export interface RunSummary { id: string; workspace_id: string; connection_id: string | null; actor: UserRef | null; run_type: RunType; source: RunSource;
  statement_type: StatementType | null; status: RunStatus; sql_preview: string | null; query_hash: string; duration_ms: number | null; row_count: number | null;
  truncated: boolean; error_code: string | null; draft_id: string | null; approval_id: string | null; created_at: string }
export interface RunDetail extends RunSummary { sql_text: string | null; prompt: string | null; tables_used: string[]; column_names: string[];
  truncation_reason: TruncationReason | null; error_message: string | null;
  policy: { status: PolicyStatus; statement_type: StatementType; risk: RiskLevel; violations: string[] } | null;
  limits: ExecutionLimits; replayable: boolean; audit_events: AuditEvent[] }
export interface HistoryParams { workspace_id: string; status?: RunStatus; run_type?: RunType; source?: RunSource; search?: string; actor?: "me" | "all";
  from?: string; to?: string; page?: number; page_size?: number }
export type AuditOutcome = "success" | "denied" | "error";
export interface AuditEvent { id: string; workspace_id: string | null; actor: UserRef | null; event_type: string; outcome: AuditOutcome; target_type: string | null;
  target_id: string | null; summary: string; metadata: Record<string, JsonValue>; created_at: string }
export interface AuditParams { workspace_id: string; event_type?: string; outcome?: AuditOutcome; actor_id?: string; search?: string; from?: string; to?: string;
  page?: number; page_size?: number }
export interface SavedQuery { id: string; workspace_id: string; connection_id: string | null; name: string; description: string | null; sql_text: string;
  tags: string[]; owner: UserRef | null; created_at: string; updated_at: string }
export interface SavedQueryInput { workspace_id: string; connection_id?: string | null; name: string; description?: string | null; sql_text: string; tags?: string[] }
export type SavedQueryUpdate = Partial<Omit<SavedQueryInput, "workspace_id">>;

// Imports
export type ImportColumnType = "text" | "integer" | "bigint" | "numeric" | "boolean" | "date" | "timestamp" | "timestamptz";
export interface ImportColumnPreview { source_name: string; name: string; inferred_type: ImportColumnType; nullable: boolean; null_count: number; sample_values: (string | null)[] }
export interface ImportPreview { import_id: string; file_name: string; file_type: "csv" | "tsv" | "xlsx"; size_bytes: number; sheet_names: string[] | null;
  row_count: number; suggested_table_name: string; columns: ImportColumnPreview[]; sample_rows: (string | null)[][]; allowed_types: ImportColumnType[];
  warnings: string[]; expires_at: string }
export interface ImportColumnSpec { source_name: string; name: string; type: ImportColumnType; nullable: boolean; include: boolean }
export interface ImportCommitRequest { import_id: string; connection_id: string; table_name: string; columns: ImportColumnSpec[]; add_id_column?: boolean; confirm: true }
export interface ImportCommitResult { run_id: string; table: string; rows_inserted: number; duration_ms: number; rolled_back: boolean; ddl_sql: string; schema_version: number }

// AI
export interface ModelInfo { provider: string; model: string; prompt_version: string; latency_ms: number; input_tokens: number | null; output_tokens: number | null; attempts: number }
export interface IntentFilter { field: string; operator: string; value: JsonValue }
export interface SqlIntent { intent: "select" | "insert" | "update" | "delete" | "ddl" | "other"; entities: string[]; fields: string[]; filters: IntentFilter[];
  aggregations: { function: string; field: string }[]; group_by: string[]; order_by: { field: string; direction: "asc" | "desc" }[]; limit: number | null;
  assumptions: string[]; clarification_required: boolean }
export interface DraftValidation { status: "passed" | "requires_approval" | "failed" | "skipped"; checks: PolicyCheck[]; violations: PolicyViolation[] }
export type DraftStatus = "ready" | "clarification_required" | "rejected" | "refused";
export interface ExplanationStep { title: string; detail: string }
export interface SqlDraftRequest { workspace_id: string; connection_id: string; prompt: string; dialect?: "postgres"; mode?: "read_only" | "read_write";
  conversation_id?: string | null; parent_draft_id?: string | null; current_sql?: string | null }
export interface SqlDraft { draft_id: string; conversation_id: string; parent_draft_id: string | null; workspace_id: string; connection_id: string; prompt: string;
  language: string; dialect: "postgres"; mode: "read_only" | "read_write"; status: DraftStatus; sql: string | null; candidate_sql: string | null;
  explanation: string; explanation_steps: ExplanationStep[]; intent: SqlIntent; assumptions: string[]; clarification_required: boolean;
  clarification_question: string | null; clarification_options: string[]; tables_used: string[]; risk: RiskLevel; requires_approval: boolean;
  validation: DraftValidation; model: ModelInfo; schema_version: number; created_at: string }
export interface SqlExplanation { summary: string; steps: ExplanationStep[]; tables_used: string[]; filters: string[]; joins: string[]; output_description: string;
  changes_data: boolean; warnings: string[]; policy: PolicyResult; model: ModelInfo }

// Images / proposals
export type ImageSourceType = "erd" | "table_screenshot" | "sql_task" | "handwritten" | "unknown";
export type Cardinality = "one_to_one" | "one_to_many" | "many_to_one" | "many_to_many";
export interface Asset { id: string; workspace_id: string; kind: "image" | "import"; file_name: string; file_type: string; size_bytes: number; width: number | null;
  height: number | null; checksum: string; scan_status: "not_scanned"; retention_until: string; created_by: string | null; created_at: string; content_url: string }
export interface ProposalAttribute { name: string; type_hint: string; key: "primary" | "foreign" | "unique" | null; nullable: boolean; confidence: number;
  references: { entity: string; attribute: string } | null }
export interface ProposalEntity { name: string; confidence: number; attributes: ProposalAttribute[] }
export interface ProposalRelationship { from_entity: string; to_entity: string; from_attribute: string | null; to_attribute: string | null; cardinality: Cardinality; confidence: number }
export interface ProposalBody { source_type: ImageSourceType; entities: ProposalEntity[]; relationships: ProposalRelationship[]; warnings: string[];
  task_text: string | null; sample_rows: { columns: string[]; rows: (string | null)[][] } | null }
export interface ConfidenceSummary { overall: number; min: number; low_confidence_count: number; threshold: number }
export interface DdlStatement { kind: "create_table" | "add_foreign_key"; target: string; sql: string }
export interface DdlPreview { proposal_id: string; target_schema: "sandbox"; dialect: "postgres"; ddl_sql: string; statements: DdlStatement[]; tables: string[];
  summary: string; validation: { status: "passed" | "failed"; checks: PolicyCheck[]; violations: PolicyViolation[] };
  conflicts: { table: string; reason: string }[]; warnings: string[]; executable: boolean; confirmation_phrase: string; risk: RiskLevel; risk_reasons: string[];
  ddl_hash: string; generated_at: string }
export interface DdlExecution { status: "succeeded" | "failed"; run_id: string | null; created_tables: string[]; statements_executed: number; duration_ms: number | null;
  rolled_back: boolean | null; schema_version: number | null; error: { code: string; message: string } | null }
export type ReviewState = "draft" | "approved" | "rejected";
export interface Proposal { id: string; asset_id: string; workspace_id: string; connection_id: string | null; review_state: ReviewState; source_type: ImageSourceType;
  dialect: "postgres"; target_schema: "sandbox"; proposal: ProposalBody; confidence_summary: ConfidenceSummary; ddl: DdlPreview | null; model: ModelInfo;
  created_by: UserRef | null; created_at: string; updated_at: string; decided_by: UserRef | null; decided_at: string | null; decision_reason: string | null;
  execution: DdlExecution | null }
export interface ProposalSummary { id: string; asset_id: string; workspace_id: string; connection_id: string | null; review_state: ReviewState; source_type: ImageSourceType;
  entity_count: number; relationship_count: number; confidence_summary: ConfidenceSummary; file_name: string; created_by: UserRef | null; created_at: string; updated_at: string }
export interface ImageAnalysisResponse { asset: Asset; proposal: Proposal }
export interface ProposalApproveRequest { confirmation_text: string; ddl_hash: string; reason?: string }
export interface ProposalApproveResponse { proposal: Proposal; execution: DdlExecution }

// Health
export interface HealthResponse { status: "ok"; service: string; version: string; env: string; time: string }
