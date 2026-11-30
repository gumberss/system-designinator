import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { newIdempotencyKey, requestFull } from "../api/client";
import { useConfig, useConfigs, useDataset, useDatasets, usePresets } from "../api/queries";
import type { RunSummary, TaskType } from "../api/types";
import { date, taskLabel } from "../lib/format";
import { ConfigSelect, DatasetSelect, FailureInfo, FailureSelect, SystemHint, SystemSelect, UnavailableHint } from "./Selectors";
import { useApiMutation, useToast } from "./Toast";
import { Badge, Card, Chip, Field } from "./ui";

export interface RunFormValues {
  system_version_id: string;
  dataset_id: string;
  dataset_version: string;
  evaluator_config_id: string;
  evaluator_config_version: string;
  failure_mode: string;
  label: string;
}

const CORE_FAILURES = ["hallucination", "constraint", "tool"];

export function FailurePresetsPanel({ taskType, selected, onSelect }: { taskType: TaskType | undefined; selected: string; onSelect: (id: string) => void }) {
  const presets = usePresets();
  const modes = presets.data?.failure_modes ?? [];
  const allowed = new Set(taskType ? presets.data?.task_failure_modes[taskType] ?? [] : []);
  const sorted = [...modes].sort((a, b) => Number(CORE_FAILURES.includes(b.id)) - Number(CORE_FAILURES.includes(a.id)));
  return (
    <Card title="Failure presets" subtitle="Inject a realistic failure into the AI system and see which evaluators catch it. The first three are the core failure classes.">
      <div className="preset-grid">
        {sorted
          .filter((f) => f.id !== "none")
          .map((f) => {
            const core = CORE_FAILURES.includes(f.id);
            const enabled = allowed.has(f.id);
            return (
              <button
                key={f.id}
                type="button"
                className={`preset-card${core ? " core" : ""}${selected === f.id ? " selected" : ""}`}
                disabled={!enabled}
                onClick={() => onSelect(f.id)}
                aria-pressed={selected === f.id}
                title={enabled ? "Use this failure injection" : `Not available for ${taskType ? taskLabel(taskType) : "this"} tasks`}
              >
                <span className="preset-head">
                  <strong>{f.name}</strong>
                  {core && <Badge tone="red">core</Badge>}
                </span>
                <span className="small muted">{f.description}</span>
                <span className="preset-detect">
                  {f.detected_by.map((d) => (
                    <Chip key={d} tone="green">
                      {d}
                    </Chip>
                  ))}
                </span>
                <span className="small muted">Applies to: {f.task_types.map(taskLabel).join(", ")}</span>
              </button>
            );
          })}
      </div>
    </Card>
  );
}

