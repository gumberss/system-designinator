"""Evaluation runs: idempotent creation, immutable snapshots, resumable background execution."""
from __future__ import annotations

from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from evals_lab import __version__
from evals_lab.db.base import Database, new_id, utcnow
from evals_lab.db.models import Dataset, Run, RunCaseResult
from evals_lab.evaluation.judge import JUDGE_PROMPT_VERSION
from evals_lab.evaluation.metrics import aggregate_run
from evals_lab.llm.registry import ProviderRegistry
from evals_lab.observability import audit
from evals_lab.observability.logging import get_logger, run_id_var
from evals_lab.services import catalog_admin, datasets
from evals_lab.services.common import Conflict, Invalid, NotFound, canonical_hash, iso
from evals_lab.services.execution import TASK_FAILURE_MODES, execute_case
from evals_lab.services.jobs import JobQueue, enqueue
from evals_lab.travel.runtime import Runtime

logger = get_logger("evals_lab.runs")
TERMINAL = {"completed", "completed_with_errors", "failed", "cancelled"}
REQUEST_FIELDS = ("system_version_id", "dataset_id", "dataset_version", "evaluator_config_id", "evaluator_config_version", "failure_mode", "label")


def _request_body(payload: dict[str, Any]) -> dict[str, Any]:
    body = {k: payload.get(k) for k in REQUEST_FIELDS}
    body["failure_mode"] = body["failure_mode"] or "none"
    body["label"] = body["label"] or ""
    return body


def run_dict(run: Run, results: list[RunCaseResult] | None = None) -> dict[str, Any]:
    snapshot = run.snapshot
    data = {
        "id": run.id,
        "label": run.label,
        "status": run.status,
        "idempotency_key": run.idempotency_key,
        "task_type": snapshot["dataset"]["task_type"],
        "system": {k: snapshot["system"].get(k) for k in ("id", "name", "provider", "model", "prompt_version")},
        "dataset": {k: snapshot["dataset"].get(k) for k in ("id", "name", "version", "version_id", "task_type")},
        "evaluator_config": {k: snapshot["evaluator_config"].get(k) for k in ("id", "name", "version", "version_id")},
        "failure_mode": run.failure_mode,
        "metrics": run.metrics,
        "error": run.error,
        "cancel_requested": run.cancel_requested,
        "progress": {"completed": run.completed_cases, "total": run.total_cases},
        "created_at": iso(run.created_at),
        "started_at": iso(run.started_at),
        "finished_at": iso(run.finished_at),
        "duration_ms": run.duration_ms,
        "cost_usd": run.cost_usd,
        "tokens": run.tokens,
    }
    if results is not None:
        data["snapshot"] = snapshot
        data["results"] = [result_dict(r, snapshot) for r in results]
    return data


def result_dict(result: RunCaseResult, snapshot: dict[str, Any] | None = None) -> dict[str, Any]:
    case = next((c for c in (snapshot or {}).get("dataset", {}).get("cases", []) if c["id"] == result.case_id), None)
    trace = result.trace or {}
    return {
        "id": result.id,
        "case_id": result.case_id,
        "position": result.position,
        "case": case,
        "status": result.status,
        "passed": result.passed,
        "score": result.score,
        "output": result.output,
        "outcomes": result.outcomes,
        "insights": trace.get("insights", {}),
        "usage": trace.get("usage", {}),
        "app_context": trace.get("app_context", {}),
        "trace": {"trace_id": trace.get("trace_id"), "spans": trace.get("spans", [])},
        "latency_ms": result.latency_ms,
        "cost_usd": result.cost_usd,
        "tokens": result.tokens,
        "attempts": result.attempts,
        "error": result.error,
    }


def get_run(session: Session, run_id: str) -> Run:
    run = session.get(Run, run_id)
    if run is None:
        raise NotFound(f"Run '{run_id}' not found")
    return run


def results_for(session: Session, run_id: str) -> list[RunCaseResult]:
    return list(session.scalars(select(RunCaseResult).where(RunCaseResult.run_id == run_id).order_by(RunCaseResult.position)))


def run_detail(session: Session, run_id: str) -> dict[str, Any]:
    run = get_run(session, run_id)
    return run_dict(run, results_for(session, run_id))


