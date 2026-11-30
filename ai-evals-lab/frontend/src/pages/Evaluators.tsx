import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { keys, useConfig, useConfigs, useEvaluators, usePresets, useProviders } from "../api/queries";
import type { EvaluatorConfig, EvaluatorMeta, JudgeConfig, TaskType } from "../api/types";
import JudgeLab from "../components/labs/JudgeLab";
import { KIND_LABELS } from "../components/Outcomes";
import { useApiMutation, useToast } from "../components/Toast";
import { Badge, Card, Chip, Code, Collapsible, EmptyState, ErrorState, Field, JsonView, KeyValue, PageHeader, Skeleton, Tabs } from "../components/ui";
import { date, pct, shortHash, taskLabel } from "../lib/format";

const KIND_ORDER = ["deterministic", "llm_judge", "rag_retrieval", "rag_generation", "agent_trajectory", "agent_final"];
const KIND_DESCRIPTIONS: Record<string, string> = {
  deterministic: "Plain code checks: schema, grounding, budget, city, distance. Fast, free, reproducible.",
  llm_judge: "A model grades qualities that resist exact checks. Flexible but biased; calibrate it.",
  rag_retrieval: "Did retrieval surface the right documents, and in what rank?",
  rag_generation: "Did the generator use the context faithfully and answer the question?",
  agent_trajectory: "Did the agent pick the right tools, arguments, and order, without waste?",
  agent_final: "Is the agent's final answer correct and within the user's constraints?",
};

