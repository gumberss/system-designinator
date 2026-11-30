import type { QualityReport as QualityReportType } from "../api/types";
import { formatValue } from "../lib/format";
import { MetricLabel } from "./MetricInfo";
import { Badge, type Tone } from "./ui";

export const GRADE_TONES: Record<string, Tone> = { strong: "green", usable: "orange", weak: "red" };

export function gradeOf(score: number): "strong" | "usable" | "weak" {
  return score >= 80 ? "strong" : score >= 60 ? "usable" : "weak";
}

export function QualityBadge({ score }: { score: number }) {
  const grade = gradeOf(score);
  return (
    <Badge tone={GRADE_TONES[grade]} title={`Quality ${score}/100 (${grade})`}>
      {score} · {grade}
    </Badge>
  );
}

const STATUS_ICON: Record<string, string> = { pass: "✓", warn: "!", fail: "✕" };

export default function QualityReport({ report, scoreTestId, compact }: { report: QualityReportType; scoreTestId?: string; compact?: boolean }) {
  return (
    <div className="quality">
      <div className={`quality-score grade-${report.grade}`}>
        <div className="quality-ring" style={{ ["--p" as string]: `${report.score * 3.6}deg` }}>
          <span className="quality-number mono" data-testid={scoreTestId}>
            {report.score}
          </span>
        </div>
        <div>
          <MetricLabel id="quality_score">Quality score</MetricLabel>
          <div>
            <Badge tone={GRADE_TONES[report.grade]}>{report.grade}</Badge> <span className="muted small">version {report.version}</span>
          </div>
        </div>
      </div>
      <ul className="checks">
        {report.checks.map((c) => (
          <li key={c.id} className={`check check-${c.status}`}>
            <span className={`check-icon ci-${c.status}`} aria-label={c.status}>
              {STATUS_ICON[c.status]}
            </span>
            <div>
              <strong>{c.title}</strong> <span className="muted small">weight {c.weight}</span>
              <div className="small">{c.explanation}</div>
              {!compact && <div className="small muted">Why it matters: {c.why_it_matters}</div>}
              {!compact && c.id === "coverage" && c.value && typeof c.value === "object" && (
                <div className="small muted">Categories: {formatValue(c.value)}</div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
