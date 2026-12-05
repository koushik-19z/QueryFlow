// Development-only component gallery (route /dev/components, registered only when import.meta.env.DEV).
// It is a living reference for feature teams and is not part of the production bundle.
import { useMemo, useRef, useState } from "react";
import {
  ApprovalModal,
  Badge,
  Button,
  Card,
  Checkbox,
  CodeBlock,
  Dropdown,
  EmptyState,
  ErrorBanner,
  Field,
  Input,
  Modal,
  Page,
  PageHeader,
  ResultGrid,
  RiskBadge,
  SchemaTree,
  Select,
  Spinner,
  SqlEditor,
  StatusBadge,
  Tabs,
  Textarea,
  Tooltip,
  useToast,
  ValidationPanel,
  type SqlEditorHandle,
  type SqlEditorMarker,
} from "@/components";
import { ApiError } from "@/lib/api/client";
import { formatSql, validateSql } from "@/lib/api/endpoints";
import type { PolicyResult, ResultColumn } from "@/lib/api/types";
import { useDebouncedValue, useRefreshSchema, useSchema } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";

const SAMPLE_COLUMNS: ResultColumn[] = [
  { name: "student_id", type: "int4" },
  { name: "student_name", type: "varchar" },
  { name: "department", type: "varchar" },
  { name: "cgpa", type: "numeric" },
  { name: "credits", type: "int4" },
  { name: "active", type: "bool" },
  { name: "note", type: "text" },
];

function sampleRows(count: number): unknown[][] {
  const departments = ["CSE", "EEE", "BBA"];
  return Array.from({ length: count }, (_, i) => [
    i + 1,
    `Student ${i + 1}`,
    departments[i % 3],
    Math.round((2 + ((i * 37) % 200) / 100) * 100) / 100,
    60 + ((i * 7) % 80),
    i % 4 !== 0,
    i % 5 === 0 ? null : i % 7 === 0 ? 'Has "quotes", commas,\nand a line break' : `note ${i}`,
  ]);
}

