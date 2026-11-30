import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import type { RunSummary, TryResult } from "../api/types";
import CaseInspector from "../components/CaseInspector";
import AgentLab from "../components/labs/AgentLab";
import RagLab from "../components/labs/RagLab";
import RunDetail from "../components/RunDetail";
import RunForm from "../components/RunForm";
import { ConfigSelect, FailureInfo, FailureSelect, SystemSelect } from "../components/Selectors";
import { useApiMutation } from "../components/Toast";
import { Alert, Card, Field, Loading, PageHeader, Tabs } from "../components/ui";

const EXAMPLES = [
  "Find me a hotel in Paris, close to the Eiffel Tower, under $200 per night.",
  "Hotel in Lisbon under $150 with free wifi, rated at least 4.5.",
  "Pet friendly hotel in Barcelona under $180.",
  "Cheap hotel in Berlin near the Brandenburg Gate.",
];

function QuickTry() {
  const [input, setInput] = useState(EXAMPLES[0]);
  const [system, setSystem] = useState("travel-v3");
  const [failure, setFailure] = useState("none");
  const [config, setConfig] = useState("ec-reco-deterministic");
  const run = useApiMutation({
    mutationFn: () => api.post<TryResult>("/lab/try", { input, system_version_id: system, failure_mode: failure, evaluator_config_id: config || null }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run.mutate();
  };
  return (
    <div className="stack-lg">
      <Card title="Quick try" subtitle="Type any hotel request. The recommender answers and the evaluators score it immediately (nothing is saved as a run).">
        <form className="stack" onSubmit={submit}>
          <Field label="Request">
            <textarea value={input} onChange={(e) => setInput(e.target.value)} rows={2} maxLength={2000} required />
          </Field>
          <div className="example-chips">
            <span className="muted small">Examples:</span>
            {EXAMPLES.map((ex) => (
              <button key={ex} type="button" className="chip chip-button" onClick={() => setInput(ex)}>
                {ex}
              </button>
            ))}
          </div>
          <div className="form-row">
            <Field label="System">
              <SystemSelect value={system} onChange={setSystem} />
            </Field>
            <Field label="Failure injection" hint={<FailureInfo failureId={failure} />}>
              <FailureSelect value={failure} onChange={setFailure} taskType="recommendation" />
            </Field>
            <Field label="Evaluator configuration">
              <ConfigSelect value={config} onChange={setConfig} taskType="recommendation" />
            </Field>
          </div>
          <div>
            <button type="submit" className="button primary" disabled={run.isPending || !input.trim()}>
              {run.isPending ? "Evaluating…" : "▶ Try it"}
            </button>
          </div>
        </form>
      </Card>
      <div aria-live="polite">
        {run.isPending && <Loading label="Generating and evaluating…" />}
        {run.data && (
          <CaseInspector
            result={run.data}
            taskType="recommendation"
            note={
              run.data.expectations_derived ? (
                <Alert tone="blue" title="Expectations were derived from your request">
                  There is no reference answer for free text, so the lab parsed your request (city, budget, landmark, rating, amenities) into checkable expectations. This is
                  exactly how online evaluation works in production. Evaluators that need a reference answer are marked not applicable.
                </Alert>
              ) : undefined
            }
          />
        )}
      </div>
    </div>
  );
}

export default function Playground() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "run";
  const [run, setRun] = useState<RunSummary | null>(null);
  const resultRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (run) resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [run]);
  return (
    <div className="stack-lg">
      <PageHeader
        eyebrow="Evaluation playground"
        title="Experiment with the AI travel marketplace"
        subtitle="Run full experiments against datasets, try single requests, and explore RAG and agent pipelines with injected failures."
      />
      <Tabs
        ariaLabel="Playground"
        value={tab}
        onChange={(id) => setParams(id === "run" ? {} : { tab: id }, { replace: true })}
        tabs={[
          { id: "run", label: "Experiment run" },
          { id: "try", label: "Quick try" },
          { id: "rag", label: "RAG pipeline" },
          { id: "agent", label: "Agent" },
        ]}
      />
      {tab === "run" && (
        <div className="stack-lg">
          <RunForm onCreated={setRun} />
          {run && (
            <section aria-label="Run result" ref={resultRef} className="scroll-target">
              <h2 className="group-title">Run result</h2>
              <RunDetail runId={run.id} showLink />
            </section>
          )}
        </div>
      )}
      {tab === "try" && <QuickTry />}
      {tab === "rag" && <RagLab />}
      {tab === "agent" && <AgentLab />}
    </div>
  );
}