function Registry() {
  const evaluators = useEvaluators();
  const [taskFilter, setTaskFilter] = useState<string>("");
  if (evaluators.isLoading) return <Skeleton lines={8} />;
  if (evaluators.isError) return <ErrorState error={evaluators.error} />;
  const list = (evaluators.data ?? []).filter((e) => !taskFilter || e.task_types.includes(taskFilter as TaskType));
  const groups = KIND_ORDER.map((k) => [k, list.filter((e) => e.kind === k)] as const).filter(([, l]) => l.length);
  return (
    <div className="stack-lg">
      <div className="segmented" role="group" aria-label="Filter by task type">
        {["", "recommendation", "rag_qa", "agent"].map((t) => (
          <button key={t || "all"} type="button" className={taskFilter === t ? "active" : ""} onClick={() => setTaskFilter(t)} aria-pressed={taskFilter === t}>
            {t ? taskLabel(t) : "All task types"}
          </button>
        ))}
      </div>
      {groups.map(([kind, items]) => (
        <section key={kind}>
          <h2 className="group-title">
            {KIND_LABELS[kind] ?? kind} <span className="muted small">({items.length})</span>
          </h2>
          <p className="muted small">{KIND_DESCRIPTIONS[kind]}</p>
          <div className="evaluator-grid">
            {items.map((e) => (
              <EvaluatorCard key={e.id} e={e} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function EvaluatorCard({ e }: { e: EvaluatorMeta }) {
  return (
    <Card className="evaluator-card">
      <div className="row-between">
        <h3>{e.name}</h3>
        <code className="small muted">{e.id}</code>
      </div>
      <p className="small">{e.description}</p>
      <p className="small">
        <span className="muted">When to use: </span>
        {e.when_to_use}
      </p>
      <div className="small">
        {e.task_types.map((t) => (
          <Chip key={t}>{taskLabel(t)}</Chip>
        ))}
        {Object.entries(e.default_params).map(([k, v]) => (
          <Chip key={k} tone="blue">
            {k}={String(v)}
          </Chip>
        ))}
      </div>
      <Collapsible title="Source code">
        <Code>{e.source}</Code>
      </Collapsible>
    </Card>
  );
}

const DEFAULT_JUDGE: JudgeConfig = { provider: "simulated", model: "sim-large", threshold: 0.7, temperature: 0, bias_profile: "none" };

function ConfigForm({ existing, onDone }: { existing?: EvaluatorConfig; onDone: (c: EvaluatorConfig) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const evaluators = useEvaluators();
  const providers = useProviders();
  const presets = usePresets();
  const [name, setName] = useState(existing?.name ?? "");
  const [description, setDescription] = useState(existing?.description ?? "");
  const [taskType, setTaskType] = useState<TaskType>(existing?.task_type ?? "recommendation");
  const [selected, setSelected] = useState<string[]>(existing?.current.evaluators.map((e) => e.evaluator_id) ?? []);
  const [judge, setJudge] = useState<JudgeConfig>({ ...DEFAULT_JUDGE, ...(existing?.current.judge ?? {}) } as JudgeConfig);
  const [note, setNote] = useState("");
  const compatible = (evaluators.data ?? []).filter((e) => e.task_types.includes(taskType));
  useEffect(() => {
    if (!existing) setSelected((s) => s.filter((id) => compatible.some((e) => e.id === id)));
  }, [taskType]);
  const hasJudge = selected.includes("llm_judge");
  const provider = providers.data?.find((p) => p.name === judge.provider);

  const save = useApiMutation({
    mutationFn: () => {
      const body = { evaluators: selected.map((id) => ({ evaluator_id: id })), judge: hasJudge ? judge : null, change_note: note };
      return existing
        ? api.post<EvaluatorConfig>(`/evaluator-configs/${existing.id}/versions`, body)
        : api.post<EvaluatorConfig>("/evaluator-configs", { ...body, name, description, task_type: taskType });
    },
    onSuccess: (c) => {
      toast.success(existing ? `Saved version ${c.current_version} of “${c.name}”.` : `Created “${c.name}”.`);
      qc.invalidateQueries({ queryKey: keys.configs });
      qc.setQueryData(keys.config(c.id), c);
      onDone(c);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <form className="stack" onSubmit={submit}>
      {!existing && (
        <div className="form-row">
          <Field label="Name">
            <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={160} />
          </Field>
          <Field label="Task type">
            <select value={taskType} onChange={(e) => setTaskType(e.target.value as TaskType)}>
              <option value="recommendation">Recommendation</option>
              <option value="rag_qa">RAG Q&amp;A</option>
              <option value="agent">Agent</option>
            </select>
          </Field>
          <Field label="Description">
            <input value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
        </div>
      )}
      <fieldset className="evaluator-picker">
        <legend>Evaluators compatible with {taskLabel(taskType)} tasks</legend>
        {compatible.map((e) => (
          <label key={e.id} className={`pick${selected.includes(e.id) ? " picked" : ""}`}>
            <input type="checkbox" checked={selected.includes(e.id)} onChange={() => toggle(e.id)} />
            <span>
              <strong>{e.name}</strong> <Badge tone="gray">{KIND_LABELS[e.kind] ?? e.kind}</Badge>
              <span className="small muted block">{e.description}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {hasJudge && (
        <Card title="Judge settings" className="nested">
          <div className="form-row">
            <Field label="Provider">
              <select value={judge.provider} onChange={(e) => {
                const p = providers.data?.find((x) => x.name === e.target.value);
                setJudge({ ...judge, provider: e.target.value, model: p?.default_model || p?.models[0] || judge.model });
              }}>
                {(providers.data ?? []).map((p) => (
                  <option key={p.name} value={p.name} disabled={!p.configured}>
                    {p.name}
                    {p.configured ? "" : " (not configured)"}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Model">
              <select value={judge.model} onChange={(e) => setJudge({ ...judge, model: e.target.value })}>
                {(provider?.models.length ? provider.models : [judge.model]).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={`Threshold: ${pct(judge.threshold)}`} className="field-narrow">
              <input type="range" min={0} max={1} step={0.05} value={judge.threshold} onChange={(e) => setJudge({ ...judge, threshold: Number(e.target.value) })} />
            </Field>
            <Field label={`Temperature: ${judge.temperature}`} className="field-narrow">
              <input type="range" min={0} max={1} step={0.1} value={judge.temperature} onChange={(e) => setJudge({ ...judge, temperature: Number(e.target.value) })} />
            </Field>
            <Field label="Bias profile" hint={presets.data?.judge.bias_profiles[judge.bias_profile]}>
              <select value={judge.bias_profile} onChange={(e) => setJudge({ ...judge, bias_profile: e.target.value })}>
                {["none", "verbosity", "leniency"].map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </Card>
      )}
      <Field label="Change note">
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={existing ? "What changed and why" : "Initial version"} />
      </Field>
      <div>
        <button type="submit" className="button primary" disabled={save.isPending || !selected.length || (!existing && !name.trim())}>
          {save.isPending ? "Saving…" : existing ? `Save as version ${existing.current_version + 1}` : "Create configuration"}
        </button>
      </div>
    </form>
  );
}

function ConfigDetail({ id }: { id: string }) {
  const config = useConfig(id);
  const [mode, setMode] = useState<"view" | "edit">("view");
  useEffect(() => setMode("view"), [id]);
  if (config.isLoading) return <Skeleton lines={6} />;
  if (config.isError) return <ErrorState error={config.error} />;
  const c = config.data;
  if (!c) return null;
  return (
    <Card
      title={c.name}
      subtitle={`${taskLabel(c.task_type)} · current version v${c.current_version}${c.description ? ` · ${c.description}` : ""}`}
      actions={
        <button type="button" className="button" onClick={() => setMode(mode === "edit" ? "view" : "edit")}>
          {mode === "edit" ? "Cancel" : "+ New version"}
        </button>
      }
    >
      {mode === "edit" ? (
        <ConfigForm existing={c} onDone={() => setMode("view")} />
      ) : (
        <div className="stack">
          {(c.versions ?? []).map((v) => (
            <Collapsible
              key={v.id}
              defaultOpen={v.version === c.current_version}
              title={
                <span>
                  <strong>v{v.version}</strong> {v.version === c.current_version && <Badge tone="green">current</Badge>} <span className="muted small">{v.change_note}</span>
                </span>
              }
            >
              <KeyValue
                items={[
                  ["Evaluators", <span key="e">{v.evaluators.map((e) => <Chip key={e.evaluator_id}>{e.evaluator_id}</Chip>)}</span>],
                  ["Judge", v.judge && Object.keys(v.judge).length ? <JsonView key="j" value={v.judge} maxHeight={180} /> : <span className="muted">No LLM judge</span>],
                  ["Content hash", <code key="h">{shortHash(v.content_hash)}</code>],
                  ["Created", date(v.created_at)],
                ]}
              />
              {v.judge?.bias_profile && v.judge.bias_profile !== "none" && (
                <p className="text-orange small">⚠ This version uses a biased judge ({v.judge.bias_profile}). Calibrate it in the Judge lab before trusting it.</p>
              )}
            </Collapsible>
          ))}
        </div>
      )}
    </Card>
  );
}

function Configurations() {
  const configs = useConfigs();
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const current = useMemo(() => selected ?? configs.data?.[0]?.id ?? null, [selected, configs.data]);
  if (configs.isLoading) return <Skeleton lines={6} />;
  if (configs.isError) return <ErrorState error={configs.error} />;
  return (
    <div className="grid-1-2">
      <Card
        title="Configurations"
        actions={
          <button type="button" className="button primary small" onClick={() => setCreating(true)}>
            + New
          </button>
        }
      >
        {!configs.data?.length ? (
          <EmptyState title="No configurations" />
        ) : (
          <ul className="select-list">
            {configs.data.map((c) => (
              <li key={c.id}>
                <button type="button" className={current === c.id && !creating ? "active" : ""} onClick={() => (setSelected(c.id), setCreating(false))}>
                  <strong>{c.name}</strong>
                  <span className="small muted">
                    {taskLabel(c.task_type)} · v{c.current_version} · {c.current.evaluators.length} evaluators
                    {c.current.judge?.bias_profile && c.current.judge.bias_profile !== "none" ? ` · ${c.current.judge.bias_profile} judge` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {creating ? (
        <Card title="New evaluator configuration" actions={<button type="button" className="button" onClick={() => setCreating(false)}>Cancel</button>}>
          <ConfigForm
            onDone={(c) => {
              setCreating(false);
              setSelected(c.id);
            }}
          />
        </Card>
      ) : current ? (
        <ConfigDetail id={current} />
      ) : null}
    </div>
  );
}

export default function Evaluators() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "registry";
  return (
    <div className="stack-lg">
      <PageHeader
        eyebrow="Evaluators"
        title="Evaluators & configurations"
        subtitle="Evaluators check one property each. Configurations bundle evaluators (and judge settings) into versioned suites that runs reference."
      />
      <Tabs
        ariaLabel="Evaluator sections"
        value={tab}
        onChange={(id) => setParams(id === "registry" ? {} : { tab: id }, { replace: true })}
        tabs={[
          { id: "registry", label: "Registry" },
          { id: "configs", label: "Configurations" },
          { id: "judge", label: "Judge lab" },
        ]}
      />
      {tab === "registry" && <Registry />}
      {tab === "configs" && <Configurations />}
      {tab === "judge" && <JudgeLab />}
    </div>
  );
}
