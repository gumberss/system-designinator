import { useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useDataset } from "../../api/queries";
import type { AgentLabResult } from "../../api/types";
import { formatValue, humanize } from "../../lib/format";
import { OutcomeList } from "../Outcomes";
import { AgentVerdicts, StepList, UsageView } from "../OutputView";
import { useApiMutation } from "../Toast";
import TraceTimeline from "../TraceTimeline";
import { Alert, Card, Collapsible, Field, KeyValue, Loading } from "../ui";

const FAILURES = [
  { id: "none", label: "None" },
  { id: "wrong_path", label: "Right answer, wrong path" },
  { id: "skipped_tool", label: "Skipped verification tool" },
  { id: "redundant_calls", label: "Redundant tool calls" },
  { id: "tool", label: "Incorrect tool execution" },
  { id: "constraint", label: "Incorrect constraint following" },
  { id: "hallucination", label: "Hallucination" },
];

export default function AgentLab() {
  const dataset = useDataset("ds-travel-agent");
  const cases = dataset.data?.version.cases ?? [];
  const [caseId, setCaseId] = useState("agent-01");
  const [input, setInput] = useState("");
  const [failure, setFailure] = useState("none");
  const run = useApiMutation({
    mutationFn: () =>
      api.post<AgentLabResult>("/lab/agent", caseId === "__custom" ? { input, failure_mode: failure } : { case_id: caseId, dataset_id: "ds-travel-agent", failure_mode: failure }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run.mutate();
  };
  const r = run.data;
  const expected = r?.case
    ? (["expected_tools", "expected_order", "expected_args", "max_tool_calls", "expected_hotel_ids"] as const).filter((k) => r.case[k] !== undefined)
    : [];

  return (
    <div className="stack-lg">
      <Card title="Agent lab" subtitle="The travel agent plans and calls tools (SearchHotels, GetHotelDetails, CalculateDistance). Evaluate the final answer and the path it took.">
        <form className="form-row" onSubmit={submit}>
          <Field label="Task">
            <select value={caseId} onChange={(e) => setCaseId(e.target.value)} data-testid="agent-case-select">
              {cases.map((c) => (
                <option key={c.id as string} value={c.id as string}>
                  {c.id as string} · {c.input as string}
                </option>
              ))}
              {!cases.length && <option value="agent-01">agent-01</option>}
              <option value="__custom">Custom request…</option>
            </select>
          </Field>
          {caseId === "__custom" && (
            <Field label="Custom request" hint="Expectations are derived from the request text.">
              <input value={input} onChange={(e) => setInput(e.target.value)} maxLength={1000} placeholder="Hotel in Lisbon near the castle under $150" required />
            </Field>
          )}
          <Field label="Failure injection">
            <select value={failure} onChange={(e) => setFailure(e.target.value)} data-testid="agent-failure-select">
              {FAILURES.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </Field>
          <div className="form-actions-inline">
            <button type="submit" className="button primary" data-testid="agent-run" disabled={run.isPending}>
              {run.isPending ? "Running…" : "▶ Run agent"}
            </button>
          </div>
        </form>
      </Card>

      <div aria-live="polite">
        {run.isPending && <Loading label="The agent is calling tools…" />}
        {r && (
          <div className="stack-lg">
            <AgentVerdicts verdicts={r.verdicts} />
            {r.error && <Alert tone="orange" title="Agent error">{r.error}</Alert>}
            <div className="grid-2-1">
              <Card title={`Trajectory · ${r.steps.length} tool call${r.steps.length === 1 ? "" : "s"}`} subtitle="Every step the agent took, with arguments and results.">
                <StepList steps={r.steps} />
              </Card>
              <div className="stack-lg">
                <Card title="Final answer">
                  <div className="answer-box">{r.answer ?? "—"}</div>
                  {r.final && <KeyValue items={Object.entries(r.final).map(([k, v]) => [humanize(k), formatValue(v)])} />}
                </Card>
                {expected.length > 0 && (
                  <Card title="Expected trajectory" subtitle="From the dataset case">
                    <KeyValue items={expected.map((k) => [humanize(k), <code key={k} className="small">{JSON.stringify(r.case[k])}</code>])} />
                  </Card>
                )}
              </div>
            </div>
            <div className="grid-2">
              <Card title="Trajectory evaluators" subtitle="Tool selection, arguments, execution, order, wasted calls." className="stage-card stage-retrieval">
                <OutcomeList outcomes={r.trajectory_outcomes} showNotApplicable={false} />
              </Card>
              <Card title="Final-answer evaluators" subtitle="What a final-answer-only eval would look at." className="stage-card stage-generation">
                <OutcomeList outcomes={r.final_outcomes} showNotApplicable={false} />
              </Card>
            </div>
            <Alert tone="blue" title="Why final-answer-only evaluation is not enough">
              An agent can reach the right hotel by luck after searching the wrong city, dropping filters, and repeating calls. Those flaws cost money and latency
              today and become wrong answers tomorrow when the data changes. Evaluating the trajectory catches them before users do.
            </Alert>
            <Collapsible title="Usage & trace">
              <UsageView usage={r.usage} />
              <TraceTimeline spans={r.trace.spans} traceId={r.trace.trace_id} />
            </Collapsible>
          </div>
        )}
      </div>
    </div>
  );
}
