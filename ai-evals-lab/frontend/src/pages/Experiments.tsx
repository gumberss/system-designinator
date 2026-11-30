import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { keys, useComparisons, useDatasets, useRuns, useSystems } from "../api/queries";
import type { Comparison } from "../api/types";
import { MetricLabel } from "../components/MetricInfo";
import { useApiMutation, useToast } from "../components/Toast";
import { Badge, Card, EmptyState, ErrorState, PageHeader, Skeleton, StatusBadge } from "../components/ui";
import { date, money, pct, relative, taskLabel } from "../lib/format";

const STATUSES = ["queued", "running", "completed", "completed_with_errors", "failed", "cancelled"];

export default function Experiments() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState("");
  const [taskType, setTaskType] = useState("");
  const [dataset, setDataset] = useState("");
  const [system, setSystem] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const runs = useRuns({ status: status || undefined, task_type: taskType || undefined, dataset_id: dataset || undefined, system_version_id: system || undefined });
  const comparisons = useComparisons();
  const datasets = useDatasets();
  const systems = useSystems();

  const compare = useApiMutation({
    mutationFn: () => api.post<Comparison>("/comparisons", { baseline_run_id: picked[0], candidate_run_id: picked[1], label: "Manual comparison" }),
    onSuccess: (c) => {
      toast.success("Comparison created.");
      qc.invalidateQueries({ queryKey: keys.comparisons });
      navigate(`/experiments/compare/${c.id}`);
    },
  });

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 2 ? [p[1], id] : [...p, id]));
  const pickedRuns = picked.map((id) => runs.data?.find((r) => r.id === id)).filter(Boolean);
  const mismatch = pickedRuns.length === 2 && pickedRuns[0]!.task_type !== pickedRuns[1]!.task_type;

  return (
    <div className="stack-lg">
      <PageHeader
        eyebrow="Experiments"
        title="Runs & comparisons"
        subtitle="Every run is an immutable experiment. Select two runs of the same task type to compare them case by case."
        actions={
          <Link className="button primary" to="/playground">
            ▶ New run
          </Link>
        }
      />
      <Card
        title="Runs"
        actions={
          <div className="filters">
            <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
              <option value="">All statuses</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <select value={taskType} onChange={(e) => setTaskType(e.target.value)} aria-label="Filter by task type">
              <option value="">All task types</option>
              {["recommendation", "rag_qa", "agent"].map((t) => (
                <option key={t} value={t}>
                  {taskLabel(t)}
                </option>
              ))}
            </select>
            <select value={dataset} onChange={(e) => setDataset(e.target.value)} aria-label="Filter by dataset">
              <option value="">All datasets</option>
              {(datasets.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
            <select value={system} onChange={(e) => setSystem(e.target.value)} aria-label="Filter by system">
              <option value="">All systems</option>
              {(systems.data ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        }
      >
        <div className="compare-bar" aria-live="polite">
          <span className="small">
            {picked.length === 0 && "Select two runs to compare. The first selected is the baseline."}
            {picked.length === 1 && "Baseline selected. Pick a candidate run."}
            {picked.length === 2 && (mismatch ? <span className="text-red">These runs evaluate different task types and cannot be compared.</span> : "Ready to compare baseline → candidate.")}
          </span>
          <div className="button-row">
            {picked.length > 0 && (
              <button type="button" className="button small" onClick={() => setPicked([])}>
                Clear
              </button>
            )}
            <button type="button" className="button primary" disabled={picked.length !== 2 || mismatch || compare.isPending} onClick={() => compare.mutate()} data-testid="compare-runs">
              ⇄ Compare
            </button>
          </div>
        </div>
        {runs.isError && <ErrorState error={runs.error} retry={() => runs.refetch()} />}
        {runs.isLoading && <Skeleton lines={6} />}
        {runs.data && runs.data.length === 0 && (
          <EmptyState title="No runs match" body="Run an experiment from the playground." action={<Link className="button primary" to="/playground">Open the playground</Link>} />
        )}
        {runs.data && runs.data.length > 0 && (
          <div className="table-wrap">
            <table className="table hover">
              <thead>
                <tr>
                  <th aria-label="Select" />
                  <th>Run</th>
                  <th>Status</th>
                  <th>Dataset</th>
                  <th>Evaluators</th>
                  <th>Failure</th>
                  <th className="num">
                    <MetricLabel id="pass_rate" />
                  </th>
                  <th className="num">
                    <MetricLabel id="cost" />
                  </th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {runs.data.map((r) => {
                  const idx = picked.indexOf(r.id);
                  return (
                    <tr key={r.id} className={idx >= 0 ? "selected" : ""} data-testid="run-row">
                      <td>
                        <label className="sr-only" htmlFor={`pick-${r.id}`}>
                          Select run {r.id}
                        </label>
                        <input id={`pick-${r.id}`} type="checkbox" checked={idx >= 0} onChange={() => toggle(r.id)} data-testid={`run-select-${r.id}`} />
                        {idx >= 0 && <span className="pick-tag">{idx === 0 ? "baseline" : "candidate"}</span>}
                      </td>
                      <td>
                        <Link to={`/experiments/${r.id}`}>
                          <strong>{r.label || r.system.name}</strong>
                        </Link>
                        <div className="small muted">
                          {r.system.name} · {taskLabel(r.task_type)} · <code>{r.id}</code>
                        </div>
                      </td>
                      <td>
                        <StatusBadge status={r.status} />
                        {!["completed", "failed", "cancelled", "completed_with_errors"].includes(r.status) && (
                          <div className="small muted">
                            {r.progress.completed}/{r.progress.total}
                          </div>
                        )}
                      </td>
                      <td className="small">
                        {r.dataset.name} v{r.dataset.version}
                      </td>
                      <td className="small">
                        {r.evaluator_config.name} v{r.evaluator_config.version}
                      </td>
                      <td>
                        <Badge tone={r.failure_mode === "none" ? "gray" : "red"}>{r.failure_mode}</Badge>
                      </td>
                      <td className="num mono">{pct(r.metrics?.pass_rate)}</td>
                      <td className="num mono">{money(r.cost_usd)}</td>
                      <td className="small muted" title={date(r.created_at)}>
                        {relative(r.created_at)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Comparisons">
        {comparisons.isLoading && <Skeleton lines={3} />}
        {comparisons.data && comparisons.data.length === 0 && <EmptyState title="No comparisons yet" body="Compare two runs above or start a regression test." />}
        {comparisons.data && comparisons.data.length > 0 && (
          <div className="table-wrap">
            <table className="table hover">
              <thead>
                <tr>
                  <th>Comparison</th>
                  <th>Baseline</th>
                  <th>Candidate</th>
                  <th className="num">Pass rate</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {comparisons.data.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <Link to={`/experiments/compare/${c.id}`}>
                        <strong>{c.label || c.id}</strong>
                      </Link>
                      <div className="small muted">
                        <code>{c.id}</code> · {taskLabel(c.baseline.task_type)} · {c.baseline.dataset.name}
                      </div>
                    </td>
                    <td className="small">
                      {c.baseline.system.name} <StatusBadge status={c.baseline.status} />
                    </td>
                    <td className="small">
                      {c.candidate.system.name} <StatusBadge status={c.candidate.status} />
                    </td>
                    <td className="num mono">
                      {pct(c.baseline.metrics?.pass_rate)} → {pct(c.candidate.metrics?.pass_rate)}
                    </td>
                    <td className="small muted">{relative(c.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
