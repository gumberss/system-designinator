import { useState, type FormEvent, type ReactNode } from "react";
import type { Dict, TaskType } from "../api/types";
import { Field } from "./ui";

type Kind = "text" | "textarea" | "number" | "list" | "lines" | "json" | "bool" | "polarity";

interface FieldDef {
  key: string;
  label: string;
  kind: Kind;
  hint?: string;
  required?: boolean;
  wide?: boolean;
}

const COMMON: FieldDef[] = [
  { key: "name", label: "Name", kind: "text" },
  { key: "input", label: "Input (user request)", kind: "textarea", required: true, wide: true },
  { key: "category", label: "Category", kind: "text", hint: "e.g. budget, distance, out-of-scope" },
  { key: "polarity", label: "Polarity", kind: "polarity" },
  { key: "tags", label: "Tags", kind: "list", hint: "comma-separated" },
];

export const CASE_FIELDS: Record<TaskType, FieldDef[]> = {
  recommendation: [
    ...COMMON,
    { key: "expected_city", label: "Expected city", kind: "text" },
    { key: "max_price", label: "Max price (USD/night)", kind: "number" },
    { key: "landmark", label: "Landmark", kind: "text" },
    { key: "max_distance_km", label: "Max distance (km)", kind: "number" },
    { key: "min_rating", label: "Min rating", kind: "number" },
    { key: "required_amenities", label: "Required amenities", kind: "list", hint: "comma-separated" },
    { key: "expected_hotel_ids", label: "Expected hotel IDs", kind: "list", hint: "comma-separated, e.g. H-101" },
    { key: "forbidden_hotel_ids", label: "Forbidden hotel IDs", kind: "list", hint: "comma-separated" },
    { key: "expect_no_results", label: "Expect no results (correct behavior is to refuse / return nothing)", kind: "bool", wide: true },
    { key: "expected_output", label: "Expected output (description)", kind: "textarea", wide: true },
    { key: "reference_answer", label: "Reference answer", kind: "textarea", wide: true },
  ],
  rag_qa: [
    ...COMMON,
    { key: "relevant_doc_ids", label: "Relevant document IDs", kind: "list", hint: "comma-separated, e.g. doc-H-101" },
    { key: "expected_facts", label: "Expected facts", kind: "lines", hint: "one fact per line, e.g. $185", wide: true },
    { key: "reference_answer", label: "Reference answer", kind: "textarea", wide: true },
  ],
  agent: [
    ...COMMON,
    { key: "expected_tools", label: "Expected tools", kind: "list", hint: "comma-separated: SearchHotels, GetHotelDetails, CalculateDistance" },
    { key: "max_tool_calls", label: "Max tool calls", kind: "number" },
    { key: "expected_args", label: "Expected arguments (JSON)", kind: "json", hint: '{"SearchHotels": {"city": "Paris", "max_price": 200}}', wide: true },
    { key: "expected_order", label: "Expected order (JSON)", kind: "json", hint: '["SearchHotels", "CalculateDistance"]', wide: true },
    { key: "expected_hotel_ids", label: "Expected hotel IDs", kind: "list", hint: "comma-separated" },
    { key: "expect_no_results", label: "Expect no results", kind: "bool" },
    { key: "expected_city", label: "Expected city", kind: "text" },
    { key: "max_price", label: "Max price (USD/night)", kind: "number" },
    { key: "landmark", label: "Landmark", kind: "text" },
    { key: "max_distance_km", label: "Max distance (km)", kind: "number" },
  ],
};

type FormState = Record<string, string | boolean>;

function toForm(testCase: Dict, fields: FieldDef[]): FormState {
  const state: FormState = { id: String(testCase.id ?? "") };
  for (const f of fields) {
    const v = testCase[f.key];
    if (f.kind === "bool") state[f.key] = !!v;
    else if (v === undefined || v === null) state[f.key] = f.kind === "polarity" ? "positive" : "";
    else if (f.kind === "list") state[f.key] = Array.isArray(v) ? v.join(", ") : String(v);
    else if (f.kind === "lines") state[f.key] = Array.isArray(v) ? v.join("\n") : String(v);
    else if (f.kind === "json") state[f.key] = JSON.stringify(v, null, 2);
    else state[f.key] = String(v);
  }
  return state;
}

