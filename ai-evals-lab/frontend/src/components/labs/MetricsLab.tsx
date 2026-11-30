import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../../api/client";
import type { MetricsResult } from "../../api/types";
import { pct } from "../../lib/format";
import { MetricLabel } from "../MetricInfo";
import { useApiMutation, useToast } from "../Toast";
import { Alert, Card } from "../ui";

interface Row {
  label: string;
  predicted: boolean;
  actual: boolean;
}

const INITIAL_ROWS: Row[] = [
  { label: "Paris · Eiffel Tower under $200", predicted: false, actual: false },
  { label: "Lisbon · invented 'Palácio Imaginário'", predicted: true, actual: true },
  { label: "Barcelona · within budget", predicted: false, actual: false },
  { label: "Paris · $320 hotel for $200 budget", predicted: false, actual: true },
  { label: "Rome · near Colosseum", predicted: false, actual: false },
  { label: "Lisbon · pet friendly", predicted: false, actual: false },
  { label: "Berlin · city not served (refuse)", predicted: false, actual: false },
  { label: "Paris · claims spa that does not exist", predicted: false, actual: true },
  { label: "Barcelona · rating ≥ 4.5", predicted: false, actual: false },
  { label: "Lisbon · under $120", predicted: false, actual: false },
  { label: "Rome · free wifi", predicted: false, actual: false },
  { label: "Paris · family room", predicted: false, actual: false },
];

function compute(tp: number, fp: number, fn: number, tn: number) {
  const total = tp + fp + fn + tn;
  const ratio = (a: number, b: number) => (b ? a / b : null);
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);
  const f1 = precision !== null && recall !== null ? (precision + recall ? (2 * precision * recall) / (precision + recall) : 0) : null;
  return { total, accuracy: ratio(tp + tn, total), precision, recall, f1 };
}

function countsFrom(rows: Row[]) {
  return {
    tp: rows.filter((r) => r.predicted && r.actual).length,
    fp: rows.filter((r) => r.predicted && !r.actual).length,
    fn: rows.filter((r) => !r.predicted && r.actual).length,
    tn: rows.filter((r) => !r.predicted && !r.actual).length,
  };
}

type Counts = Record<"tp" | "fp" | "fn" | "tn", string>;

const toStrings = (c: ReturnType<typeof countsFrom>): Counts => ({ tp: String(c.tp), fp: String(c.fp), fn: String(c.fn), tn: String(c.tn) });

