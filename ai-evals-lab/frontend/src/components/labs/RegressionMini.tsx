import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useComparison } from "../../api/queries";
import { PendingComparison } from "../ComparisonView";
import RegressionForm from "../RegressionForm";
import { Alert, Card, Loading } from "../ui";

export default function RegressionMini() {
  const qc = useQueryClient();
  const [id, setId] = useState<string | null>(null);
  const comparison = useComparison(id);
  const c = comparison.data;
  useEffect(() => {
    if (c?.status === "ready") qc.invalidateQueries({ queryKey: ["learning-module"] });
  }, [c?.status, qc]);
  return (
    <div className="stack-lg">
      <Card title="Compare two versions on the same dataset" subtitle="Start with A → B, then B → C. Look for cases that used to pass and now fail.">
        <RegressionForm onStarted={(r) => setId(r.comparison_id)} compact />
      </Card>
      <div aria-live="polite">
        {id && comparison.isLoading && <Loading />}
        {c && c.status !== "ready" && <PendingComparison comparison={c} />}
        {c && c.status === "ready" && (
          <Alert tone={c.verdict === "improved" ? "green" : c.verdict === "unchanged" ? "blue" : c.verdict === "mixed" ? "orange" : "red"} title={`Verdict: ${c.verdict}`}>
            <p>{c.summary}</p>
            <p>
              <strong>{c.counts?.fixed}</strong> fixed · <strong>{c.counts?.regressed}</strong> regressed · <strong>{c.counts?.still_failing}</strong> still failing.{" "}
              <Link to={`/experiments/compare/${c.id}`}>Open the full comparison →</Link>
            </p>
          </Alert>
        )}
      </div>
      <p className="small muted">
        For the full experience use <Link to="/regression">Regression testing</Link>.
      </p>
    </div>
  );
}
