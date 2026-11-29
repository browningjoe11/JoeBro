import { ModulePage } from "../../core/ModulePage";
import { ReviewQueue } from "./ReviewQueue";
import type { ModuleDefinition } from "../../core/modules";

function ReviewPage() {
  return (
    <ModulePage title="Review" description="Check completed work against the scope before billing.">
      <ReviewQueue />
    </ModulePage>
  );
}

export const reviewModule: ModuleDefinition = {
  id: "review",
  label: "Review",
  description: "Check completed work against the scope before billing.",
  icon: "review",
  group: "workflow",
  order: 60,
  roles: ["admin", "reviewer"],
  Page: ReviewPage,
};
