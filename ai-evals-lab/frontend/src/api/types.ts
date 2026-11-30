/* Response shapes mirror backend/src/evals_lab services (run_dict, result_dict, compute, ...). */

export type TaskType = "recommendation" | "rag_qa" | "agent";
export type RunStatus = "queued" | "running" | "completed" | "completed_with_errors" | "failed" | "cancelled";
export const TERMINAL_STATUSES: RunStatus[] = ["completed", "completed_with_errors", "failed", "cancelled"];
export const isTerminal = (status?: string | null) => !!status && (TERMINAL_STATUSES as string[]).includes(status);

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type Dict = Record<string, any>;

export interface Outcome {
  evaluator_id: string;
  name: string;
  kind: string;
  applicable: boolean;
  passed: boolean | null;
  score: number | null;
  explanation: string;
  details: Dict;
  error: string | null;
}

export interface Span {
  span_id: string;
  parent_id: string | null;
  name: string;
  kind: string;
  start_ms: number;
  duration_ms: number;
  status: string;
  attributes: Dict;
  events: Dict[];
}

export interface RetryEvent {
  attempt: number;
  error: string;
}

export interface Usage {
  provider?: string;
  model?: string;
  calls?: number;
  input_tokens?: number;
  output_tokens?: number;
  tokens?: number;
  latency_ms?: number;
  latency_kind?: string;
  cost_usd?: number;
  attempts?: number;
  retries?: RetryEvent[];
  judge?: Usage;
  error?: string;
}

export interface JudgeConfig {
  provider: string;
  model: string;
  criteria?: string[];
  threshold: number;
  temperature: number;
  bias_profile: string;
}

export interface JudgeResult {
  scores: Record<string, number>;
  overall: number;
  passed: boolean;
  explanation: string;
  issues: string[];
  raw_output?: string;
  parse_error?: string | null;
  prompt?: { role: string; content: string }[];
  prompt_version?: string;
  config?: JudgeConfig;
  usage?: Usage;
}

export interface Confusion {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  total: number;
  accuracy: number | null;
  precision: number | null;
  recall: number | null;
  f1: number | null;
}

export interface EvaluatorStat {
  name: string;
  kind: string;
  applicable: number;
  passed: number;
  failed: number;
  errors: number;
  pass_rate: number | null;
  avg_score: number | null;
}

export interface RunMetrics {
  total: number;
  completed: number;
  errored: number;
  passed: number;
  failed: number;
  pass_rate: number | null;
  error_rate: number | null;
  avg_score: number | null;
  accuracy: number | null;
  hallucination_rate: number | null;
  relevance: number | null;
  faithfulness: number | null;
  retrieval: { precision_at_k: number | null; recall_at_k: number | null; mrr: number | null };
  judge_agreement: Confusion | null;
  evaluators: Record<string, EvaluatorStat>;
  latency_ms: { avg: number | null; p50: number | null; p95: number | null };
  cost_usd: number;
  cost_per_case_usd: number | null;
  tokens: number;
  retries: number;
}

export interface SystemRef {
  id: string;
  name: string;
  provider: string;
  model: string;
  prompt_version: string;
}

export interface RunSummary {
  id: string;
  label: string;
  status: RunStatus;
  idempotency_key: string | null;
  task_type: TaskType;
  system: SystemRef;
  dataset: { id: string; name: string; version: number; version_id: string; task_type: TaskType };
  evaluator_config: { id: string; name: string; version: number; version_id: string };
  failure_mode: string;
  metrics: Partial<RunMetrics>;
  error: string | null;
  cancel_requested: boolean;
  progress: { completed: number; total: number };
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  cost_usd: number;
  tokens: number;
}

export interface CaseResult {
  id: string;
  case_id: string;
  position: number;
  case: Dict | null;
  status: string;
  passed: boolean | null;
  score: number | null;
  output: Dict;
  outcomes: Outcome[];
  insights: Dict;
  usage: Usage;
  app_context: Dict;
  trace: { trace_id?: string; spans: Span[] };
  latency_ms: number;
  cost_usd: number;
  tokens: number;
  attempts: number;
  error: string | null;
}

