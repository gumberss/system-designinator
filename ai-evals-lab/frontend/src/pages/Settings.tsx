import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, qs } from "../api/client";
import { keys, useHealth, useProviders, useSystems } from "../api/queries";
import type { AuditEvent, SystemVersion } from "../api/types";
import { useApiMutation, useToast } from "../components/Toast";
import { Alert, Badge, Card, Collapsible, ConfirmButton, EmptyState, ErrorState, Field, JsonView, KeyValue, PageHeader, Skeleton } from "../components/ui";
import { date } from "../lib/format";

const TEMPLATE = `You are a careful travel assistant. Recommend only hotels from the candidate list.
Respect the budget, city, distance, rating, and amenity constraints in the request.

Request: {request}

Candidates:
{candidates}

Respond with JSON matching this schema:
{schema}`;

function Providers() {
  const providers = useProviders();
  if (providers.isLoading) return <Skeleton lines={4} />;
  if (providers.isError) return <ErrorState error={providers.error} />;
  return (
    <div className="provider-grid">
      {(providers.data ?? []).map((p) => (
        <div key={p.name} className={`provider-card${p.configured ? " on" : ""}`}>
          <div className="row-between">
            <strong>{p.name}</strong>
            <Badge tone={p.configured ? "green" : "gray"}>{p.configured ? "configured" : "not configured"}</Badge>
          </div>
          <div className="small">
            <span className="muted">Default model:</span> <code>{p.default_model || "—"}</code>
          </div>
          <div className="small">
            <span className="muted">Models:</span> {p.models.length ? p.models.join(", ") : "—"}
          </div>
          <p className="small muted">{p.notes}</p>
        </div>
      ))}
    </div>
  );
}

function SystemVersions() {
  const qc = useQueryClient();
  const toast = useToast();
  const systems = useSystems();
  const providers = useProviders();
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: "", description: "", prompt_version: "custom-v1", prompt_template: TEMPLATE, provider: "simulated", model: "", behavior: "{}" });
  const [error, setError] = useState<string | null>(null);
  const create = useApiMutation({
    mutationFn: (body: Record<string, unknown>) => api.post<SystemVersion>("/systems", body),
    onSuccess: (s) => {
      toast.success(`Created system version “${s.name}”.`);
      setCreating(false);
      qc.invalidateQueries({ queryKey: keys.systems });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!form.prompt_template.includes("{request}")) {
      setError("The prompt template must contain the {request} placeholder.");
      return;
    }
    let behavior: unknown;
    try {
      behavior = JSON.parse(form.behavior || "{}");
      if (typeof behavior !== "object" || behavior === null || Array.isArray(behavior)) throw new Error();
    } catch {
      setError("Behavior must be a JSON object.");
      return;
    }
    setError(null);
    create.mutate({ ...form, model: form.model || null, behavior });
  };
  const provider = providers.data?.find((p) => p.name === form.provider);
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <Card
      title="System versions"
      subtitle="A system version = prompt template + provider/model + behavior flags. Runs snapshot the version they evaluated."
      actions={
        <button type="button" className="button primary small" onClick={() => setCreating((v) => !v)}>
          {creating ? "Cancel" : "+ New system version"}
        </button>
      }
    >
      {creating && (
        <form className="stack nested-form" onSubmit={submit}>
          <div className="form-grid">
            <Field label="Name">
              <input value={form.name} onChange={(e) => set("name", e.target.value)} required maxLength={160} />
            </Field>
            <Field label="Prompt version">
              <input value={form.prompt_version} onChange={(e) => set("prompt_version", e.target.value)} maxLength={64} />
            </Field>
            <Field label="Provider">
              <select value={form.provider} onChange={(e) => set("provider", e.target.value)}>
                {(providers.data ?? []).map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name}
                    {p.configured ? "" : " (not configured)"}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Model" hint="Empty = provider default">
              <select value={form.model} onChange={(e) => set("model", e.target.value)}>
                <option value="">Default ({provider?.default_model || "—"})</option>
                {(provider?.models ?? []).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Description" className="span-2">
              <input value={form.description} onChange={(e) => set("description", e.target.value)} />
            </Field>
            <Field label="Prompt template" hint="Must contain {request}; usually also {candidates} and {schema}." className="span-2">
              <textarea className="mono" rows={10} value={form.prompt_template} onChange={(e) => set("prompt_template", e.target.value)} required />
            </Field>
            <Field label="Behavior flags (JSON)" hint='Simulator flags, e.g. {"upsell_premium": false, "respect_distance": true}' className="span-2">
              <textarea className="mono" rows={4} value={form.behavior} onChange={(e) => set("behavior", e.target.value)} />
            </Field>
          </div>
          {error && (
            <p className="text-red" role="alert">
              {error}
            </p>
          )}
          <div>
            <button type="submit" className="button primary" disabled={create.isPending}>
              {create.isPending ? "Creating…" : "Create system version"}
            </button>
          </div>
        </form>
      )}
      {systems.isLoading && <Skeleton lines={4} />}
      <div className="stack">
        {(systems.data ?? []).map((s) => (
          <Collapsible
            key={s.id}
            title={
              <span>
                <strong>{s.name}</strong> <code className="small muted">{s.id}</code>{" "}
                <Badge tone={s.available ? "green" : "gray"}>{s.available ? "available" : "provider not configured"}</Badge>{" "}
                <span className="small muted">
                  {s.provider}/{s.model} · {s.prompt_version}
                </span>
              </span>
            }
          >
            <p className="small">{s.description}</p>
            <h4>Prompt template</h4>
            <pre className="code">{s.prompt_template}</pre>
            <h4>Behavior flags</h4>
            {Object.keys(s.behavior ?? {}).length ? (
              <div className="flag-list">
                {Object.entries(s.behavior).map(([k, v]) => (
                  <span key={k} className={`flag ${v === true ? "flag-on" : v === false ? "flag-off" : ""}`}>
                    {k}: {JSON.stringify(v)}
                  </span>
                ))}
              </div>
            ) : (
              <p className="muted small">No behavior flags.</p>
            )}
          </Collapsible>
        ))}
      </div>
    </Card>
  );
}

