import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { Comparison, ComparisonCase, PerfItem } from "../api/types";
import { humanize, money, ms, num, pct, pp, score } from "../lib/format";
import { MetricLabel } from "./MetricInfo";
import { Alert, Badge, Card, EmptyState, ProgressBar, StatusBadge, Tags, VerdictBadge, type Tone } from "./ui";

const VERDICTS: Record<string, { tone: Tone; icon: string; title: string }> = {
  improved: { tone: "green", icon: "▲", title: "Improved" },
  regressed: { tone: "red", icon: "▼", title: "Regressed" },
  mixed: { tone: "orange", icon: "◆", title: "Mixed" },
  unchanged: { tone: "gray", icon: "＝", title: "Unchanged" },
};

const CHANGE_TONES: Record<string, Tone> = {
  fixed: "green",
  regressed: "red",
  still_passing: "neutral",
  still_failing: "orange",
  errored: "orange",
  added: "blue",
  removed: "gray",
};

const METRIC_IDS: Record<string, string> = {
  pass_rate: "pass_rate",
  avg_score: "avg_score",
  accuracy: "accuracy",
  hallucination_rate: "hallucination_rate",
  relevance: "relevance",
  faithfulness: "faithfulness",
  error_rate: "error_rate",
  precision_at_k: "precision_at_k",
  recall_at_k: "recall_at_k",
  mrr: "mrr",
};

function deltaTone(delta: number | null | undefined, better: "higher" | "lower"): string {
  if (!delta) return "delta-flat";
  const good = better === "higher" ? delta > 0 : delta < 0;
  return good ? "delta-good" : "delta-bad";
}

