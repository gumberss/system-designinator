import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api/client";
import { keys, useRun } from "../api/queries";
import { isTerminal, type CaseResult, type RunDetail as RunDetailType, type RunSummary } from "../api/types";
import { date, humanize, money, ms, num, pct, score, shortHash } from "../lib/format";
import CaseInspector from "./CaseInspector";
import ConfusionMatrix from "./ConfusionMatrix";
import { MetricLabel } from "./MetricInfo";
import { useApiMutation, useToast } from "./Toast";
import {
  Alert, Badge, Card, Collapsible, Drawer, EmptyState, ErrorState, JsonView, KeyValue, Kpi, ProgressBar, Skeleton, StatusBadge, Tags, VerdictBadge,
} from "./ui";

type CaseFilter = "all" | "passed" | "failed" | "errored";

function latencyKind(run: RunSummary): string {
  return run.system.provider === "simulated" ? "modeled" : "measured";
}

export function RunActions({ run }: { run: RunSummary }) {
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = () => {
    qc.invalidateQueries({ queryKey: keys.run(run.id) });
    qc.invalidateQueries({ queryKey: ["runs"] });
  };
  const cancel = useApiMutation({
    mutationFn: () => api.post<RunSummary>(`/runs/${run.id}/cancel`),
    onSuccess: () => {
      toast.info("Cancellation requested.");
      refresh();
    },
  });
  const retry = useApiMutation({
    mutationFn: () => api.post<RunSummary>(`/runs/${run.id}/retry`),
    onSuccess: () => {
      toast.success("Run re-queued. Completed cases are kept; only errored or missing cases run again.");
      refresh();
    },
  });
  return (
    <div className="button-row">
      {(run.status === "queued" || run.status === "running") && (
        <button type="button" className="button danger" onClick={() => cancel.mutate()} disabled={cancel.isPending || run.cancel_requested}>
          {run.cancel_requested ? "Cancelling…" : "Cancel run"}
        </button>
      )}
      {(run.status === "failed" || run.status === "cancelled" || run.status === "completed_with_errors") && (
        <button type="button" className="button" onClick={() => retry.mutate()} disabled={retry.isPending}>
          ↻ Retry
        </button>
      )}
    </div>
  );
}

function RunHeader({ run, showLink }: { run: RunSummary; showLink?: boolean }) {
  return (
    <div className="run-header">
      <div className="run-title">
        <StatusBadge status={run.status} testId="run-status" />
        <h2>
          {run.label || run.system.name}
          {showLink && (
            <Link to={`/experiments/${run.id}`} className="text-link small" style={{ marginLeft: 10 }}>
              Open full page →
            </Link>
          )}
        </h2>
        <RunActions run={run} />
      </div>
      <div className="run-meta">
        <span>
          <span className="muted">System</span> {run.system.name} <code className="small">{run.system.provider}/{run.system.model}</code>
        </span>
        <span>
          <span className="muted">Dataset</span> <Link to={`/datasets/${run.dataset.id}`}>{run.dataset.name}</Link> v{run.dataset.version}
        </span>
        <span>
          <span className="muted">Evaluators</span> {run.evaluator_config.name} v{run.evaluator_config.version}
        </span>
        <span>
          <span className="muted">Failure</span>{" "}
          <Badge tone={run.failure_mode === "none" ? "gray" : "red"}>{run.failure_mode}</Badge>
        </span>
        <span>
          <span className="muted">Created</span> {date(run.created_at)}
        </span>
        <span>
          <span className="muted">Duration</span> {ms(run.duration_ms)}
        </span>
        <code className="muted small">{run.id}</code>
      </div>
    </div>
  );
}

function RunKpis({ run }: { run: RunSummary }) {
  const m = run.metrics;
  const kind = latencyKind(run);
  const r = m.retrieval;
  return (
    <div className="kpi-grid">
      <Kpi label="Pass rate" metric="pass_rate" value={pct(m.pass_rate)} valueTestId="run-pass-rate" note={`${m.passed ?? 0} of ${(m.passed ?? 0) + (m.failed ?? 0)} cases`}
        tone={m.pass_rate == null ? undefined : m.pass_rate >= 0.8 ? "green" : m.pass_rate >= 0.5 ? "orange" : "red"} />
      <Kpi label="Avg score" metric="avg_score" value={score(m.avg_score)} />
      <Kpi label="Accuracy" metric="accuracy" value={pct(m.accuracy)} note="vs reference answers" />
      <Kpi label="Hallucination rate" metric="hallucination_rate" value={pct(m.hallucination_rate)} tone={m.hallucination_rate ? "red" : undefined} />
      {m.relevance != null && <Kpi label="Relevance" metric="relevance" value={pct(m.relevance)} />}
      {m.faithfulness != null && <Kpi label="Faithfulness" metric="faithfulness" value={pct(m.faithfulness)} />}
      {r?.precision_at_k != null && <Kpi label="Precision@K" metric="precision_at_k" value={pct(r.precision_at_k)} />}
      {r?.recall_at_k != null && <Kpi label="Recall@K" metric="recall_at_k" value={pct(r.recall_at_k)} />}
      {r?.mrr != null && <Kpi label="MRR" metric="mrr" value={score(r.mrr)} />}
      <Kpi label="Latency avg" metric="latency_avg" value={ms(m.latency_ms?.avg)} note={kind} />
      <Kpi label="Latency p95" metric="latency_p95" value={ms(m.latency_ms?.p95)} note={kind} />
      <Kpi label="Cost" metric="cost" value={money(m.cost_usd)} note={`${money(m.cost_per_case_usd)} per case`} />
      <Kpi label="Tokens" metric="tokens" value={num(m.tokens)} />
      <Kpi label="Retries" metric="retries" value={num(m.retries ?? 0)} tone={m.retries ? "orange" : undefined} />
      <Kpi label="Errors" metric="error_rate" value={num(m.errored ?? 0)} note={`error rate ${pct(m.error_rate)}`} tone={m.errored ? "orange" : undefined} />
    </div>
  );
}

