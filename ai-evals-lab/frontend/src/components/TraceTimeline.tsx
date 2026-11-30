import { useMemo, useState } from "react";
import type { Span } from "../api/types";
import { JsonView } from "./ui";

const KIND_COLORS: Record<string, string> = {
  application: "#237b55",
  llm: "#6b5bd2",
  tool: "#d07a2c",
  retriever: "#2a7fb8",
  evaluation: "#5a6b62",
  evaluator: "#8fa198",
  agent: "#b5527a",
  case: "#17211c",
  internal: "#a7b0aa",
};

export const spanColor = (kind: string) => KIND_COLORS[kind] ?? KIND_COLORS.internal;

interface Row {
  span: Span;
  depth: number;
}

function order(spans: Span[]): Row[] {
  const children = new Map<string | null, Span[]>();
  const ids = new Set(spans.map((s) => s.span_id));
  spans.forEach((s) => {
    const parent = s.parent_id && ids.has(s.parent_id) ? s.parent_id : null;
    children.set(parent, [...(children.get(parent) ?? []), s]);
  });
  const rows: Row[] = [];
  const walk = (parent: string | null, depth: number) => {
    (children.get(parent) ?? []).sort((a, b) => a.start_ms - b.start_ms).forEach((s) => {
      rows.push({ span: s, depth });
      walk(s.span_id, depth + 1);
    });
  };
  walk(null, 0);
  return rows;
}

function fmt(msValue: number): string {
  if (msValue < 1) return `${(msValue * 1000).toFixed(0)} µs`;
  if (msValue < 1000) return `${msValue.toFixed(2)} ms`;
  return `${(msValue / 1000).toFixed(2)} s`;
}

/** Waterfall of spans: how an output was produced, step by step. */
export default function TraceTimeline({ spans, traceId }: { spans: Span[]; traceId?: string }) {
  const rows = useMemo(() => order(spans), [spans]);
  const [selected, setSelected] = useState<string | null>(null);
  if (!spans.length) return <p className="muted">No spans recorded.</p>;
  const start = Math.min(...spans.map((s) => s.start_ms));
  const end = Math.max(...spans.map((s) => s.start_ms + s.duration_ms));
  const total = Math.max(end - start, 0.001);
  const kinds = Array.from(new Set(spans.map((s) => s.kind)));
  const current = rows.find((r) => r.span.span_id === selected)?.span;

  return (
    <div className="trace-timeline" data-testid="trace-timeline">
      <div className="trace-legend">
        {kinds.map((k) => (
          <span key={k} className="legend-item">
            <span className="legend-swatch" style={{ background: spanColor(k) }} /> {k}
          </span>
        ))}
        <span className="muted small trace-total">
          {spans.length} spans · {fmt(total)} wall clock{traceId ? ` · trace ${traceId.slice(0, 8)}` : ""}
        </span>
      </div>
      <ul className="trace-rows" role="list">
        {rows.map(({ span, depth }) => {
          const left = ((span.start_ms - start) / total) * 100;
          const width = Math.max((span.duration_ms / total) * 100, 0.6);
          const hasRetry = span.events.some((e) => e.name === "retry");
          const injected = span.events.some((e) => String(e.name).includes("failure"));
          return (
            <li key={span.span_id}>
              <button
                type="button"
                className={`trace-row${selected === span.span_id ? " selected" : ""}${span.status === "error" ? " error" : ""}`}
                onClick={() => setSelected(selected === span.span_id ? null : span.span_id)}
                aria-expanded={selected === span.span_id}
              >
                <span className="trace-name" style={{ paddingLeft: depth * 14 }}>
                  <span className="trace-dot" style={{ background: spanColor(span.kind) }} aria-hidden />
                  {span.name}
                  {hasRetry && <span className="trace-flag flag-orange">retry</span>}
                  {injected && <span className="trace-flag flag-red">injected</span>}
                  {span.status === "error" && <span className="trace-flag flag-red">error</span>}
                </span>
                <span className="trace-bar-track" aria-hidden>
                  <span className="trace-bar" style={{ left: `${left}%`, width: `${width}%`, background: spanColor(span.kind) }} />
                </span>
                <span className="trace-dur mono">{fmt(span.duration_ms)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {current && (
        <div className="span-detail" aria-live="polite">
          <div className="span-detail-head">
            <strong>{current.name}</strong>
            <span className="muted small">
              kind: {current.kind} · status: {current.status} · start {fmt(current.start_ms - start)} · duration {fmt(current.duration_ms)}
            </span>
          </div>
          <div className="grid-2">
            <div>
              <h4>Attributes</h4>
              <JsonView value={current.attributes} maxHeight={280} />
            </div>
            <div>
              <h4>Events</h4>
              {current.events.length ? (
                <ul className="span-events">
                  {current.events.map((e, i) => (
                    <li key={i}>
                      <strong>{String(e.name)}</strong>
                      <JsonView value={Object.fromEntries(Object.entries(e).filter(([k]) => k !== "name"))} maxHeight={140} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted small">No events (retries, failure injections, and exceptions appear here).</p>
              )}
            </div>
          </div>
        </div>
      )}
      <p className="muted small trace-note">Span durations are the lab's real compute time. Provider latency shown in usage is modeled for simulated models and measured for real ones.</p>
    </div>
  );
}
