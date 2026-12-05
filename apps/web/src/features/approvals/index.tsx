import { useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CheckSquare, Eye, ImageUp, ShieldCheck } from "lucide-react";
import { Page, PageHeader, SectionCard, StatCard, TabPanel, Tabs } from "@/components";
import { listApprovals, listProposals } from "@/lib/api/endpoints";
import { formatNumber } from "@/lib/format";
import { useDocumentTitle } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";
import { roleName } from "../data-browser/shared";
import { MutationApprovals } from "./MutationApprovals";
import { ProposalApprovals } from "./ProposalApprovals";

export default function ApprovalsPage() {
  useDocumentTitle("Approvals");
  const { workspace, can, role } = useWorkspace();
  const { approvalId } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = !approvalId && (params.get("tab") === "proposals" || params.has("proposal")) ? "proposals" : "mutations";

  // Same keys as the sidebar badge, so the counts stay in step.
  const pendingMutations = useQuery({
    queryKey: ["approvals", workspace.id, "pending-count"],
    queryFn: async () => (await listApprovals({ workspace_id: workspace.id, status: "pending", page: 1, page_size: 1 })).total,
    retry: false,
  });
  const draftProposals = useQuery({
    queryKey: ["proposals", workspace.id, "draft-count"],
    queryFn: async () => (await listProposals({ workspace_id: workspace.id, review_state: "draft", page: 1, page_size: 1 })).total,
    retry: false,
  });

  return (
    <Page wide>
      <PageHeader
        title="Approvals"
        description={
          can.approve
            ? "Changes people asked for wait here until you approve or reject them. Nothing changes before you decide."
            : "Changes waiting for an admin or owner. You can follow them here; only admins and owners can decide."
        }
      />

      <SectionCard tone="muted" title="Overview" subtitle="What's waiting right now." className="mb-5">
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard
            icon={<CheckSquare />}
            label="Data changes waiting"
            loading={pendingMutations.isLoading}
            value={pendingMutations.data !== undefined ? formatNumber(pendingMutations.data) : "-"}
            hint="Edits, new rows and deletes"
          />
          <StatCard
            icon={<ImageUp />}
            label="New tables waiting"
            loading={draftProposals.isLoading}
            value={draftProposals.data !== undefined ? formatNumber(draftProposals.data) : "-"}
            hint="Found in uploaded diagrams"
          />
          <StatCard
            variant="feature"
            icon={can.approve ? <ShieldCheck /> : <Eye />}
            label={can.approve ? "You can decide" : "You can follow along"}
            value={roleName(role)}
            hint={
              can.approve
                ? "You approve or reject. Risky changes ask you to type a short phrase first, so nothing happens by accident."
                : "Read-only here: you can see every request and its status, but not approve or reject."
            }
          />
        </div>
      </SectionCard>

      <Tabs
        label="Kinds of request"
        className="mb-4"
        value={tab}
        onChange={(id) => setParams(id === "proposals" ? { tab: "proposals" } : {}, { replace: true })}
        tabs={[
          { id: "mutations", label: "Data changes", badge: pendingMutations.data ? pendingMutations.data : undefined },
          { id: "proposals", label: "New tables", badge: draftProposals.data ? draftProposals.data : undefined },
        ]}
      />
      {tab === "mutations" ? (
        <TabPanel id="mutations">
          <MutationApprovals />
        </TabPanel>
      ) : (
        <TabPanel id="proposals">
          <ProposalApprovals />
        </TabPanel>
      )}
    </Page>
  );
}
