import { useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Page, PageHeader, TabPanel, Tabs } from "@/components";
import { listApprovals, listProposals } from "@/lib/api/endpoints";
import { useDocumentTitle } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";
import { MutationApprovals } from "./MutationApprovals";
import { ProposalApprovals } from "./ProposalApprovals";

export default function ApprovalsPage() {
  useDocumentTitle("Approvals");
  const { workspace, can } = useWorkspace();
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
            ? "Data changes and new tables wait here until you approve or reject them. The server re-validates everything at approval time."
            : "Requests waiting for an admin or owner. You can follow their status here; only admins and owners can approve."
        }
      />
      <Tabs
        label="Approval types"
        className="mb-4"
        value={tab}
        onChange={(id) => setParams(id === "proposals" ? { tab: "proposals" } : {}, { replace: true })}
        tabs={[
          { id: "mutations", label: "Data changes", badge: pendingMutations.data ? pendingMutations.data : undefined },
          { id: "proposals", label: "Schema proposals", badge: draftProposals.data ? draftProposals.data : undefined },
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