export interface RunSnapshot {
  dataset: { id: string; name: string; task_type: TaskType; version: number; version_id: string; content_hash: string; cases: Dict[] };
  evaluator_config: { id: string; name: string; version: number; version_id: string; content_hash: string; evaluators: EvaluatorSpec[]; judge: Partial<JudgeConfig> | null };
  system: SystemVersion;
  failure_mode: string;
  judge_prompt_version: string;
  lab_version: string;
  captured_at: string;
}

export interface RunDetail extends RunSummary {
  snapshot: RunSnapshot;
  results: CaseResult[];
}

export interface ComparisonCase {
  case_id: string;
  name: string | null;
  input: string | null;
  tags: string[];
  change: "fixed" | "regressed" | "still_passing" | "still_failing" | "errored" | "added" | "removed";
  before: { passed: boolean | null; score: number | null; status: string } | null;
  after: { passed: boolean | null; score: number | null; status: string } | null;
  evaluator_flips: {
    evaluator_id: string;
    name: string;
    before: boolean | null;
    after: boolean | null;
    before_explanation: string | null;
    after_explanation: string | null;
  }[];
}

export interface PerfItem {
  baseline: number | null;
  candidate: number | null;
  delta?: number | null;
  relative?: number | null;
}

export interface Comparison {
  id: string;
  label: string;
  created_at: string;
  baseline: RunSummary;
  candidate: RunSummary;
  status: "pending" | "ready";
  warnings?: string[];
  counts?: Record<"fixed" | "regressed" | "still_passing" | "still_failing" | "errored" | "added" | "removed", number>;
  verdict?: "improved" | "regressed" | "mixed" | "unchanged";
  summary?: string;
  recommendation?: string;
  cases?: ComparisonCase[];
  metric_deltas?: { id: string; label: string; better: "higher" | "lower"; baseline: number | null; candidate: number | null; delta: number | null }[];
  evaluator_deltas?: { evaluator_id: string; name: string; baseline: number | null; candidate: number | null; delta: number | null; regressions: number; fixes: number }[];
  performance?: {
    latency_avg_ms: PerfItem;
    latency_p95_ms: PerfItem;
    cost_usd: PerfItem;
    cost_per_case_usd: PerfItem;
    tokens: PerfItem;
    latency_kind: string;
  };
}

export interface ComparisonListItem {
  id: string;
  label: string;
  created_at: string;
  baseline: RunSummary;
  candidate: RunSummary;
}

export interface SystemVersion {
  id: string;
  name: string;
  description: string;
  prompt_version: string;
  prompt_template: string;
  provider: string;
  model: string;
  behavior: Dict;
  is_seed?: boolean;
  created_at?: string;
  available?: boolean;
}

export interface Provider {
  name: string;
  configured: boolean;
  default_model: string;
  models: string[];
  pricing_known: Record<string, boolean>;
  notes: string;
}

export interface DatasetVersionInfo {
  id: string;
  dataset_id: string;
  version: number;
  case_count: number;
  change_note: string;
  content_hash: string;
  created_at: string;
  cases?: Dict[];
}

export interface DatasetSummary {
  id: string;
  name: string;
  description: string;
  task_type: TaskType;
  current_version: number;
  is_seed: boolean;
  created_at: string;
  updated_at: string;
  version: DatasetVersionInfo;
  quality_score: number;
}

export interface DatasetDetail extends Omit<DatasetSummary, "quality_score"> {
  version: DatasetVersionInfo & { cases: Dict[] };
  versions: DatasetVersionInfo[];
}

export interface QualityCheck {
  id: string;
  title: string;
  status: "pass" | "warn" | "fail";
  value: Json;
  explanation: string;
  why_it_matters: string;
  weight: number;
}

export interface QualityReport {
  dataset_id: string;
  version: number;
  task_type: TaskType;
  score: number;
  grade: "strong" | "usable" | "weak";
  checks: QualityCheck[];
}

export interface DatasetDiff {
  dataset_id: string;
  from_version: number;
  to_version: number;
  added: Dict[];
  removed: Dict[];
  changed: { id: string; fields: { field: string; before: Json; after: Json }[] }[];
}

export interface EvaluatorMeta {
  id: string;
  name: string;
  kind: string;
  task_types: TaskType[];
  description: string;
  when_to_use: string;
  default_params: Dict;
  source: string;
}

export interface EvaluatorSpec {
  evaluator_id: string;
  params?: Dict;
}

