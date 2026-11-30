import { useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api/client";
import { useDatasets } from "../api/queries";
import type { ProductionOverview, PromoteResult, TraceDetail, TraceSummary } from "../api/types";
import { MetricLabel } from "../components/MetricInfo";
import { OutcomeList } from "../components/Outcomes";
import { RecommendationTable, UsageView } from "../components/OutputView";
import SimulateForm from "../components/SimulateForm";
import { useApiMutation, useToast } from "../components/Toast";
import TraceTimeline from "../components/TraceTimeline";
import {
  Alert, Badge, Card, Collapsible, ConfirmButton, Drawer, EmptyState, ErrorState, Field, KeyValue, Kpi, PageHeader, Skeleton, Tabs, VerdictBadge,
} from "../components/ui";
import { date, formatValue, humanize, money, ms, num, pct, time } from "../lib/format";

const WINDOWS = [6, 24, 72, 168];
const FILTERS = ["all", "failed", "negative_feedback", "hallucinated", "sampled", "promoted"];
const VERSION_COLORS = ["#237b55", "#e98d49", "#6b5bd2", "#2a7fb8", "#b5527a", "#8fa198"];
const METRIC_FOR: Record<string, string> = {
  pass_rate: "pass_rate",
  hallucination_rate: "hallucination_rate",
  negative_feedback_rate: "negative_feedback_rate",
  latency_p95_ms: "latency_p95",
};

function fmtMetric(metric: string, value: number | null | undefined): string {
  return metric.endsWith("_ms") ? ms(value) : pct(value);
}

function OfflineVsOnline() {
  return (
    <Collapsible title="Offline vs online evaluation — what changes in production?">
      <div className="grid-2">
        <div>
          <h4>Offline (before release)</h4>
          <ul className="bullets small">
            <li>Curated datasets with reference answers and expected results</li>
            <li>Every case evaluated, with expensive evaluators allowed</li>
            <li>Answers “is this version good enough to ship?”</li>
          </ul>
        </div>
        <div>
          <h4>Online (live traffic)</h4>
          <ul className="bullets small">
            <li>No reference answers: expectations are derived from the request itself</li>
            <li>Only a sample is evaluated; an even smaller sample gets an LLM judge</li>
            <li>User feedback and alerts detect drift, bad deploys, and provider changes</li>
            <li>Failing traces are promoted into offline datasets so the failure can never silently return</li>
          </ul>
        </div>
      </div>
    </Collapsible>
  );
}

function TraceDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const datasets = useDatasets();
  const recoDatasets = (datasets.data ?? []).filter((d) => d.task_type === "recommendation");
  const trace = useQuery({ queryKey: ["production", "trace", id], queryFn: () => api.get<TraceDetail>(`/production/traces/${id}`), enabled: !!id });
  const [comment, setComment] = useState("");
  const [promoting, setPromoting] = useState(false);
  const [datasetId, setDatasetId] = useState("ds-travel-reco");
  const [name, setName] = useState("");
  const [polarity, setPolarity] = useState("positive");
  const [promoted, setPromoted] = useState<PromoteResult | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ["production"] });
  const feedback = useApiMutation({
    mutationFn: (value: "up" | "down") => api.post<TraceDetail>(`/production/traces/${id}/feedback`, { feedback: value, comment: comment || null }),
    onSuccess: () => {
      toast.success("Feedback recorded.");
      refresh();
    },
  });
  const promote = useApiMutation({
    mutationFn: () => api.post<PromoteResult>(`/production/traces/${id}/promote`, { dataset_id: datasetId, name: name || null, polarity }),
    onSuccess: (r) => {
      setPromoted(r);
      setPromoting(false);
      toast.success(`Promoted into ${r.dataset.name} as version ${r.dataset.current_version}.`);
      refresh();
      qc.invalidateQueries({ queryKey: ["datasets"] });
      qc.invalidateQueries({ queryKey: ["dataset", r.dataset.id] });
      qc.invalidateQueries({ queryKey: ["learning-module"] });
    },
  });
  const submitPromote = (e: FormEvent) => {
    e.preventDefault();
    promote.mutate();
  };
  const t = trace.data;
  const close = () => {
    setPromoted(null);
    setPromoting(false);
    setComment("");
    setName("");
    onClose();
  };

  return (
    <Drawer open={!!id} onClose={close} title="Production trace" subtitle={t ? `${date(t.occurred_at)} · ${t.system_version_id} · ${t.provider}/${t.model}` : undefined} testId="trace-drawer" wide>
      {trace.isLoading && <Skeleton lines={8} />}
      {trace.isError && <ErrorState error={trace.error} />}
      {t && (
        <div className="stack-lg">
          <div className="inspector-summary">
            {t.sampled ? <VerdictBadge passed={t.passed} /> : <Badge tone="gray">not sampled</Badge>}
            {t.hallucinated && <Badge tone="red">hallucinated</Badge>}
            {t.feedback && <Badge tone={t.feedback === "up" ? "green" : "red"}>{t.feedback === "up" ? "👍 positive feedback" : "👎 negative feedback"}</Badge>}
            {t.promoted_case_id && <Badge tone="blue">promoted as {t.promoted_case_id}</Badge>}
            <span className="muted">
              {ms(t.latency_ms)} · {num(t.tokens)} tokens · {money(t.cost_usd)}
            </span>
          </div>
          <Card title="User request">
            <div className="input-box">{t.input}</div>
            {t.feedback_comment && (
              <p className="small">
                <span className="muted">User comment:</span> “{t.feedback_comment}”
              </p>
            )}
          </Card>
          <Card title="Recommendations returned">
            <RecommendationTable recommendations={(t.output?.recommendations ?? []) as Record<string, unknown>[]} />
            {t.output?.answer && <div className="answer-box">{String(t.output.answer)}</div>}
          </Card>
          <Card title="Online evaluation" subtitle={t.sampled ? "Cheap guardrail evaluators run on sampled traffic." : "This request was not sampled, so no online evaluators ran."}>
            <Alert tone="blue" title="Online evals have no reference answers">
              Expectations below were derived from the request text itself, so evaluators like “expected results” cannot run here.
            </Alert>
            <KeyValue items={Object.entries(t.derived_expectations).filter(([k]) => k !== "id" && k !== "input").map(([k, v]) => [humanize(k), formatValue(v)])} />
            {t.online_eval.length > 0 && <OutcomeList outcomes={t.online_eval} />}
          </Card>
          <Card title="User feedback">
            <div className="form-row">
              <Field label="Comment (optional)">
                <input value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} placeholder="Why was this good or bad?" />
              </Field>
              <div className="form-actions-inline button-row">
                <button type="button" className="button" onClick={() => feedback.mutate("up")} disabled={feedback.isPending}>
                  👍 Helpful
                </button>
                <button type="button" className="button danger" onClick={() => feedback.mutate("down")} disabled={feedback.isPending}>
                  👎 Not helpful
                </button>
              </div>
            </div>
          </Card>
          <Card title="Promote to dataset" subtitle="Turn this production failure into an offline regression case so it can never silently return.">
            {promoted ? (
              <Alert tone="green" title={`Added case ${String(promoted.case.id)} to ${promoted.dataset.name}`}>
                A new immutable version <strong>v{promoted.dataset.current_version}</strong> was created. <Link to={`/datasets/${promoted.dataset.id}`}>Open the dataset →</Link>
              </Alert>
            ) : t.promoted_case_id ? (
              <p className="muted">
                Already promoted as <code>{t.promoted_case_id}</code> into <Link to={`/datasets/${t.promoted_dataset_id}`}>{t.promoted_dataset_id}</Link>.
              </p>
            ) : promoting ? (
              <form className="form-row" onSubmit={submitPromote}>
                <Field label="Dataset (recommendation only)">
                  <select value={datasetId} onChange={(e) => setDatasetId(e.target.value)}>
                    {recoDatasets.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} (v{d.current_version})
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Case name">
                  <input value={name} onChange={(e) => setName(e.target.value)} placeholder={`Production: ${t.input.slice(0, 40)}`} maxLength={160} />
                </Field>
                <Field label="Polarity" className="field-narrow">
                  <select value={polarity} onChange={(e) => setPolarity(e.target.value)}>
                    <option value="positive">positive</option>
                    <option value="negative">negative</option>
                  </select>
                </Field>
                <div className="form-actions-inline button-row">
                  <button type="submit" className="button primary" data-testid="promote-submit" disabled={promote.isPending}>
                    {promote.isPending ? "Promoting…" : "Add to dataset"}
                  </button>
                  <button type="button" className="button" onClick={() => setPromoting(false)}>
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <button type="button" className="button primary" onClick={() => setPromoting(true)} data-testid="promote-trace">
                ⇪ Promote this trace
              </button>
            )}
          </Card>
          <Card title="Usage">
            <UsageView usage={t.trace?.usage} />
          </Card>
          <Card title="Spans">
            <TraceTimeline spans={t.trace?.spans ?? []} traceId={t.trace?.trace_id} />
          </Card>
        </div>
      )}
    </Drawer>
  );
}

