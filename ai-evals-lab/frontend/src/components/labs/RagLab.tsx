import { useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useDataset } from "../../api/queries";
import type { RagLabResult } from "../../api/types";
import { num, pct } from "../../lib/format";
import { MetricLabel } from "../MetricInfo";
import { OutcomeList } from "../Outcomes";
import { DiagnosisBanner, UsageView } from "../OutputView";
import { useApiMutation } from "../Toast";
import TraceTimeline from "../TraceTimeline";
import { Badge, Card, Chip, Collapsible, Field, Loading } from "../ui";

const FAILURES = [
  { id: "none", label: "None (healthy pipeline)" },
  { id: "retrieval_miss", label: "Retrieval miss (partial index)" },
  { id: "unfaithful_generation", label: "Unfaithful generation" },
];

const RETRIEVAL_METRIC: Record<string, string> = { precision_at_k: "precision_at_k", recall_at_k: "recall_at_k", mrr: "mrr" };
const GENERATION_METRIC: Record<string, string> = { faithfulness: "faithfulness", answer_relevance: "answer_relevance", context_relevance: "context_relevance", correctness: "correctness" };

function MetricTiles({ outcomes, ids }: { outcomes: RagLabResult["retrieval_outcomes"]; ids: Record<string, string> }) {
  return (
    <div className="metric-tiles">
      {outcomes.map((o) => (
        <div key={o.evaluator_id} className={`metric-tile ${o.passed === false ? "tile-bad" : o.passed ? "tile-good" : ""}`}>
          <MetricLabel id={ids[o.evaluator_id] ?? o.evaluator_id}>{o.name}</MetricLabel>
          <span className="mono metric-tile-value">{o.evaluator_id === "mrr" ? num(o.score) : pct(o.score)}</span>
        </div>
      ))}
    </div>
  );
}

