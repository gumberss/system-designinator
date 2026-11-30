export interface MetricExplanation {
  title: string;
  what: string;
  when: string;
}

/** Plain-language explanations shown next to every metric in the UI. */
export const METRICS: Record<string, MetricExplanation> = {
  pass_rate: {
    title: "Pass rate",
    what: "Share of evaluated cases where every applicable evaluator passed. Errored cases are excluded.",
    when: "Your headline release gate. Watch it per evaluator too: a stable overall rate can hide a regression in one area.",
  },
  avg_score: {
    title: "Average score",
    what: "Mean of per-case scores (0–1). A case score averages its applicable evaluator scores, so partial credit counts.",
    when: "Shows gradual improvement or decay that a binary pass rate hides, e.g. a fix that helps but does not fully pass cases yet.",
  },
  accuracy: {
    title: "Accuracy (vs reference)",
    what: "Share of cases whose output matches the reference answer (expected hotels, expected facts, expected final answer).",
    when: "Only meaningful when the dataset has reference answers. Without them you measure plausibility, not correctness.",
  },
  hallucination_rate: {
    title: "Hallucination rate",
    what: "Share of checked cases where a grounding evaluator found invented hotels, claims, or facts absent from the evidence.",
    when: "Critical for trust: one invented hotel destroys user confidence. Track it separately from pass rate. Lower is better.",
  },
  relevance: {
    title: "Relevance",
    what: "How well the answer addresses the actual request (0–1), from the LLM judge or the answer-relevance evaluator.",
    when: "Catches answers that are correct but off-topic or incomplete. Subjective: calibrate the judge against humans.",
  },
  faithfulness: {
    title: "Faithfulness",
    what: "Share of claims in the answer that are supported by the retrieved context or catalog evidence (0–1).",
    when: "The key generation metric for RAG: low faithfulness with good retrieval means the model is inventing or distorting facts.",
  },
  precision: {
    title: "Precision",
    what: "TP / (TP + FP). Of everything flagged positive, how much was really positive.",
    when: "Matters when false alarms are expensive, e.g. a judge that passes bad answers (false positives) ships broken releases.",
  },
  recall: {
    title: "Recall",
    what: "TP / (TP + FN). Of all real positives, how many were found.",
    when: "Matters when misses are expensive, e.g. a detector that misses real hallucinations. High accuracy can hide low recall.",
  },
  f1: {
    title: "F1 score",
    what: "Harmonic mean of precision and recall. It is low if either one is low.",
    when: "A single number for imbalanced problems where both false alarms and misses matter.",
  },
  accuracy_cls: {
    title: "Accuracy",
    what: "(TP + TN) / total. Share of all predictions that were right.",
    when: "Misleading when classes are imbalanced: predicting 'no failure' everywhere looks accurate if failures are rare.",
  },
  precision_at_k: {
    title: "Precision@K",
    what: "Share of the top-K retrieved documents that are relevant.",
    when: "Low precision fills the context window with noise, which costs tokens and can distract the generator.",
  },
  recall_at_k: {
    title: "Recall@K",
    what: "Share of the relevant documents that appear in the top-K results.",
    when: "If recall is low the generator never sees the evidence, so no prompt change can fix the answer. Fix retrieval first.",
  },
  mrr: {
    title: "MRR (mean reciprocal rank)",
    what: "Average of 1 / rank of the first relevant document (1.0 = always first, 0.5 = usually second).",
    when: "Matters when only the top few documents fit in context or when the model over-weights the first result.",
  },
  context_relevance: {
    title: "Context relevance",
    what: "How much of the retrieved context is relevant to the question.",
    when: "Diagnoses noisy retrieval even when the right document is present somewhere in the context.",
  },
  answer_relevance: {
    title: "Answer relevance",
    what: "Whether the generated answer addresses the question that was asked.",
    when: "Catches evasive or off-topic answers that are still faithful to the context.",
  },
  correctness: {
    title: "Correctness",
    what: "Whether the answer contains the expected facts from the reference answer.",
    when: "End-to-end RAG quality. Combine with retrieval and faithfulness metrics to locate the failing stage.",
  },
  error_rate: {
    title: "Error rate",
    what: "Share of cases where the application failed to produce an output (e.g. provider errors after all retries).",
    when: "Separates reliability from quality: errored cases are not counted as failures in the pass rate. Lower is better.",
  },
  retries: {
    title: "Retries",
    what: "Number of extra model calls made after transient provider errors (HTTP 429/503, timeouts).",
    when: "Rising retries predict latency and cost spikes and upcoming outages, even when outputs still pass.",
  },
  latency_p50: {
    title: "Latency p50",
    what: "Median response time. Modeled from token counts for simulated providers; measured wall-clock time for real ones.",
    when: "The typical user experience. Compare versions: a bigger model may be more accurate but slower.",
  },
  latency_p95: {
    title: "Latency p95",
    what: "95% of requests are faster than this. Modeled for simulated providers, measured for real providers.",
    when: "Tail latency drives perceived slowness and timeouts. Track it in production alerts.",
  },
  latency_avg: {
    title: "Average latency",
    what: "Mean response time per case. Modeled for simulated providers, measured for real providers.",
    when: "Useful for capacity planning; p95 is better for user experience.",
  },
  cost: {
    title: "Cost",
    what: "Estimated spend from token counts × model price, including LLM-judge calls.",
    when: "A quality gain that multiplies cost may not be worth shipping. Always compare cost per case across versions.",
  },
  cost_per_case: {
    title: "Cost per case",
    what: "Total cost divided by the number of cases (application + judge).",
    when: "Normalizes cost across datasets of different sizes; extrapolate it to production traffic.",
  },
  tokens: {
    title: "Tokens",
    what: "Input + output tokens consumed by the application and judge calls.",
    when: "Drives cost and latency. Long prompts or redundant agent calls show up here first.",
  },
  judge_agreement: {
    title: "Judge agreement",
    what: "How often the LLM judge's verdict matches the deterministic checks on the same case (positive = pass).",
    when: "Low agreement means the judge is biased or lenient. A false positive is a case the judge passed but deterministic checks failed.",
  },
  negative_feedback_rate: {
    title: "Negative feedback rate",
    what: "Share of explicit user feedback that was thumbs-down.",
    when: "A lagging but honest signal. It often reveals failure modes your evaluators do not cover yet.",
  },
  requests: {
    title: "Requests",
    what: "Production requests traced in the selected window.",
    when: "Context for every other number: rates on tiny volumes are noisy.",
  },
  sampled: {
    title: "Sampled",
    what: "Requests that ran online evaluators. Sampling keeps evaluation cost bounded.",
    when: "Too low a sample rate makes alerts slow and noisy; too high wastes money.",
  },
  progress: {
    title: "Learning progress",
    what: "Modules completed out of 9. A module completes when its exercise requirements are met and the quiz is answered correctly.",
    when: "Requirements are verified against real actions you took in the lab, not checkboxes.",
  },
  alerts: {
    title: "Active alerts",
    what: "Production alert rules currently firing in the most recent part of the monitoring window.",
    when: "Each alert links a symptom to a recommended action (roll back, inspect traces, promote to dataset).",
  },
  runs: {
    title: "Runs",
    what: "Evaluation runs executed: a system version × dataset version × evaluator config version.",
    when: "Each run is an immutable, reproducible experiment you can compare against another.",
  },
  quality_score: {
    title: "Dataset quality score",
    what: "0–100 score from weighted checks: size, negatives, coverage, measurable criteria, references, duplicates, specificity, tags.",
    when: "Evaluation quality is capped by dataset quality. Below 60 the numbers you get are not trustworthy.",
  },
  judge_overall: {
    title: "Judge overall score",
    what: "Mean of the criterion scores rescaled to 0–1 ((score − 1) / 4). Passes when ≥ threshold and no criterion is below 3.",
    when: "The rubric rule prevents a high average from hiding a criterion the response clearly fails.",
  },
  stdev: {
    title: "Standard deviation",
    what: "How much the judge's overall score varies across repeated samples of the same input.",
    when: "High variance at temperature > 0 means one judgement is not reliable; use temperature 0 or majority voting.",
  },
};

export function metricInfo(id: string): MetricExplanation | undefined {
  return METRICS[id];
}
