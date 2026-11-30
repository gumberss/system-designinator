from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Header, Query, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from evals_lab import __version__
from evals_lab.api.deps import get_container, get_session
from evals_lab.api.schemas import (
    AgentLabIn, ComparisonIn, DatasetIn, DatasetVersionIn, EvaluatorConfigIn, EvaluatorConfigVersionIn, FeedbackIn, JudgeLabIn, MetricsIn,
    PromoteIn, QuizIn, RagLabIn, RegressionIn, RunIn, SimulateIn, SystemVersionIn, TryIn, UnitVsEvalIn,
)
from evals_lab.db.models import AuditEvent
from evals_lab.services import catalog_admin, comparisons, datasets, lab, learning, production, runs
from evals_lab.services.common import iso
from evals_lab.services.container import Container
from evals_lab.services.learning import record_event
from evals_lab.travel.catalog import DOCUMENTS, catalog_snapshot

router = APIRouter(prefix="/api")


# --- Platform -------------------------------------------------------------------------------------------------

@router.get("/health", tags=["platform"])
def health(container: Container = Depends(get_container)) -> dict[str, Any]:
    database_ok = True
    try:
        with container.db.session() as session:
            session.execute(select(1))
    except Exception:
        database_ok = False
    return {
        "status": "ok" if database_ok else "degraded",
        "version": __version__,
        "database": {"ok": database_ok, "dialect": container.db.dialect},
        "worker": {"inline": container.settings.inline_worker, "running": container.worker.running, "processed": container.worker.processed,
                   "jobs": container.queue.stats() if database_ok else {}},
        "providers": {p["name"]: p["configured"] for p in container.registry.describe()},
    }


@router.get("/providers", tags=["platform"])
def providers(container: Container = Depends(get_container)) -> list[dict[str, Any]]:
    return container.registry.describe()


@router.get("/audit", tags=["platform"])
def audit_log(entity_id: str | None = None, action: str | None = None, limit: int = Query(100, ge=1, le=500),
              session: Session = Depends(get_session)) -> list[dict[str, Any]]:
    query = select(AuditEvent).order_by(AuditEvent.id.desc()).limit(limit)
    if entity_id:
        query = query.where(AuditEvent.entity_id == entity_id)
    if action:
        query = query.where(AuditEvent.action.like(f"{action}%"))
    return [{"id": e.id, "occurred_at": iso(e.occurred_at), "actor": e.actor, "action": e.action, "entity_type": e.entity_type,
             "entity_id": e.entity_id, "details": e.details, "request_id": e.request_id} for e in session.scalars(query)]


# --- AI application under test --------------------------------------------------------------------------------

@router.get("/catalog", tags=["application"])
def catalog() -> dict[str, Any]:
    return catalog_snapshot() | {"documents": list(DOCUMENTS)}


@router.get("/systems", tags=["application"])
def list_systems(session: Session = Depends(get_session), container: Container = Depends(get_container)) -> list[dict[str, Any]]:
    return catalog_admin.list_systems(session, container.registry)


@router.post("/systems", status_code=201, tags=["application"])
def create_system(body: SystemVersionIn, session: Session = Depends(get_session), container: Container = Depends(get_container)) -> dict[str, Any]:
    return catalog_admin.create_system(session, container.registry, body.model_dump())


@router.get("/systems/{system_id}", tags=["application"])
def get_system(system_id: str, session: Session = Depends(get_session), container: Container = Depends(get_container)) -> dict[str, Any]:
    return catalog_admin.system_dict(catalog_admin.get_system(session, system_id), container.registry)


# --- Datasets -------------------------------------------------------------------------------------------------

@router.get("/datasets", tags=["datasets"])
def list_datasets(session: Session = Depends(get_session)) -> list[dict[str, Any]]:
    return datasets.list_datasets(session)


@router.post("/datasets", status_code=201, tags=["datasets"])
def create_dataset(body: DatasetIn, session: Session = Depends(get_session)) -> dict[str, Any]:
    return datasets.create_dataset(session, body.name, body.description, body.task_type, body.cases)


@router.get("/datasets/{dataset_id}", tags=["datasets"])
def get_dataset(dataset_id: str, version: int | None = None, session: Session = Depends(get_session)) -> dict[str, Any]:
    return datasets.dataset_detail(session, dataset_id, version)


@router.post("/datasets/{dataset_id}/versions", status_code=201, tags=["datasets"])
def add_dataset_version(dataset_id: str, body: DatasetVersionIn, session: Session = Depends(get_session)) -> dict[str, Any]:
    return datasets.add_version(session, dataset_id, body.cases, body.change_note, body.name, body.description)


@router.get("/datasets/{dataset_id}/quality", tags=["datasets"])
def dataset_quality(dataset_id: str, version: int | None = None, session: Session = Depends(get_session)) -> dict[str, Any]:
    report = datasets.quality_report(session, dataset_id, version)
    record_event(session, "dataset_quality_viewed", {"dataset_id": dataset_id, "score": report["score"]})
    return report


