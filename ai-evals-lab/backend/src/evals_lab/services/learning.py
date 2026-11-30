"""Learning progress: modules unlock sequentially and exercises are verified against real evidence."""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from evals_lab.db.base import utcnow
from evals_lab.db.models import Comparison, Dataset, DatasetVersion, LearningEvent, LearningProgress, ProductionTrace, Run
from evals_lab.learning.content import CONCEPTS, MODULES, MODULES_BY_SLUG
from evals_lab.observability import audit
from evals_lab.services import comparisons
from evals_lab.services.common import Conflict, NotFound, iso
from evals_lab.services.datasets import analyze_quality

DEFAULT_USER = "local"


def record_event(session: Session, kind: str, data: dict[str, Any], user_id: str = DEFAULT_USER) -> None:
    session.add(LearningEvent(user_id=user_id, kind=kind, data=data))


def _events(session: Session, user_id: str, kind: str) -> list[dict[str, Any]]:
    return [e.data for e in session.scalars(select(LearningEvent).where(LearningEvent.user_id == user_id, LearningEvent.kind == kind))]


def _event(kind: str, predicate: Callable[[dict[str, Any]], bool]) -> Callable[[Session, str], bool]:
    return lambda session, user: any(predicate(e) for e in _events(session, user, kind))


def _built_quality_dataset(session: Session, _: str) -> bool:
    for version in session.scalars(select(DatasetVersion)):
        dataset = session.get(Dataset, version.dataset_id)
        if dataset is None or (dataset.is_seed and version.version == 1):
            continue
        if any(c.get("polarity") == "negative" for c in version.cases) and analyze_quality(version.cases, dataset.task_type)["score"] >= 70:
            return True
    return False


def _runs(session: Session) -> list[Run]:
    return list(session.scalars(select(Run).where(Run.status.in_(["completed", "completed_with_errors"]))))


def _clean_deterministic_run(session: Session, _: str) -> bool:
    for run in _runs(session):
        evaluators = {e["evaluator_id"] for e in run.snapshot["evaluator_config"]["evaluators"]}
        if run.snapshot["dataset"]["task_type"] == "recommendation" and "llm_judge" not in evaluators and run.failure_mode == "none" \
                and run.metrics.get("pass_rate") == 1.0 and "budget" in evaluators:
            return True
    return False


def _caught_constraint(session: Session, _: str) -> bool:
    return any(run.failure_mode == "constraint" and ((run.metrics.get("evaluators") or {}).get("budget") or {}).get("failed", 0) > 0 for run in _runs(session))


def _found_regression(session: Session, _: str) -> bool:
    for comparison in session.scalars(select(Comparison).order_by(Comparison.created_at.desc()).limit(25)):
        result = comparisons.compute(session, comparison)
        if result.get("status") == "ready" and result["counts"]["regressed"] > 0:
            return True
    return False


CHECKS: dict[str, Callable[[Session, str], bool]] = {
    "ran_wrong_variant": _event("unit_vs_eval", lambda e: e.get("variant") == "valid_but_wrong"),
    "ran_paraphrase_variant": _event("unit_vs_eval", lambda e: e.get("variant") == "paraphrased"),
    "viewed_bad_quality": _event("dataset_quality_viewed", lambda e: e.get("dataset_id") == "ds-bad-example"),
    "built_quality_dataset": _built_quality_dataset,
    "clean_deterministic_run": _clean_deterministic_run,
    "caught_constraint_failure": _caught_constraint,
    "calibrated_biased_judge": _event("judge_calibration", lambda e: e.get("bias_profile") == "verbosity" and e.get("fp", 0) >= 1),
    "ran_consistency": _event("judge_consistency", lambda e: float(e.get("temperature", 0)) > 0),
    "accuracy_trap": _event("metrics", lambda e: (e.get("accuracy") or 0) >= 0.8 and e.get("recall") is not None and e["recall"] < 0.5),
    "rag_retrieval_diagnosis": _event("rag_lab", lambda e: e.get("stage") == "retrieval"),
    "rag_generation_diagnosis": _event("rag_lab", lambda e: e.get("stage") == "generation"),
    "agent_wrong_path": _event("agent_lab", lambda e: e.get("final_answer_only") is True and e.get("full_trajectory") is False),
    "found_regression": _found_regression,
    "simulated_traffic": lambda session, _: session.scalar(select(ProductionTrace.id).limit(1)) is not None,
    "promoted_trace": lambda session, _: session.scalar(select(ProductionTrace.id).where(ProductionTrace.promoted_case_id.is_not(None)).limit(1)) is not None,
}


def _progress(session: Session, user_id: str) -> dict[int, LearningProgress]:
    return {p.module_id: p for p in session.scalars(select(LearningProgress).where(LearningProgress.user_id == user_id))}


