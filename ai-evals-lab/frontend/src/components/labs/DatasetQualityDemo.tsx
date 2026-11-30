import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useQuality } from "../../api/queries";
import QualityReport from "../QualityReport";
import { Alert, Card, ErrorState, Skeleton } from "../ui";

function Report({ id, title, subtitle }: { id: string; title: string; subtitle: string }) {
  const q = useQuality(id);
  return (
    <Card title={title} subtitle={subtitle} actions={<Link className="text-link small" to={`/datasets/${id}`}>Open dataset →</Link>}>
      {q.isLoading && <Skeleton lines={6} />}
      {q.isError && <ErrorState error={q.error} />}
      {q.data && <QualityReport report={q.data} compact />}
    </Card>
  );
}

export default function DatasetQualityDemo({ onViewed }: { onViewed?: () => void }) {
  const qc = useQueryClient();
  const bad = useQuality("ds-bad-example");
  useEffect(() => {
    if (bad.data) {
      onViewed?.();
      qc.invalidateQueries({ queryKey: ["learning-module"] });
    }
  }, [bad.data, onViewed, qc]);
  return (
    <div className="stack-lg">
      <div className="grid-2">
        <Report id="ds-bad-example" title="Anti-pattern · vague happy-path dataset" subtitle="Few cases, duplicates, no negatives, vague expectations." />
        <Report id="ds-travel-reco" title="Travel recommendations · core" subtitle="Balanced, measurable, tagged, with negative examples." />
      </div>
      <Alert tone="green" title="Your turn">
        Build a dataset that can fail: include at least one negative example (polarity “negative”, e.g. <code>expect_no_results</code>), measurable fields such as{" "}
        <code>max_price</code> and <code>expected_city</code>, and several categories. <Link to="/datasets">Create a dataset →</Link>
      </Alert>
    </div>
  );
}
