import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, newIdempotencyKey } from "../api/client";
import { useConfigs, useDatasets, usePresets } from "../api/queries";
import { ConfigSelect, DatasetSelect, FailureInfo, FailureSelect, SystemSelect } from "./Selectors";
import { useApiMutation, useToast } from "./Toast";
import { Field } from "./ui";

export interface RegressionStart {
  comparison_id: string;
  baseline_run_id: string;
  candidate_run_id: string;
}

interface Values {
  dataset_id: string;
  evaluator_config_id: string;
  baseline_system_version_id: string;
  candidate_system_version_id: string;
  failure_mode: string;
}

export default function RegressionForm({ onStarted, compact, initial }: { onStarted: (r: RegressionStart) => void; compact?: boolean; initial?: Partial<Values> }) {
  const qc = useQueryClient();
  const toast = useToast();
  const datasets = useDatasets();
  const configs = useConfigs();
  const presets = usePresets();
  const [v, setV] = useState<Values>({
    dataset_id: "ds-travel-reco",
    evaluator_config_id: "ec-reco-deterministic",
    baseline_system_version_id: "travel-v1",
    candidate_system_version_id: "travel-v2",
    failure_mode: "none",
    ...initial,
  });
  const keyRef = useRef(newIdempotencyKey());
  const taskType = datasets.data?.find((d) => d.id === v.dataset_id)?.task_type;
  const set = (patch: Partial<Values>) => {
    keyRef.current = newIdempotencyKey();
    setV((prev) => ({ ...prev, ...patch }));
  };

  useEffect(() => {
    if (!taskType || !configs.data) return;
    const current = configs.data.find((c) => c.id === v.evaluator_config_id);
    if (!current || current.task_type !== taskType) {
      setV((prev) => ({ ...prev, evaluator_config_id: configs.data!.find((c) => c.task_type === taskType)?.id ?? "" }));
    }
    const allowed = presets.data?.task_failure_modes[taskType];
    if (allowed && !allowed.includes(v.failure_mode)) setV((prev) => ({ ...prev, failure_mode: "none" }));
  }, [taskType, configs.data, presets.data, v.evaluator_config_id, v.failure_mode]);

  const start = useApiMutation({
    mutationFn: (values: Values) => api.post<RegressionStart>("/regression", values, { "Idempotency-Key": keyRef.current }),
    onSuccess: (res) => {
      keyRef.current = newIdempotencyKey();
      toast.success("Regression test started: both versions are running on the same dataset and evaluators.");
      qc.invalidateQueries({ queryKey: ["runs"] });
      qc.invalidateQueries({ queryKey: ["comparisons"] });
      onStarted(res);
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (v.baseline_system_version_id === v.candidate_system_version_id) {
      toast.error("Choose two different system versions.");
      return;
    }
    if (!start.isPending) start.mutate(v);
  };

  return (
    <form className={compact ? "form-row" : "form-grid"} onSubmit={submit}>
      <Field label="Dataset">
        <DatasetSelect value={v.dataset_id} onChange={(x) => set({ dataset_id: x })} testId="regression-dataset-select" />
      </Field>
      <Field label="Evaluator configuration">
        <ConfigSelect value={v.evaluator_config_id} onChange={(x) => set({ evaluator_config_id: x })} taskType={taskType} testId="regression-config-select" />
      </Field>
      <Field label="Baseline (current)">
        <SystemSelect value={v.baseline_system_version_id} onChange={(x) => set({ baseline_system_version_id: x })} testId="regression-baseline-select" label="Baseline system" />
      </Field>
      <Field label="Candidate (proposed change)">
        <SystemSelect value={v.candidate_system_version_id} onChange={(x) => set({ candidate_system_version_id: x })} testId="regression-candidate-select" label="Candidate system" />
      </Field>
      <Field label="Failure injection (both runs)" hint={compact ? undefined : <FailureInfo failureId={v.failure_mode} />}>
        <FailureSelect value={v.failure_mode} onChange={(x) => set({ failure_mode: x })} taskType={taskType} testId="regression-failure-select" />
      </Field>
      <div className={compact ? "form-actions-inline" : "form-actions"}>
        <button type="submit" className="button primary" data-testid="regression-submit" disabled={start.isPending || !v.evaluator_config_id}>
          {start.isPending ? "Starting…" : "⇄ Run regression test"}
        </button>
      </div>
    </form>
  );
}