def _status(module_id: int, progress: dict[int, LearningProgress]) -> str:
    if module_id in progress and progress[module_id].status == "completed":
        return "completed"
    if module_id == 1 or (module_id - 1 in progress and progress[module_id - 1].status == "completed"):
        return "available"
    return "locked"


def _requirements(session: Session, user_id: str, module: dict[str, Any]) -> list[dict[str, Any]]:
    return [{**r, "met": bool(CHECKS[r["id"]](session, user_id))} for r in module["requirements"]]


def _public_quiz(module: dict[str, Any]) -> list[dict[str, Any]]:
    return [{k: v for k, v in q.items() if k not in {"answer", "explanation"}} for q in module["quiz"]]


def list_modules(session: Session, user_id: str = DEFAULT_USER) -> dict[str, Any]:
    progress = _progress(session, user_id)
    modules = []
    for module in MODULES:
        status = _status(module["id"], progress)
        modules.append({k: module[k] for k in ("id", "slug", "title", "summary", "duration_minutes")} | {
            "status": status,
            "completed_at": iso(progress[module["id"]].completed_at) if module["id"] in progress else None,
            "requirements_total": len(module["requirements"]),
            "demo": module["demo"]["component"],
        })
    completed = sum(1 for m in modules if m["status"] == "completed")
    return {"modules": modules, "completed": completed, "total": len(MODULES),
            "next": next((m["slug"] for m in modules if m["status"] == "available"), None)}


def module_detail(session: Session, slug: str, user_id: str = DEFAULT_USER) -> dict[str, Any]:
    module = MODULES_BY_SLUG.get(slug)
    if module is None:
        raise NotFound(f"Module '{slug}' not found")
    progress = _progress(session, user_id)
    status = _status(module["id"], progress)
    data = {k: v for k, v in module.items() if k not in {"quiz", "requirements"}}
    data["status"] = status
    data["quiz"] = _public_quiz(module) if status != "completed" else module["quiz"]
    data["requirements"] = _requirements(session, user_id, module)
    data["previous"] = next((m["slug"] for m in MODULES if m["id"] == module["id"] - 1), None)
    data["next"] = next((m["slug"] for m in MODULES if m["id"] == module["id"] + 1), None)
    return data


def check_module(session: Session, slug: str, answers: dict[str, int], user_id: str = DEFAULT_USER) -> dict[str, Any]:
    module = MODULES_BY_SLUG.get(slug)
    if module is None:
        raise NotFound(f"Module '{slug}' not found")
    progress = _progress(session, user_id)
    status = _status(module["id"], progress)
    if status == "locked":
        raise Conflict("Complete the previous module first")
    requirements = _requirements(session, user_id, module)
    quiz = []
    for question in module["quiz"]:
        given = answers.get(question["id"])
        quiz.append({"id": question["id"], "correct": given == question["answer"], "given": given, "answer": question["answer"], "explanation": question["explanation"]})
    passed = all(r["met"] for r in requirements) and all(q["correct"] for q in quiz)
    row = progress.get(module["id"]) or LearningProgress(user_id=user_id, module_id=module["id"], status="available", attempts=0, details={})
    if module["id"] not in progress:
        session.add(row)
    row.attempts += 1
    row.last_checked_at = utcnow()
    if passed and row.status != "completed":
        row.status = "completed"
        row.completed_at = utcnow()
        audit.record(session, "learning.module_completed", "learning_module", slug, {"attempts": row.attempts}, actor=user_id)
    row.details = {"requirements": {r["id"]: r["met"] for r in requirements}, "quiz": {q["id"]: q["correct"] for q in quiz}}
    missing = [r["description"] for r in requirements if not r["met"]]
    wrong = [q["id"] for q in quiz if not q["correct"]]
    if passed:
        message = "Module complete. The next module is unlocked."
    else:
        parts = []
        if missing:
            parts.append(f"{len(missing)} exercise requirement(s) not met yet")
        if wrong:
            parts.append(f"{len(wrong)} quiz answer(s) incorrect")
        message = "; ".join(parts) + "."
    return {"passed": passed, "status": "completed" if passed or row.status == "completed" else status, "requirements": requirements, "quiz": quiz, "message": message}


def reset(session: Session, user_id: str = DEFAULT_USER) -> None:
    for row in session.scalars(select(LearningProgress).where(LearningProgress.user_id == user_id)):
        session.delete(row)
    for row in session.scalars(select(LearningEvent).where(LearningEvent.user_id == user_id)):
        session.delete(row)
    audit.record(session, "learning.reset", "learning", user_id, {}, actor=user_id)


def concepts() -> list[dict[str, Any]]:
    return CONCEPTS