export default function MetricsLab() {
  const qc = useQueryClient();
  const toast = useToast();
  const [rows, setRows] = useState<Row[]>(INITIAL_ROWS);
  const [counts, setCounts] = useState<Counts>(toStrings(countsFrom(INITIAL_ROWS)));
  const [fromTable, setFromTable] = useState(true);
  const n = (k: keyof Counts) => Math.max(0, Math.floor(Number(counts[k]) || 0));
  const m = compute(n("tp"), n("fp"), n("fn"), n("tn"));

  const toggle = (index: number, field: "predicted" | "actual") => {
    const next = rows.map((r, i) => (i === index ? { ...r, [field]: !r[field] } : r));
    setRows(next);
    setCounts(toStrings(countsFrom(next)));
    setFromTable(true);
  };
  const editCount = (k: keyof Counts, value: string) => {
    setCounts((c) => ({ ...c, [k]: value }));
    setFromTable(false);
  };

  const record = useApiMutation({
    mutationFn: () => api.post<MetricsResult>("/lab/metrics", { tp: n("tp"), fp: n("fp"), fn: n("fn"), tn: n("tn") }),
    onSuccess: () => {
      toast.success("Metrics computed and recorded.");
      qc.invalidateQueries({ queryKey: ["learning-module"] });
    },
  });

  const chart = [
    { name: "Accuracy", value: m.accuracy },
    { name: "Precision", value: m.precision },
    { name: "Recall", value: m.recall },
    { name: "F1", value: m.f1 },
  ].map((d) => ({ ...d, pct: d.value === null ? 0 : Math.round(d.value * 1000) / 10 }));

  return (
    <div className="stack-lg">
      <Alert tone="blue">
        Positive class = <strong>a real failure</strong>. The evaluator “flags” an output when it thinks it failed. Toggle the table or type counts directly; every metric
        updates live.
      </Alert>
      <div className="grid-2">
        <Card title="Outcomes table" subtitle={fromTable ? "Counts below are computed from this table." : "Counts were edited manually; toggle a row to sync again."}>
          <div className="table-wrap">
            <table className="table compact">
              <thead>
                <tr>
                  <th>Output</th>
                  <th>Evaluator flagged</th>
                  <th>Real failure</th>
                  <th>Cell</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const cell = r.predicted ? (r.actual ? "TP" : "FP") : r.actual ? "FN" : "TN";
                  return (
                    <tr key={r.label}>
                      <td className="small">{r.label}</td>
                      <td>
                        <button type="button" className={`toggle ${r.predicted ? "on" : ""}`} aria-pressed={r.predicted} onClick={() => toggle(i, "predicted")}>
                          {r.predicted ? "flagged" : "passed"}
                        </button>
                      </td>
                      <td>
                        <button type="button" className={`toggle ${r.actual ? "on-red" : ""}`} aria-pressed={r.actual} onClick={() => toggle(i, "actual")}>
                          {r.actual ? "failure" : "fine"}
                        </button>
                      </td>
                      <td>
                        <span className={`cm-pill pill-${cell}`}>{cell}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
        <div className="stack-lg">
          <Card title="Confusion matrix" subtitle="Rows: reality. Columns: what the evaluator said.">
            <div className="cm-inputs">
              <div />
              <div className="cm-colhead">Flagged</div>
              <div className="cm-colhead">Passed</div>
              <div className="cm-rowhead">Real failure</div>
              <label className="cm-input good">
                <span>TP</span>
                <input type="number" min={0} value={counts.tp} onChange={(e) => editCount("tp", e.target.value)} data-testid="metrics-tp" aria-label="True positives" />
              </label>
              <label className="cm-input bad">
                <span>FN</span>
                <input type="number" min={0} value={counts.fn} onChange={(e) => editCount("fn", e.target.value)} data-testid="metrics-fn" aria-label="False negatives" />
              </label>
              <div className="cm-rowhead">Fine</div>
              <label className="cm-input bad">
                <span>FP</span>
                <input type="number" min={0} value={counts.fp} onChange={(e) => editCount("fp", e.target.value)} data-testid="metrics-fp" aria-label="False positives" />
              </label>
              <label className="cm-input good">
                <span>TN</span>
                <input type="number" min={0} value={counts.tn} onChange={(e) => editCount("tn", e.target.value)} data-testid="metrics-tn" aria-label="True negatives" />
              </label>
            </div>
            <div className="metric-tiles" aria-live="polite">
              <div className="metric-tile">
                <MetricLabel id="accuracy_cls">Accuracy</MetricLabel>
                <span className="mono metric-tile-value" data-testid="metrics-accuracy">
                  {pct(m.accuracy)}
                </span>
              </div>
              <div className="metric-tile">
                <MetricLabel id="precision" />
                <span className="mono metric-tile-value">{pct(m.precision)}</span>
              </div>
              <div className="metric-tile">
                <MetricLabel id="recall" />
                <span className="mono metric-tile-value" data-testid="metrics-recall">
                  {pct(m.recall)}
                </span>
              </div>
              <div className="metric-tile">
                <MetricLabel id="f1">F1</MetricLabel>
                <span className="mono metric-tile-value">{pct(m.f1)}</span>
              </div>
            </div>
            <div style={{ width: "100%", height: 170 }}>
              <ResponsiveContainer>
                <BarChart data={chart} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
                  <CartesianGrid vertical={false} stroke="#eef1ee" />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                  <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 11 }} />
                  <Tooltip formatter={(v) => `${v}%`} />
                  <Bar dataKey="pct" radius={[4, 4, 0, 0]} barSize={34}>
                    {chart.map((d) => (
                      <Cell key={d.name} fill={d.name === "Accuracy" ? "#9bb9a5" : d.pct >= 70 ? "#237b55" : d.pct >= 40 ? "#e98d49" : "#c65a51"} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="row-between wrap">
              <span className="muted small">{m.total} outputs</span>
              <button type="button" className="button primary" data-testid="metrics-compute" onClick={() => record.mutate()} disabled={record.isPending || m.total === 0}>
                {record.isPending ? "Computing…" : "Compute & record"}
              </button>
            </div>
            {record.data && (
              <div aria-live="polite">
                {record.data.notes.length ? (
                  record.data.notes.map((note) => (
                    <Alert key={note} tone="orange">
                      {note}
                    </Alert>
                  ))
                ) : (
                  <Alert tone="green">Server agrees: accuracy {pct(record.data.accuracy)}, recall {pct(record.data.recall)}. No metric traps detected.</Alert>
                )}
              </div>
            )}
          </Card>
        </div>
      </div>
      <Card title="Which metric fits which problem?">
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Problem</th>
                <th>Prefer</th>
                <th>Why</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Rare but dangerous failures (hallucinations, unsafe output)</td>
                <td>Recall</td>
                <td>Missing one real failure is worse than a false alarm. Accuracy hides misses when failures are rare.</td>
              </tr>
              <tr>
                <td>Release gate / LLM judge that must not pass bad answers</td>
                <td>Precision (of “pass”)</td>
                <td>Every false pass ships a broken answer to users.</td>
              </tr>
              <tr>
                <td>Alerting on production traffic</td>
                <td>Precision + recall (F1)</td>
                <td>Too many false alarms cause alert fatigue; too few miss incidents.</td>
              </tr>
              <tr>
                <td>Balanced classes, equal costs</td>
                <td>Accuracy</td>
                <td>Only then does a single “share correct” number tell the whole story.</td>
              </tr>
              <tr>
                <td>RAG retrieval</td>
                <td>Recall@K, then MRR</td>
                <td>If the evidence never reaches the model, nothing downstream can fix it.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
