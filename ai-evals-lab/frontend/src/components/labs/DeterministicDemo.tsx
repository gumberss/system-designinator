import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import { useEvaluators } from "../../api/queries";
import type { TryResult } from "../../api/types";
import CaseInspector from "../CaseInspector";
import { useApiMutation } from "../Toast";
import { Alert, Card, Code, Collapsible, Field, Loading } from "../ui";

const PRESET_REQUESTS = [
  "Find me a hotel in Paris, close to the Eiffel Tower, under $200 per night.",
  "Hotel in Lisbon under $150 with free wifi, rated at least 4.5.",
  "Barcelona hotel near the Gothic Quarter under $180.",
];

const FAILURES = [
  { id: "none", label: "None" },
  { id: "constraint", label: "Incorrect constraint following" },
  { id: "hallucination", label: "Hallucination" },
  { id: "tool", label: "Incorrect tool execution" },
];

export default function DeterministicDemo() {
  const evaluators = useEvaluators();
  const deterministic = (evaluators.data ?? []).filter((e) => e.kind === "deterministic");
  const [request, setRequest] = useState(PRESET_REQUESTS[0]);
  const [failure, setFailure] = useState("none");
  const run = useApiMutation({
    mutationFn: () => api.post<TryResult>("/lab/try", { input: request, failure_mode: failure, evaluator_config_id: "ec-reco-deterministic", system_version_id: "travel-v3" }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run.mutate();
  };

  return (
    <div className="stack-lg">
      <Card title="Deterministic evaluators" subtitle="Plain code: fast, free, and exactly reproducible. Read the source to see what each one checks.">
        <div className="evaluator-mini-list">
          {deterministic.map((e) => (
            <Collapsible
              key={e.id}
              title={
                <span>
                  <strong>{e.name}</strong> <code className="small muted">{e.id}</code> <span className="small muted">— {e.description}</span>
                </span>
              }
            >
              <p className="small">
                <span className="muted">When to use:</span> {e.when_to_use}
              </p>
              <Code>{e.source}</Code>
            </Collapsible>
          ))}
        </div>
      </Card>
      <Card title="Quick run · deterministic suite (ec-reco-deterministic)" subtitle="Run Version C on one request, with and without an injected failure.">
        <form className="form-row" onSubmit={submit}>
          <Field label="Request">
            <select value={request} onChange={(e) => setRequest(e.target.value)}>
              {PRESET_REQUESTS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Failure injection">
            <select value={failure} onChange={(e) => setFailure(e.target.value)}>
              {FAILURES.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </Field>
          <div className="form-actions-inline">
            <button type="submit" className="button primary" disabled={run.isPending}>
              {run.isPending ? "Running…" : "▶ Evaluate"}
            </button>
          </div>
        </form>
        <p className="small muted">
          The exercise requires a full run. Use the <Link to="/playground">Evaluation Playground</Link> with the deterministic config: once with no failure (100% pass), once
          with “Incorrect constraint following”.
        </p>
      </Card>
      <div aria-live="polite">
        {run.isPending && <Loading />}
        {run.data && (
          <CaseInspector
            result={run.data}
            taskType="recommendation"
            note={run.data.expectations_derived ? <Alert tone="blue">Expectations were derived from the request text (city, budget, landmark, rating, amenities).</Alert> : undefined}
          />
        )}
      </div>
    </div>
  );
}
