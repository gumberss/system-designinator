# Evaluation engine design

The engine (`backend/src/evals_lab/evaluation`) scores an output; it never calls the application under test. It receives:

- the **case**: input plus expectations;
- the **output**: what the application returned;
- the **application context**: retrieved documents, parsed constraints, and the prompt;
- an immutable **evaluator configuration** version.

This separation lets the same evaluators score offline runs, playground requests, and sampled production traffic.

```mermaid
flowchart LR
    case[Case + expectations] --> engine
    out[Application output] --> engine
    ctx[App context: retrieved docs, constraints] --> engine
    cfg[Evaluator config version] --> engine
    engine{{Evaluation engine}} --> d[Deterministic evaluators]
    engine --> j[LLM judge]
    engine --> r[RAG evaluators]
    engine --> a[Agent trajectory evaluators]
    d & j & r & a --> o[EvalOutcome list] --> v[Case verdict + score] --> m[Run metrics]
```

## Evaluator contract

Every evaluator is a registered function `EvalContext -> EvalOutcome`, with metadata (kind, task types, description, when to use, default parameters). The registry exposes each evaluator's source code to the UI.

- **Applicability**: an evaluator whose expectation is absent returns `applicable: false` and is excluded from the verdict. A budget check on a case without a budget does not count as a pass.
- **Verdict**: a case passes when every applicable outcome passes. Its score is the mean of applicable scores.
- **Isolation**: an exception inside an evaluator becomes an outcome with `error`. It never aborts the run.
- **Source of truth**: deterministic evaluators verify against the catalog, never against the model's claims.

## Evaluators

| Kind | Evaluators |
|---|---|
| Deterministic (recommendation) | `json_schema`, `required_fields`, `grounded_ids`, `grounded_claims`, `budget`, `city`, `distance`, `rating`, `amenities`, `expected_results`, `conflict_caveats` |
| LLM judge | `llm_judge`: relevance, factual accuracy, faithfulness, completeness, instruction following (1–5 each) |
| RAG retrieval | `precision_at_k`, `recall_at_k`, `mrr` (need relevance labels) |
| RAG generation | `faithfulness` (claim-level support with exact number matching), `answer_relevance`, `context_relevance` (label-free), `correctness` (expected facts) |
| Agent trajectory | `tool_selection`, `argument_correctness`, `tool_execution`, `execution_order` (ordering rules plus data dependencies), `unnecessary_calls` |
| Agent final | `final_answer`, `constraint_satisfaction` |

Insights derived from outcomes:

- **RAG diagnosis** classifies a failure as `retrieval`, `generation`, or `healthy`.
- **Agent verdicts** compare a final-answer-only check with full-trajectory evaluation and flag "correct answer, flawed path".

## LLM-as-a-Judge

- **Prompt**: `judge-v1` (versioned and stored in every run snapshot). It sends the user request, the rubric criteria, a reference answer, evidence (catalog records or retrieved documents), and the response.
- **Output**: strict JSON with `{scores, explanation, issues}`. It is normalized to `overall = mean((score − 1) / 4)`. The judge passes when `overall ≥ threshold` **and** no criterion scores below 3, so a high average cannot hide a criterion that clearly fails. The raw output, prompt, usage, and parse errors are kept.
- **Providers**: the same code path runs on any provider. With the simulated provider, a transparent rubric computes the scores. Configurable `bias_profile` (`verbosity`, `leniency`) and `temperature` (seeded noise) reproduce real judge failure modes for teaching.
- **Calibration**: `POST /api/lab/judge/calibration` compares the judge with 12 human-labeled answers. The strict judge agrees with all of them; the verbosity-biased judge produces false positives on long, confident, wrong answers.
- **Agreement metric**: runs that include both a judge and deterministic evaluators report `judge_agreement`, a confusion matrix of judge verdict vs deterministic verdict.

## Execution pipeline

1. `POST /runs` validates the request, resolves the versions, captures the snapshot, inserts the run and a job in **one transaction**, and audits `run.requested`.
2. A worker claims the job with a conditional `UPDATE … WHERE status='queued'` (plus `FOR UPDATE SKIP LOCKED` on PostgreSQL) and leases it.
3. For each case in the snapshot that has no stored result:
   1. The worker checks for a cancellation request.
   2. It runs the application with failure injection. Model calls retry transient errors (HTTP 408/409/429/5xx, timeouts) with exponential backoff, and each retry is recorded as a span event and audited.
   3. The engine evaluates the output.
   4. The result is inserted. `UNIQUE(run_id, case_id)` turns a duplicate execution into a no-op.
4. Finalization aggregates metrics from the stored results and sets the status: `completed`, `completed_with_errors` when cases exhausted their retries, or `cancelled`.
5. If the job itself fails (for example, the database is unavailable), the queue retries it with backoff. Execution resumes after the last stored case. After `max_attempts`, the job is `dead` and the run is `failed`. A lease timeout requeues jobs whose worker died.

## Failure injection

| Mode | Task types | What changes | Detected by |
|---|---|---|---|
| `hallucination` | recommendation, agent | Invented hotel and amenities | grounded_ids, grounded_claims, constraint_satisfaction, judge |
| `constraint` | recommendation, agent | Over-budget or far hotel placed first | budget, distance, expected_results |
| `tool` | recommendation, agent | Search executed for the wrong city | city, argument_correctness, final_answer |
| `wrong_path` | agent | Wrong city, missing filter, irrelevant lookup, repeats; correct final answer | argument_correctness, unnecessary_calls |
| `skipped_tool` | agent | Distance never measured | tool_selection, final_answer |
| `redundant_calls` | agent | Duplicate calls | unnecessary_calls |
| `retrieval_miss` | rag_qa | Partial index missing hotel fact sheets | recall_at_k, mrr, correctness |
| `unfaithful_generation` | rag_qa | Price altered, unsupported claims added | faithfulness, correctness |
| `flaky_provider` | all | HTTP 503 on early attempts; some cases exhaust retries | retries, error_rate |

## Simulated vs real models

The application builds the same prompt for every provider. With `provider: simulated`, a deterministic simulator stands in for the model's reasoning, and the version's behavior flags emulate prompt effects:

| Version | Behavior |
|---|---|
| v1 | Upsell; ignores distance; trusts descriptions |
| v2 | Drops amenity requirements |
| v3 | Balanced |

Token counts, cost (fictional `sim-small` / `sim-large` prices), and latency are **modeled** and labeled as such. Real providers (OpenAI, Azure OpenAI, Ollama) report **measured** latency, real token usage, and cost from a pricing table. The agent uses OpenAI-style tool calling on all of them.