def list_runs(session: Session, status: str | None = None, dataset_id: str | None = None, system_version_id: str | None = None,
              task_type: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
    query = select(Run).order_by(Run.created_at.desc()).limit(min(max(limit, 1), 200))
    if status:
        query = query.where(Run.status == status)
    if system_version_id:
        query = query.where(Run.system_version_id == system_version_id)
    runs = [run_dict(r) for r in session.scalars(query)]
    if dataset_id:
        runs = [r for r in runs if r["dataset"]["id"] == dataset_id]
    if task_type:
        runs = [r for r in runs if r["task_type"] == task_type]
    return runs


def _build_snapshot(session: Session, registry: ProviderRegistry, body: dict[str, Any]) -> tuple[dict[str, Any], str, str, str]:
    system = catalog_admin.get_system(session, str(body["system_version_id"]))
    if not registry.is_available(system.provider):
        raise Invalid(f"System '{system.name}' uses provider '{system.provider}', which is not configured. See Settings → Providers.")
    dataset = datasets.get_dataset(session, str(body["dataset_id"]))
    dataset_version = datasets.get_version(session, dataset.id, body.get("dataset_version"))
    config = catalog_admin.get_config(session, str(body["evaluator_config_id"]))
    config_version = catalog_admin.get_config_version(session, config.id, body.get("evaluator_config_version"))
    if config.task_type != dataset.task_type:
        raise Invalid(f"Evaluator configuration '{config.name}' is for {config.task_type} tasks, but dataset '{dataset.name}' is {dataset.task_type}")
    if body["failure_mode"] not in TASK_FAILURE_MODES[dataset.task_type]:
        raise Invalid(f"Failure mode '{body['failure_mode']}' is not available for {dataset.task_type}; choose one of {', '.join(TASK_FAILURE_MODES[dataset.task_type])}")
    if not dataset_version.cases:
        raise Invalid("The dataset version has no cases")
    snapshot = {
        "dataset": {"id": dataset.id, "name": dataset.name, "task_type": dataset.task_type, "version": dataset_version.version,
                    "version_id": dataset_version.id, "content_hash": dataset_version.content_hash, "cases": dataset_version.cases},
        "evaluator_config": {"id": config.id, "name": config.name, "version": config_version.version, "version_id": config_version.id,
                             "content_hash": config_version.content_hash, "evaluators": config_version.evaluators, "judge": config_version.judge},
        "system": catalog_admin.system_snapshot(system),
        "failure_mode": body["failure_mode"],
        "judge_prompt_version": JUDGE_PROMPT_VERSION,
        "lab_version": __version__,
        "captured_at": utcnow().isoformat(),
    }
    return snapshot, system.id, dataset_version.id, config_version.id


def create_run(db: Database, registry: ProviderRegistry, queue: JobQueue, payload: dict[str, Any], idempotency_key: str | None,
               max_attempts: int = 3) -> tuple[dict[str, Any], bool]:
    """Returns (run, created). Replaying the same Idempotency-Key returns the original run."""
    body = _request_body(payload)
    for required in ("system_version_id", "dataset_id", "evaluator_config_id"):
        if not body.get(required):
            raise Invalid(f"{required} is required")
    request_hash = canonical_hash(body)
    key = (idempotency_key or "").strip() or None
    if key and len(key) > 200:
        raise Invalid("Idempotency-Key must be at most 200 characters")

    def existing() -> tuple[dict[str, Any], bool] | None:
        if not key:
            return None
        with db.session() as session:
            run = session.scalar(select(Run).where(Run.idempotency_key == key))
            if run is None:
                return None
            if run.request_hash != request_hash:
                raise Conflict("Idempotency-Key was already used with a different request body", {"run_id": run.id})
            audit.record(session, "run.idempotent_replay", "run", run.id, {"idempotency_key": key})
            return run_dict(run), False

    if (replay := existing()) is not None:
        return replay
    try:
        with db.session() as session:
            snapshot, system_id, dataset_version_id, config_version_id = _build_snapshot(session, registry, body)
            run = Run(id=new_id("run"), idempotency_key=key, request_hash=request_hash, label=body["label"], status="queued",
                      system_version_id=system_id, dataset_version_id=dataset_version_id, evaluator_config_version_id=config_version_id,
                      failure_mode=body["failure_mode"], snapshot=snapshot, metrics={}, total_cases=len(snapshot["dataset"]["cases"]),
                      completed_cases=0, cost_usd=0.0, tokens=0, cancel_requested=False)
            session.add(run)
            enqueue(session, "evaluation_run", {"run_id": run.id}, max_attempts)
            audit.record(session, "run.requested", "run", run.id, {
                "system_version_id": system_id, "dataset_version_id": dataset_version_id, "evaluator_config_version_id": config_version_id,
                "failure_mode": body["failure_mode"], "idempotency_key": key})
            session.flush()
            return run_dict(run), True
    except IntegrityError:
        # A concurrent request with the same key won the race; return its run.
        if (replay := existing()) is not None:
            return replay
        raise


def _store_result(db: Database, run_id: str, position: int, case_id: str, execution: Any) -> bool:
    try:
        with db.session() as session:
            session.add(RunCaseResult(
                id=new_id("res"), run_id=run_id, case_id=case_id, position=position, status=execution.status, passed=execution.passed,
                score=execution.score, output=execution.output, outcomes=[o.to_dict() for o in execution.outcomes],
                trace={**execution.trace, "usage": execution.usage, "insights": execution.insights, "app_context": execution.app_context},
                latency_ms=float(execution.usage.get("latency_ms") or 0.0),
                cost_usd=float(execution.usage.get("cost_usd") or 0.0) + float((execution.usage.get("judge") or {}).get("cost_usd") or 0.0),
                tokens=int(execution.usage.get("tokens") or 0) + int(((execution.usage.get("judge") or {}).get("tokens")) or 0),
                attempts=execution.attempts if execution.status == "completed" else int(execution.usage.get("attempts") or 1),
                error=execution.error,
            ))
        return True
    except IntegrityError:
        logger.info("run.duplicate_result_skipped", extra={"run_id": run_id, "case_id": case_id})
        return False


def _finalize(db: Database, run_id: str, cancelled: bool = False) -> None:
    with db.session() as session:
        run = get_run(session, run_id)
        rows = results_for(session, run_id)
        summary = aggregate_run([
            {"status": r.status, "passed": r.passed, "score": r.score, "outcomes": r.outcomes, "latency_ms": r.latency_ms,
             "cost_usd": r.cost_usd, "tokens": r.tokens, "attempts": r.attempts} for r in rows
        ])
        run.metrics = summary
        run.completed_cases = len(rows)
        run.cost_usd = summary["cost_usd"]
        run.tokens = summary["tokens"]
        run.finished_at = utcnow()
        if run.started_at:
            run.duration_ms = round((run.finished_at - run.started_at).total_seconds() * 1000, 2)
        if cancelled:
            run.status = "cancelled"
        elif summary["errored"]:
            run.status = "completed_with_errors"
        else:
            run.status = "completed"
        audit.record(session, f"run.{run.status}", "run", run_id, {"pass_rate": summary["pass_rate"], "completed": len(rows), "errored": summary["errored"]},
                     actor="worker")


def process_run(db: Database, runtime: Runtime, run_id: str) -> None:
    token = run_id_var.set(run_id)
    try:
        with db.session() as session:
            run = session.get(Run, run_id)
            if run is None or run.status in TERMINAL:
                return
            if run.cancel_requested:
                pass
            elif run.status == "queued":
                run.status = "running"
                run.started_at = run.started_at or utcnow()
                audit.record(session, "run.started", "run", run_id, {}, actor="worker")
            snapshot = run.snapshot
            done = set(session.scalars(select(RunCaseResult.case_id).where(RunCaseResult.run_id == run_id)))
        task_type = snapshot["dataset"]["task_type"]
        specs = snapshot["evaluator_config"]["evaluators"]
        judge = snapshot["evaluator_config"].get("judge") or None
        for position, case in enumerate(snapshot["dataset"]["cases"]):
            with db.session() as session:
                if session.get(Run, run_id).cancel_requested:
                    _finalize(db, run_id, cancelled=True)
                    return
            if case["id"] in done:
                continue
            execution = execute_case(task_type, snapshot["system"], case, snapshot["failure_mode"], specs, judge, runtime)
            if execution.usage.get("retries"):
                with db.session() as session:
                    audit.record(session, "case.retried", "run", run_id, {"case_id": case["id"], "retries": execution.usage["retries"]}, actor="worker")
            if _store_result(db, run_id, position, case["id"], execution):
                with db.session() as session:
                    run = get_run(session, run_id)
                    run.completed_cases = session.scalar(select(func.count()).select_from(RunCaseResult).where(RunCaseResult.run_id == run_id)) or 0
        _finalize(db, run_id)
    finally:
        run_id_var.reset(token)


def mark_failed(db: Database, run_id: str, error: str) -> None:
    with db.session() as session:
        run = session.get(Run, run_id)
        if run is None or run.status in TERMINAL:
            return
        run.status = "failed"
        run.error = error
        run.finished_at = utcnow()
        audit.record(session, "run.failed", "run", run_id, {"error": error}, actor="worker")


def cancel_run(db: Database, queue: JobQueue, run_id: str) -> dict[str, Any]:
    with db.session() as session:
        run = get_run(session, run_id)
        if run.status in TERMINAL:
            raise Conflict(f"Run is already {run.status}")
        run.cancel_requested = True
        if run.status == "queued":
            run.status = "cancelled"
            run.finished_at = utcnow()
            queue.cancel_for_run(session, run_id)
        audit.record(session, "run.cancel_requested", "run", run_id, {})
        session.flush()
        return run_dict(run)


def retry_run(db: Database, run_id: str, max_attempts: int = 3) -> dict[str, Any]:
    """Re-queue a run. Completed case results are kept; only errored or missing cases execute again."""
    with db.session() as session:
        run = get_run(session, run_id)
        if run.status not in {"failed", "cancelled", "completed_with_errors"}:
            raise Conflict(f"Only failed, cancelled, or partially failed runs can be retried (status: {run.status})")
        errored = list(session.scalars(select(RunCaseResult.case_id).where(RunCaseResult.run_id == run_id, RunCaseResult.status == "error")))
        session.execute(delete(RunCaseResult).where(RunCaseResult.run_id == run_id, RunCaseResult.status == "error"))
        run.status, run.cancel_requested, run.error, run.finished_at = "queued", False, None, None
        enqueue(session, "evaluation_run", {"run_id": run_id}, max_attempts)
        audit.record(session, "run.retried", "run", run_id, {"re_executing_errored_cases": errored})
        session.flush()
        return run_dict(run)


def dataset_name(session: Session, dataset_id: str) -> str:
    dataset = session.get(Dataset, dataset_id)
    return dataset.name if dataset else dataset_id
