import { useState, type FormEvent } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../../api/client";
import { useDataset, usePresets, useProviders } from "../../api/queries";
import type { CalibrationResult, ConsistencyResult, JudgeConfig, JudgeLabResult } from "../../api/types";
import { humanize, pct } from "../../lib/format";
import ConfusionMatrix from "../ConfusionMatrix";
import { MetricLabel } from "../MetricInfo";
import { JudgePanel, OutcomeList } from "../Outcomes";
import { RecommendationTable } from "../OutputView";
import { FailureSelect, SystemSelect } from "../Selectors";
import { useApiMutation } from "../Toast";
import { Alert, Badge, Card, Collapsible, Field, Kpi, Loading, Tabs, VerdictBadge } from "../ui";

const DEFAULT_JUDGE: JudgeConfig = { provider: "simulated", model: "sim-large", threshold: 0.7, temperature: 0, bias_profile: "none" };

function JudgeSettings({ value, onChange, showBias = true, showTemperature = true, biasTestId }: { value: JudgeConfig; onChange: (v: JudgeConfig) => void; showBias?: boolean; showTemperature?: boolean; biasTestId?: string }) {
  const providers = useProviders();
  const presets = usePresets();
  const provider = providers.data?.find((p) => p.name === value.provider);
  const models = provider?.models.length ? provider.models : [value.model];
  return (
    <div className="form-row">
      <Field label="Judge provider">
        <select
          value={value.provider}
          onChange={(e) => {
            const p = providers.data?.find((x) => x.name === e.target.value);
            onChange({ ...value, provider: e.target.value, model: p?.default_model || p?.models[0] || value.model });
          }}
        >
          {(providers.data ?? [{ name: "simulated", configured: true }]).map((p) => (
            <option key={p.name} value={p.name} disabled={!p.configured}>
              {p.name}
              {p.configured ? "" : " (not configured)"}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Judge model">
        <select value={value.model} onChange={(e) => onChange({ ...value, model: e.target.value })}>
          {models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </Field>
      <Field label={`Pass threshold: ${pct(value.threshold)}`} className="field-narrow">
        <input type="range" min={0} max={1} step={0.05} value={value.threshold} onChange={(e) => onChange({ ...value, threshold: Number(e.target.value) })} />
      </Field>
      {showTemperature && (
        <Field label={`Temperature: ${value.temperature}`} className="field-narrow">
          <input type="range" min={0} max={1} step={0.1} value={value.temperature} onChange={(e) => onChange({ ...value, temperature: Number(e.target.value) })} />
        </Field>
      )}
      {showBias && (
        <Field label="Bias profile" hint={presets.data?.judge.bias_profiles[value.bias_profile]}>
          <select value={value.bias_profile} onChange={(e) => onChange({ ...value, bias_profile: e.target.value })} data-testid={biasTestId}>
            {Object.keys(presets.data?.judge.bias_profiles ?? { none: "", verbosity: "", leniency: "" }).map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </Field>
      )}
    </div>
  );
}

function useCalibrationIds(): string[] {
  const presets = usePresets();
  const n = presets.data?.calibration_items ?? 12;
  return Array.from({ length: n }, (_, i) => `cal-${String(i + 1).padStart(2, "0")}`);
}

function SingleJudgement() {
  const dataset = useDataset("ds-travel-reco");
  const calIds = useCalibrationIds();
  const [subject, setSubject] = useState<"case" | "calibration">("case");
  const [caseId, setCaseId] = useState("reco-01");
  const [calId, setCalId] = useState("cal-01");
  const [system, setSystem] = useState("travel-v1");
  const [failure, setFailure] = useState("none");
  const [judge, setJudge] = useState<JudgeConfig>(DEFAULT_JUDGE);
  const run = useApiMutation({
    mutationFn: () =>
      api.post<JudgeLabResult>(
        "/lab/judge",
        subject === "case" ? { case_id: caseId, system_version_id: system, failure_mode: failure, judge } : { calibration_item_id: calId, judge },
      ),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run.mutate();
  };
  const r = run.data;
  return (
    <div className="stack-lg">
      <Card title="Single judgement" subtitle="Generate an answer (or pick a human-labelled calibration item) and let the judge score it. Inspect the exact prompt and raw output.">
        <form onSubmit={submit} className="stack">
          <div className="segmented" role="group" aria-label="What to judge">
            <button type="button" className={subject === "case" ? "active" : ""} onClick={() => setSubject("case")} aria-pressed={subject === "case"}>
              Dataset case + system
            </button>
            <button type="button" className={subject === "calibration" ? "active" : ""} onClick={() => setSubject("calibration")} aria-pressed={subject === "calibration"}>
              Calibration item (human-labelled)
            </button>
          </div>
          {subject === "case" ? (
            <div className="form-row">
              <Field label="Case">
                <select value={caseId} onChange={(e) => setCaseId(e.target.value)}>
                  {(dataset.data?.version.cases ?? [{ id: "reco-01", name: "" }]).map((c) => (
                    <option key={c.id as string} value={c.id as string}>
                      {c.id as string} · {c.name as string}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="System">
                <SystemSelect value={system} onChange={setSystem} />
              </Field>
              <Field label="Failure injection">
                <FailureSelect value={failure} onChange={setFailure} taskType="recommendation" />
              </Field>
            </div>
          ) : (
            <Field label="Calibration item">
              <select value={calId} onChange={(e) => setCalId(e.target.value)}>
                {calIds.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <JudgeSettings value={judge} onChange={setJudge} />
          <div>
            <button type="submit" className="button primary" disabled={run.isPending}>
              {run.isPending ? "Judging…" : "⚖ Ask the judge"}
            </button>
          </div>
        </form>
      </Card>
      <div aria-live="polite">
        {run.isPending && <Loading label="The judge is reading the evidence…" />}
        {r && (
          <div className="stack-lg">
            <div className="grid-3">
              <Kpi label="Judge verdict" value={<VerdictBadge passed={r.judge.passed} />} note={`overall ${pct(r.judge.overall)}`} />
              <Kpi label="Deterministic checks" value={<VerdictBadge passed={r.deterministic.passed} />} note="same output, code-based evaluators" />
              <Kpi
                label="Agreement"
                metric="judge_agreement"
                value={r.agrees_with_deterministic === null ? "—" : r.agrees_with_deterministic ? "Agree" : "Disagree"}
                tone={r.agrees_with_deterministic === false ? "red" : r.agrees_with_deterministic ? "green" : undefined}
                note={r.human_label ? `Human label: ${r.human_label}` : undefined}
              />
            </div>
            <div className="grid-2">
              <Card title="Judge result">
                <JudgePanel judge={r.judge} />
              </Card>
              <div className="stack-lg">
                <Card title="Answer being judged">
                  <p>
                    <span className="muted small">Request: </span>
                    {r.case.input as string}
                  </p>
                  {Array.isArray(r.output.recommendations) && <RecommendationTable recommendations={r.output.recommendations} />}
                  <div className="answer-box">{r.output.answer as string}</div>
                </Card>
                <Card title="Deterministic contrast" subtitle="What code-based evaluators say about the same output.">
                  <OutcomeList outcomes={r.deterministic.outcomes} />
                </Card>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Calibration() {
  const [judge, setJudge] = useState<JudgeConfig>(DEFAULT_JUDGE);
  const run = useApiMutation({ mutationFn: () => api.post<CalibrationResult>("/lab/judge/calibration", { judge }) });
  const r = run.data;
  return (
    <div className="stack-lg">
      <Card title="Calibrate the judge against human labels" subtitle="12 answers were labelled pass/fail by people. Measure how often the judge agrees. Positive class = pass.">
        <JudgeSettings value={judge} onChange={setJudge} showTemperature={false} biasTestId="judge-bias-select" />
        <button type="button" className="button primary" onClick={() => run.mutate()} disabled={run.isPending} data-testid="judge-calibrate">
          {run.isPending ? "Calibrating…" : "Run calibration"}
        </button>
      </Card>
      <div aria-live="polite">
        {run.isPending && <Loading />}
        {r && (
          <div className="stack-lg">
            <Alert tone={r.metrics.fp || r.metrics.fn ? "orange" : "green"} title={`Bias profile: ${r.config.bias_profile}`}>
              {r.insight}
            </Alert>
            <div className="grid-2-1">
              <Card title="Confusion matrix" subtitle="Rows: human label. Columns: judge verdict.">
                <ConfusionMatrix
                  matrix={r.metrics}
                  predictedLabel="Judge"
                  actualLabel="Human"
                  fpHint="False positive: judge passed an answer humans rejected"
                  fnHint="False negative: judge failed an answer humans accepted"
                  fpTestId="judge-fp-count"
                />
              </Card>
              <Card title="Why it matters">
                <p className="small">
                  A judge with false positives lets bad answers through your release gate. Verbosity bias is common: long, confident answers score higher even when they
                  are wrong. Always measure a judge against a small human-labelled set before trusting it, and re-calibrate when you change the judge model or prompt.
                </p>
              </Card>
            </div>
            <Card title="Calibration items">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th>Human</th>
                      <th>Judge</th>
                      <th>Outcome</th>
                      <th className="num">
                        <MetricLabel id="judge_overall">Overall</MetricLabel>
                      </th>
                      <th className="num">Answer length</th>
                      <th>Note / explanation</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.items.map((i) => (
                      <tr key={i.id} className={i.outcome === "FP" || i.outcome === "FN" ? "row-bad" : ""}>
                        <td>
                          <code>{i.id}</code>
                          <div className="small muted truncate">{i.input}</div>
                        </td>
                        <td>
                          <Badge tone={i.human_label === "pass" ? "green" : "red"}>{i.human_label}</Badge>
                        </td>
                        <td>
                          <VerdictBadge passed={i.judge_passed} />
                        </td>
                        <td>
                          <span className={`cm-pill pill-${i.outcome}`}>{i.outcome}</span>
                        </td>
                        <td className="num mono">{pct(i.overall)}</td>
                        <td className="num mono">{i.answer_length}</td>
                        <td className="small">
                          <div>{i.note}</div>
                          <div className="muted">{i.explanation}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}

function Consistency() {
  const [samples, setSamples] = useState(8);
  const [temperature, setTemperature] = useState(0.7);
  const [caseId, setCaseId] = useState("reco-01");
  const dataset = useDataset("ds-travel-reco");
  const run = useApiMutation({
    mutationFn: () => api.post<ConsistencyResult>("/lab/judge/consistency", { case_id: caseId, system_version_id: "travel-v3", samples, temperature, judge: DEFAULT_JUDGE }),
  });
  const r = run.data;
  const data = r?.samples.map((s) => ({ sample: s.sample, overall: Math.round(s.overall * 1000) / 10, passed: s.passed })) ?? [];
  return (
    <div className="stack-lg">
      <Card title="Consistency" subtitle="Ask the same judge the same question several times. At temperature > 0, scores and even verdicts can change.">
        <div className="form-row">
          <Field label="Case">
            <select value={caseId} onChange={(e) => setCaseId(e.target.value)}>
              {(dataset.data?.version.cases ?? [{ id: "reco-01", name: "" }]).map((c) => (
                <option key={c.id as string} value={c.id as string}>
                  {c.id as string} · {c.name as string}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Samples (2–20)" className="field-narrow">
            <input type="number" min={2} max={20} value={samples} onChange={(e) => setSamples(Math.max(2, Math.min(20, Number(e.target.value) || 2)))} />
          </Field>
          <Field label={`Temperature: ${temperature}`} className="field-narrow">
            <input type="range" min={0} max={1} step={0.1} value={temperature} onChange={(e) => setTemperature(Number(e.target.value))} />
          </Field>
          <div className="form-actions-inline">
            <button type="button" className="button primary" onClick={() => run.mutate()} disabled={run.isPending}>
              {run.isPending ? "Sampling…" : "Run consistency test"}
            </button>
          </div>
        </div>
      </Card>
      <div aria-live="polite">
        {run.isPending && <Loading />}
        {r && (
          <div className="stack-lg">
            <div className="kpi-grid">
              <Kpi label="Passes" value={r.stats.pass} tone="green" />
              <Kpi label="Fails" value={r.stats.fail} tone={r.stats.fail ? "red" : undefined} />
              <Kpi label="Mean overall" metric="judge_overall" value={pct(r.stats.mean)} />
              <Kpi label="Std deviation" metric="stdev" value={pct(r.stats.stdev)} />
              <Kpi label="Verdict flips" value={r.stats.verdict_flips ? "Yes" : "No"} tone={r.stats.verdict_flips ? "red" : "green"} note={`${pct(r.stats.agreement_with_majority)} agree with majority`} />
            </div>
            <div className="grid-2-1">
              <Card title="Overall score per sample">
                <div style={{ width: "100%", height: 240 }}>
                  <ResponsiveContainer>
                    <LineChart data={data} margin={{ top: 10, right: 16, left: -10, bottom: 0 }}>
                      <CartesianGrid stroke="#eef1ee" />
                      <XAxis dataKey="sample" tick={{ fontSize: 11 }} label={{ value: "sample", position: "insideBottomRight", offset: -2, fontSize: 11 }} />
                      <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(v) => `${v}%`} />
                      <ReferenceLine y={r.config.threshold * 100} stroke="#c65a51" strokeDasharray="4 4" label={{ value: "threshold", fontSize: 10, fill: "#c65a51" }} />
                      <Line type="monotone" dataKey="overall" stroke="#237b55" strokeWidth={2} dot={{ r: 4 }} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </Card>
              <Card title="Per-criterion range">
                <ul className="range-list">
                  {Object.entries(r.stats.per_criterion).map(([c, v]) => (
                    <li key={c}>
                      <span>{humanize(c)}</span>
                      <span className="mono">
                        {v.min}–{v.max}
                      </span>
                      {v.min !== v.max && <Badge tone="orange">varies</Badge>}
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function JudgeLimitations() {
  return (
    <Card title="Limitations of LLM judges">
      <ul className="bullets">
        <li>
          <strong>Bias:</strong> judges favour long, confident, or self-similar answers (verbosity and self-preference bias) and can be lenient.
        </li>
        <li>
          <strong>Inconsistency:</strong> at temperature &gt; 0 the same answer gets different scores; use temperature 0 or majority voting.
        </li>
        <li>
          <strong>False positives:</strong> a judge that passes bad answers gives a false sense of safety. Check hard constraints (budget, city, grounding) with code.
        </li>
        <li>
          <strong>Calibrate against humans:</strong> keep a small human-labelled set, measure precision/recall of the judge, and re-check after every judge change.
        </li>
      </ul>
    </Card>
  );
}

export default function JudgeLab() {
  const [tab, setTab] = useState("calibration");
  return (
    <div className="stack-lg">
      <Tabs
        ariaLabel="Judge lab"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "single", label: "Single judgement", testId: "judge-tab-single" },
          { id: "calibration", label: "Calibration", testId: "judge-tab-calibration" },
          { id: "consistency", label: "Consistency", testId: "judge-tab-consistency" },
        ]}
      />
      {tab === "single" && <SingleJudgement />}
      {tab === "calibration" && <Calibration />}
      {tab === "consistency" && <Consistency />}
      <Collapsible title="Limitations of LLM judges" defaultOpen={false}>
        <JudgeLimitations />
      </Collapsible>
    </div>
  );
}
