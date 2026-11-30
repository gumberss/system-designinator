import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { MetricLabel } from "./MetricInfo";
import { humanize } from "../lib/format";

export type Tone = "green" | "red" | "gray" | "orange" | "blue" | "neutral" | "purple";

export function PageHeader({ eyebrow, title, subtitle, actions }: { eyebrow?: string; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {subtitle && <p className="subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

export function Card({
  title, subtitle, actions, children, className = "", id, testId,
}: { title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string; id?: string; testId?: string }) {
  return (
    <section className={`card ${className}`} id={id} data-testid={testId}>
      {(title || actions) && (
        <div className="card-head">
          <div>
            {title && <h2>{title}</h2>}
            {subtitle && <p className="card-subtitle">{subtitle}</p>}
          </div>
          {actions && <div className="card-actions">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Badge({ tone = "neutral", children, testId, title, className = "" }: { tone?: Tone; children: ReactNode; testId?: string; title?: string; className?: string }) {
  return (
    <span className={`badge badge-${tone} ${className}`} data-testid={testId} title={title}>
      {children}
    </span>
  );
}

const STATUS_TONES: Record<string, Tone> = {
  queued: "gray",
  running: "blue",
  completed: "green",
  completed_with_errors: "orange",
  failed: "red",
  cancelled: "gray",
  pending: "blue",
  ready: "green",
};

export function StatusBadge({ status, testId }: { status: string; testId?: string }) {
  return (
    <span className={`badge badge-${STATUS_TONES[status] ?? "neutral"} status-badge`} title={humanize(status)}>
      {(status === "running" || status === "queued" || status === "pending") && <span className="pulse" aria-hidden />}
      <span data-testid={testId}>{status}</span>
    </span>
  );
}

export type VerdictKind = "pass" | "fail" | "na" | "error";

export function verdictOf(o: { applicable?: boolean; passed: boolean | null; error?: string | null }): VerdictKind {
  if (o.applicable === false) return "na";
  if (o.error) return "error";
  if (o.passed === null || o.passed === undefined) return o.applicable ? "error" : "na";
  return o.passed ? "pass" : "fail";
}

const VERDICT_META: Record<VerdictKind, { icon: string; label: string; tone: Tone }> = {
  pass: { icon: "✓", label: "Pass", tone: "green" },
  fail: { icon: "✕", label: "Fail", tone: "red" },
  na: { icon: "–", label: "N/A", tone: "gray" },
  error: { icon: "!", label: "Error", tone: "orange" },
};

export function VerdictIcon({ kind }: { kind: VerdictKind }) {
  const meta = VERDICT_META[kind];
  return (
    <span className={`verdict-icon v-${kind}`} title={meta.label} aria-label={meta.label} role="img">
      {meta.icon}
    </span>
  );
}

export function VerdictBadge({ passed, kind, testId, labels }: { passed?: boolean | null; kind?: VerdictKind; testId?: string; labels?: Partial<Record<VerdictKind, string>> }) {
  const k: VerdictKind = kind ?? (passed === true ? "pass" : passed === false ? "fail" : "na");
  const meta = VERDICT_META[k];
  return (
    <span className={`badge badge-${meta.tone} verdict-badge`} data-testid={testId} data-passed={passed === undefined || passed === null ? undefined : String(passed)}>
      <span aria-hidden>{meta.icon}</span> {labels?.[k] ?? meta.label}
    </span>
  );
}

export interface TabDef {
  id: string;
  label: ReactNode;
  testId?: string;
}

export function Tabs({ tabs, value, onChange, ariaLabel }: { tabs: TabDef[]; value: string; onChange: (id: string) => void; ariaLabel?: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={ariaLabel}>
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          className={`tab${value === t.id ? " active" : ""}`}
          onClick={() => onChange(t.id)}
          data-testid={t.testId}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Drawer({
  open, onClose, title, subtitle, children, testId, wide,
}: { open: boolean; onClose: () => void; title: ReactNode; subtitle?: ReactNode; children: ReactNode; testId?: string; wide?: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    document.body.classList.add("no-scroll");
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.classList.remove("no-scroll");
      previous?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="drawer-root">
      <div className="drawer-overlay" onClick={onClose} aria-hidden />
      <div
        className={`drawer${wide ? " wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : "Details"}
        tabIndex={-1}
        ref={panel}
        data-testid={testId}
      >
        <div className="drawer-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <div className="drawer-subtitle">{subtitle}</div>}
          </div>
          <button type="button" className="button ghost" onClick={onClose}>
            Close ✕
          </button>
        </div>
        <div className="drawer-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export function Skeleton({ lines = 3, height }: { lines?: number; height?: number }) {
  return (
    <div className="skeleton-group" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }).map((_, i) => (
        <div key={i} className="skeleton" style={{ width: `${92 - ((i * 17) % 35)}%`, height }} />
      ))}
    </div>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden /> {label}
    </div>
  );
}

export function EmptyState({ title, body, action, icon = "◌" }: { title: string; body?: ReactNode; action?: ReactNode; icon?: string }) {
  return (
    <div className="empty-state">
      <div className="empty-icon" aria-hidden>
        {icon}
      </div>
      <strong>{title}</strong>
      {body && <p>{body}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="alert alert-red" role="alert">
      <strong>Could not load data.</strong> {error instanceof Error ? error.message : String(error)}
      {retry && (
        <button type="button" className="button small" onClick={retry} style={{ marginLeft: 8 }}>
          Retry
        </button>
      )}
    </div>
  );
}

export function Kpi({
  label, metric, value, note, tone, testId, valueTestId,
}: { label?: ReactNode; metric?: string; value: ReactNode; note?: ReactNode; tone?: Tone; testId?: string; valueTestId?: string }) {
  return (
    <div className={`kpi${tone ? ` kpi-${tone}` : ""}`} data-testid={testId}>
      <div className="kpi-label">{metric ? <MetricLabel id={metric}>{label}</MetricLabel> : label}</div>
      <div className="kpi-value" data-testid={valueTestId}>
        {value}
      </div>
      {note && <div className="kpi-note">{note}</div>}
    </div>
  );
}

export function ProgressBar({ value, max = 1, tone = "green", label }: { value: number; max?: number; tone?: Tone; label?: string }) {
  const p = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-label={label ?? "Progress"}>
      <div className={`progress-fill fill-${tone}`} style={{ width: `${p}%` }} />
    </div>
  );
}

export function ScoreBar({ value, max = 1, tone }: { value: number | null | undefined; max?: number; tone?: Tone }) {
  const v = value ?? 0;
  const t: Tone = tone ?? (v / max >= 0.7 ? "green" : v / max >= 0.4 ? "orange" : "red");
  return (
    <span className="scorebar" aria-hidden>
      <span className={`scorebar-fill fill-${t}`} style={{ width: `${Math.max(0, Math.min(1, v / max)) * 100}%` }} />
    </span>
  );
}

export function Alert({ tone = "blue", title, children, testId, className = "" }: { tone?: Tone; title?: ReactNode; children?: ReactNode; testId?: string; className?: string }) {
  return (
    <div className={`alert alert-${tone} ${className}`} data-testid={testId} role={tone === "red" ? "alert" : undefined}>
      {title && <strong className="alert-title">{title}</strong>}
      {children && <div>{children}</div>}
    </div>
  );
}

export function JsonView({ value, maxHeight = 360 }: { value: unknown; maxHeight?: number }) {
  return (
    <pre className="code json" style={{ maxHeight }}>
      {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
    </pre>
  );
}

export function Code({ children, maxHeight = 420 }: { children: string; maxHeight?: number }) {
  return (
    <pre className="code" style={{ maxHeight }}>
      <code>{children}</code>
    </pre>
  );
}

export function Collapsible({ title, children, defaultOpen = false, className = "" }: { title: ReactNode; children: ReactNode; defaultOpen?: boolean; className?: string }) {
  return (
    <details className={`collapsible ${className}`} open={defaultOpen || undefined}>
      <summary>{title}</summary>
      <div className="collapsible-body">{children}</div>
    </details>
  );
}

export function Field({ label, hint, children, className = "" }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={`field ${className}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Chip({ children, tone = "neutral" }: { children: ReactNode; tone?: Tone }) {
  return <span className={`chip chip-${tone}`}>{children}</span>;
}

export function Tags({ tags }: { tags?: string[] | null }) {
  if (!tags?.length) return <span className="muted">—</span>;
  return (
    <span className="tags">
      {tags.map((t) => (
        <Chip key={t}>{t}</Chip>
      ))}
    </span>
  );
}

export function ConfirmButton({
  children, onConfirm, confirmText = "Are you sure?", className = "button danger", disabled,
}: { children: ReactNode; onConfirm: () => void; confirmText?: string; className?: string; disabled?: boolean }) {
  const [asking, setAsking] = useState(false);
  if (asking)
    return (
      <span className="confirm-inline" role="group" aria-label="Confirm action">
        <span className="muted">{confirmText}</span>
        <button
          type="button"
          className="button danger small"
          onClick={() => {
            setAsking(false);
            onConfirm();
          }}
        >
          Yes, continue
        </button>
        <button type="button" className="button small" onClick={() => setAsking(false)}>
          Cancel
        </button>
      </span>
    );
  return (
    <button type="button" className={className} onClick={() => setAsking(true)} disabled={disabled}>
      {children}
    </button>
  );
}

export function TextLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link className="text-link" to={to}>
      {children}
    </Link>
  );
}

export function KeyValue({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className="kv">
      {items.map(([k, v], i) => (
        <div key={i} className="kv-row">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
