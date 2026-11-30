import { useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { METRICS } from "../lib/metrics";

interface Position {
  top: number;
  left: number;
  above: boolean;
}

/** Small "i" button that explains a metric on hover, focus, or click. */
export function InfoTip({ id, label }: { id: string; label?: string }) {
  const info = METRICS[id];
  const tipId = useId();
  const ref = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<Position | null>(null);
  if (!info) return null;

  const show = () => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 300;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.left + rect.width / 2 - width / 2));
    const above = rect.bottom > window.innerHeight - 200;
    setPos({ top: above ? rect.top - 8 : rect.bottom + 8, left, above });
  };
  const hide = () => setPos(null);

  return (
    <span className="infotip">
      <button
        ref={ref}
        type="button"
        className="infotip-btn"
        aria-label={`What is ${label ?? info.title}?`}
        aria-describedby={pos ? tipId : undefined}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onKeyDown={(e) => e.key === "Escape" && hide()}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (pos) hide();
          else show();
        }}
      >
        i
      </button>
      {pos &&
        createPortal(
          <div
            role="tooltip"
            id={tipId}
            className={`infotip-pop${pos.above ? " above" : ""}`}
            style={{ top: pos.top, left: pos.left }}
          >
            <strong>{info.title}</strong>
            <p>
              <span className="infotip-k">What it means</span>
              {info.what}
            </p>
            <p>
              <span className="infotip-k">When it matters</span>
              {info.when}
            </p>
          </div>,
          document.body,
        )}
    </span>
  );
}

export function MetricLabel({ id, children }: { id: string; children?: ReactNode }) {
  const text = children ?? METRICS[id]?.title ?? id;
  return (
    <span className="metric-label">
      {text}
      <InfoTip id={id} label={typeof text === "string" ? text : undefined} />
    </span>
  );
}
