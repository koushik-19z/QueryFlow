import { useNavigate } from "react-router-dom";
import { Compass } from "lucide-react";
import { Button, EmptyState } from "@/components";
import { useDocumentTitle } from "@/lib/hooks";

export default function NotFoundPage() {
  useDocumentTitle("Page not found");
  const navigate = useNavigate();
  return (
    <div className="flex h-full items-center justify-center">
      <EmptyState
        icon={<Compass />}
        title="Page not found"
        description="This address does not match any page in QueryFlow."
        action={
          <Button variant="primary" onClick={() => navigate("/")}>
            Go to Home
          </Button>
        }
      />
    </div>
  );
}
