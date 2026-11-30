import type { ReactNode } from "react";
import type { Dict, Outcome, Span, Usage } from "../api/types";
import { money, ms, num, score } from "../lib/format";
import { OutcomeList } from "./Outcomes";
import { CaseFields, InsightsView, OutputView, UsageView } from "./OutputView";
import TraceTimeline from "./TraceTimeline";
import { Alert, Badge, Card, Tags, VerdictBadge } from "./ui";

export interface InspectableCase {
  case_id?: string;
  case?: Dict | null;
  status: string;
  passed: boolean | null;
  score: number | null;
  output: Dict;
  outcomes: Outcome[];
  insights?: Dict;
  usage?: Usage;
  trace?: { trace_id?: string; spans: Span[] };
  latency_ms?: number;
  cost_usd?: number;
  tokens?: number;
  attempts?: number;
  error?: string | null;
}

/** Everything about one evaluated case: input, expectations, output, evaluator outcomes, judge, usage, and trace. */
export default function CaseInspector({ result, taskType, note }: { result: InspectableCase; taskType: string; note?: ReactNode }) {
  const failed = result.outcomes.filter((o) => o.applicable && o.passed === false);
  return (
    <div className="inspector stack-lg">
      <div className="inspector-summary">
        {result.status === "error" ? <VerdictBadge kind="error" /> : <VerdictBadge passed={result.passed} />}
        <span>
          Score <strong className="mono">{score(result.score)}</strong>
        </span>
        {result.latency_ms !== undefined && <span className="muted">{ms(result.latency_ms)}</span>}
        {result.tokens !== undefined && <span className="muted">{num(result.tokens)} tokens</span>}
        {result.cost_usd !== undefined && <span className="muted">{money(result.cost_usd)}</span>}
        {result.attempts !== undefined && result.attempts > 1 && <Badge tone="orange">{result.attempts} attempts</Badge>}
        {result.case?.tags && <Tags tags={result.case.tags as string[]} />}
      </div>
      {note}
      {result.error && <Alert tone="orange" title="Application error">{result.error}</Alert>}
      {failed.length > 0 && (
        <Alert tone="red" title={`${failed.length} evaluator${failed.length > 1 ? "s" : ""} failed`}>
          {failed.map((o) => o.name).join(", ")}
        </Alert>
      )}
      <div className="grid-2 inspector-grid">
        <Card title="Test case" subtitle="Input and expectations from the dataset">
          <CaseFields testCase={result.case} />
        </Card>
        <Card title="Application output">
          <OutputView taskType={taskType} output={result.output} />
        </Card>
      </div>
      <Card title="Evaluator outcomes" subtitle="Each evaluator independently checks one property of the output.">
        <OutcomeList outcomes={result.outcomes} />
      </Card>
      {result.insights && Object.keys(result.insights).length > 0 && (
        <Card title="Insights">
          <InsightsView insights={result.insights} />
        </Card>
      )}
      <Card title="Usage">
        <UsageView usage={result.usage} />
      </Card>
      <Card title="Trace" subtitle="Click a span to see its attributes and events (retries, injected failures).">
        <TraceTimeline spans={result.trace?.spans ?? []} traceId={result.trace?.trace_id} />
      </Card>
    </div>
  );
}
