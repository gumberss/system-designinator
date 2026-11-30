import { useState } from "react";
import { useComparison } from "../api/queries";
import ComparisonView from "../components/ComparisonView";
import RegressionForm, { type RegressionStart } from "../components/RegressionForm";
import { Card, ErrorState, Loading, PageHeader } from "../components/ui";

export default function Regression() {
  const [start, setStart] = useState<RegressionStart | null>(null);
  const comparison = useComparison(start?.comparison_id);
  return (
    <div className="stack-lg">
      <PageHeader
        eyebrow="Regression testing"
        title="Did the change break anything?"
        subtitle="Run the baseline and the candidate on the same dataset version with the same evaluators, then compare case by case."
      />
      <div className="grid-2-1">
        <Card title="Start a regression test">
          <RegressionForm onStarted={setStart} />
        </Card>
        <Card title="Why a prompt change can help one case and break another">
          <p className="small">
            Prompts are global: a sentence added to fix one behavior changes how the model weighs every instruction. Version B tightens budget and distance rules, which
            fixes over-budget recommendations, but it also drops amenity requirements the old prompt happened to respect. The aggregate pass rate goes up while specific
            users get worse answers.
          </p>
          <p className="small">That is why you compare per case, not only averages, and why the verdict can be “mixed”.</p>
          <ol className="steps small">
            <li>
              Compare <strong>Version A → Version B</strong>: many fixes, a few regressions (mixed).
            </li>
            <li>
              Then compare <strong>Version B → Version C</strong>: does the balanced prompt keep the fixes and repair the regressions?
            </li>
          </ol>
        </Card>
      </div>
      <div aria-live="polite">
        {start && comparison.isLoading && <Loading label="Starting both runs…" />}
        {comparison.isError && <ErrorState error={comparison.error} />}
        {comparison.data && <ComparisonView comparison={comparison.data} />}
      </div>
    </div>
  );
}
