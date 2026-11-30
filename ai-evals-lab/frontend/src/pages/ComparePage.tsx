import { Link, useParams } from "react-router-dom";
import { useComparison } from "../api/queries";
import ComparisonView from "../components/ComparisonView";
import { ErrorState, PageHeader, Skeleton } from "../components/ui";

export default function ComparePage() {
  const { id = "" } = useParams();
  const comparison = useComparison(id);
  return (
    <div className="stack-lg">
      <PageHeader
        eyebrow="Comparison"
        title={comparison.data?.label || "Baseline vs candidate"}
        subtitle="Which cases were fixed, which regressed, and what it costs."
        actions={
          <Link className="button" to="/experiments">
            ← All experiments
          </Link>
        }
      />
      {comparison.isLoading && <Skeleton lines={8} />}
      {comparison.isError && <ErrorState error={comparison.error} retry={() => comparison.refetch()} />}
      {comparison.data && <ComparisonView comparison={comparison.data} />}
    </div>
  );
}
