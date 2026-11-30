import type { Confusion } from "../api/types";
import { pct } from "../lib/format";
import { MetricLabel } from "./MetricInfo";

interface Props {
  matrix: Confusion;
  positive?: string;
  negative?: string;
  predictedLabel?: string;
  actualLabel?: string;
  fpHint?: string;
  fnHint?: string;
  fpTestId?: string;
  showMetrics?: boolean;
}

/** 2×2 confusion matrix. Rows = actual (ground truth), columns = predicted. */
export default function ConfusionMatrix({
  matrix, positive = "Pass", negative = "Fail", predictedLabel = "Predicted", actualLabel = "Actual", fpHint, fnHint, fpTestId, showMetrics = true,
}: Props) {
  const cell = (label: string, value: number, cls: string, hint: string, testId?: string) => (
    <div className={`cm-cell ${cls}`} title={hint}>
      <span className="cm-tag">{label}</span>
      <span className="cm-value mono" data-testid={testId}>
        {value}
      </span>
      <span className="cm-hint">{hint}</span>
    </div>
  );
  return (
    <div className="cm-wrap">
      <div className="cm" role="table" aria-label="Confusion matrix">
        <div className="cm-corner" />
        <div className="cm-colhead">
          {predictedLabel}: {positive}
        </div>
        <div className="cm-colhead">
          {predictedLabel}: {negative}
        </div>
        <div className="cm-rowhead">
          {actualLabel}: {positive}
        </div>
        {cell("TP", matrix.tp, "cm-good", "True positive: both say positive")}
        {cell("FN", matrix.fn, "cm-bad", fnHint ?? "False negative: missed a real positive")}
        <div className="cm-rowhead">
          {actualLabel}: {negative}
        </div>
        {cell("FP", matrix.fp, "cm-bad", fpHint ?? "False positive: flagged positive but actually negative", fpTestId)}
        {cell("TN", matrix.tn, "cm-good", "True negative: both say negative")}
      </div>
      {showMetrics && (
        <dl className="cm-metrics">
          <div>
            <dt>
              <MetricLabel id="accuracy_cls">Accuracy</MetricLabel>
            </dt>
            <dd className="mono">{pct(matrix.accuracy)}</dd>
          </div>
          <div>
            <dt>
              <MetricLabel id="precision" />
            </dt>
            <dd className="mono">{pct(matrix.precision)}</dd>
          </div>
          <div>
            <dt>
              <MetricLabel id="recall" />
            </dt>
            <dd className="mono">{pct(matrix.recall)}</dd>
          </div>
          <div>
            <dt>
              <MetricLabel id="f1">F1</MetricLabel>
            </dt>
            <dd className="mono">{pct(matrix.f1)}</dd>
          </div>
        </dl>
      )}
    </div>
  );
}