function Charts({ o }: { o: ProductionOverview }) {
  const versions = useMemo(() => Array.from(new Set(o.trend.flatMap((t) => Object.keys(t.by_version)))), [o.trend]);
  const data = o.trend.map((t) => ({
    t: time(t.start),
    pass_rate: t.pass_rate == null ? null : Math.round(t.pass_rate * 1000) / 10,
    hallucination_rate: t.hallucination_rate == null ? null : Math.round(t.hallucination_rate * 1000) / 10,
    p95: t.latency_p95_ms,
    ...Object.fromEntries(versions.map((v) => [v, t.by_version[v] ?? 0])),
  }));
  return (
    <div className="grid-2">
      <Card title="Quality over time" subtitle={`Sampled requests per ${o.bucket_hours} h bucket. Gaps = no sampled traffic.`}>
        <div style={{ width: "100%", height: 230 }}>
          <ResponsiveContainer>
            <LineChart data={data} margin={{ top: 8, right: 12, left: -14, bottom: 0 }}>
              <CartesianGrid stroke="#eef1ee" />
              <XAxis dataKey="t" tick={{ fontSize: 10 }} minTickGap={20} />
              <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 10 }} />
              <Tooltip formatter={(v) => `${v}%`} />
              <Legend />
              <ReferenceLine y={80} stroke="#237b55" strokeDasharray="3 3" />
              <Line type="monotone" dataKey="pass_rate" name="Pass rate" stroke="#237b55" strokeWidth={2} dot={false} connectNulls />
              <Line type="monotone" dataKey="hallucination_rate" name="Hallucination rate" stroke="#c65a51" strokeWidth={2} dot={false} connectNulls />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </Card>
      <Card title="Requests by system version" subtitle="A version switch here often explains a quality change (e.g. a bad deploy).">
        <div style={{ width: "100%", height: 230 }}>
          <ResponsiveContainer>
            <BarChart data={data} margin={{ top: 8, right: 12, left: -14, bottom: 0 }}>
              <CartesianGrid stroke="#eef1ee" vertical={false} />
              <XAxis dataKey="t" tick={{ fontSize: 10 }} minTickGap={20} />
              <YAxis allowDecimals={false} tick={{ fontSize: 10 }} />
              <Tooltip />
              <Legend />
              {versions.map((v, i) => (
                <Bar key={v} dataKey={v} stackId="v" fill={VERSION_COLORS[i % VERSION_COLORS.length]} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>
      <Card title={<MetricLabel id="latency_p95">Latency p95</MetricLabel>} subtitle="Modeled for simulated providers. Alert threshold: 1.2 s.">
        <div style={{ width: "100%", height: 200 }}>
          <ResponsiveContainer>
            <AreaChart data={data} margin={{ top: 8, right: 12, left: -6, bottom: 0 }}>
              <CartesianGrid stroke="#eef1ee" />
              <XAxis dataKey="t" tick={{ fontSize: 10 }} minTickGap={20} />
              <YAxis unit="ms" tick={{ fontSize: 10 }} />
              <Tooltip formatter={(v) => `${v} ms`} />
              <ReferenceLine y={1200} stroke="#e98d49" strokeDasharray="4 4" />
              <Area type="monotone" dataKey="p95" name="p95" stroke="#6b5bd2" fill="#ece9fb" connectNulls />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </Card>
      <Card title="Evaluation pipeline" subtitle="How production traffic flows into evaluation and back into datasets.">
        <ol className="funnel">
          {o.pipeline.map((p) => {
            const max = Math.max(1, o.pipeline[0]?.count ?? 1);
            return (
              <li key={p.stage}>
                <div className="funnel-head">
                  <strong>{p.label}</strong>
                  <span className="mono">{p.count}</span>
                </div>
                <div className="funnel-bar">
                  <span style={{ width: `${Math.max(2, (p.count / max) * 100)}%` }} />
                </div>
                <span className="small muted">{p.description}</span>
              </li>
            );
          })}
        </ol>
      </Card>
    </div>
  );
}

export default function Production() {
  const qc = useQueryClient();
  const toast = useToast();
  const [hours, setHours] = useState(24);
  const [filter, setFilter] = useState("all");
  const [openTrace, setOpenTrace] = useState<string | null>(null);
  const [visible, setVisible] = useState(25);
  const overview = useQuery({ queryKey: ["production", "overview", hours], queryFn: () => api.get<ProductionOverview>(`/production/overview?hours=${hours}`) });
  const traces = useQuery({ queryKey: ["production", "traces", filter], queryFn: () => api.get<TraceSummary[]>(`/production/traces?filter=${filter}&limit=200`) });
  const reset = useApiMutation({
    mutationFn: () => api.del<{ deleted: number }>("/production/traces"),
    onSuccess: (r) => {
      toast.success(`Deleted ${r.deleted} traces.`);
      qc.invalidateQueries({ queryKey: ["production"] });
    },
  });
  const o = overview.data;
  const totals = o?.totals;

  return (
    <div className="stack-lg">
      <PageHeader
        eyebrow="Production monitoring"
        title="Online evaluation on live traffic"
        subtitle="Simulate traffic, sample it for online evaluators, watch trends and alerts, collect feedback, and promote failures into datasets."
        actions={
          <ConfirmButton onConfirm={() => reset.mutate()} confirmText="Delete all production traces?" disabled={reset.isPending}>
            Reset traffic
          </ConfirmButton>
        }
      />
      <OfflineVsOnline />
      <Card title="Simulate traffic">
        <SimulateForm scenarios={o?.scenarios} />
      </Card>

      <div className="row-between wrap">
        <div className="segmented" role="group" aria-label="Time window">
          {WINDOWS.map((h) => (
            <button key={h} type="button" className={hours === h ? "active" : ""} onClick={() => setHours(h)} aria-pressed={hours === h}>
              {h < 48 ? `${h} h` : `${h / 24} d`}
            </button>
          ))}
        </div>
        {o && <span className="muted small">Alerts evaluate the most recent {o.recent.window_hours} h of the window.</span>}
      </div>

      {overview.isError && <ErrorState error={overview.error} retry={() => overview.refetch()} />}
      {!o ? (
        <Skeleton lines={4} />
      ) : (
        <>
          <div className="kpi-grid">
            <Kpi label="Requests" metric="requests" value={num(totals!.requests)} />
            <Kpi label="Sampled" metric="sampled" value={num(totals!.sampled)} note={totals!.requests ? pct(totals!.sampled / totals!.requests) : undefined} />
            <Kpi label="Pass rate" metric="pass_rate" value={pct(totals!.pass_rate)} note={`last ${o.recent.window_hours} h: ${pct(o.recent.pass_rate)}`} />
            <Kpi label="Hallucination rate" metric="hallucination_rate" value={pct(totals!.hallucination_rate)} note={`last ${o.recent.window_hours} h: ${pct(o.recent.hallucination_rate)}`} tone={(o.recent.hallucination_rate ?? 0) > 0.05 ? "red" : undefined} />
            <Kpi label="Negative feedback" metric="negative_feedback_rate" value={pct(totals!.negative_feedback_rate)} note={`${totals!.feedback_count} feedback events`} />
            <Kpi label="Latency p95" metric="latency_p95" value={ms(totals!.latency_p95_ms)} note="modeled" />
            <Kpi label="Cost" metric="cost" value={money(totals!.cost_usd)} />
          </div>

          <Card title={`Alerts (${o.alerts.length})`} subtitle="Rules fire on the most recent part of the window, with a minimum sample size.">
            <div data-testid="alerts-list" aria-live="polite">
              {o.alerts.length === 0 ? (
                <EmptyState icon="✓" title="No active alerts" body={totals!.requests ? "All alert rules are within thresholds." : "Simulate traffic to start monitoring."} />
              ) : (
                <ul className="alert-list">
                  {o.alerts.map((a) => (
                    <li key={a.id} className={`alert-item sev-${a.severity}`} data-testid={`alert-${a.id}`}>
                      <div className="alert-item-head">
                        <Badge tone={a.severity === "critical" ? "red" : "orange"}>{a.severity}</Badge>
                        <strong>{a.title}</strong>
                        <span className="mono">
                          <MetricLabel id={METRIC_FOR[a.metric] ?? a.metric}>{humanize(a.metric)}</MetricLabel> {fmtMetric(a.metric, a.value)} {a.operator}{" "}
                          {fmtMetric(a.metric, a.threshold)}
                        </span>
                        <span className="muted small">
                          last {a.window_hours} h · {a.samples} samples
                        </span>
                      </div>
                      <p className="small">{a.explanation}</p>
                      <p className="small">
                        <strong>Recommended action:</strong> {a.action}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <Collapsible title="Alert rules">
              <div className="table-wrap">
                <table className="table compact">
                  <thead>
                    <tr>
                      <th>Rule</th>
                      <th>Condition</th>
                      <th>Severity</th>
                      <th className="num">Min samples</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {o.alert_rules.map((r) => (
                      <tr key={r.id}>
                        <td>{r.title}</td>
                        <td className="mono small">
                          {r.metric} {r.operator} {fmtMetric(r.metric, r.threshold)}
                        </td>
                        <td>
                          <Badge tone={r.severity === "critical" ? "red" : "orange"}>{r.severity}</Badge>
                        </td>
                        <td className="num mono">{r.min_samples}</td>
                        <td className="small">{r.action}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Collapsible>
          </Card>

          {o.trend.length > 0 && <Charts o={o} />}

          {o.versions.length > 0 && (
            <Card title="Model versions in production">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>System version</th>
                      <th>Provider / model</th>
                      <th className="num">Requests</th>
                      <th className="num">
                        <MetricLabel id="pass_rate" />
                      </th>
                      <th className="num">
                        <MetricLabel id="hallucination_rate">Hallucinations</MetricLabel>
                      </th>
                      <th className="num">
                        <MetricLabel id="latency_p95">p95</MetricLabel>
                      </th>
                      <th className="num">
                        <MetricLabel id="cost" />
                      </th>
                      <th>Seen</th>
                    </tr>
                  </thead>
                  <tbody>
                    {o.versions.map((v) => (
                      <tr key={v.system_version_id}>
                        <td className="mono">{v.system_version_id}</td>
                        <td className="small">
                          {v.provider}/{v.model}
                        </td>
                        <td className="num mono">{v.requests}</td>
                        <td className="num mono">{pct(v.pass_rate)}</td>
                        <td className="num mono">{pct(v.hallucination_rate)}</td>
                        <td className="num mono">{ms(v.latency_p95_ms)}</td>
                        <td className="num mono">{money(v.cost_usd)}</td>
                        <td className="small muted">
                          {date(v.first_seen)} → {date(v.last_seen)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}

      <Card title="Traces" subtitle="Click a trace to inspect it, leave feedback, or promote it into a dataset.">
        <Tabs ariaLabel="Trace filter" value={filter} onChange={(f) => (setFilter(f), setVisible(25))} tabs={FILTERS.map((f) => ({ id: f, label: humanize(f), testId: `trace-filter-${f}` }))} />
        {traces.isLoading && <Skeleton lines={5} />}
        {traces.isError && <ErrorState error={traces.error} />}
        {traces.data && traces.data.length === 0 && <EmptyState title="No traces" body={filter === "all" ? "Simulate traffic above." : "No traces match this filter."} />}
        {traces.data && traces.data.length > 0 && (
          <div className="table-wrap">
            <table className="table hover">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Request</th>
                  <th>Version</th>
                  <th>Online eval</th>
                  <th>Feedback</th>
                  <th className="num">Latency</th>
                  <th>Hotels</th>
                </tr>
              </thead>
              <tbody>
                {traces.data.slice(0, visible).map((t) => (
                  <tr
                    key={t.id}
                    className="clickable"
                    data-testid="trace-row"
                    tabIndex={0}
                    onClick={() => setOpenTrace(t.id)}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpenTrace(t.id))}
                  >
                    <td className="small muted nowrap">{date(t.occurred_at)}</td>
                    <td className="truncate-cell">{t.input}</td>
                    <td className="mono small">{t.system_version_id}</td>
                    <td>
                      {t.sampled ? <VerdictBadge passed={t.passed} /> : <span className="muted small">not sampled</span>}
                      {t.hallucinated && <Badge tone="red" className="ml">halluc.</Badge>}
                      {t.promoted_case_id && <Badge tone="blue" className="ml">promoted</Badge>}
                    </td>
                    <td>{t.feedback ? (t.feedback === "up" ? "👍" : "👎") : <span className="muted">—</span>}</td>
                    <td className="num mono">{ms(t.latency_ms)}</td>
                    <td className="mono small">{t.recommendations.join(", ") || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {traces.data && traces.data.length > visible && (
          <div className="row-between wrap" style={{ marginTop: 10 }}>
            <span className="muted small">
              Showing {visible} of {traces.data.length} traces
            </span>
            <button type="button" className="button small" onClick={() => setVisible((v) => v + 25)}>
              Show 25 more
            </button>
          </div>
        )}
      </Card>
      <TraceDrawer key={openTrace ?? "none"} id={openTrace} onClose={() => setOpenTrace(null)} />
    </div>
  );
}