export interface ConfigVersion {
  id: string;
  config_id: string;
  version: number;
  evaluators: EvaluatorSpec[];
  judge: Partial<JudgeConfig> | null;
  change_note: string;
  content_hash: string;
  created_at: string;
}

export interface EvaluatorConfig {
  id: string;
  name: string;
  description: string;
  task_type: TaskType;
  current_version: number;
  is_seed: boolean;
  created_at: string;
  updated_at: string;
  current: ConfigVersion;
  versions?: ConfigVersion[];
}

export interface FailurePreset {
  id: string;
  name: string;
  task_types: TaskType[];
  description: string;
  detected_by: string[];
}

export interface Presets {
  failure_modes: FailurePreset[];
  task_failure_modes: Record<TaskType, string[]>;
  judge: {
    criteria: Record<string, string>;
    bias_profiles: Record<string, string>;
    prompt_version: string;
    default: JudgeConfig;
  };
  unit_test_variants: Record<string, string>;
  calibration_items: number;
}

export interface Concept {
  id: string;
  term: string;
  category: string;
  module: number;
  definition: string;
  when_it_matters: string;
}

export type ModuleStatus = "locked" | "available" | "completed";

export interface ModuleSummary {
  id: number;
  slug: string;
  title: string;
  summary: string;
  duration_minutes: number;
  status: ModuleStatus;
  completed_at: string | null;
  requirements_total: number;
  demo: string;
}

export interface ModulesResponse {
  modules: ModuleSummary[];
  completed: number;
  total: number;
  next: string | null;
}

export interface QuizQuestion {
  id: string;
  question: string;
  options: string[];
  answer?: number;
  explanation?: string;
}

export interface Requirement {
  id: string;
  description: string;
  hint: string;
  met: boolean;
}

export interface ModuleDetail {
  id: number;
  slug: string;
  title: string;
  duration_minutes: number;
  summary: string;
  concept: string[];
  problem: { title: string; scenario: string };
  demo: { component: string; instructions: string };
  exercise: { title: string; steps: string[]; hints: string[]; expected_outcome: string };
  why_it_matters: string;
  production_example: { title: string; body: string };
  takeaways: string[];
  status: ModuleStatus;
  quiz: QuizQuestion[];
  requirements: Requirement[];
  previous: string | null;
  next: string | null;
}

export interface CheckResult {
  passed: boolean;
  status: ModuleStatus;
  requirements: Requirement[];
  quiz: { id: string; correct: boolean; given: number | null; answer: number; explanation: string }[];
  message: string;
}

export interface UnitVsEvalResult {
  variant: string;
  label: string;
  case: Dict;
  output: Dict;
  ground_truth_correct: boolean;
  unit_tests: { name: string; kind: string; code: string; passed: boolean }[];
  unit_verdict: boolean;
  evaluation: { passed: boolean | null; score: number | null; outcomes: Outcome[] };
  analysis: string[];
}

export interface TryResult {
  case: Dict;
  expectations_derived: boolean;
  system: SystemVersion;
  status: string;
  output: Dict;
  outcomes: Outcome[];
  passed: boolean | null;
  score: number | null;
  trace: { trace_id?: string; spans: Span[] };
  usage: Usage;
  insights: Dict;
  error: string | null;
  app_context: Dict;
}

export interface RagDoc {
  rank: number;
  doc_id: string;
  title: string;
  score: number;
  text?: string;
  relevant: boolean | null;
}

export interface Claim {
  claim: string;
  supported: boolean;
  overlap?: number;
  evidence?: string | null;
}

export interface RagLabResult {
  case: Dict;
  failure_mode: string;
  status: string;
  error: string | null;
  stages: {
    query: { question: string };
    retrieval: { k: number; documents: RagDoc[] };
    context: { text: string };
    generation: { answer: string | null; citations: string[]; claims: Claim[] | null };
  };
  retrieval_outcomes: Outcome[];
  generation_outcomes: Outcome[];
  diagnosis: { stage?: "retrieval" | "generation" | "healthy"; summary?: string };
  passed: boolean | null;
  usage: Usage;
  trace: { trace_id?: string; spans: Span[] };
}

export interface AgentStep {
  index: number;
  tool: string;
  arguments: Dict;
  result: Json;
  error: string | null;
  latency_ms?: number;
}

