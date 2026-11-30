# API contracts

All endpoints are under `/api` and exchange JSON. The machine-readable contract is [openapi.json](./openapi.json) (live at `/docs` when the server runs).

## Conventions

- **Errors**: domain errors return `{"error": {"message": string, "details": object}}` with `404` (not found), `409` (conflict), or `422` (invalid). Body validation errors return FastAPI's `{"detail": [...]}` with `422`.
- **Correlation**: every response carries `X-Request-ID` (echoed if supplied). Audit events and structured logs include it.
- **Idempotency**: `POST /api/runs` and `POST /api/regression` accept an `Idempotency-Key` header. Replaying the same key with the same body returns the original run (`200`, `Idempotent-Replay: true`); a new run returns `202`. Reusing a key with a different body returns `409`.
- **Asynchronous work**: run creation returns immediately with `status: "queued"`. Poll `GET /api/runs/{id}` until the status is terminal (`completed`, `completed_with_errors`, `failed`, `cancelled`).

## Platform

| Method & path | Purpose |
|---|---|
| `GET /health` | Database dialect and status, worker state, job counts, configured providers |
| `GET /providers` | Model providers, configuration status, default models, setup notes |
| `GET /audit?entity_id=&action=&limit=` | Audit trail, newest first |

## Application under test

| Method & path | Purpose |
|---|---|
| `GET /catalog` | Hotels (including data traps), landmarks, cities, amenities, RAG documents |
| `GET /systems` · `POST /systems` · `GET /systems/{id}` | System versions (prompt, provider, model, behavior); `available` reflects provider configuration |

## Datasets

| Method & path | Purpose |
|---|---|
| `GET /datasets` | Datasets with their current version summary and quality score |
| `POST /datasets` | Create `{name, description, task_type, cases[]}` → version 1 |
| `GET /datasets/{id}?version=N` | Detail with cases of the given (or current) version and the version history |
| `POST /datasets/{id}/versions` | Append a new immutable version `{cases[], change_note, name?, description?}` |
| `GET /datasets/{id}/diff?from=N&to=M` | Added, removed, and changed cases (field-level before/after) |
| `GET /datasets/{id}/quality?version=N` | Quality report: score, grade, checks with explanation and why it matters |

## Evaluators

| Method & path | Purpose |
|---|---|
| `GET /evaluators` | Evaluator registry: id, kind, task types, description, when to use, default parameters, source code |
| `GET /evaluator-configs` · `POST /evaluator-configs` | Versioned evaluator configurations `{name, task_type, evaluators[{evaluator_id, params?}], judge?}` |
| `GET /evaluator-configs/{id}` · `POST /evaluator-configs/{id}/versions` | Detail with all versions; append a version |

## Experiments

| Method & path | Purpose |
|---|---|
| `POST /runs` | `{system_version_id, dataset_id, dataset_version?, evaluator_config_id, evaluator_config_version?, failure_mode, label}` → run (queued) |
| `GET /runs?status=&task_type=&dataset_id=&system_version_id=` | Run summaries |
| `GET /runs/{id}` | Run with snapshot, metrics, and every case result (output, outcomes, trace spans, usage, insights) |
| `POST /runs/{id}/cancel` | Cancel a queued or running run (cooperative between cases) |
| `POST /runs/{id}/retry` | Re-queue a failed, cancelled, or partially failed run; completed case results are kept |
| `POST /comparisons` · `GET /comparisons` · `GET /comparisons/{id}` | Diff two runs: verdict, fixed/regressed cases, evaluator flips, metric and cost deltas |
| `POST /regression` | Start baseline and candidate runs on the same dataset and evaluator versions and create their comparison |

### Run metrics (`run.metrics`)

`total, completed, errored, passed, failed, pass_rate, error_rate, avg_score, accuracy (vs reference evaluators), hallucination_rate, relevance, faithfulness, retrieval{precision_at_k, recall_at_k, mrr}, judge_agreement{tp, fp, fn, tn, precision, recall, f1, accuracy}, evaluators{id: {name, kind, applicable, passed, failed, errors, pass_rate, avg_score}}, latency_ms{avg, p50, p95}, cost_usd, cost_per_case_usd, tokens, retries`.

### Evaluation outcome

```json
{"evaluator_id": "budget", "name": "Within budget", "kind": "deterministic", "applicable": true,
 "passed": false, "score": 0.0, "explanation": "Over the $200 budget: Grand Palais Suites ($320).",
 "details": {"over_budget": ["Grand Palais Suites ($320)"]}, "error": null}
```

## Interactive labs

| Method & path | Purpose |
|---|---|
| `GET /lab/presets` | Failure modes by task type, judge criteria and bias profiles, unit-test variants |
| `POST /lab/unit-vs-eval` | `{variant}`: traditional unit tests vs an evaluation on the same output |
| `POST /lab/try` | One free-text request through a system version and evaluators |
| `POST /lab/rag` | `{case_id | question, k, failure_mode}`: pipeline stages, retrieval vs generation metrics, diagnosis |
| `POST /lab/agent` | `{case_id | input, failure_mode}`: tool steps, trajectory vs final outcomes, verdicts |
| `POST /lab/judge` | Judge prompt, raw output, normalized scores, and deterministic contrast |
| `POST /lab/judge/calibration` | Judge vs 12 human-labeled answers: confusion matrix and per-item outcomes |
| `POST /lab/judge/consistency` | Repeated judgments at a temperature: per-sample scores, spread, verdict flips |
| `POST /lab/metrics` | Accuracy, precision, recall, and F1 from counts or `items[{predicted, actual}]` |

## Production monitoring

| Method & path | Purpose |
|---|---|
| `POST /production/simulate` | `{count, hours, scenario: steady|hallucination_spike|bad_deploy, system_version_id, sample_rate, judge_sample_rate, seed?}` |
| `GET /production/overview?hours=` | Totals, recent window, trend buckets, alerts, alert rules, versions, evaluation pipeline |
| `GET /production/traces?filter=` | `all|failed|negative_feedback|sampled|hallucinated|promoted` |
| `GET /production/traces/{id}` | Full trace: output, online outcomes, spans, derived expectations |
| `POST /production/traces/{id}/feedback` | `{feedback: up|down, comment}` |
| `POST /production/traces/{id}/promote` | Append the trace as a case (`production-trace`, `needs-review`) to a recommendation dataset |
| `DELETE /production/traces` | Reset simulated traffic |

## Learning

| Method & path | Purpose |
|---|---|
| `GET /learning/modules` | Modules with status `locked|available|completed` and the next module |
| `GET /learning/modules/{slug}` | Module content, live requirement status, quiz (answers hidden until completed) |
| `POST /learning/modules/{slug}/check` | `{answers: {qid: index}}`: verifies evidence and quiz, completes the module |
| `POST /learning/reset` | Clear progress and evidence |
| `GET /concepts` | Glossary with definitions and when each concept matters |