export default function DevGallery() {
  const toast = useToast();
  const { connectionId } = useWorkspace();
  const schema = useSchema(connectionId);
  const refresh = useRefreshSchema();
  const editorRef = useRef<SqlEditorHandle | null>(null);
  const [sql, setSql] = useState("SELECT s.student_name, s.cgpa\nFROM students AS s\nWHERE s.cgpa >= 3.5\nORDER BY s.cgpa DESC\nLIMIT 10");
  const [policy, setPolicy] = useState<PolicyResult | null>(null);
  const [validating, setValidating] = useState(false);
  const [validateError, setValidateError] = useState<unknown>(null);
  const [tab, setTab] = useState("one");
  const [modal, setModal] = useState(false);
  const [approval, setApproval] = useState<"low" | "high" | null>(null);
  const [rowCount, setRowCount] = useState(5000);
  const rows = useMemo(() => sampleRows(rowCount), [rowCount]);
  const debouncedSql = useDebouncedValue(sql, 400);

  async function validate(text: string) {
    if (!connectionId) return;
    setValidating(true);
    setValidateError(null);
    try {
      setPolicy(await validateSql({ connection_id: connectionId, sql: text, mode: "read_write" }));
    } catch (error) {
      setValidateError(error);
    } finally {
      setValidating(false);
    }
  }

  const markers: SqlEditorMarker[] = useMemo(() => {
    if (!policy || policy.violations.length === 0 || debouncedSql !== sql) return [];
    return policy.violations.map((v) => ({
      line: typeof v.detail.line === "number" ? v.detail.line : 1,
      column: typeof v.detail.column === "number" ? v.detail.column : 1,
      message: v.message,
      severity: "error" as const,
    }));
  }, [policy, debouncedSql, sql]);

  return (
    <Page wide>
      <PageHeader title="Component gallery" description="Development only. Shared components from @/components with live schema data from the active connection." />

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Primitives">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary">Primary</Button>
            <Button>Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger">Danger</Button>
            <Button size="sm" loading>
              Loading
            </Button>
            <Tooltip content="Tooltip content">
              <Button size="sm">Hover me</Button>
            </Tooltip>
            <Dropdown trigger="Dropdown" items={[{ id: "a", label: "First", onSelect: () => toast.info("First") }, { id: "b", label: "Delete", danger: true, separatorBefore: true, onSelect: () => toast.error("Deleted (not really)") }]} />
            <Spinner size="sm" label="Working…" />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <RiskBadge risk="low" />
            <RiskBadge risk="medium" />
            <RiskBadge risk="high" />
            {["succeeded", "failed", "denied", "timeout", "pending", "requires_approval", "healthy", "unreachable"].map((s) => (
              <StatusBadge key={s} status={s} />
            ))}
            <Badge tone="accent">Accent</Badge>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Input" htmlFor="g-input" hint="Hint text">
              <Input id="g-input" placeholder="Type here" />
            </Field>
            <Field label="Select" htmlFor="g-select" error="Example error">
              <Select id="g-select" invalid>
                <option>One</option>
                <option>Two</option>
              </Select>
            </Field>
            <Field label="Textarea" htmlFor="g-text">
              <Textarea id="g-text" />
            </Field>
            <div className="flex flex-col gap-2 pt-5">
              <Checkbox label="Checkbox with label" defaultChecked />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => toast.success("Saved.")}>
                  Toast success
                </Button>
                <Button size="sm" onClick={() => toast.error(new ApiError(403, "POLICY_DENIED", "DROP statements are not allowed."))}>
                  Toast error
                </Button>
                <Button size="sm" onClick={() => setModal(true)}>
                  Modal
                </Button>
              </div>
            </div>
          </div>
          <Tabs className="mt-3" tabs={[{ id: "one", label: "One" }, { id: "two", label: "Two", badge: 3 }, { id: "three", label: "Disabled", disabled: true }]} value={tab} onChange={setTab} />
          <ErrorBanner
            className="mt-3"
            error={new ApiError(403, "POLICY_DENIED", "DROP statements are not allowed in QueryFlow.", { policy: { violations: [{ code: "STATEMENT_NOT_ALLOWED", message: "DROP is always denied." }] }, run_id: "c0f1" })}
            onRetry={() => toast.info("Retry clicked")}
          />
          <EmptyState title="Empty state" description="Shown when there is nothing to list." className="py-6" />
          <CodeBlock language="sql" code={"SELECT d.department_name, COUNT(*) AS n -- per department\nFROM students s JOIN departments d ON d.department_id = s.department_id\nWHERE s.cgpa >= 3.5 AND s.email LIKE '%@example.test'\nGROUP BY d.department_name"} />
        </Card>

        <Card title="SchemaTree + SqlEditor + ValidationPanel" description="Double-click a table or column to insert it. Ctrl/Cmd+Enter validates; Shift+Alt+F formats." bodyClassName="p-0">
          <div className="flex h-[420px]">
            <div className="w-64 shrink-0 border-r border-line">
              <SchemaTree
                snapshot={schema.data}
                loading={schema.isLoading}
                error={schema.error}
                onInsertText={(text) => editorRef.current?.insertText(text)}
                onRefresh={() => connectionId && refresh.mutate(connectionId)}
                refreshing={refresh.isPending}
              />
            </div>
            <div className="min-w-0 flex-1">
              <SqlEditor
                value={sql}
                onChange={setSql}
                snapshot={schema.data}
                markers={markers}
                editorRef={editorRef}
                onRun={(text) => void validate(text)}
                onFormat={() =>
                  void formatSql(sql)
                    .then((r) => setSql(r.sql))
                    .catch((e: unknown) => toast.error(e))
                }
              />
            </div>
          </div>
          <div className="space-y-2 border-t border-line p-3">
            <div className="flex gap-2">
              <Button size="sm" variant="primary" onClick={() => void validate(editorRef.current?.getSelectionOrValue() ?? sql)}>
                Validate
              </Button>
              <Button size="sm" onClick={() => setSql("DROP TABLE students")}>
                Load a denied statement
              </Button>
            </div>
            <ValidationPanel policy={policy} loading={validating} error={validateError} />
          </div>
        </Card>

        <Card
          className="xl:col-span-2"
          title="ResultGrid"
          description="Virtualized; NULL styling; click a cell then Copy (or Ctrl+C); header click sorts the rows shown; CSV export; chart toggle."
          actions={
            <Select aria-label="Row count" wrapperClassName="w-36" className="h-8 text-xs" value={rowCount} onChange={(e) => setRowCount(Number(e.target.value))}>
              {[0, 12, 200, 5000, 50000].map((n) => (
                <option key={n} value={n}>
                  {n} rows
                </option>
              ))}
            </Select>
          }
        >
          <ResultGrid columns={SAMPLE_COLUMNS} rows={rows} rowCount={rows.length} truncated={rowCount === 200} truncationReason="row_limit" durationMs={12} exportFileName="gallery-sample" maxHeight={380} />
        </Card>

        <Card title="ApprovalModal">
          <div className="flex gap-2">
            <Button onClick={() => setApproval("low")}>Low risk (request)</Button>
            <Button variant="danger" onClick={() => setApproval("high")}>
              High risk (typed confirmation + reject)
            </Button>
          </div>
        </Card>
      </div>

      <Modal open={modal} onClose={() => setModal(false)} title="Modal" description="Focus is trapped; Escape closes; focus returns to the trigger." footer={<Button onClick={() => setModal(false)}>Close</Button>}>
        <Input placeholder="First focusable element" />
      </Modal>

      <ApprovalModal
        open={approval !== null}
        onClose={() => setApproval(null)}
        title={approval === "high" ? "Approve mutation" : "Request approval"}
        sql={approval === "high" ? "DELETE FROM public.enrollments WHERE course_id = 4" : "UPDATE public.students SET email = 'samira.akter@example.test' WHERE student_id = 3"}
        purpose={approval === "high" ? "Course was cancelled; remove its enrollments." : undefined}
        targetObjects={[approval === "high" ? "public.enrollments" : "public.students"]}
        affectedRows={approval === "high" ? 12 : 1}
        risk={approval === "high" ? "high" : "low"}
        riskReasons={approval === "high" ? ["Deletes more than one row."] : ["Updates exactly one row identified by its primary key."]}
        confirmationPhrase={approval === "high" ? "delete 12 rows in public.enrollments" : null}
        requireReason={approval === "low"}
        confirmLabel={approval === "high" ? "Approve and execute" : "Send request"}
        onConfirm={(input) => {
          toast.success(`Confirmed: ${JSON.stringify(input)}`);
          setApproval(null);
        }}
        onReject={approval === "high" ? (input) => { toast.info(`Rejected: ${input.reason}`); setApproval(null); } : undefined}
      />
    </Page>
  );
}
