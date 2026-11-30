import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { SystemSelect } from "./Selectors";
import { useApiMutation, useToast } from "./Toast";
import { Field } from "./ui";

export interface SimulateResult {
  batch_id: string;
  count: number;
  sampled: number;
  scenario: string;
}

const DEFAULT_SCENARIOS: Record<string, string> = {
  steady: "Healthy traffic on the selected version.",
  hallucination_spike: "A silent model-provider update makes the assistant invent hotels during the most recent quarter of the window.",
  bad_deploy: "Version A is redeployed by mistake halfway through the window.",
};

export default function SimulateForm({ scenarios, onDone, compact }: { scenarios?: Record<string, string>; onDone?: (r: SimulateResult) => void; compact?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const list = scenarios ?? DEFAULT_SCENARIOS;
  const [scenario, setScenario] = useState("hallucination_spike");
  const [count, setCount] = useState(120);
  const [hours, setHours] = useState(24);
  const [system, setSystem] = useState("travel-v3");
  const [sampleRate, setSampleRate] = useState(0.3);
  const [judgeRate, setJudgeRate] = useState(0.1);
  const simulate = useApiMutation({
    mutationFn: () =>
      api.post<SimulateResult>("/production/simulate", { count, hours, scenario, system_version_id: system, sample_rate: sampleRate, judge_sample_rate: judgeRate }),
    onSuccess: (r) => {
      toast.success(`Simulated ${r.count} requests (${r.sampled} sampled for online evals).`);
      qc.invalidateQueries({ queryKey: ["production"] });
      qc.invalidateQueries({ queryKey: ["learning-module"] });
      onDone?.(r);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!simulate.isPending) simulate.mutate();
  };
  return (
    <form className={compact ? "form-row" : "form-grid"} onSubmit={submit}>
      <Field label="Scenario" hint={list[scenario]}>
        <select value={scenario} onChange={(e) => setScenario(e.target.value)} data-testid="simulate-scenario-select">
          {Object.keys(list).map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Requests" className="field-narrow">
        <input type="number" min={1} max={500} value={count} onChange={(e) => setCount(Math.max(1, Math.min(500, Number(e.target.value) || 1)))} data-testid="simulate-count" />
      </Field>
      {!compact && (
        <>
          <Field label="Spread over (hours)" className="field-narrow">
            <input type="number" min={1} max={168} value={hours} onChange={(e) => setHours(Math.max(1, Math.min(168, Number(e.target.value) || 1)))} />
          </Field>
          <Field label="System version in production">
            <SystemSelect value={system} onChange={setSystem} />
          </Field>
          <Field label={`Online eval sample rate: ${Math.round(sampleRate * 100)}%`}>
            <input type="range" min={0} max={1} step={0.05} value={sampleRate} onChange={(e) => setSampleRate(Number(e.target.value))} />
          </Field>
          <Field label={`LLM-judge sample rate (of sampled): ${Math.round(judgeRate * 100)}%`}>
            <input type="range" min={0} max={1} step={0.05} value={judgeRate} onChange={(e) => setJudgeRate(Number(e.target.value))} />
          </Field>
        </>
      )}
      <div className={compact ? "form-actions-inline" : "form-actions"}>
        <button type="submit" className="button primary" data-testid="simulate-run" disabled={simulate.isPending}>
          {simulate.isPending ? "Simulating…" : "▶ Simulate traffic"}
        </button>
      </div>
    </form>
  );
}
