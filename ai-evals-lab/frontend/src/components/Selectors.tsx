import { Link } from "react-router-dom";
import { useConfigs, useDatasets, usePresets, useSystems } from "../api/queries";
import type { FailurePreset, TaskType } from "../api/types";
import { taskLabel } from "../lib/format";
import { Badge, Chip } from "./ui";

interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  testId?: string;
  id?: string;
  disabled?: boolean;
  label?: string;
}

export function SystemSelect({ value, onChange, testId, id, disabled, label = "AI system version" }: SelectProps) {
  const systems = useSystems();
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} disabled={disabled || systems.isLoading} aria-label={label}>
      {systems.isLoading && <option>Loading…</option>}
      {(systems.data ?? []).map((s) => (
        <option key={s.id} value={s.id} disabled={s.available === false}>
          {s.name} · {s.provider}/{s.model}
          {s.available === false ? " (provider not configured)" : ""}
        </option>
      ))}
    </select>
  );
}

export function SystemHint({ systemId }: { systemId: string }) {
  const systems = useSystems();
  const s = systems.data?.find((x) => x.id === systemId);
  if (!s) return null;
  return (
    <span className="field-hint">
      {s.description} <Badge tone="gray">{s.prompt_version}</Badge>
    </span>
  );
}

export function UnavailableHint() {
  const systems = useSystems();
  const unavailable = (systems.data ?? []).filter((s) => s.available === false);
  if (!unavailable.length) return null;
  return (
    <p className="field-hint">
      {unavailable.length} real-provider system{unavailable.length > 1 ? "s are" : " is"} disabled because the provider is not configured. See <Link to="/settings">Settings → Providers</Link>.
    </p>
  );
}

export function DatasetSelect({ value, onChange, testId, id, disabled, taskType, label = "Dataset" }: SelectProps & { taskType?: TaskType }) {
  const datasets = useDatasets();
  const list = (datasets.data ?? []).filter((d) => !taskType || d.task_type === taskType);
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} disabled={disabled || datasets.isLoading} aria-label={label}>
      {datasets.isLoading && <option>Loading…</option>}
      {list.map((d) => (
        <option key={d.id} value={d.id}>
          {d.name} · {taskLabel(d.task_type)} · v{d.current_version} · {d.version.case_count} cases
        </option>
      ))}
    </select>
  );
}

export function ConfigSelect({ value, onChange, testId, id, disabled, taskType, label = "Evaluator configuration" }: SelectProps & { taskType?: TaskType }) {
  const configs = useConfigs();
  const list = (configs.data ?? []).filter((c) => !taskType || c.task_type === taskType);
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} disabled={disabled || configs.isLoading} aria-label={label}>
      {configs.isLoading && <option>Loading…</option>}
      {list.length === 0 && !configs.isLoading && <option value="">No configuration for this task type</option>}
      {list.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name} · v{c.current_version} · {c.current.evaluators.length} evaluators
        </option>
      ))}
    </select>
  );
}

export function useFailureModes(taskType: TaskType | undefined): FailurePreset[] {
  const presets = usePresets();
  if (!presets.data) return [];
  const allowed = taskType ? presets.data.task_failure_modes[taskType] ?? [] : presets.data.failure_modes.map((f) => f.id);
  return allowed.map((id) => presets.data!.failure_modes.find((f) => f.id === id)).filter((f): f is FailurePreset => !!f);
}

export function FailureSelect({ value, onChange, testId, id, disabled, taskType, label = "Failure injection" }: SelectProps & { taskType?: TaskType }) {
  const modes = useFailureModes(taskType);
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} disabled={disabled || !modes.length} aria-label={label}>
      {!modes.length && <option value="none">none</option>}
      {modes.map((f) => (
        <option key={f.id} value={f.id}>
          {f.name} ({f.id})
        </option>
      ))}
    </select>
  );
}

export function FailureInfo({ failureId }: { failureId: string }) {
  const presets = usePresets();
  const f = presets.data?.failure_modes.find((x) => x.id === failureId);
  if (!f) return null;
  return (
    <div className="failure-info">
      <p className="small">{f.description}</p>
      {f.detected_by.length > 0 && (
        <div className="small">
          <span className="muted">Detected by: </span>
          {f.detected_by.map((d) => (
            <Chip key={d} tone="green">
              {d}
            </Chip>
          ))}
        </div>
      )}
    </div>
  );
}