export default function RagLab() {
  const dataset = useDataset("ds-travel-rag");
  const cases = dataset.data?.version.cases ?? [];
  const [caseId, setCaseId] = useState("rag-01");
  const [question, setQuestion] = useState("");
  const [k, setK] = useState(3);
  const [failure, setFailure] = useState("none");
  const run = useApiMutation({
    mutationFn: () =>
      api.post<RagLabResult>("/lab/rag", caseId === "__custom" ? { question, k, failure_mode: failure } : { case_id: caseId, dataset_id: "ds-travel-rag", k, failure_mode: failure }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run.mutate();
  };
  const r = run.data;

  return (
    <div className="stack-lg">
      <Card title="RAG pipeline lab" subtitle="Run a question through retrieval and generation, then evaluate each stage separately to find where it broke.">
        <form className="form-row" onSubmit={submit}>
          <Field label="Question">
            <select value={caseId} onChange={(e) => setCaseId(e.target.value)} data-testid="rag-case-select">
              {cases.map((c) => (
                <option key={c.id as string} value={c.id as string}>
                  {c.id as string} · {c.input as string}
                </option>
              ))}
              {!cases.length && <option value="rag-01">rag-01</option>}
              <option value="__custom">Custom question…</option>
            </select>
          </Field>
          {caseId === "__custom" && (
            <Field label="Custom question" hint="Without dataset expectations, retrieval metrics cannot be computed.">
              <input value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={1000} placeholder="Does Alfama Tiles Guesthouse accept pets?" required />
            </Field>
          )}
          <Field label={`Top-K documents: ${k}`} className="field-narrow">
            <input type="range" min={1} max={8} value={k} onChange={(e) => setK(Number(e.target.value))} aria-valuetext={`${k} documents`} />
          </Field>
          <Field label="Failure injection">
            <select value={failure} onChange={(e) => setFailure(e.target.value)} data-testid="rag-failure-select">
              {FAILURES.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </Field>
          <div className="form-actions-inline">
            <button type="submit" className="button primary" data-testid="rag-run" disabled={run.isPending}>
              {run.isPending ? "Running…" : "▶ Run pipeline"}
            </button>
          </div>
        </form>
      </Card>

      <div aria-live="polite">
        {run.isPending && <Loading label="Retrieving, generating, evaluating…" />}
        {r && (
          <div className="stack-lg">
            <DiagnosisBanner diagnosis={r.diagnosis} testId="rag-diagnosis" />
            <ol className="pipeline" aria-label="RAG pipeline stages">
              <li className="pipe-stage">
                <span className="pipe-step">1 · Query</span>
                <p>{r.stages.query.question}</p>
              </li>
              <li className={`pipe-stage ${r.diagnosis.stage === "retrieval" ? "pipe-bad" : ""}`}>
                <span className="pipe-step">2 · Retrieval</span>
                <p>
                  {r.stages.retrieval.k} docs · {r.stages.retrieval.documents.filter((d) => d.relevant).length} relevant
                </p>
              </li>
              <li className="pipe-stage">
                <span className="pipe-step">3 · Context</span>
                <p>{r.stages.context.text.length.toLocaleString()} chars</p>
              </li>
              <li className={`pipe-stage ${r.diagnosis.stage === "generation" ? "pipe-bad" : ""}`}>
                <span className="pipe-step">4 · Generation</span>
                <p>{(r.stages.generation.claims ?? []).filter((c) => !c.supported).length} unsupported claim(s)</p>
              </li>
              <li className={`pipe-stage ${r.passed ? "pipe-good" : "pipe-bad"}`}>
                <span className="pipe-step">5 · Evaluation</span>
                <p>{r.passed ? "Passed" : r.passed === false ? "Failed" : "N/A"}</p>
              </li>
            </ol>

            <div className="grid-2">
              <Card title="Retrieved documents" subtitle={`Top ${r.stages.retrieval.k} by score. Relevant = listed in the case's relevant_doc_ids.`}>
                <ul className="doc-list">
                  {r.stages.retrieval.documents.map((d) => (
                    <li key={d.doc_id} className={d.relevant ? "doc-relevant" : d.relevant === false ? "doc-irrelevant" : ""}>
                      <span className="mono doc-rank">#{d.rank}</span>
                      <div>
                        <strong>{d.title}</strong> <code className="small">{d.doc_id}</code>
                        <div className="small muted">score {num(d.score)}</div>
                        {d.text && <div className="small">{d.text}</div>}
                      </div>
                      {d.relevant === null ? <Badge tone="gray">unknown</Badge> : d.relevant ? <Badge tone="green">relevant</Badge> : <Badge tone="red">not relevant</Badge>}
                    </li>
                  ))}
                </ul>
                {(r.case.relevant_doc_ids as string[] | undefined)?.length ? (
                  <p className="small muted">
                    Expected evidence:{" "}
                    {(r.case.relevant_doc_ids as string[]).map((d) => (
                      <Chip key={d}>{d}</Chip>
                    ))}
                  </p>
                ) : null}
                <Collapsible title="Context sent to the model">
                  <pre className="code">{r.stages.context.text || "(empty)"}</pre>
                </Collapsible>
              </Card>
              <Card title="Generated answer" subtitle="Each claim is checked against the retrieved context.">
                <div className="answer-box">{r.stages.generation.answer ?? "—"}</div>
                <p className="small muted">
                  Citations: {r.stages.generation.citations.length ? r.stages.generation.citations.map((c) => <Chip key={c}>{c}</Chip>) : "none"}
                </p>
                <ul className="claims">
                  {(r.stages.generation.claims ?? []).map((c, i) => (
                    <li key={i} className={c.supported ? "claim-ok" : "claim-bad"}>
                      <span className="claim-mark" aria-hidden>
                        {c.supported ? "✓" : "✕"}
                      </span>
                      <div>
                        <span>{c.claim}</span>
                        <div className="small muted">{c.supported ? `Evidence: ${c.evidence ?? "—"}` : "Not supported by the retrieved context"}</div>
                      </div>
                    </li>
                  ))}
                </ul>
                {r.case.reference_answer && (
                  <p className="small">
                    <span className="muted">Reference answer:</span> {r.case.reference_answer as string}
                  </p>
                )}
              </Card>
            </div>

            <div className="grid-2">
              <Card title="Retrieval metrics" subtitle="Did the right evidence reach the model?" className="stage-card stage-retrieval">
                <MetricTiles outcomes={r.retrieval_outcomes} ids={RETRIEVAL_METRIC} />
                <OutcomeList outcomes={r.retrieval_outcomes} showNotApplicable={false} />
              </Card>
              <Card title="Generation metrics" subtitle="Did the model use the evidence faithfully?" className="stage-card stage-generation">
                <MetricTiles outcomes={r.generation_outcomes} ids={GENERATION_METRIC} />
                <OutcomeList outcomes={r.generation_outcomes} showNotApplicable={false} />
              </Card>
            </div>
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