function EvaluatorChart({ run }: { run: RunSummary }) {
  const data = Object.entries(run.metrics.evaluators ?? {})
    .filter(([, e]) => e.pass_rate !== null)
    .map(([id, e]) => ({ id, name: e.name, pass_rate: Math.round((e.pass_rate ?? 0) * 1000) / 10, applicable: e.applicable, failed: e.failed }));
  if (!data.length) return <p className="muted">No evaluator results yet.</p>;
  return (
    <div style={{ width: "100%", height: Math.max(160, data.length * 30 + 40) }}>
      <ResponsiveContainer>
        <BarChart data={data} layout="vertical" margin={{ left: 8, right: 24, top: 4, bottom: 4 }}>
          <CartesianGrid horizontal={false} stroke="#eef1ee" />
          <XAxis type="number" domain={[0, 100]} unit="%" tick={{ fontSize: 11 }} />
          <YAxis type="category" dataKey="name" width={190} tick={{ fontSize: 11 }} />
          <Tooltip formatter={(v) => [`${v}%`, "Pass rate"]} labelFormatter={(l, p) => `${l} · ${p?.[0]?.payload?.applicable ?? 0} applicable cases`} />
          <Bar dataKey="pass_rate" radius={[0, 4, 4, 0]} barSize={16}>
            {data.map((d) => (
              <Cell key={d.id} fill={d.pass_rate >= 80 ? "#237b55" : d.pass_rate >= 50 ? "#e98d49" : "#c65a51"} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function CasesTable({ run, onOpen }: { run: RunDetailType; onOpen: (r: CaseResult) => void }) {
  const [filter, setFilter] = useState<CaseFilter>("all");
  const [tag, setTag] = useState("");
  const tags = useMemo(() => Array.from(new Set(run.results.flatMap((r) => (r.case?.tags as string[] | undefined) ?? []))).sort(), [run.results]);
  const rows = run.results.filter((r) => {
    if (filter === "passed" && !(r.status === "completed" && r.passed)) return false;
    if (filter === "failed" && !(r.status === "completed" && r.passed === false)) return false;
    if (filter === "errored" && r.status !== "error") return false;
    if (tag && !((r.case?.tags as string[] | undefined) ?? []).includes(tag)) return false;
    return true;
  });
  const count = (f: CaseFilter) =>
    run.results.filter((r) => (f === "all" ? true : f === "passed" ? r.passed && r.status === "completed" : f === "failed" ? r.passed === false && r.status === "completed" : r.status === "error")).length;

  return (
    <Card
      title={`Cases (${run.results.length}/${run.progress.total})`}
      subtitle="Click a case to inspect its output, evaluator outcomes, judge reasoning, and trace."
      actions={
        <div className="filters">
          <div className="segmented" role="group" aria-label="Filter cases by result">
            {(["all", "passed", "failed", "errored"] as CaseFilter[]).map((f) => (
              <button key={f} type="button" className={filter === f ? "active" : ""} onClick={() => setFilter(f)} aria-pressed={filter === f}>
                {humanize(f)} <span className="muted">{count(f)}</span>
              </button>
            ))}
          </div>
          {tags.length > 0 && (
            <label className="inline-field">
              <span className="sr-only">Filter by tag</span>
              <select value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Filter by tag">
                <option value="">All tags</option>
                {tags.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      }
    >
      {rows.length === 0 ? (
        <EmptyState title={run.results.length ? "No cases match this filter" : "Waiting for the first case to finish…"} />
      ) : (
        <div className="table-wrap">
          <table className="table hover">
            <thead>
              <tr>
                <th>#</th>
                <th>Case</th>
                <th>Tags</th>
                <th>Result</th>
                <th className="num">
                  <MetricLabel id="avg_score">Score</MetricLabel>
                </th>
                <th className="num">Latency</th>
                <th>Failed evaluators</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const failed = r.outcomes.filter((o) => o.applicable && o.passed === false);
                return (
                  <tr
                    key={r.id}
                    data-testid="case-row"
                    className="clickable"
                    tabIndex={0}
                    onClick={() => onOpen(r)}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onOpen(r))}
                  >
                    <td className="mono muted">{r.position + 1}</td>
                    <td>
                      <strong>{(r.case?.name as string) ?? r.case_id}</strong>
                      <div className="muted small truncate">{r.case?.input as string}</div>
                    </td>
                    <td>
                      <Tags tags={r.case?.tags as string[]} />
                    </td>
                    <td>{r.status === "error" ? <VerdictBadge kind="error" /> : <VerdictBadge passed={r.passed} />}</td>
                    <td className="num mono">{score(r.score)}</td>
                    <td className="num mono">{ms(r.latency_ms)}</td>
                    <td className="small">
                      {r.error ? <span className="text-orange">{r.error}</span> : failed.length ? failed.map((o) => o.name).join(", ") : <span className="muted">—</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function RunDetailView({ run, showLink }: { run: RunDetailType; showLink?: boolean }) {
  const [open, setOpen] = useState<CaseResult | null>(null);
  const running = !isTerminal(run.status);
  const agreement = run.metrics.judge_agreement;
  return (
    <div className="run-detail stack-lg" aria-live="polite">
      <Card>
        <RunHeader run={run} showLink={showLink} />
        {running && (
          <div className="run-progress">
            <ProgressBar value={run.progress.completed} max={run.progress.total || 1} tone="blue" label="Run progress" />
            <span className="muted small">
              {run.progress.completed}/{run.progress.total} cases evaluated · {run.status === "queued" ? "waiting for the worker" : "running"}…
            </span>
          </div>
        )}
        {run.error && <Alert tone="red" title="Run failed">{run.error}</Alert>}
      </Card>

      {Object.keys(run.metrics ?? {}).length > 0 ? (
        <RunKpis run={run} />
      ) : (
        <Card>
          <Skeleton lines={2} />
          <p className="muted small">Metrics appear when the run finishes.</p>
        </Card>
      )}

      {Object.keys(run.metrics?.evaluators ?? {}).length > 0 && (
        <div className={agreement ? "grid-2-1" : ""}>
          <Card title="Pass rate by evaluator" subtitle="Which properties fail most often. Each bar only counts cases where the evaluator applies.">
            <EvaluatorChart run={run} />
          </Card>
          {agreement && (
            <Card title={<MetricLabel id="judge_agreement">Judge agreement</MetricLabel>} subtitle="LLM judge verdict vs deterministic checks on the same cases (positive = pass).">
              <ConfusionMatrix
                matrix={agreement}
                predictedLabel="Judge"
                actualLabel="Deterministic"
                fpHint="False positive: the judge passed a case the deterministic checks failed"
                fnHint="False negative: the judge failed a case the deterministic checks passed"
              />
            </Card>
          )}
        </div>
      )}

      <CasesTable run={run} onOpen={setOpen} />

      <Collapsible title="Immutable snapshot · exactly what this run evaluated">
        <KeyValue
          items={[
            ["Dataset", `${run.snapshot.dataset.name} v${run.snapshot.dataset.version} · ${run.snapshot.dataset.cases.length} cases`],
            ["Dataset hash", <code key="h">{shortHash(run.snapshot.dataset.content_hash)}</code>],
            ["Evaluator config", `${run.snapshot.evaluator_config.name} v${run.snapshot.evaluator_config.version}`],
            ["Evaluators", run.snapshot.evaluator_config.evaluators.map((e) => e.evaluator_id).join(", ")],
            ["System", `${run.snapshot.system.name} · ${run.snapshot.system.provider}/${run.snapshot.system.model} · ${run.snapshot.system.prompt_version}`],
            ["Judge prompt", run.snapshot.judge_prompt_version],
            ["Captured at", date(run.snapshot.captured_at)],
          ]}
        />
        <p className="muted small">Editing the dataset, evaluator config, or system later never changes this run: it stores a frozen copy.</p>
        <Collapsible title="System prompt template">
          <pre className="code">{run.snapshot.system.prompt_template}</pre>
        </Collapsible>
        <Collapsible title="Full snapshot JSON">
          <JsonView value={{ ...run.snapshot, dataset: { ...run.snapshot.dataset, cases: `${run.snapshot.dataset.cases.length} cases` } }} />
        </Collapsible>
      </Collapsible>

      <Drawer
        open={!!open}
        onClose={() => setOpen(null)}
        title={open ? ((open.case?.name as string) ?? open.case_id) : ""}
        subtitle={open ? <code>{open.case_id}</code> : undefined}
        testId="case-inspector"
        wide
      >
        {open && <CaseInspector result={open} taskType={run.task_type} />}
      </Drawer>
    </div>
  );
}

export default function RunDetail({ runId, showLink }: { runId: string; showLink?: boolean }) {
  const query = useRun(runId);
  if (query.isLoading) return <Skeleton lines={6} />;
  if (query.isError) return <ErrorState error={query.error} retry={() => query.refetch()} />;
  if (!query.data) return null;
  return <RunDetailView run={query.data} showLink={showLink} />;
}
