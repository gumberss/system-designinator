import { Link, useParams } from "react-router-dom";
import RunDetail from "../components/RunDetail";
import { PageHeader } from "../components/ui";

export default function RunPage() {
  const { runId = "" } = useParams();
  return (
    <div className="stack-lg">
      <PageHeader
        eyebrow="Experiment run"
        title="Run detail"
        actions={
          <Link className="button" to="/experiments">
            ← All experiments
          </Link>
        }
      />
      <RunDetail runId={runId} />
    </div>
  );
}
