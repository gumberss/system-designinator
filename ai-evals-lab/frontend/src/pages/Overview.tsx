import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { useModules, useRuns } from "../api/queries";
import type { ProductionOverview } from "../api/types";
import { isTerminal } from "../api/types";
import { pct, relative, taskLabel } from "../lib/format";
import { Card, EmptyState, Kpi, ProgressBar, Skeleton, StatusBadge } from "../components/ui";

export default function Overview() {
  const modules = useModules();
  const runs = useRuns();
  const prod = useQuery({ queryKey: ["production", "overview", 24], queryFn: () => api.get<ProductionOverview>("/production/overview?hours=24") });
  const latest = runs.data?.find((r) => isTerminal(r.status) && r.metrics?.pass_rate != null);
  const m = modules.data;
  const nextModule = m?.modules.find((x) => x.slug === m.next);

  return (
    <div className="stack-lg">
      <section className="hero">
        <div className="hero-copy">
          <div className="eyebrow">AI Evals Lab</div>
          <h1>Learn LLM evaluation by breaking a real AI application.</h1>
          <p className="subtitle">
            The system under test is an AI travel marketplace: a hotel recommender, a RAG assistant, and a tool-using agent. Inject failures, design datasets and
            evaluators, compare versions, calibrate LLM judges, and monitor simulated production traffic. Every number is explained.
          </p>
          <div className="hero-actions">
            <Link className="button primary" to={m?.next ? `/learn/${m.next}` : "/learn"}>
              {m && m.completed > 0 ? "Continue learning" : "Start the learning path"} →
            </Link>
            <Link className="button" to="/playground">
              Open the playground
            </Link>
          </div>
        </div>
        <div className="hero-mark" aria-hidden>
          <div className="orbit" />
          <div className="orbit-core" />
        </div>
      </section>

      <div className="kpi-grid kpi-4">
        <Kpi label="Evaluation runs" metric="runs" value={runs.data ? runs.data.length : "…"} note={runs.data?.some((r) => !isTerminal(r.status)) ? "some running now" : "all finished"} />
        <Kpi label="Latest pass rate" metric="pass_rate" value={latest ? pct(latest.metrics.pass_rate) : "—"} note={latest ? `${latest.system.name}` : "run an experiment"} />
        <Kpi label="Learning progress" metric="progress" value={m ? `${m.completed}/${m.total}` : "…"} note={nextModule ? `Next: ${nextModule.title}` : m ? "All modules complete" : undefined} />
        <Kpi
          label="Active production alerts"
          metric="alerts"
          value={prod.data ? prod.data.alerts.length : "…"}
          tone={prod.data?.alerts.length ? "red" : undefined}
          note={prod.data ? (prod.data.totals.requests ? `${prod.data.totals.requests} requests in 24 h` : "no traffic simulated yet") : undefined}
        />
      </div>

      <div className="grid-2-1">
        <Card title="Learning path" actions={<Link className="text-link small" to="/learn">All modules →</Link>}>
          {!m ? (
            <Skeleton lines={5} />
          ) : (
            <>
              <div className="row-between">
                <span className="muted small">
                  {m.completed} of {m.total} modules complete
                </span>
                <span className="mono small">{Math.round((m.completed / m.total) * 100)}%</span>
              </div>
              <ProgressBar value={m.completed} max={m.total} label="Learning progress" />
              <ol className="path-list">
                {m.modules.map((mod) => (
                  <li key={mod.slug} className={`path-row ${mod.status}`}>
                    <span className="path-number">{mod.status === "completed" ? "✓" : mod.id}</span>
                    <div>
                      <Link to={`/learn/${mod.slug}`}>
                        <strong>{mod.title}</strong>
                      </Link>
                      <small className="muted">{mod.summary}</small>
                    </div>
                    <span className={`path-status s-${mod.status}`}>{mod.status === "locked" ? "🔒 locked" : mod.status}</span>
                  </li>
                ))}
              </ol>
              {nextModule && (
                <Link className="button primary" to={`/learn/${nextModule.slug}`}>
                  Next: {nextModule.title} →
                </Link>
              )}
            </>
          )}
        </Card>
        <div className="stack-lg">
          <Card title="Quick actions">
            <div className="quick-actions">
              <Link to="/playground" className="quick-action">
                <span aria-hidden>▶</span>
                <div>
                  <strong>Run an experiment</strong>
                  <small>System × dataset × evaluators</small>
                </div>
              </Link>
              <Link to="/regression" className="quick-action">
                <span aria-hidden>⇄</span>
                <div>
                  <strong>Regression test A → B</strong>
                  <small>Find what a prompt change broke</small>
                </div>
              </Link>
              <Link to="/evaluators" className="quick-action">
                <span aria-hidden>⚖</span>
                <div>
                  <strong>Calibrate an LLM judge</strong>
                  <small>Against human labels</small>
                </div>
              </Link>
              <Link to="/production" className="quick-action">
                <span aria-hidden>▥</span>
                <div>
                  <strong>Simulate production</strong>
                  <small>Alerts, traces, feedback</small>
                </div>
              </Link>
            </div>
          </Card>
          <Card title="Recent runs" actions={<Link className="text-link small" to="/experiments">All experiments →</Link>}>
            {runs.isLoading ? (
              <Skeleton lines={4} />
            ) : !runs.data?.length ? (
              <EmptyState title="No runs yet" body="Run your first experiment to see results here." action={<Link className="button primary" to="/playground">Run an experiment</Link>} />
            ) : (
              <ul className="recent-runs">
                {runs.data.slice(0, 6).map((r) => (
                  <li key={r.id}>
                    <Link to={`/experiments/${r.id}`}>
                      <strong>{r.label || r.system.name}</strong>
                      <small className="muted">
                        {taskLabel(r.task_type)} · {r.dataset.name} · {relative(r.created_at)}
                      </small>
                    </Link>
                    <span className="mono">{pct(r.metrics?.pass_rate)}</span>
                    <StatusBadge status={r.status} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