@router.get("/datasets/{dataset_id}/diff", tags=["datasets"])
def dataset_diff(dataset_id: str, from_version: int = Query(alias="from"), to_version: int = Query(alias="to"),
                 session: Session = Depends(get_session)) -> dict[str, Any]:
    return datasets.diff_versions(session, dataset_id, from_version, to_version)


# --- Evaluators -----------------------------------------------------------------------------------------------

@router.get("/evaluators", tags=["evaluators"])
def evaluators() -> list[dict[str, Any]]:
    return lab.evaluator_catalog()


@router.get("/evaluator-configs", tags=["evaluators"])
def list_configs(session: Session = Depends(get_session)) -> list[dict[str, Any]]:
    return catalog_admin.list_configs(session)


@router.post("/evaluator-configs", status_code=201, tags=["evaluators"])
def create_config(body: EvaluatorConfigIn, session: Session = Depends(get_session)) -> dict[str, Any]:
    return catalog_admin.create_config(session, body.model_dump())


@router.get("/evaluator-configs/{config_id}", tags=["evaluators"])
def get_config(config_id: str, session: Session = Depends(get_session)) -> dict[str, Any]:
    return catalog_admin.config_dict(session, catalog_admin.get_config(session, config_id), include_versions=True)


@router.post("/evaluator-configs/{config_id}/versions", status_code=201, tags=["evaluators"])
def add_config_version(config_id: str, body: EvaluatorConfigVersionIn, session: Session = Depends(get_session)) -> dict[str, Any]:
    return catalog_admin.add_config_version(session, config_id, body.model_dump())


# --- Experiments ----------------------------------------------------------------------------------------------

@router.post("/runs", tags=["experiments"])
def create_run(body: RunIn, response: Response, idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
               container: Container = Depends(get_container)) -> dict[str, Any]:
    run, created = runs.create_run(container.db, container.registry, container.queue, body.model_dump(), idempotency_key, container.settings.job_max_attempts)
    response.status_code = 202 if created else 200
    response.headers["Idempotent-Replay"] = "false" if created else "true"
    return run


@router.get("/runs", tags=["experiments"])
def list_runs(status: str | None = None, dataset_id: str | None = None, system_version_id: str | None = None, task_type: str | None = None,
              limit: int = Query(50, ge=1, le=200), session: Session = Depends(get_session)) -> list[dict[str, Any]]:
    return runs.list_runs(session, status, dataset_id, system_version_id, task_type, limit)


@router.get("/runs/{run_id}", tags=["experiments"])
def get_run(run_id: str, session: Session = Depends(get_session)) -> dict[str, Any]:
    return runs.run_detail(session, run_id)


@router.post("/runs/{run_id}/cancel", tags=["experiments"])
def cancel_run(run_id: str, container: Container = Depends(get_container)) -> dict[str, Any]:
    return runs.cancel_run(container.db, container.queue, run_id)


@router.post("/runs/{run_id}/retry", status_code=202, tags=["experiments"])
def retry_run(run_id: str, container: Container = Depends(get_container)) -> dict[str, Any]:
    return runs.retry_run(container.db, run_id, container.settings.job_max_attempts)


@router.post("/comparisons", status_code=201, tags=["experiments"])
def create_comparison(body: ComparisonIn, container: Container = Depends(get_container)) -> dict[str, Any]:
    return comparisons.create_comparison(container.db, body.baseline_run_id, body.candidate_run_id, body.label)


@router.get("/comparisons", tags=["experiments"])
def list_comparisons(session: Session = Depends(get_session)) -> list[dict[str, Any]]:
    return comparisons.list_comparisons(session)


@router.get("/comparisons/{comparison_id}", tags=["experiments"])
def get_comparison(comparison_id: str, session: Session = Depends(get_session)) -> dict[str, Any]:
    return comparisons.get_comparison(session, comparison_id)


@router.post("/regression", status_code=202, tags=["experiments"])
def start_regression(body: RegressionIn, idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
                     container: Container = Depends(get_container)) -> dict[str, Any]:
    common = {"dataset_id": body.dataset_id, "dataset_version": body.dataset_version, "evaluator_config_id": body.evaluator_config_id, "failure_mode": body.failure_mode}
    baseline, _ = runs.create_run(container.db, container.registry, container.queue,
                                  {**common, "system_version_id": body.baseline_system_version_id, "label": "Regression baseline"},
                                  f"{idempotency_key}:baseline" if idempotency_key else None, container.settings.job_max_attempts)
    candidate, _ = runs.create_run(container.db, container.registry, container.queue,
                                   {**common, "system_version_id": body.candidate_system_version_id, "label": "Regression candidate"},
                                   f"{idempotency_key}:candidate" if idempotency_key else None, container.settings.job_max_attempts)
    comparison = comparisons.create_comparison(container.db, baseline["id"], candidate["id"], "Regression test")
    return {"comparison_id": comparison["id"], "baseline_run_id": baseline["id"], "candidate_run_id": candidate["id"]}


# --- Interactive labs -----------------------------------------------------------------------------------------

