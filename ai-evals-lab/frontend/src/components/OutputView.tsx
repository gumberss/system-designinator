import type { ReactNode } from "react";
import type { AgentStep, Dict, Usage } from "../api/types";
import { formatValue, humanize, money, ms, num } from "../lib/format";
import { Alert, Badge, Chip, Collapsible, JsonView, KeyValue, Tags, VerdictBadge } from "./ui";

export function RecommendationTable({ recommendations }: { recommendations: Dict[] }) {
  if (!recommendations?.length) return <p className="muted">No recommendations returned.</p>;
  return (
    <div className="table-wrap">
      <table className="table compact">
        <thead>
          <tr>
            <th>Hotel ID</th>
            <th>Name</th>
            <th>City</th>
            <th className="num">Price</th>
            <th className="num">Rating</th>
            <th className="num">Distance</th>
            <th>Amenities</th>
            <th>Reason</th>
          </tr>
        </thead>
        <tbody>
          {recommendations.map((r, i) => (
            <tr key={`${r.hotel_id}-${i}`}>
              <td className="mono">{formatValue(r.hotel_id)}</td>
              <td>{formatValue(r.name)}</td>
              <td>{formatValue(r.city)}</td>
              <td className="num mono">{r.price_per_night != null ? `$${r.price_per_night}` : "—"}</td>
              <td className="num mono">{formatValue(r.rating)}</td>
              <td className="num mono">{r.distance_km != null ? `${r.distance_km} km` : "—"}</td>
              <td>{Array.isArray(r.amenities) ? <Tags tags={r.amenities as string[]} /> : "—"}</td>
              <td className="small">{formatValue(r.reason)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function StepList({ steps }: { steps: AgentStep[] }) {
  if (!steps?.length) return <p className="muted">The agent made no tool calls.</p>;
  return (
    <ol className="step-list">
      {steps.map((s) => (
        <li key={s.index} className={`step${s.error ? " step-error" : ""}`}>
          <div className="step-index mono">{s.index}</div>
          <div className="step-body">
            <div className="step-head">
              <Badge tone="orange">{s.tool}</Badge>
              <code className="small">{JSON.stringify(s.arguments)}</code>
              {s.latency_ms !== undefined && <span className="muted small">{ms(s.latency_ms)}</span>}
            </div>
            {s.error ? (
              <p className="text-red small">Error: {s.error}</p>
            ) : (
              <Collapsible title={<span className="small">Result{Array.isArray(s.result) ? ` · ${s.result.length} item(s)` : ""}</span>}>
                <JsonView value={s.result} maxHeight={200} />
              </Collapsible>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function OutputView({ taskType, output }: { taskType: string; output: Dict }) {
  if (!output || !Object.keys(output).length) return <p className="muted">No output (the application failed before responding).</p>;
  if (output._parse_error)
    return (
      <Alert tone="orange" title="Model output is not valid JSON">
        <JsonView value={output._raw ?? output} />
      </Alert>
    );
  if (taskType === "rag_qa") {
    return (
      <div className="stack">
        <div className="answer-box">{formatValue(output.answer)}</div>
        <div>
          <span className="muted small">Citations: </span>
          {(output.citations ?? []).length ? (output.citations as string[]).map((c) => <Chip key={c}>{c}</Chip>) : <span className="muted">none</span>}
        </div>
        {Array.isArray(output.retrieved) && (
          <div className="table-wrap">
            <table className="table compact">
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Document</th>
                  <th>Title</th>
                  <th className="num">Score</th>
                </tr>
              </thead>
              <tbody>
                {(output.retrieved as Dict[]).map((d) => (
                  <tr key={d.doc_id}>
                    <td className="mono">{d.rank}</td>
                    <td className="mono">{d.doc_id}</td>
                    <td>{d.title}</td>
                    <td className="num mono">{num(d.score)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }
  if (taskType === "agent") {
    return (
      <div className="stack">
        <div className="answer-box">{formatValue(output.answer)}</div>
        {output.final && (
          <KeyValue items={Object.entries(output.final as Dict).map(([k, v]) => [humanize(k), formatValue(v)])} />
        )}
        <h4>Tool calls ({(output.steps ?? []).length})</h4>
        <StepList steps={(output.steps ?? []) as AgentStep[]} />
      </div>
    );
  }
  return (
    <div className="stack">
      <RecommendationTable recommendations={(output.recommendations ?? []) as Dict[]} />
      {Array.isArray(output.caveats) && output.caveats.length > 0 && (
        <div>
          <h4>Caveats</h4>
          <ul className="bullets">
            {(output.caveats as unknown[]).map((c, i) => (
              <li key={i}>{formatValue(c)}</li>
            ))}
          </ul>
        </div>
      )}
      {output.answer && (
        <div>
          <h4>Answer shown to the user</h4>
          <div className="answer-box">{formatValue(output.answer)}</div>
        </div>
      )}
      <Collapsible title="Raw output JSON">
        <JsonView value={output} />
      </Collapsible>
    </div>
  );
}

const HIDDEN_CASE_FIELDS = new Set(["id", "name", "input"]);

export function CaseFields({ testCase }: { testCase: Dict | null | undefined }) {
  if (!testCase) return null;
  const entries = Object.entries(testCase).filter(([k]) => !HIDDEN_CASE_FIELDS.has(k));
  return (
    <div className="stack">
      <div className="input-box">
        <span className="muted small">Input</span>
        <div>{String(testCase.input ?? "")}</div>
      </div>
      {entries.length > 0 && (
        <KeyValue
          items={entries.map(([k, v]) => [
            humanize(k),
            k === "tags" && Array.isArray(v) ? <Tags tags={v as string[]} /> : typeof v === "object" && v !== null && !Array.isArray(v) ? <code className="small">{JSON.stringify(v)}</code> : formatValue(v),
          ])}
        />
      )}
    </div>
  );
}

export function UsageView({ usage }: { usage: Usage | undefined }) {
  if (!usage || !Object.keys(usage).length) return <p className="muted">No usage recorded.</p>;
  return (
    <div className="stack">
      <KeyValue
        items={[
          ["Provider / model", `${usage.provider ?? "—"} / ${usage.model ?? "—"}`],
          ["Tokens", `${num(usage.tokens)} (${num(usage.input_tokens)} in · ${num(usage.output_tokens)} out)`],
          ["Latency", <span key="l">{ms(usage.latency_ms)} <Badge tone={usage.latency_kind === "measured" ? "blue" : "gray"}>{usage.latency_kind ?? "—"}</Badge></span>],
          ["Cost", money(usage.cost_usd)],
          ["Model calls / attempts", `${num(usage.calls)} / ${num(usage.attempts)}`],
          ...(usage.error ? [["Error", <span key="e" className="text-red">{usage.error}</span>] as [string, ReactNode]] : []),
        ]}
      />
      {usage.retries && usage.retries.length > 0 && (
        <div>
          <h4>Retries</h4>
          <ul className="bullets">
            {usage.retries.map((r, i) => (
              <li key={i}>
                Attempt {r.attempt}: <span className="text-orange">{r.error}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {usage.judge && (
        <p className="muted small">
          Judge: {usage.judge.provider}/{usage.judge.model} · {num(usage.judge.tokens)} tokens · {ms(usage.judge.latency_ms)} ({usage.judge.latency_kind}) · {money(usage.judge.cost_usd)}
        </p>
      )}
    </div>
  );
}

export function DiagnosisBanner({ diagnosis, testId }: { diagnosis: { stage?: string; summary?: string } | undefined; testId?: string }) {
  if (!diagnosis?.stage) return null;
  const meta: Record<string, { icon: string; label: string; cls: string }> = {
    retrieval: { icon: "⌕", label: "Retrieval failure", cls: "diag-retrieval" },
    generation: { icon: "✎", label: "Generation failure", cls: "diag-generation" },
    healthy: { icon: "✓", label: "Healthy pipeline", cls: "diag-healthy" },
  };
  const m = meta[diagnosis.stage] ?? meta.healthy;
  return (
    <div className={`diagnosis ${m.cls}`} data-testid={testId} data-stage={diagnosis.stage} role="status">
      <span className="diagnosis-icon" aria-hidden>
        {m.icon}
      </span>
      <div>
        <strong>
          {m.label} <span className="muted small">(stage: {diagnosis.stage})</span>
        </strong>
        <p>{diagnosis.summary}</p>
      </div>
    </div>
  );
}

export function AgentVerdicts({ verdicts }: { verdicts: { final_answer_only?: boolean | null; full_trajectory?: boolean; insight?: string | null } | undefined }) {
  if (!verdicts) return null;
  return (
    <div className="stack">
      <div className="grid-2">
        <div className="verdict-card">
          <span className="muted small">Final answer only</span>
          <VerdictBadge passed={verdicts.final_answer_only ?? null} testId="agent-verdict-final" />
          <p className="small muted">Checks only the hotel the agent finally chose.</p>
        </div>
        <div className="verdict-card">
          <span className="muted small">Full trajectory</span>
          <VerdictBadge passed={verdicts.full_trajectory ?? null} testId="agent-verdict-trajectory" />
          <p className="small muted">Also checks tool choice, arguments, order, and wasted calls.</p>
        </div>
      </div>
      {verdicts.insight && <Alert tone={verdicts.final_answer_only && !verdicts.full_trajectory ? "orange" : "blue"}>{verdicts.insight}</Alert>}
    </div>
  );
}

export function InsightsView({ insights }: { insights: Dict | undefined }) {
  if (!insights || !Object.keys(insights).length) return null;
  return (
    <div className="stack">
      {insights.diagnosis && <DiagnosisBanner diagnosis={insights.diagnosis} />}
      {insights.verdicts && <AgentVerdictsReadOnly verdicts={insights.verdicts} />}
    </div>
  );
}

function AgentVerdictsReadOnly({ verdicts }: { verdicts: Dict }) {
  return (
    <div className="stack">
      <div className="grid-2">
        <div className="verdict-card">
          <span className="muted small">Final answer only</span>
          <VerdictBadge passed={verdicts.final_answer_only ?? null} />
        </div>
        <div className="verdict-card">
          <span className="muted small">Full trajectory</span>
          <VerdictBadge passed={verdicts.full_trajectory ?? null} />
        </div>
      </div>
      {verdicts.insight && <Alert tone="orange">{verdicts.insight}</Alert>}
    </div>
  );
}
