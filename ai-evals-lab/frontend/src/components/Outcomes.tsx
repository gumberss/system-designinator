import { useState } from "react";
import type { JudgeResult, Outcome } from "../api/types";
import { humanize, money, ms, num, pct, score } from "../lib/format";
import { MetricLabel } from "./MetricInfo";
import { Badge, Collapsible, JsonView, VerdictBadge, VerdictIcon, verdictOf, type VerdictKind } from "./ui";

const ORDER: Record<VerdictKind, number> = { fail: 0, error: 1, pass: 2, na: 3 };

export const KIND_LABELS: Record<string, string> = {
  deterministic: "Deterministic",
  llm_judge: "LLM judge",
  rag_retrieval: "RAG · retrieval",
  rag_generation: "RAG · generation",
  agent_trajectory: "Agent · trajectory",
  agent_final: "Agent · final answer",
};

function hasDetails(details: Record<string, unknown> | undefined): boolean {
  return !!details && Object.keys(details).some((k) => k !== "judge");
}

export function OutcomeRow({ outcome }: { outcome: Outcome }) {
  const kind = verdictOf(outcome);
  const judge = outcome.details?.judge as JudgeResult | undefined;
  return (
    <li className={`outcome-row o-${kind}`}>
      <VerdictIcon kind={kind} />
      <div className="outcome-main">
        <div className="outcome-title">
          <strong>{outcome.name}</strong>
          <code className="muted small">{outcome.evaluator_id}</code>
          <Badge tone="neutral">{KIND_LABELS[outcome.kind] ?? outcome.kind}</Badge>
        </div>
        <p className="outcome-explanation">{outcome.explanation}</p>
        {outcome.error && <p className="text-orange small">Error: {outcome.error}</p>}
        {hasDetails(outcome.details) && (
          <Collapsible title="Details">
            <JsonView value={Object.fromEntries(Object.entries(outcome.details).filter(([k]) => k !== "judge"))} maxHeight={240} />
          </Collapsible>
        )}
        {judge && <JudgePanel judge={judge} compact />}
      </div>
      <div className="outcome-score mono">{outcome.score === null ? "—" : score(outcome.score)}</div>
    </li>
  );
}

export function OutcomeList({ outcomes, showNotApplicable = true, sort = true }: { outcomes: Outcome[]; showNotApplicable?: boolean; sort?: boolean }) {
  const [showNa, setShowNa] = useState(false);
  if (!outcomes.length) return <p className="muted">No evaluator outcomes.</p>;
  const list = sort ? [...outcomes].sort((a, b) => ORDER[verdictOf(a)] - ORDER[verdictOf(b)]) : outcomes;
  const applicable = list.filter((o) => o.applicable);
  const na = list.filter((o) => !o.applicable);
  const counts = { pass: 0, fail: 0, error: 0 };
  applicable.forEach((o) => {
    const k = verdictOf(o);
    if (k !== "na") counts[k] += 1;
  });
  return (
    <div className="outcomes">
      <div className="outcome-summary small">
        <span className="text-green">{counts.pass} passed</span> · <span className="text-red">{counts.fail} failed</span>
        {counts.error > 0 && (
          <>
            {" "}
            · <span className="text-orange">{counts.error} errored</span>
          </>
        )}{" "}
        · <span className="muted">{na.length} not applicable</span>
      </div>
      <ul className="outcome-list">
        {applicable.map((o) => (
          <OutcomeRow key={o.evaluator_id} outcome={o} />
        ))}
      </ul>
      {showNotApplicable && na.length > 0 && (
        <>
          <button type="button" className="button ghost small" onClick={() => setShowNa((v) => !v)} aria-expanded={showNa}>
            {showNa ? "Hide" : "Show"} {na.length} not-applicable evaluator{na.length === 1 ? "" : "s"}
          </button>
          {showNa && (
            <ul className="outcome-list">
              {na.map((o) => (
                <OutcomeRow key={o.evaluator_id} outcome={o} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export function CriterionBars({ scores, criteria }: { scores: Record<string, number>; criteria?: Record<string, string> }) {
  return (
    <ul className="criteria">
      {Object.entries(scores).map(([name, value]) => (
        <li key={name} title={criteria?.[name]}>
          <span className="criterion-name">{humanize(name)}</span>
          <span className="criterion-track" aria-hidden>
            {[1, 2, 3, 4, 5].map((i) => (
              <span key={i} className={`criterion-pip${i <= value ? (value >= 4 ? " on-green" : value === 3 ? " on-orange" : " on-red") : ""}`} />
            ))}
          </span>
          <span className="mono criterion-value">{value}/5</span>
        </li>
      ))}
    </ul>
  );
}

export function JudgePanel({ judge, compact = false }: { judge: JudgeResult; compact?: boolean }) {
  const threshold = judge.config?.threshold ?? 0.7;
  const body = (
    <div className="judge-panel">
      <div className="judge-head">
        <VerdictBadge passed={judge.passed} />
        <span>
          <MetricLabel id="judge_overall">Overall</MetricLabel> <strong className="mono">{pct(judge.overall)}</strong>{" "}
          <span className="muted">vs threshold {pct(threshold)}</span>
        </span>
        {judge.config && (
          <span className="muted small">
            {judge.config.provider}/{judge.config.model} · T={judge.config.temperature} · bias: {judge.config.bias_profile}
          </span>
        )}
      </div>
      <div className="judge-overall">
        <span className="judge-overall-track">
          <span className={`judge-overall-fill ${judge.passed ? "fill-green" : "fill-red"}`} style={{ width: `${judge.overall * 100}%` }} />
          <span className="judge-threshold" style={{ left: `${threshold * 100}%` }} title={`Threshold ${pct(threshold)}`} />
        </span>
      </div>
      <CriterionBars scores={judge.scores} />
      {judge.explanation && <p className="judge-explanation">{judge.explanation}</p>}
      {judge.issues?.length > 0 && (
        <div>
          <h4>Issues found</h4>
          <ul className="bullets">
            {judge.issues.map((issue, i) => (
              <li key={i}>{issue}</li>
            ))}
          </ul>
        </div>
      )}
      {judge.parse_error && <p className="text-orange">Parse error: {judge.parse_error}</p>}
      {judge.prompt && (
        <Collapsible title={`Judge prompt (${judge.prompt_version ?? "—"})`}>
          {judge.prompt.map((m, i) => (
            <div key={i} className="prompt-message">
              <Badge tone={m.role === "system" ? "purple" : "blue"}>{m.role}</Badge>
              <pre className="code">{m.content}</pre>
            </div>
          ))}
        </Collapsible>
      )}
      {judge.raw_output && (
        <Collapsible title="Raw judge output (JSON)">
          <JsonView value={tryParse(judge.raw_output)} maxHeight={260} />
        </Collapsible>
      )}
      {judge.usage && (
        <p className="muted small">
          Judge usage: {num(judge.usage.tokens)} tokens · {ms(judge.usage.latency_ms)} ({judge.usage.latency_kind ?? "—"}) · {money(judge.usage.cost_usd)}
        </p>
      )}
    </div>
  );
  if (compact) return <Collapsible title={<span>LLM judge breakdown · overall {pct(judge.overall)} · criteria, issues, prompt & raw output</span>}>{body}</Collapsible>;
  return body;
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
