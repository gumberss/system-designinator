import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useConcepts, useModules } from "../api/queries";
import { Card, EmptyState, ErrorState, PageHeader, Skeleton } from "../components/ui";
import { humanize } from "../lib/format";
import { METRICS } from "../lib/metrics";

export default function Concepts() {
  const concepts = useConcepts();
  const modules = useModules();
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const categories = useMemo(() => Array.from(new Set((concepts.data ?? []).map((c) => c.category))), [concepts.data]);
  const term = q.trim().toLowerCase();
  const filtered = (concepts.data ?? []).filter(
    (c) => (!category || c.category === category) && (!term || `${c.term} ${c.definition} ${c.when_it_matters}`.toLowerCase().includes(term)),
  );
  const metricEntries = Object.entries(METRICS).filter(([, m]) => !term || `${m.title} ${m.what} ${m.when}`.toLowerCase().includes(term));
  const grouped = categories.map((cat) => [cat, filtered.filter((c) => c.category === cat)] as const).filter(([, list]) => list.length);
  const moduleOf = (id: number) => modules.data?.modules.find((m) => m.id === id);

  return (
    <div className="stack-lg">
      <PageHeader eyebrow="Glossary" title="Concepts" subtitle="Every term used in the lab, what it means, and when it matters. Each concept links to the module that teaches it hands-on." />
      <div className="toolbar">
        <label className="search">
          <span className="sr-only">Search concepts</span>
          <input type="search" placeholder="Search concepts and metrics…" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <div className="segmented" role="group" aria-label="Filter by category">
          <button type="button" className={!category ? "active" : ""} onClick={() => setCategory("")} aria-pressed={!category}>
            All
          </button>
          {categories.map((c) => (
            <button key={c} type="button" className={category === c ? "active" : ""} onClick={() => setCategory(c)} aria-pressed={category === c}>
              {humanize(c)}
            </button>
          ))}
        </div>
      </div>
      {concepts.isError && <ErrorState error={concepts.error} />}
      {concepts.isLoading && <Skeleton lines={8} />}
      {!concepts.isLoading && grouped.length === 0 && <EmptyState title="No concepts match your search" body="Try a different word." />}
      {grouped.map(([cat, list]) => (
        <section key={cat}>
          <h2 className="group-title">{humanize(cat)}</h2>
          <div className="concept-grid">
            {list.map((c) => {
              const mod = moduleOf(c.module);
              return (
                <Card key={c.id} className="concept-card" id={`concept-${c.id}`}>
                  <h3>{c.term}</h3>
                  <p>{c.definition}</p>
                  <p className="small">
                    <span className="muted">When it matters: </span>
                    {c.when_it_matters}
                  </p>
                  {mod && (
                    <Link className="text-link small" to={`/learn/${mod.slug}`}>
                      Module {mod.id}: {mod.title} →
                    </Link>
                  )}
                </Card>
              );
            })}
          </div>
        </section>
      ))}
      {(!category || category === "metrics") && metricEntries.length > 0 && (
        <section>
          <h2 className="group-title">Metric reference</h2>
          <Card>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Metric</th>
                    <th>What it means</th>
                    <th>When it matters</th>
                  </tr>
                </thead>
                <tbody>
                  {metricEntries.map(([id, m]) => (
                    <tr key={id}>
                      <td>
                        <strong>{m.title}</strong>
                      </td>
                      <td className="small">{m.what}</td>
                      <td className="small">{m.when}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </section>
      )}
    </div>
  );
}