export default function RunForm({ onCreated, initial }: { onCreated: (run: RunSummary) => void; initial?: Partial<RunFormValues> }) {
  const qc = useQueryClient();
  const toast = useToast();
  const datasets = useDatasets();
  const configs = useConfigs();
  const presets = usePresets();
  const [v, setV] = useState<RunFormValues>({
    system_version_id: "travel-v3",
    dataset_id: "ds-travel-reco",
    dataset_version: "",
    evaluator_config_id: "ec-reco-deterministic",
    evaluator_config_version: "",
    failure_mode: "none",
    label: "",
    ...initial,
  });
  const keyRef = useRef(newIdempotencyKey());
  const dataset = useDataset(v.dataset_id);
  const config = useConfig(v.evaluator_config_id || null);
  const taskType = datasets.data?.find((d) => d.id === v.dataset_id)?.task_type;

  const set = (patch: Partial<RunFormValues>) => {
    keyRef.current = newIdempotencyKey();
    setV((prev) => ({ ...prev, ...patch }));
  };

  // Keep the evaluator config and failure mode compatible with the dataset's task type.
  useEffect(() => {
    if (!taskType || !configs.data) return;
    const current = configs.data.find((c) => c.id === v.evaluator_config_id);
    if (!current || current.task_type !== taskType) {
      const first = configs.data.find((c) => c.task_type === taskType);
      setV((prev) => ({ ...prev, evaluator_config_id: first?.id ?? "", evaluator_config_version: "" }));
    }
    const allowed = presets.data?.task_failure_modes[taskType];
    if (allowed && !allowed.includes(v.failure_mode)) setV((prev) => ({ ...prev, failure_mode: "none" }));
  }, [taskType, configs.data, presets.data, v.evaluator_config_id, v.failure_mode]);

  const mutation = useApiMutation({
    mutationFn: async (values: RunFormValues) => {
      const body = {
        system_version_id: values.system_version_id,
        dataset_id: values.dataset_id,
        dataset_version: values.dataset_version ? Number(values.dataset_version) : null,
        evaluator_config_id: values.evaluator_config_id,
        evaluator_config_version: values.evaluator_config_version ? Number(values.evaluator_config_version) : null,
        failure_mode: values.failure_mode,
        label: values.label,
      };
      return requestFull<RunSummary>("POST", "/runs", body, { "Idempotency-Key": keyRef.current });
    },
    onSuccess: (res) => {
      if (res.headers.get("Idempotent-Replay") === "true") toast.info("Same request detected: showing the run that was already created.");
      else toast.success("Run queued. Results stream in as cases finish.");
      keyRef.current = newIdempotencyKey();
      qc.invalidateQueries({ queryKey: ["runs"] });
      onCreated(res.data);
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (mutation.isPending) return;
    mutation.mutate(v);
  };

  const versions = dataset.data?.versions ?? [];
  const configVersions = config.data?.versions ?? [];
  const selectedConfig = useMemo(() => configs.data?.find((c) => c.id === v.evaluator_config_id), [configs.data, v.evaluator_config_id]);

  return (
    <div className="stack-lg">
      <Card title="Configure an experiment" subtitle="A run = one system version × one dataset version × one evaluator configuration version. Inputs are snapshotted, so results stay reproducible.">
        <form className="form-grid" onSubmit={submit}>
          <Field label="AI system version" hint={<SystemHint systemId={v.system_version_id} />}>
            <SystemSelect value={v.system_version_id} onChange={(x) => set({ system_version_id: x })} testId="run-system-select" />
          </Field>
          <div className="field-pair">
            <Field label="Dataset" hint={taskType ? `Task type: ${taskLabel(taskType)}` : undefined}>
              <DatasetSelect value={v.dataset_id} onChange={(x) => set({ dataset_id: x, dataset_version: "" })} testId="run-dataset-select" />
            </Field>
            <Field label="Version" className="field-narrow">
              <select value={v.dataset_version} onChange={(e) => set({ dataset_version: e.target.value })} aria-label="Dataset version">
                <option value="">Current</option>
                {versions.map((ver) => (
                  <option key={ver.version} value={ver.version}>
                    v{ver.version} · {date(ver.created_at)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="field-pair">
            <Field label="Evaluator configuration" hint={selectedConfig?.description || (selectedConfig ? `${selectedConfig.current.evaluators.map((e) => e.evaluator_id).join(", ")}` : undefined)}>
              <ConfigSelect value={v.evaluator_config_id} onChange={(x) => set({ evaluator_config_id: x, evaluator_config_version: "" })} taskType={taskType} testId="run-config-select" />
            </Field>
            <Field label="Version" className="field-narrow">
              <select value={v.evaluator_config_version} onChange={(e) => set({ evaluator_config_version: e.target.value })} aria-label="Evaluator configuration version">
                <option value="">Current</option>
                {configVersions.map((ver) => (
                  <option key={ver.version} value={ver.version}>
                    v{ver.version}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Failure injection" hint={<FailureInfo failureId={v.failure_mode} />}>
            <FailureSelect value={v.failure_mode} onChange={(x) => set({ failure_mode: x })} taskType={taskType} testId="run-failure-select" />
          </Field>
          <Field label="Label (optional)">
            <input value={v.label} onChange={(e) => set({ label: e.target.value })} maxLength={200} placeholder="e.g. Baseline before prompt change" />
          </Field>
          <div className="form-actions">
            <UnavailableHint />
            <button type="submit" className="button primary" data-testid="run-submit" disabled={mutation.isPending || !v.evaluator_config_id}>
              {mutation.isPending ? "Starting…" : "▶ Run experiment"}
            </button>
          </div>
        </form>
      </Card>
      <FailurePresetsPanel taskType={taskType} selected={v.failure_mode} onSelect={(id) => set({ failure_mode: id })} />
    </div>
  );
}
