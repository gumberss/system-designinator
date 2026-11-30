# Implementation roadmap

## Delivered

| Milestone | Scope | Status |
|---|---|---|
| 1. Core evaluation loop | Travel application with data traps, dataset management, deterministic evaluators, LLM-judge abstraction, background execution, results dashboard, A/B comparison | Done |
| 2. Learning experience | Nine modules with demos, exercises, hints, verified evidence, quizzes, sequential unlocking, glossary | Done |
| 3. Real pipelines | BM25 RAG pipeline with stage-level metrics and diagnosis; tool-calling agent with trajectory evaluators; failure injection | Done |
| 4. Production platform | PostgreSQL with Alembic migrations, durable job queue with leases and backoff, idempotent runs, immutable snapshots, audit trail, structured logs, spans | Done |
| 5. Real models | Provider abstraction (simulated, OpenAI, Azure OpenAI, Ollama), retries, token and cost accounting, real judge, judge calibration and consistency labs | Done |
| 6. Product quality | React + TypeScript dashboard, charts, run comparisons, production monitoring, Docker Compose, end-to-end tests | Done |

## Known limitations

- **Single user**: no authentication or authorization; learning progress uses one local user id.
- **Simulated by default**: the simulated model and judge are deterministic teaching tools. Latency and cost for them are modeled, not measured.
- **Real provider runs** depend on external rate limits. The job queue retries transient errors but does not yet throttle per provider.
- **Lexical claim checks**: the faithfulness evaluator uses lexical overlap and exact number matching; it does not understand paraphrase. An NLI model or an LLM judge would be more robust.
- **Spans**: spans are stored with results, not exported. An OTLP exporter is the natural next step.
- **Production traffic** is simulated; there is no ingestion endpoint for real traces yet.

## Next steps

1. Authentication and multi-user progress (OIDC), with per-workspace datasets.
2. OTLP export of spans and metrics; dashboards in Grafana/Azure Monitor.
3. Per-provider concurrency limits and rate-limit-aware scheduling; parallel case execution within a run.
4. Pairwise (A vs B) judges and position-bias experiments.
5. Trace ingestion API so real applications can feed online evaluation.
6. Statistical significance for comparisons (bootstrap confidence intervals on pass-rate deltas).
7. CI integration: a CLI that starts a regression run, waits, and fails the build on regressions.