@router.get("/lab/presets", tags=["lab"])
def lab_presets() -> dict[str, Any]:
    return lab.presets()


@router.post("/lab/unit-vs-eval", tags=["lab"])
def lab_unit_vs_eval(body: UnitVsEvalIn, session: Session = Depends(get_session), container: Container = Depends(get_container)) -> dict[str, Any]:
    return lab.unit_vs_eval(session, container.runtime, body.variant)


@router.post("/lab/try", tags=["lab"])
def lab_try(body: TryIn, session: Session = Depends(get_session), container: Container = Depends(get_container)) -> dict[str, Any]:
    return lab.try_recommendation(session, container.runtime, body.model_dump())


@router.post("/lab/rag", tags=["lab"])
def lab_rag(body: RagLabIn, session: Session = Depends(get_session), container: Container = Depends(get_container)) -> dict[str, Any]:
    return lab.rag_lab(session, container.runtime, body.model_dump())


@router.post("/lab/agent", tags=["lab"])
def lab_agent(body: AgentLabIn, session: Session = Depends(get_session), container: Container = Depends(get_container)) -> dict[str, Any]:
    return lab.agent_lab(session, container.runtime, body.model_dump())


@router.post("/lab/judge", tags=["lab"])
def lab_judge(body: JudgeLabIn, session: Session = Depends(get_session), container: Container = Depends(get_container)) -> dict[str, Any]:
    return lab.judge_lab(session, container.runtime, body.model_dump())


@router.post("/lab/judge/consistency", tags=["lab"])
def lab_judge_consistency(body: JudgeLabIn, session: Session = Depends(get_session), container: Container = Depends(get_container)) -> dict[str, Any]:
    payload = body.model_dump()
    if payload.get("temperature") is None:
        payload["temperature"] = 0.7
    return lab.judge_consistency(session, container.runtime, payload)


@router.post("/lab/judge/calibration", tags=["lab"])
def lab_judge_calibration(body: JudgeLabIn, session: Session = Depends(get_session), container: Container = Depends(get_container)) -> dict[str, Any]:
    return lab.judge_calibration(session, container.runtime, body.model_dump())


@router.post("/lab/metrics", tags=["lab"])
def lab_metrics(body: MetricsIn, session: Session = Depends(get_session)) -> dict[str, Any]:
    return lab.compute_metrics(session, body.model_dump(exclude_none=True))


# --- Production monitoring -----------------------------------------------------------------------------------

@router.post("/production/simulate", status_code=201, tags=["production"])
def production_simulate(body: SimulateIn, container: Container = Depends(get_container)) -> dict[str, Any]:
    return production.simulate(container.db, container.runtime, body.model_dump())


@router.get("/production/overview", tags=["production"])
def production_overview(hours: float = Query(24, ge=1, le=168), session: Session = Depends(get_session)) -> dict[str, Any]:
    return production.overview(session, hours)


@router.get("/production/traces", tags=["production"])
def production_traces(filter: str = "all", limit: int = Query(100, ge=1, le=500), session: Session = Depends(get_session)) -> list[dict[str, Any]]:
    return production.list_traces(session, filter, limit)


@router.get("/production/traces/{trace_id}", tags=["production"])
def production_trace(trace_id: str, session: Session = Depends(get_session)) -> dict[str, Any]:
    return production.trace_dict(production.get_trace(session, trace_id), full=True)


@router.post("/production/traces/{trace_id}/feedback", tags=["production"])
def production_feedback(trace_id: str, body: FeedbackIn, session: Session = Depends(get_session)) -> dict[str, Any]:
    return production.record_feedback(session, trace_id, body.feedback, body.comment)


@router.post("/production/traces/{trace_id}/promote", status_code=201, tags=["production"])
def production_promote(trace_id: str, body: PromoteIn, session: Session = Depends(get_session)) -> dict[str, Any]:
    return production.promote(session, trace_id, body.model_dump())


@router.delete("/production/traces", tags=["production"])
def production_reset(session: Session = Depends(get_session)) -> dict[str, Any]:
    return {"deleted": production.reset(session)}


# --- Learning -------------------------------------------------------------------------------------------------

@router.get("/learning/modules", tags=["learning"])
def learning_modules(session: Session = Depends(get_session)) -> dict[str, Any]:
    return learning.list_modules(session)


@router.get("/learning/modules/{slug}", tags=["learning"])
def learning_module(slug: str, session: Session = Depends(get_session)) -> dict[str, Any]:
    return learning.module_detail(session, slug)


@router.post("/learning/modules/{slug}/check", tags=["learning"])
def learning_check(slug: str, body: QuizIn, session: Session = Depends(get_session)) -> dict[str, Any]:
    return learning.check_module(session, slug, body.answers)


@router.post("/learning/reset", tags=["learning"])
def learning_reset(session: Session = Depends(get_session)) -> dict[str, str]:
    learning.reset(session)
    return {"status": "reset"}


@router.get("/concepts", tags=["learning"])
def concepts() -> list[dict[str, Any]]:
    return learning.concepts()
