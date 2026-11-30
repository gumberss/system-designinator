import { useState } from "react";
import { Link } from "react-router-dom";
import SimulateForm, { type SimulateResult } from "../SimulateForm";
import { Alert, Card } from "../ui";

export default function ProductionMini() {
  const [result, setResult] = useState<SimulateResult | null>(null);
  return (
    <div className="stack-lg">
      <Card title="Simulate production traffic" subtitle="Pick a scenario, generate traffic, then inspect alerts and failing traces on the monitoring page.">
        <SimulateForm onDone={setResult} compact />
      </Card>
      <div aria-live="polite">
        {result && (
          <Alert tone="green" title={`${result.count} requests simulated (${result.scenario})`}>
            {result.sampled} were sampled for online evaluation. <Link to="/production">Open Production monitoring →</Link> to see trends and alerts, open a failing trace, and
            promote it into a dataset.
          </Alert>
        )}
      </div>
    </div>
  );
}
