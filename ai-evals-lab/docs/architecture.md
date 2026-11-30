# Architecture

AI Evals Lab is a modular monolith with explicit domain boundaries, a durable job queue, and a separate worker process. It is small enough to run on a laptop and structured the way a production evaluation platform would be.

## Components

```mermaid
flowchart TB
    subgraph Browser
      UI[React + TypeScript SPA<br/>learning path, playground, datasets,<br/>evaluators, experiments, regression, production]
    end
    subgraph API["API process (FastAPI)"]
      R[REST routers /api/*]
      S[Application services<br/>datasets · systems · evaluator configs · runs<br/>comparisons · production · learning · labs]
      Q[(Job queue)]
    end
    subgraph Worker["Worker process(es)"]
      W[Job worker<br/>claim · lease · retry · resume]
    end
    subgraph Domain["Domain packages"]
      APP[AI application under test<br/>travel assistant · RAG · tool agent]
      ENG[Evaluation engine<br/>deterministic · judge · RAG · agent · metrics]
      LLM[Provider abstraction<br/>simulated · OpenAI · Azure OpenAI · Ollama]
      OBS[Observability<br/>JSON logs · spans · audit]
    end
    DB[(PostgreSQL<br/>SQLite for local dev/tests)]
    UI -- JSON/HTTP --> R --> S
    S --> APP & ENG
    S -- runs + jobs, same transaction --> DB
    W -- claim jobs --> DB
    W --> APP --> LLM
    W --> ENG --> LLM
    S & W --> OBS --> DB
```

| Layer | Package | Rules |
|---|---|---|
| Interface | `evals_lab.api` | Thin routers and request schemas. No business logic. Domain errors map to HTTP. |
| Application services | `evals_lab.services` | Orchestrate use cases, own transactions, write audit events. |
| AI application under test | `evals_lab.travel` | Catalog, constraint parsing, recommendation pipeline, RAG pipeline, tool agent. It knows nothing about evaluation. |
| Evaluation engine | `evals_lab.evaluation` | Evaluator registry, deterministic/judge/RAG/agent evaluators, metrics. It never calls the application. |
| Model providers | `evals_lab.llm` | `LLMProvider` protocol, retries with backoff, pricing, OpenAI-style tool calling. |
| Persistence | `evals_lab.db` | SQLAlchemy models, portable types (`UTCDateTime`, JSON/JSONB), Alembic migrations. |
| Observability | `evals_lab.observability` | Structured JSON logs with `request_id` and `run_id`, span recorder, audit trail. |
| Learning | `evals_lab.learning` | Module content and the glossary. Progress lives in `services.learning`. |

## Domain boundaries

1. **AI application** (`travel`): the system being evaluated. Swappable: the same pipeline runs with a simulated model or a real provider.
2. **Dataset management** (`services.datasets`): immutable dataset versions, diffs, quality analysis.
3. **Evaluation engine** (`evaluation`): independent, pure scoring of `(case, output, context)`.
4. **Evaluation execution** (`services.runs`, `services.jobs`, `services.execution`): snapshots, idempotency, background processing, retries, resumption.
5. **Metrics and scoring** (`evaluation.metrics`): aggregation, classification metrics, judge agreement.
6. **Experiment management** (`services.comparisons`, regression endpoint): case-level diffs and release recommendations.
7. **Observability** (`observability`, `services.production`): traces, audit, online evaluation, alerts.

## Key flows

### Offline evaluation run

```mermaid
sequenceDiagram
    participant UI
    participant API
    participant DB
    participant Worker
    UI->>API: POST /api/runs (Idempotency-Key)
    API->>DB: existing run for key? (replay → 200)
    API->>DB: INSERT run(snapshot) + INSERT job (one transaction) + audit
    API-->>UI: 202 queued
    Worker->>DB: claim job (conditional UPDATE / SKIP LOCKED)
    loop each case without a result
      Worker->>Worker: run app (retries on transient errors) → evaluate
      Worker->>DB: INSERT result (UNIQUE run_id, case_id)
    end
    Worker->>DB: aggregate metrics, final status, audit
    UI->>API: GET /api/runs/{id} (poll)
```

### Online evaluation (production simulation)

Requests are traced (spans, version, latency, cost). A sampled share runs guardrail evaluators with expectations derived from the request, because no reference answers exist online. A smaller sample also gets an LLM judge. User feedback, trends, and alert rules surface incidents. Reviewed traces are promoted into a new dataset version, which closes the loop back to offline evaluation.

## Reliability

| Concern | Mechanism |
|---|---|
| Duplicate submissions | `Idempotency-Key`, unique in the database; the request hash detects key reuse with a different body (409); concurrent inserts fall back to the winner. |
| Duplicate execution | `UNIQUE(run_id, case_id)`; the worker skips cases that already have results, so re-delivered jobs are no-ops. |
| Crashes | Job leases expire and the job is requeued; execution resumes after the last stored case. |
| Transient model errors | Per-call retries with exponential backoff (tenacity); recorded as span events, audited, counted in metrics. |
| Persistent case failures | Recorded as `error` results; the run becomes `completed_with_errors`; `POST /runs/{id}/retry` re-executes only the failed cases. |
| Job failures | Retried with backoff up to `max_attempts`, then `dead`, and the run is marked `failed` with the error. |
| Evaluator bugs | Contained per evaluator as an `error` outcome; the run continues. |
| Reproducibility | Immutable snapshots of the dataset version, evaluator config version, prompt, model, and judge prompt version. |
| Auditability | Append-only `audit_events` written in the same transaction as each change, with actor and request id. |

## Observability

- **Logs**: one JSON object per line (`ts`, `level`, `logger`, `message`, `request_id`, `run_id`, plus fields). HTTP access logs include duration and status.
- **Traces**: every case and production request records spans (`case`, `application`, `llm`, `tool`, `retriever`, `evaluation`, `evaluator`, `agent`) with attributes (prompt, completion, tokens, cost, arguments, results) and events (`retry`, `failure_injected`, `exception`). The span model mirrors OpenTelemetry and could be exported to an OTLP collector.
- **Health**: `/api/health` reports the database, worker, job counts, and configured providers.

## Deployment shapes

| Mode | Database | Worker | Command |
|---|---|---|---|
| Local development | SQLite (`backend/data/evals.db`) | Inline thread in the API process | `uvicorn evals_lab.main:create_app --factory` |
| Docker Compose | PostgreSQL 16 | Separate `worker` service (scalable) | `docker compose up --build` |
| Tests | Temporary SQLite per test, migrated with Alembic | Drained synchronously | `pytest` |

## Security notes

- Provider credentials come from environment variables only; they are never stored in the database or returned by the API.
- Compose binds ports to `127.0.0.1`. The lab has no authentication (single local user); do not expose it publicly.
- The container runs as a non-root user.
