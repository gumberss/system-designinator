# AI Evals Lab

An interactive laboratory for learning **LLM evaluations** by building, running, observing, and debugging them. It is not a static course: you experiment with a real AI application, inject failures, build datasets, run evaluations, compare versions, and monitor simulated production traffic.

The application under test is an **AI Travel Marketplace**. It recommends hotels, answers questions with RAG, and books through a tool-using agent. Its catalog deliberately contains traps that make AI systems fail:

- hotels above budget or far from the landmark
- a description that claims an amenity the hotel does not have
- a missing rating
- a listing whose description contradicts its price

> Teaching loop: **understand the problem → observe the failure → build an evaluation → execute it → analyze the result → improve the system.**

## What you can do

| Area | Highlights |
|---|---|
| **Learning path** | 9 modules, each with concept, real problem, interactive demo, exercise with hints, expected outcome, why it matters, production example, and quiz. Modules unlock in sequence; completion is verified against what you actually did in the lab. |
| **Evaluation playground** | Pick a system version, dataset, and evaluator configuration. Inject failures (hallucination, constraint violation, wrong tool call, retrieval miss, unfaithful generation, flaky provider, …). Run, then inspect every case: outputs, evaluator explanations, judge prompt and raw output, execution trace. |
| **Datasets** | Versioned datasets with diffs, a quality report (coverage, negatives, measurable criteria, duplicates, vague expectations), and a task-aware case editor. |
| **Evaluators** | 26 evaluators with visible source code. Configurations are versioned. A judge lab covers single judgments, calibration against human labels, and consistency at temperature > 0. |
| **Experiments & regression** | Idempotent background runs with immutable snapshots, case-level comparisons (fixed / regressed), metric, latency, and cost deltas, and a release recommendation. |
| **RAG & agents** | A BM25 RAG pipeline with retrieval and generation measured separately, plus diagnosis. A tool-calling agent with trajectory evaluation that exposes "correct answer, wrong path". |
| **Production monitoring** | Simulated traffic with sampling, online evaluation, user feedback, trends by model version, alerts, trace inspection, and trace → dataset promotion. |

## Quick start (local)

Requirements: Python 3.11+ and Node 20+.

```powershell
# Backend
cd ai-evals-lab\backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -e ".[test]"

# Frontend (builds into frontend\dist, which the API serves)
cd ..\frontend
npm ci
npm run build

# Run (SQLite + inline background worker)
cd ..\backend
python -m uvicorn evals_lab.main:create_app --factory --port 8000
```

Open <http://127.0.0.1:8000>. The database is created and seeded automatically at `backend/data/evals.db`.

For frontend development with hot reload, keep the API running and use `npm run dev` in `frontend` (<http://localhost:5173>; `/api` is proxied).

### Docker Compose (PostgreSQL + separate worker)

```powershell
cd ai-evals-lab
docker compose up --build            # http://127.0.0.1:8000
docker compose up --scale worker=3   # more workers
```

## Real model providers (optional)

Everything works offline with the **simulated** provider. It is deterministic, its latency and cost are *modeled*, and those values are labeled as such in the UI. To evaluate a real model, set environment variables (see [.env.example](.env.example)) and choose the matching system version (`Live model · …`):

| Provider | Variables |
|---|---|
| OpenAI | `EVALS_OPENAI_API_KEY`, optional `EVALS_OPENAI_MODEL`, `EVALS_OPENAI_BASE_URL` |
| Azure OpenAI | `EVALS_AZURE_OPENAI_ENDPOINT`, `EVALS_AZURE_OPENAI_API_KEY`, `EVALS_AZURE_OPENAI_DEPLOYMENT` |
| Ollama | `EVALS_OLLAMA_BASE_URL` (e.g. `http://localhost:11434`), `EVALS_OLLAMA_MODEL` |

You can also select a real provider for the LLM judge in an evaluator configuration or in the judge lab.

## Tests

```powershell
# Backend: unit, API, reliability, provider, and learning tests (temporary SQLite databases)
cd ai-evals-lab\backend
python -m pytest

# Optional: the same flow against PostgreSQL
$env:EVALS_TEST_POSTGRES_URL = "postgresql+psycopg://evals:evals@localhost:5433/evals"
python -m pytest -m postgres

# Frontend type-check/build and Playwright end-to-end tests
# (the E2E suite starts its own API server on port 8010 with a fresh SQLite database)
cd ..\frontend
npm run build
npx playwright install chromium   # once; or set CHROME_EXE to an existing Chromium/Chrome executable
npm run test:e2e
```

## Project layout

```text
ai-evals-lab/
├── backend/              FastAPI service, worker, domain packages, Alembic migrations, tests
│   └── src/evals_lab/
│       ├── api/          REST routers and request schemas
│       ├── services/     use cases: datasets, runs, jobs, comparisons, production, learning, labs
│       ├── travel/       AI application under test: catalog, assistant, RAG, agent
│       ├── evaluation/   evaluation engine: evaluators, judge, metrics
│       ├── llm/          provider abstraction: simulated, OpenAI, Azure OpenAI, Ollama
│       ├── db/           SQLAlchemy models, migrations runner
│       ├── observability/ JSON logging, spans, audit
│       └── learning/     module content and glossary
├── frontend/             React + TypeScript dashboard (Vite), Playwright E2E tests
├── docs/                 architecture, data model, API, evaluation engine, learning design, roadmap
├── Dockerfile
└── compose.yaml
```

## Documentation

1. [Architecture](docs/architecture.md): components, domain boundaries, flows, reliability, observability
2. [Data model and database schema](docs/data-model.md)
3. [API contracts](docs/api.md) and [OpenAPI spec](docs/openapi.json)
4. [Evaluation engine design](docs/evaluation-engine.md)
5. [Learning module design](docs/learning-design.md)
6. [Implementation roadmap and limitations](docs/roadmap.md)

## Scope and honesty notes

- Production traffic, the simulated model, and the simulated judge are deterministic teaching tools; real providers are opt-in.
- The lab is single-user and unauthenticated. Do not expose it to untrusted networks.
- The PostgreSQL path is exercised by Compose and by an opt-in integration test.