function fromForm(state: FormState, fields: FieldDef[], original: Dict): Dict {
  const result: Dict = { ...original, id: String(state.id || original.id || "").trim() };
  for (const f of fields) {
    const raw = state[f.key];
    delete result[f.key];
    if (f.kind === "bool") {
      if (raw) result[f.key] = true;
      continue;
    }
    const text = String(raw ?? "").trim();
    if (!text) continue;
    if (f.kind === "number") {
      const n = Number(text);
      if (Number.isNaN(n)) throw new Error(`${f.label} must be a number`);
      result[f.key] = n;
    } else if (f.kind === "list") result[f.key] = text.split(",").map((s) => s.trim()).filter(Boolean);
    else if (f.kind === "lines") result[f.key] = text.split("\n").map((s) => s.trim()).filter(Boolean);
    else if (f.kind === "json") {
      try {
        result[f.key] = JSON.parse(text);
      } catch {
        throw new Error(`${f.label} is not valid JSON`);
      }
    } else result[f.key] = text;
  }
  if (!result.id) delete result.id;
  return result;
}

export default function CaseEditor({
  taskType, initial, existingIds, onSave, onCancel, isNew,
}: { taskType: TaskType; initial: Dict; existingIds: string[]; onSave: (c: Dict) => void; onCancel: () => void; isNew: boolean }) {
  const fields = CASE_FIELDS[taskType];
  const [state, setState] = useState<FormState>(() => toForm(initial, fields));
  const [error, setError] = useState<string | null>(null);
  const set = (key: string, value: string | boolean) => setState((s) => ({ ...s, [key]: value }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    try {
      const c = fromForm(state, fields, initial);
      if (!String(c.input ?? "").trim()) throw new Error("Input is required");
      if (c.id && c.id !== initial.id && existingIds.includes(c.id)) throw new Error(`Case id “${c.id}” already exists`);
      setError(null);
      onSave(c);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <form className="case-editor" onSubmit={submit}>
      <div className="form-grid">
        <Field label="Case ID" hint={isNew ? "Leave as is or choose a unique id" : "IDs link results across versions; keep them stable"}>
          <input value={String(state.id ?? "")} onChange={(e) => set("id", e.target.value)} disabled={!isNew} />
        </Field>
        {fields.map((f) => {
          const value = state[f.key];
          let control: ReactNode;
          if (f.kind === "bool")
            return (
              <label key={f.key} className={`checkbox-field${f.wide ? " span-2" : ""}`}>
                <input type="checkbox" checked={!!value} onChange={(e) => set(f.key, e.target.checked)} /> {f.label}
              </label>
            );
          if (f.kind === "polarity")
            control = (
              <select value={String(value)} onChange={(e) => set(f.key, e.target.value)}>
                <option value="positive">positive (system should do the right thing)</option>
                <option value="negative">negative (system should refuse / avoid a trap)</option>
              </select>
            );
          else if (f.kind === "textarea" || f.kind === "json" || f.kind === "lines")
            control = (
              <textarea
                value={String(value)}
                onChange={(e) => set(f.key, e.target.value)}
                rows={f.kind === "json" ? 4 : 2}
                className={f.kind === "json" ? "mono" : undefined}
                required={f.required}
                placeholder={f.kind === "json" ? f.hint : undefined}
              />
            );
          else control = <input type={f.kind === "number" ? "number" : "text"} step="any" value={String(value)} onChange={(e) => set(f.key, e.target.value)} required={f.required} />;
          return (
            <Field key={f.key} label={f.label} hint={f.kind === "json" ? undefined : f.hint} className={f.wide ? "span-2" : ""}>
              {control}
            </Field>
          );
        })}
      </div>
      {error && (
        <p className="text-red" role="alert">
          {error}
        </p>
      )}
      <div className="button-row">
        <button type="submit" className="button primary">
          {isNew ? "Add to draft" : "Update draft"}
        </button>
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
