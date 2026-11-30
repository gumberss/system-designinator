import { api } from "../../api/client";
import { usePresets } from "../../api/queries";
import type { UnitVsEvalResult } from "../../api/types";
import { score } from "../../lib/format";
import { OutcomeList } from "../Outcomes";
import { RecommendationTable } from "../OutputView";
import { useApiMutation } from "../Toast";
import { Alert, Badge, Card, Collapsible, Loading, VerdictBadge } from "../ui";

const FALLBACK_VARIANTS: Record<string, string> = {
  correct: "Correct answer",
  paraphrased: "Correct, different wording",
  valid_but_wrong: "Valid JSON, wrong answer",
  hallucinated: "Valid JSON, invented hotel",
  malformed: "Malformed output",
};

export default function UnitVsEval() {
  const presets = usePresets();
  const variants = presets.data?.unit_test_variants ?? FALLBACK_VARIANTS;
  const run = useApiMutation({ mutationFn: (variant: string) => api.post<UnitVsEvalResult>("/lab/unit-vs-eval", { variant }) });
  const r = run.data;
  const active = run.variables;

  return (
    <div className="stack-lg">
      <div className="variant-bar" role="group" aria-label="Output variants">
        {Object.entries(variants).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`button${active === id ? " primary" : ""}`}
            data-testid={`variant-${id}`}
            onClick={() => run.mutate(id)}
            disabled={run.isPending}
            aria-pressed={active === id}
          >
            {label}
          </button>
        ))}
      </div>
      <div aria-live="polite">
        {run.isPending && <Loading label="Running unit tests and the evaluation…" />}
        {!r && !run.isPending && <p className="muted">Pick an output variant above. Both approaches judge the same output for the request below.</p>}
        {r && (
          <div className="stack-lg">
            <Card>
              <div className="row-between wrap">
                <div>
                  <span className="muted small">Request</span>
                  <div>
                    <strong>{r.case.input as string}</strong>
                  </div>
                </div>
                <div className="truth">
                  <span className="muted small">Ground truth</span>
                  <Badge tone={r.ground_truth_correct ? "green" : "red"}>{r.ground_truth_correct ? "This output is correct" : "This output is wrong"}</Badge>
                </div>
              </div>
              <Collapsible title={`Output under test · ${r.label}`}>
                {Array.isArray(r.output.recommendations) ? <RecommendationTable recommendations={r.output.recommendations} /> : null}
                <pre className="code">{JSON.stringify(r.output, null, 2)}</pre>
              </Collapsible>
            </Card>
            <div className="grid-2 versus">
              <Card
                title="Traditional unit tests"
                actions={<VerdictBadge passed={r.unit_verdict} testId="unit-verdict" labels={{ pass: "All tests pass", fail: "Tests fail" }} />}
                className={r.unit_verdict === r.ground_truth_correct ? "card-right" : "card-wrong"}
              >
                <p className="small muted">{r.unit_verdict === r.ground_truth_correct ? "Right verdict for this output." : "Wrong verdict for this output."}</p>
                {r.unit_tests.map((t) => (
                  <div key={t.name} className="unit-test">
                    <div className="row-between">
                      <code>{t.name}</code>
                      <span>
                        <Badge tone="gray">{t.kind}</Badge> <VerdictBadge passed={t.passed} labels={{ pass: "PASS", fail: "FAIL" }} />
                      </span>
                    </div>
                    <pre className="code">{t.code}</pre>
                  </div>
                ))}
              </Card>
              <Card
                title="AI evaluation"
                actions={<VerdictBadge passed={r.evaluation.passed} testId="eval-verdict" labels={{ pass: "Eval passes", fail: "Eval fails" }} />}
                className={r.evaluation.passed === r.ground_truth_correct ? "card-right" : "card-wrong"}
              >
                <p className="small muted">
                  {r.evaluation.passed === r.ground_truth_correct ? "Right verdict for this output." : "Wrong verdict for this output."} Score {score(r.evaluation.score)}.
                </p>
                <OutcomeList outcomes={r.evaluation.outcomes} />
              </Card>
            </div>
            <Alert tone="blue" title="Analysis">
              <ul className="bullets">
                {r.analysis.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </Alert>
          </div>
        )}
      </div>
    </div>
  );
}
