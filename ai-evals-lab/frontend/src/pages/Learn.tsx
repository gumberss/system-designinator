import { Link } from "react-router-dom";
import { useModules } from "../api/queries";
import { MetricLabel } from "../components/MetricInfo";
import { Card, ErrorState, PageHeader, ProgressBar, Skeleton } from "../components/ui";

const STATUS_ICON: Record<string, string> = { completed: "✓", available: "▶", locked: "🔒" };

export default function Learn() {
  const modules = useModules();
  const m = modules.data;
  const next = m?.modules.find((x) => x.slug === m.next);
  return (
    <div className="stack-lg">
      <PageHeader
        eyebrow="Learning path"
        title="From “what is an eval?” to production monitoring"
        subtitle="Nine hands-on modules. Each one follows problem → failure → evaluation → execution → analysis → improvement. Modules unlock in order; exercises are verified against what you actually did in the lab."
      />
      {modules.isError && <ErrorState error={modules.error} retry={() => modules.refetch()} />}
      {!m ? (
        <Skeleton lines={6} />
      ) : (
        <>
          <Card>
            <div className="row-between wrap">
              <div>
                <MetricLabel id="progress">Your progress</MetricLabel>
                <div className="big-number">
                  {m.completed}
                  <span className="muted">/{m.total}</span>
                </div>
              </div>
              {next ? (
                <Link className="button primary" to={`/learn/${next.slug}`}>
                  {m.completed ? "Continue" : "Start"}: {next.title} →
                </Link>
              ) : (
                <span className="badge badge-green">All modules complete 🎉</span>
              )}
            </div>
            <ProgressBar value={m.completed} max={m.total} label="Modules completed" />
          </Card>
          <div className="module-grid">
            {m.modules.map((mod) => (
              <Link key={mod.slug} to={`/learn/${mod.slug}`} className={`module-card status-${mod.status}`} data-testid={`module-card-${mod.slug}`}>
                <div className="module-card-top">
                  <span className="module-number">Module {mod.id}</span>
                  <span className={`module-status s-${mod.status}`}>
                    <span aria-hidden>{STATUS_ICON[mod.status]}</span> <span data-testid={`module-status-${mod.slug}`}>{mod.status}</span>
                  </span>
                </div>
                <h3>{mod.title}</h3>
                <p className="small muted">{mod.summary}</p>
                <div className="module-card-foot small muted">
                  <span>⏱ {mod.duration_minutes} min</span>
                  <span>{mod.requirements_total} exercise checks</span>
                </div>
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