function Health() {
  const health = useHealth();
  if (health.isLoading) return <Skeleton lines={3} />;
  if (health.isError) return <ErrorState error={health.error} retry={() => health.refetch()} />;
  const h = health.data!;
  return (
    <KeyValue
      items={[
        ["Status", <Badge key="s" tone={h.status === "ok" ? "green" : "orange"}>{h.status}</Badge>],
        ["Version", h.version],
        ["Database", `${h.database.dialect} · ${h.database.ok ? "ok" : "unreachable"}`],
        ["Worker", `${h.worker.inline ? "inline" : "external"} · ${h.worker.running ? "running" : "stopped"} · ${h.worker.processed} jobs processed`],
        ["Job queue", Object.keys(h.worker.jobs ?? {}).length ? Object.entries(h.worker.jobs).map(([k, v]) => `${k}: ${v}`).join(" · ") : "empty"],
        ["Providers", Object.entries(h.providers).map(([k, v]) => `${k} ${v ? "✓" : "✗"}`).join(" · ")],
      ]}
    />
  );
}

function Audit() {
  const [entity, setEntity] = useState("");
  const [action, setAction] = useState("");
  const [applied, setApplied] = useState({ entity: "", action: "" });
  const audit = useQuery({
    queryKey: ["audit", applied],
    queryFn: () => api.get<AuditEvent[]>(`/audit${qs({ entity_id: applied.entity, action: applied.action, limit: 100 })}`),
  });
  return (
    <div className="stack">
      <form
        className="form-row"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied({ entity: entity.trim(), action: action.trim() });
        }}
      >
        <Field label="Entity ID">
          <input value={entity} onChange={(e) => setEntity(e.target.value)} placeholder="e.g. run_… or ds-travel-reco" />
        </Field>
        <Field label="Action prefix">
          <input value={action} onChange={(e) => setAction(e.target.value)} placeholder="e.g. run. or dataset." />
        </Field>
        <div className="form-actions-inline button-row">
          <button type="submit" className="button">
            Filter
          </button>
          <button type="button" className="button" onClick={() => audit.refetch()}>
            ↻
          </button>
        </div>
      </form>
      {audit.isLoading && <Skeleton lines={4} />}
      {audit.isError && <ErrorState error={audit.error} />}
      {audit.data && audit.data.length === 0 && <EmptyState title="No audit events match" />}
      {audit.data && audit.data.length > 0 && (
        <div className="table-wrap audit-table">
          <table className="table compact">
            <thead>
              <tr>
                <th>When</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {audit.data.map((e) => (
                <tr key={e.id}>
                  <td className="small nowrap muted">{date(e.occurred_at)}</td>
                  <td className="small">{e.actor}</td>
                  <td className="mono small">{e.action}</td>
                  <td className="small">
                    <span className="muted">{e.entity_type}</span> <code>{e.entity_id}</code>
                  </td>
                  <td>
                    {Object.keys(e.details ?? {}).length ? (
                      <details>
                        <summary className="small">view</summary>
                        <JsonView value={e.details} maxHeight={160} />
                      </details>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function Settings() {
  const qc = useQueryClient();
  const toast = useToast();
  const resetLearning = useApiMutation({
    mutationFn: () => api.post<{ status: string }>("/learning/reset"),
    onSuccess: () => {
      toast.success("Learning progress reset. Module 1 is available again.");
      qc.invalidateQueries({ queryKey: keys.modules });
      qc.invalidateQueries({ queryKey: ["learning-module"] });
    },
  });
  return (
    <div className="stack-lg">
      <PageHeader eyebrow="Settings" title="Platform settings" subtitle="Model providers, system versions under test, platform health, and the audit log." />
      <Card title="Model providers" subtitle="Real providers are configured with environment variables on the backend; the simulator always works offline.">
        <Providers />
      </Card>
      <SystemVersions />
      <div className="grid-2">
        <Card title="Platform health">
          <Health />
        </Card>
        <Card title="Learning progress">
          <p className="small">Resetting clears completed modules and all recorded learning evidence. Runs, datasets, and traces are kept.</p>
          <Alert tone="orange">This cannot be undone.</Alert>
          <ConfirmButton onConfirm={() => resetLearning.mutate()} confirmText="Reset all learning progress?" disabled={resetLearning.isPending}>
            Reset learning progress
          </ConfirmButton>
        </Card>
      </div>
      <Card title="Audit log" subtitle="Every state change (runs, datasets, configs, promotions) is recorded.">
        <Audit />
      </Card>
    </div>
  );
}