export interface AgentLabResult {
  case: Dict;
  failure_mode: string;
  status: string;
  error: string | null;
  steps: AgentStep[];
  final: Dict | null;
  answer: string | null;
  trajectory_outcomes: Outcome[];
  final_outcomes: Outcome[];
  verdicts: { final_answer_only?: boolean | null; full_trajectory?: boolean; insight?: string | null };
  passed: boolean | null;
  usage: Usage;
  trace: { trace_id?: string; spans: Span[] };
}

export interface JudgeLabResult {
  case: Dict;
  output: Dict;
  judge: JudgeResult;
  human_label: string | null;
  deterministic: { passed: boolean | null; outcomes: Outcome[] };
  agrees_with_deterministic: boolean | null;
}

export interface CalibrationResult {
  config: JudgeConfig;
  items: {
    id: string;
    input: string;
    note: string;
    human_label: string;
    judge_passed: boolean;
    overall: number;
    scores: Record<string, number>;
    explanation: string;
    outcome: "TP" | "FP" | "FN" | "TN";
    answer: string;
    answer_length: number;
  }[];
  metrics: Confusion;
  positive_class: string;
  insight: string;
}

export interface ConsistencyResult {
  case: Dict;
  output: Dict;
  config: JudgeConfig;
  samples: { sample: number; scores: Record<string, number>; overall: number; passed: boolean }[];
  stats: {
    pass: number;
    fail: number;
    agreement_with_majority: number;
    mean: number;
    stdev: number;
    min: number;
    max: number;
    verdict_flips: boolean;
    majority_verdict: boolean;
    per_criterion: Record<string, { min: number; max: number }>;
  };
  human_label: string | null;
}

export interface MetricsResult extends Confusion {
  notes: string[];
}

export interface ProdStats {
  requests: number;
  sampled: number;
  pass_rate: number | null;
  hallucination_rate: number | null;
  feedback_count: number;
  negative_feedback_rate: number | null;
  latency_avg_ms: number | null;
  latency_p95_ms: number | null;
  cost_usd: number;
}

export interface AlertRule {
  id: string;
  metric: string;
  operator: string;
  threshold: number;
  severity: string;
  min_samples: number;
  title: string;
  explanation: string;
  action: string;
}

export interface Alert {
  id: string;
  title: string;
  severity: string;
  metric: string;
  operator: string;
  threshold: number;
  explanation: string;
  action: string;
  value: number;
  window_hours: number;
  samples: number;
}

export interface ProductionOverview {
  window_hours: number;
  bucket_hours: number;
  totals: ProdStats;
  recent: ProdStats & { window_hours: number };
  trend: (ProdStats & { start: string; by_version: Record<string, number> })[];
  alerts: Alert[];
  alert_rules: AlertRule[];
  versions: (ProdStats & { system_version_id: string; model: string; provider: string; first_seen: string; last_seen: string })[];
  pipeline: { stage: string; label: string; count: number; description: string }[];
  scenarios: Record<string, string>;
}

export interface TraceSummary {
  id: string;
  occurred_at: string;
  system_version_id: string;
  model: string;
  provider: string;
  scenario: string;
  input: string;
  latency_ms: number;
  cost_usd: number;
  tokens: number;
  sampled: boolean;
  passed: boolean | null;
  score: number | null;
  hallucinated: boolean | null;
  feedback: "up" | "down" | null;
  feedback_comment: string | null;
  promoted_dataset_id: string | null;
  promoted_case_id: string | null;
  recommendations: string[];
}

export interface TraceDetail extends TraceSummary {
  output: Dict;
  online_eval: Outcome[];
  trace: { trace_id?: string; spans: Span[]; usage?: Usage; app_context?: Dict };
  derived_expectations: Dict;
}

export interface PromoteResult {
  trace: TraceDetail;
  dataset: { id: string; name: string; current_version: number };
  case: Dict;
}

export interface Health {
  status: string;
  version: string;
  database: { ok: boolean; dialect: string };
  worker: { inline: boolean; running: boolean; processed: number; jobs: Record<string, number> };
  providers: Record<string, boolean>;
}

export interface AuditEvent {
  id: number;
  occurred_at: string;
  actor: string;
  action: string;
  entity_type: string;
  entity_id: string;
  details: Dict;
  request_id: string | null;
}