export function PendingComparison({ comparison }: { comparison: Comparison }) {
  return (
    <Card title="Running both versions…" subtitle="The comparison is computed when both runs finish.">
      <div className="grid-2">
        {[
          ["Baseline", comparison.baseline],
          ["Candidate", comparison.candidate],
        ].map(([label, run]) => {
          const r = run as Comparison["baseline"];
          return (
            <div key={label as string} className="pending-run">
              <div className="row-between">
                <strong>
                  {label as string}: {r.system.name}
                </strong>
                <StatusBadge status={r.status} />
              </div>
              <ProgressBar value={r.progress.completed} max={r.progress.total || 1} tone="blue" label={`${label} progress`} />
              <span className="muted small">
                {r.progress.completed}/{r.progress.total} cases · <Link to={`/experiments/${r.id}`}>open run</Link>
              </span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function PerfRow({ label, metric, item, format, kind }: { label: string; metric: string; item: PerfItem; format: (v: number | null | undefined) => string; kind?: string }) {
  return (
    <tr>
      <td>
        <MetricLabel id={metric}>{label}</MetricLabel> {kind && <Badge tone="gray">{kind}</Badge>}
      </td>
      <td className="num mono">{format(item.baseline)}</td>
      <td className="num mono">{format(item.candidate)}</td>
      <td className={`num mono ${deltaTone(item.delta, "lower")}`}>
        {item.delta == null ? "—" : `${item.delta > 0 ? "+" : item.delta < 0 ? "−" : ""}${format(Math.abs(item.delta))}`}
      </td>
      <td className={`num mono ${deltaTone(item.relative, "lower")}`}>{item.relative == null ? "—" : `${item.relative > 0 ? "+" : ""}${(item.relative * 100).toFixed(0)}%`}</td>
    </tr>
  );
}

function CaseDiffRow({ c }: { c: ComparisonCase }) {
  const [open, setOpen] = useState(false);
  return (
    <Fragment>
      <tr className={`clickable change-${c.change}`} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <td>
          <button type="button" className="expander" aria-label={open ? "Collapse" : "Expand"} onClick={(e) => (e.stopPropagation(), setOpen((v) => !v))}>
            {open ? "▾" : "▸"}
          </button>
        </td>
        <td>
          <strong>{c.name ?? c.case_id}</strong>
          <div className="muted small truncate">{c.input}</div>
        </td>
        <td>
          <Tags tags={c.tags} />
        </td>
        <td>
          <Badge tone={CHANGE_TONES[c.change]}>{humanize(c.change)}</Badge>
        </td>
        <td>{c.before ? <VerdictBadge passed={c.before.status === "error" ? null : c.before.passed} kind={c.before.status === "error" ? "error" : undefined} /> : "—"}</td>
        <td>{c.after ? <VerdictBadge passed={c.after.status === "error" ? null : c.after.passed} kind={c.after.status === "error" ? "error" : undefined} /> : "—"}</td>
        <td className="num mono">
          {score(c.before?.score)} → {score(c.after?.score)}
        </td>
        <td className="num mono">{c.evaluator_flips.length}</td>
      </tr>
      {open && (
        <tr className="expanded-row">
          <td />
          <td colSpan={7}>
            {c.evaluator_flips.length === 0 ? (
              <p className="muted small">No evaluator changed its verdict for this case.</p>
            ) : (
              <table className="table compact flips">
                <thead>
                  <tr>
                    <th>Evaluator</th>
                    <th>Baseline</th>
                    <th>Candidate</th>
                  </tr>
                </thead>
                <tbody>
                  {c.evaluator_flips.map((f) => (
                    <tr key={f.evaluator_id}>
                      <td>
                        <strong>{f.name}</strong>
                        <div className="muted small mono">{f.evaluator_id}</div>
                      </td>
                      <td>
                        <VerdictBadge passed={f.before} labels={{ na: "N/A" }} />
                        <div className="small">{f.before_explanation ?? <span className="muted">not applicable</span>}</div>
                      </td>
                      <td>
                        <VerdictBadge passed={f.after} labels={{ na: "N/A" }} />
                        <div className="small">{f.after_explanation ?? <span className="muted">not applicable</span>}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </td>
        </tr>
      )}
    </Fragment>
  );
}

export default function ComparisonView({ comparison }: { comparison: Comparison }) {
  const [filter, setFilter] = useState<string>("all");
  if (comparison.status !== "ready") return <PendingComparison comparison={comparison} />;
  const verdict = comparison.verdict ?? "unchanged";
  const meta = VERDICTS[verdict];
  const counts = comparison.counts!;
  const cases = comparison.cases ?? [];
  const shown = filter === "all" ? cases : cases.filter((c) => c.change === filter);
  const perf = comparison.performance!;
  const evalData = (comparison.evaluator_deltas ?? []).map((e) => ({
    name: e.name,
    baseline: e.baseline == null ? null : Math.round(e.baseline * 1000) / 10,
    candidate: e.candidate == null ? null : Math.round(e.candidate * 1000) / 10,
  }));
  const { baseline, candidate } = comparison;

  return (
    <div className="stack-lg comparison" aria-live="polite">
      <div className={`verdict-banner verdict-${meta.tone}`} data-testid="comparison-verdict" data-verdict={verdict}>
        <div className="verdict-icon-lg" aria-hidden>
          {meta.icon}
        </div>
        <div>
          <div className="eyebrow">Verdict</div>
          <h2>
            {meta.title} <span className="verdict-raw">({verdict})</span>
          </h2>
          <p>{comparison.summary}</p>
          <p className="verdict-reco">
            <strong>Recommendation:</strong> {comparison.recommendation}
          </p>
        </div>
      </div>

      <div className="compare-runs">
        <div>
          <span className="eyebrow">Baseline</span>
          <Link to={`/experiments/${baseline.id}`}>
            <strong>{baseline.system.name}</strong>
          </Link>
          <span className="muted small">
            {baseline.dataset.name} v{baseline.dataset.version} · {baseline.evaluator_config.name} v{baseline.evaluator_config.version} · failure {baseline.failure_mode}
          </span>
        </div>
        <div className="compare-arrow" aria-hidden>
          →
        </div>
        <div>
          <span className="eyebrow">Candidate</span>
          <Link to={`/experiments/${candidate.id}`}>
            <strong>{candidate.system.name}</strong>
          </Link>
          <span className="muted small">
            {candidate.dataset.name} v{candidate.dataset.version} · {candidate.evaluator_config.name} v{candidate.evaluator_config.version} · failure {candidate.failure_mode}
          </span>
        </div>
      </div>

      {comparison.warnings && comparison.warnings.length > 0 && (
        <Alert tone="orange" title="Comparability warnings">
          <ul className="bullets">
            {comparison.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Alert>
      )}

      <div className="count-grid">
        <div className="count-card count-green">
          <span className="count-label">Fixed</span>
          <span className="count-value" data-testid="comparison-fixed-count">
            {counts.fixed}
          </span>
          <span className="count-note">failed before, pass now</span>
        </div>
        <div className="count-card count-red">
          <span className="count-label">Regressed</span>
          <span className="count-value" data-testid="comparison-regressed-count">
            {counts.regressed}
          </span>
          <span className="count-note">passed before, fail now</span>
        </div>
        <div className="count-card">
          <span className="count-label">Still passing</span>
          <span className="count-value">{counts.still_passing}</span>
        </div>
        <div className="count-card count-orange">
          <span className="count-label">Still failing</span>
          <span className="count-value">{counts.still_failing}</span>
        </div>
        <div className="count-card">
          <span className="count-label">Errored</span>
          <span className="count-value">{counts.errored}</span>
        </div>
      </div>

      <div className="grid-2">
        <Card title="Metric deltas" subtitle="Green = moved in the better direction for that metric.">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th className="num">Baseline</th>
                  <th className="num">Candidate</th>
                  <th className="num">Δ</th>
                </tr>
              </thead>
              <tbody>
                {(comparison.metric_deltas ?? []).map((m) => {
                  const fmt = m.id === "avg_score" || m.id === "mrr" ? score : pct;
                  return (
                    <tr key={m.id}>
                      <td>
                        <MetricLabel id={METRIC_IDS[m.id] ?? m.id}>{m.label}</MetricLabel>
                        <span className="muted small"> ({m.better} is better)</span>
                      </td>
                      <td className="num mono">{fmt(m.baseline)}</td>
                      <td className="num mono">{fmt(m.candidate)}</td>
                      <td className={`num mono ${deltaTone(m.delta, m.better)}`}>{fmt === pct ? pp(m.delta) : m.delta == null ? "—" : `${m.delta > 0 ? "+" : ""}${m.delta.toFixed(3)}`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
        <Card title="Performance & cost" subtitle={`Latency is ${perf.latency_kind} (${perf.latency_kind === "modeled" ? "simulated providers" : "real wall-clock"}). Lower is better.`}>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th className="num">Baseline</th>
                  <th className="num">Candidate</th>
                  <th className="num">Δ</th>
                  <th className="num">Relative</th>
                </tr>
              </thead>
              <tbody>
                <PerfRow label="Latency avg" metric="latency_avg" item={perf.latency_avg_ms} format={ms} kind={perf.latency_kind} />
                <PerfRow label="Latency p95" metric="latency_p95" item={perf.latency_p95_ms} format={ms} kind={perf.latency_kind} />
                <PerfRow label="Cost" metric="cost" item={perf.cost_usd} format={money} />
                <PerfRow label="Cost per case" metric="cost_per_case" item={perf.cost_per_case_usd} format={money} />
                <PerfRow label="Tokens" metric="tokens" item={perf.tokens} format={(v) => num(v)} />
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <Card title="Evaluator pass rates" subtitle="Where the change helped and where it hurt. Regressions/fixes count per-case verdict flips.">
        <div className="grid-2-1">
          <div style={{ width: "100%", height: Math.max(220, evalData.length * 34 + 60) }}>
            <ResponsiveContainer>
              <BarChart data={evalData} layout="vertical" margin={{ left: 8, right: 16, top: 4, bottom: 4 }}>
                <CartesianGrid horizontal={false} stroke="#eef1ee" />
                <XAxis type="number" domain={[0, 100]} unit="%" tick={{ fontSize: 11 }} />
                <YAxis type="category" dataKey="name" width={170} tick={{ fontSize: 11 }} />
                <Tooltip formatter={(v) => `${v}%`} />
                <Legend />
                <Bar dataKey="baseline" name="Baseline" fill="#b9c4bd" barSize={10} radius={[0, 3, 3, 0]} />
                <Bar dataKey="candidate" name="Candidate" fill="#237b55" barSize={10} radius={[0, 3, 3, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="table-wrap">
            <table className="table compact">
              <thead>
                <tr>
                  <th>Evaluator</th>
                  <th className="num">
                    <MetricLabel id="pass_rate">Δ pass rate</MetricLabel>
                  </th>
                  <th className="num">Fixes</th>
                  <th className="num">Regr.</th>
                </tr>
              </thead>
              <tbody>
                {(comparison.evaluator_deltas ?? []).map((e) => (
                  <tr key={e.evaluator_id} className={e.regressions ? "row-bad" : ""}>
                    <td>{e.name}</td>
                    <td className={`num mono ${deltaTone(e.delta, "higher")}`}>{pp(e.delta)}</td>
                    <td className="num mono text-green">{e.fixes || "·"}</td>
                    <td className="num mono text-red">{e.regressions || "·"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Card>

      <Card
        title="Case-by-case diff"
        subtitle="Expand a case to see which evaluators flipped and why."
        actions={
          <div className="segmented" role="group" aria-label="Filter by change">
            {["all", "regressed", "fixed", "still_failing", "still_passing", "errored"].map((f) => (
              <button key={f} type="button" className={filter === f ? "active" : ""} onClick={() => setFilter(f)} aria-pressed={filter === f}>
                {humanize(f)} <span className="muted">{f === "all" ? cases.length : cases.filter((c) => c.change === f).length}</span>
              </button>
            ))}
          </div>
        }
      >
        {shown.length === 0 ? (
          <EmptyState title="No cases with this change type" />
        ) : (
          <div className="table-wrap">
            <table className="table hover">
              <thead>
                <tr>
                  <th aria-label="Expand" />
                  <th>Case</th>
                  <th>Tags</th>
                  <th>Change</th>
                  <th>Baseline</th>
                  <th>Candidate</th>
                  <th className="num">Score</th>
                  <th className="num">Flips</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((c) => (
                  <CaseDiffRow key={c.case_id} c={c} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
