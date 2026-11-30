# Data model and database schema

## Domain model

```mermaid
classDiagram
    class Dataset { id; name; task_type; current_version }
    class DatasetVersion { id; version; cases[]; content_hash; change_note }
    class SystemVersion { id; prompt_version; prompt_template; provider; model; behavior }
    class EvaluatorConfig { id; name; task_type; current_version }
    class EvaluatorConfigVersion { id; version; evaluators[]; judge; content_hash }
    class Run { id; idempotency_key; request_hash; status; snapshot; metrics }
    class RunCaseResult { run_id; case_id; status; passed; score; output; outcomes[]; trace }
    class Job { id; kind; payload; status; attempts; run_after; locked_by }
    class Comparison { baseline_run_id; candidate_run_id }
    class ProductionTrace { input; output; sampled; online_eval[]; feedback; promoted_case_id }
    class AuditEvent { action; entity_type; entity_id; details; request_id }
    Dataset "1" --> "*" DatasetVersion
    EvaluatorConfig "1" --> "*" EvaluatorConfigVersion
    Run --> SystemVersion
    Run --> DatasetVersion
    Run --> EvaluatorConfigVersion
    Run "1" --> "*" RunCaseResult
    Comparison --> Run : baseline
    Comparison --> Run : candidate
    ProductionTrace ..> DatasetVersion : promoted into
```

| Concept | Responsibility | Invariants |
|---|---|---|
| **Dataset / DatasetVersion** | What "good" means for a task type (`recommendation`, `rag_qa`, `agent`). | Versions are immutable. Editing appends version N+1. Identical content is rejected. Case ids are unique within a version. |
| **Case** (JSON in a version) | Input plus measurable expectations: constraints, reference answers, relevant documents, expected tools/arguments, polarity, tags, category. | `input` is required; numeric fields are numbers; polarity is `positive` or `negative`. |
| **SystemVersion** | The AI application configuration under test: prompt template, provider, model, behavior flags. | Immutable once created. The template contains `{request}`. |
| **EvaluatorConfig / Version** | Which evaluators run, with which parameters, and the judge configuration. | Versions are immutable; every evaluator supports the config's task type. |
| **Run** | One execution of a dataset version × evaluator config version × system version × failure mode. | `snapshot` is written once at creation and never changes. `idempotency_key` is unique. Status moves `queued → running → completed / completed_with_errors / failed / cancelled`. |
| **RunCaseResult** | The structured outcome of one case: output, per-evaluator outcomes, trace spans, usage, attempts. | `UNIQUE(run_id, case_id)`, so re-execution cannot duplicate results. |
| **Job** | Durable unit of background work. | Claimed atomically; leased; retried with exponential backoff; `dead` after `max_attempts`. |
| **Comparison** | A pair of runs to diff. | Both runs must share the task type. The diff is computed on read from immutable data. |
| **ProductionTrace** | One simulated live request with spans, online evaluation (when sampled), and user feedback. | Promotion into a dataset happens once and creates a new dataset version. |
| **AuditEvent** | Append-only record of every state change, with actor and request id. | Written in the same transaction as the change. |
| **LearningProgress / LearningEvent** | Module completion and the evidence produced by labs. | Module N unlocks only when N−1 is completed. |

### Run snapshot

Captured when the run is created, stored as JSON on the run:

```json
{
  "dataset": {"id": "ds-travel-reco", "name": "...", "task_type": "recommendation", "version": 3, "version_id": "dsv_…", "content_hash": "…", "cases": [ … ]},
  "evaluator_config": {"id": "ec-reco-full", "version": 1, "version_id": "ecv_…", "content_hash": "…", "evaluators": [ … ], "judge": { … }},
  "system": {"id": "travel-v2", "prompt_version": "prompt-v2", "prompt_template": "…", "provider": "simulated", "model": "sim-large", "behavior": { … }},
  "failure_mode": "none",
  "judge_prompt_version": "judge-v1",
  "lab_version": "0.2.0",
  "captured_at": "2026-11-28T14:02:11+00:00"
}
```

The worker executes only from the snapshot, so editing a dataset, an evaluator configuration, or a prompt never changes the meaning of a past result.

## Database schema

Migrations live in `backend/src/evals_lab/migrations` (Alembic). They are portable across PostgreSQL (JSONB, `timestamptz`) and SQLite (JSON text). `alembic check` confirms the ORM models and migrations do not drift.

| Table | Key columns | Constraints and indexes |
|---|---|---|
| `datasets` | `id`, `name`, `task_type`, `current_version`, `is_seed` | PK `id` |
| `dataset_versions` | `dataset_id`, `version`, `cases` (JSON), `content_hash`, `change_note` | `UNIQUE(dataset_id, version)`, FK → datasets (cascade), index on `dataset_id` |
| `system_versions` | `prompt_version`, `prompt_template`, `provider`, `model`, `behavior` (JSON) | PK `id` |
| `evaluator_configs` | `name`, `task_type`, `current_version` | PK `id` |
| `evaluator_config_versions` | `config_id`, `version`, `evaluators` (JSON), `judge` (JSON), `content_hash` | `UNIQUE(config_id, version)` |
| `runs` | `idempotency_key`, `request_hash`, `status`, FKs to system/dataset version/config version, `failure_mode`, `snapshot` (JSON), `metrics` (JSON), progress, timings, cost, tokens | `UNIQUE(idempotency_key)`, indexes on `status`, `created_at` |
| `run_case_results` | `run_id`, `case_id`, `position`, `status`, `passed`, `score`, `output`, `outcomes`, `trace` (spans, usage, insights, app context), `latency_ms`, `cost_usd`, `tokens`, `attempts`, `error` | `UNIQUE(run_id, case_id)` (deduplication), index on `run_id` |
| `jobs` | `kind`, `payload`, `status`, `attempts`, `max_attempts`, `run_after`, `locked_by`, `locked_at`, `last_error` | index `(status, run_after)` for claiming |
| `comparisons` | `baseline_run_id`, `candidate_run_id`, `label` | FKs → runs |
| `production_traces` | `batch_id`, `scenario`, `occurred_at`, `system_version_id`, `model`, `input`, `output`, `trace`, latency/cost/tokens, `sampled`, `online_eval`, `passed`, `hallucinated`, `feedback`, promotion fields | indexes on `occurred_at`, `batch_id` |
| `audit_events` | `occurred_at`, `actor`, `action`, `entity_type`, `entity_id`, `details`, `request_id` | indexes on `occurred_at`, `action`, `entity_id` |
| `learning_progress` | `user_id`, `module_id`, `status`, `attempts`, `completed_at`, `details` | PK `(user_id, module_id)` |
| `learning_events` | `user_id`, `kind`, `data` | indexes on `user_id`, `kind` |
