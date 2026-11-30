import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { keys, useDataset, useQuality } from "../api/queries";
import type { DatasetDetail, DatasetDiff, Dict } from "../api/types";
import CaseEditor from "../components/CaseEditor";
import QualityReport from "../components/QualityReport";
import { useApiMutation, useToast } from "../components/Toast";
import {
  Alert, Badge, Card, ConfirmButton, Drawer, EmptyState, ErrorState, Field, JsonView, PageHeader, Skeleton, Tabs, Tags,
} from "../components/ui";
import { date, formatValue, shortHash, taskLabel } from "../lib/format";
import { DatasetGuidance } from "./Datasets";

const LIST_COLUMNS: Record<string, string[]> = {
  recommendation: ["expected_city", "max_price", "expected_hotel_ids"],
  rag_qa: ["relevant_doc_ids", "expected_facts"],
  agent: ["expected_tools", "max_tool_calls", "expected_hotel_ids"],
};

function nextId(cases: Dict[], prefix: string): string {
  const ids = new Set(cases.map((c) => String(c.id)));
  let n = cases.length + 1;
  while (ids.has(`${prefix}-${String(n).padStart(2, "0")}`)) n += 1;
  return `${prefix}-${String(n).padStart(2, "0")}`;
}

function VersionsPanel({ dataset, onView }: { dataset: DatasetDetail; onView: (v: number) => void }) {
  const versions = dataset.versions;
  const [from, setFrom] = useState<number>(versions.length > 1 ? versions[1].version : versions[0]?.version ?? 1);
  const [to, setTo] = useState<number>(versions[0]?.version ?? 1);
  const diff = useQuery({
    queryKey: ["dataset-diff", dataset.id, from, to],
    queryFn: () => api.get<DatasetDiff>(`/datasets/${dataset.id}/diff?from=${from}&to=${to}`),
    enabled: from !== to,
  });
  return (
    <div className="stack-lg">
      <Alert tone="blue" title="Versions are immutable">
        Saving changes never edits a version; it creates a new one. Runs reference the exact version (and content hash) they evaluated.
      </Alert>
      <Card title="Version history">
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Version</th>
                <th>Change note</th>
                <th className="num">Cases</th>
                <th>Content hash</th>
                <th>Created</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {versions.map((v) => (
                <tr key={v.id}>
                  <td className="mono">
                    v{v.version} {v.version === dataset.current_version && <Badge tone="green">current</Badge>}
                  </td>
                  <td>{v.change_note}</td>
                  <td className="num mono">{v.case_count}</td>
                  <td>
                    <code title={v.content_hash}>{shortHash(v.content_hash)}</code>
                  </td>
                  <td className="small muted">{date(v.created_at)}</td>
                  <td>
                    <button type="button" className="button small" onClick={() => onView(v.version)}>
                      View
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card title="Compare versions">
        {versions.length < 2 ? (
          <p className="muted">Only one version exists. Save changes to create another.</p>
        ) : (
          <>
            <div className="form-row">
              <Field label="From">
                <select value={from} onChange={(e) => setFrom(Number(e.target.value))}>
                  {versions.map((v) => (
                    <option key={v.version} value={v.version}>
                      v{v.version}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="To">
                <select value={to} onChange={(e) => setTo(Number(e.target.value))}>
                  {versions.map((v) => (
                    <option key={v.version} value={v.version}>
                      v{v.version}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            {from === to && <p className="muted">Pick two different versions.</p>}
            {diff.isLoading && from !== to && <Skeleton lines={3} />}
            {diff.isError && <ErrorState error={diff.error} />}
            {diff.data && from !== to && (
              <div className="stack">
                <div className="diff-summary">
                  <Badge tone="green">+{diff.data.added.length} added</Badge> <Badge tone="red">−{diff.data.removed.length} removed</Badge>{" "}
                  <Badge tone="orange">~{diff.data.changed.length} changed</Badge>
                </div>
                {diff.data.added.map((c) => (
                  <div key={`a-${c.id}`} className="diff-item diff-added">
                    <strong>+ {String(c.id)}</strong> {String(c.name ?? "")} <span className="muted small">{String(c.input ?? "")}</span>
                  </div>
                ))}
                {diff.data.removed.map((c) => (
                  <div key={`r-${c.id}`} className="diff-item diff-removed">
                    <strong>− {String(c.id)}</strong> {String(c.name ?? "")} <span className="muted small">{String(c.input ?? "")}</span>
                  </div>
                ))}
                {diff.data.changed.map((c) => (
                  <div key={`c-${c.id}`} className="diff-item diff-changed">
                    <strong>~ {c.id}</strong>
                    <table className="table compact">
                      <thead>
                        <tr>
                          <th>Field</th>
                          <th>Before</th>
                          <th>After</th>
                        </tr>
                      </thead>
                      <tbody>
                        {c.fields.map((f) => (
                          <tr key={f.field}>
                            <td className="mono">{f.field}</td>
                            <td className="diff-before">{formatValue(f.before)}</td>
                            <td className="diff-after">{formatValue(f.after)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
                {!diff.data.added.length && !diff.data.removed.length && !diff.data.changed.length && <p className="muted">No differences.</p>}
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}

export default function DatasetPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const [viewVersion, setViewVersion] = useState<number | null>(null);
  const dataset = useDataset(id, viewVersion);
  const quality = useQuality(id, viewVersion);
  const [tab, setTab] = useState("cases");
  const [draft, setDraft] = useState<Dict[] | null>(null);
  const [editing, setEditing] = useState<{ index: number | null; initial: Dict } | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const [rawText, setRawText] = useState("");
  const [rawError, setRawError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [tagFilter, setTagFilter] = useState("");

  const d = dataset.data;
  const serverCases = useMemo(() => d?.version.cases ?? [], [d]);
  const cases = draft ?? serverCases;
  const allTags = useMemo(() => Array.from(new Set(cases.flatMap((c) => (c.tags as string[] | undefined) ?? []))).sort(), [cases]);
  const shown = cases.map((c, i) => ({ c, i })).filter(({ c }) => !tagFilter || ((c.tags as string[] | undefined) ?? []).includes(tagFilter));

  const save = useApiMutation({
    mutationFn: async () => {
      const saved = await api.post<DatasetDetail>(`/datasets/${id}/versions`, { cases: draft, change_note: note || "Edited in the dataset editor" });
      await new Promise((resolve) => window.setTimeout(resolve, 300));
      return saved;
    },
    onSuccess: (res) => {
      toast.success(`Saved as version ${res.current_version}. Previous versions are unchanged.`);
      setDraft(null);
      setNote("");
      setViewVersion(null);
      setRawMode(false);
      qc.invalidateQueries({ queryKey: ["dataset", id] });
      qc.invalidateQueries({ queryKey: ["quality", id] });
      qc.invalidateQueries({ queryKey: keys.datasets });
      qc.invalidateQueries({ queryKey: ["learning-module"] });
    },
  });

  if (dataset.isLoading && !d) return <Skeleton lines={10} />;
  if (dataset.isError) return <ErrorState error={dataset.error} retry={() => dataset.refetch()} />;
  if (!d) return null;

  const prefix = d.task_type === "rag_qa" ? "rag" : d.task_type === "agent" ? "agent" : "case";
  const startEdit = (index: number | null) =>
    setEditing({ index, initial: index === null ? { id: nextId(cases, prefix), polarity: "positive", tags: [] } : cases[index] });
  const applyCase = (c: Dict) => {
    const base = [...cases];
    if (editing?.index === null || editing?.index === undefined) base.push(c);
    else base[editing.index] = c;
    setDraft(base);
    setEditing(null);
  };
  const remove = (index: number) => setDraft(cases.filter((_, i) => i !== index));
  const openRaw = () => {
    setRawText(JSON.stringify(cases, null, 2));
    setRawError(null);
    setRawMode(true);
  };
  const applyRaw = () => {
    try {
      const parsed = JSON.parse(rawText);
      if (!Array.isArray(parsed) || parsed.some((x) => typeof x !== "object" || x === null || Array.isArray(x))) throw new Error("JSON must be an array of case objects");
      setDraft(parsed);
      setRawError(null);
      setRawMode(false);
      toast.info("JSON applied to the draft. Save to create a new version.");
    } catch (err) {
      setRawError(err instanceof Error ? err.message : String(err));
    }
  };
  const viewingOld = viewVersion !== null && viewVersion !== d.current_version;
  const columns = LIST_COLUMNS[d.task_type] ?? [];

  return (
    <div className="stack-lg">
      <PageHeader
        eyebrow={`Dataset · ${taskLabel(d.task_type)}`}
        title={d.name}
        subtitle={d.description || undefined}
        actions={
          <Field label="Version" className="field-narrow">
            <select
              value={viewVersion ?? d.current_version}
              onChange={(e) => {
                const v = Number(e.target.value);
                setViewVersion(v === d.current_version ? null : v);
                setDraft(null);
              }}
              disabled={!!draft}
              title={draft ? "Save or discard your draft first" : undefined}
            >
              {d.versions.map((v) => (
                <option key={v.version} value={v.version}>
                  v{v.version}
                  {v.version === d.current_version ? " (current)" : ""}
                </option>
              ))}
            </select>
          </Field>
        }
      />
      <div className="meta-line small muted">
        <code>{d.id}</code> · v{d.version.version} · {d.version.case_count} cases · hash <code>{shortHash(d.version.content_hash)}</code> · {d.version.change_note} ·{" "}
        {date(d.version.created_at)}
      </div>
      {viewingOld && (
        <Alert tone="orange" title={`Viewing version ${viewVersion} (read-only snapshot)`}>
          Past versions are immutable. Editing starts a draft from this version; saving creates version {d.current_version + 1}.{" "}
          <button type="button" className="button small" onClick={() => setViewVersion(null)}>
            Back to current
          </button>
        </Alert>
      )}

      <div className="grid-2-1">
        <div className="stack-lg">
          <Tabs
            ariaLabel="Dataset sections"
            value={tab}
            onChange={setTab}
            tabs={[
              { id: "cases", label: `Cases (${cases.length})` },
              { id: "versions", label: `Versions & diff (${d.versions.length})` },
            ]}
          />
          {tab === "cases" && (
            <div className="stack-lg">
              {draft && (
                <div className="draft-bar" role="region" aria-label="Unsaved changes">
                  <div>
                    <strong>Unsaved draft</strong>
                    <span className="muted small"> · {draft.length} cases · saving creates version {d.current_version + 1}</span>
                  </div>
                  <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Change note (what changed and why)" aria-label="Change note" maxLength={500} />
                  <div className="button-row">
                    <button type="button" className="button primary" onClick={() => save.mutate()} disabled={save.isPending} data-testid="case-save-version">
                      {save.isPending ? "Saving…" : "Save as new version"}
                    </button>
                    <button type="button" className="button" onClick={() => setDraft(null)}>
                      Discard
                    </button>
                  </div>
                </div>
              )}
              <Card
                title="Test cases"
                actions={
                  <div className="button-row">
                    {allTags.length > 0 && (
                      <select value={tagFilter} onChange={(e) => setTagFilter(e.target.value)} aria-label="Filter by tag">
                        <option value="">All tags</option>
                        {allTags.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    )}
                    <button type="button" className="button" onClick={rawMode ? () => setRawMode(false) : openRaw}>
                      {rawMode ? "Back to table" : "{ } Edit raw JSON"}
                    </button>
                    <button type="button" className="button primary" onClick={() => startEdit(null)} data-testid="case-add">
                      + Add case
                    </button>
                  </div>
                }
              >
                {rawMode ? (
                  <div className="stack">
                    <textarea className="mono raw-json" value={rawText} onChange={(e) => setRawText(e.target.value)} rows={22} aria-label="Raw cases JSON" spellCheck={false} />
                    {rawError && (
                      <p className="text-red" role="alert">
                        {rawError}
                      </p>
                    )}
                    <div className="button-row">
                      <button type="button" className="button primary" onClick={applyRaw}>
                        Apply to draft
                      </button>
                      <button type="button" className="button" onClick={() => setRawMode(false)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : cases.length === 0 ? (
                  <EmptyState
                    title="No cases yet"
                    body="Add positive and negative cases with measurable expectations."
                    action={
                      <button type="button" className="button primary" onClick={() => startEdit(null)}>
                        + Add the first case
                      </button>
                    }
                  />
                ) : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Case</th>
                          <th>Category</th>
                          <th>Polarity</th>
                          <th>Tags</th>
                          {columns.map((col) => (
                            <th key={col}>{col}</th>
                          ))}
                          <th aria-label="Actions" />
                        </tr>
                      </thead>
                      <tbody>
                        {shown.map(({ c, i }) => (
                          <tr key={`${String(c.id)}-${i}`}>
                            <td>
                              <strong>{String(c.name ?? c.id)}</strong> <code className="small muted">{String(c.id ?? "")}</code>
                              <div className="small muted truncate">{String(c.input ?? "")}</div>
                            </td>
                            <td className="small">{String(c.category ?? "general")}</td>
                            <td>
                              <Badge tone={c.polarity === "negative" ? "purple" : "neutral"}>{String(c.polarity ?? "positive")}</Badge>
                            </td>
                            <td>
                              <Tags tags={c.tags as string[]} />
                            </td>
                            {columns.map((col) => (
                              <td key={col} className="small mono">
                                {formatValue(c[col])}
                              </td>
                            ))}
                            <td>
                              <div className="button-row nowrap">
                                <button type="button" className="button small" onClick={() => startEdit(i)}>
                                  Edit
                                </button>
                                <ConfirmButton className="button small danger" confirmText="Delete?" onConfirm={() => remove(i)}>
                                  Delete
                                </ConfirmButton>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
              <p className="small muted">
                Use this dataset in an experiment from the <Link to="/playground">Evaluation playground</Link>.
              </p>
            </div>
          )}
          {tab === "versions" && <VersionsPanel dataset={d} onView={(v) => (setViewVersion(v === d.current_version ? null : v), setTab("cases"))} />}
        </div>
        <div className="stack-lg">
          <Card title="Quality report" subtitle={draft ? "Reflects the saved version, not your draft." : undefined}>
            {quality.isLoading && <Skeleton lines={6} />}
            {quality.isError && <ErrorState error={quality.error} />}
            {quality.data && <QualityReport report={quality.data} scoreTestId="quality-score" />}
          </Card>
          <DatasetGuidance />
        </div>
      </div>

      <Drawer open={!!editing} onClose={() => setEditing(null)} title={editing?.index === null ? "Add case" : `Edit case ${String(editing?.initial.id ?? "")}`} wide>
        {editing && (
          <div className="stack">
            <CaseEditor
              taskType={d.task_type}
              initial={editing.initial}
              existingIds={cases.map((c) => String(c.id))}
              isNew={editing.index === null}
              onSave={applyCase}
              onCancel={() => setEditing(null)}
            />
            {editing.index !== null && (
              <details className="collapsible">
                <summary>Current JSON</summary>
                <JsonView value={editing.initial} />
              </details>
            )}
          </div>
        )}
      </Drawer>
    </div>
  );
}
