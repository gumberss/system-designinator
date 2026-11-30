"""Comparing two evaluation runs: fixed cases, regressions, and metric deltas."""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from evals_lab.db.base import Database, new_id
from evals_lab.db.models import Comparison
from evals_lab.observability import audit
from evals_lab.services import runs as run_service
from evals_lab.services.common import Invalid, NotFound, iso

METRICS = [
    ("pass_rate", "Pass rate", "higher"),
    ("avg_score", "Average score", "higher"),
    ("accuracy", "Accuracy vs reference", "higher"),
    ("hallucination_rate", "Hallucination rate", "lower"),
    ("relevance", "Relevance", "higher"),
    ("faithfulness", "Faithfulness", "higher"),
    ("error_rate", "Error rate", "lower"),
]


def _delta(before: Any, after: Any) -> float | None:
    if before is None or after is None:
        return None
    return round(float(after) - float(before), 6)


def create_comparison(db: Database, baseline_run_id: str, candidate_run_id: str, label: str = "") -> dict[str, Any]:
    if baseline_run_id == candidate_run_id:
        raise Invalid("Choose two different runs to compare")
    with db.session() as session:
        baseline = run_service.get_run(session, baseline_run_id)
        candidate = run_service.get_run(session, candidate_run_id)
        if baseline.snapshot["dataset"]["task_type"] != candidate.snapshot["dataset"]["task_type"]:
            raise Invalid("Runs evaluate different task types and cannot be compared")
        comparison = Comparison(id=new_id("cmp"), baseline_run_id=baseline_run_id, candidate_run_id=candidate_run_id, label=label)
        session.add(comparison)
        audit.record(session, "comparison.created", "comparison", comparison.id, {"baseline": baseline_run_id, "candidate": candidate_run_id})
        session.flush()
        return compute(session, comparison)


def get_comparison(session: Session, comparison_id: str) -> dict[str, Any]:
    comparison = session.get(Comparison, comparison_id)
    if comparison is None:
        raise NotFound(f"Comparison '{comparison_id}' not found")
    return compute(session, comparison)


def list_comparisons(session: Session, limit: int = 30) -> list[dict[str, Any]]:
    rows = session.scalars(select(Comparison).order_by(Comparison.created_at.desc()).limit(limit))
    result = []
    for row in rows:
        baseline = run_service.get_run(session, row.baseline_run_id)
        candidate = run_service.get_run(session, row.candidate_run_id)
        result.append({"id": row.id, "label": row.label, "created_at": iso(row.created_at),
                       "baseline": run_service.run_dict(baseline), "candidate": run_service.run_dict(candidate)})
    return result


def _outcome_index(result: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {o["evaluator_id"]: o for o in result.get("outcomes") or [] if o.get("applicable")}


def compute(session: Session, comparison: Comparison) -> dict[str, Any]:
    baseline_run = run_service.get_run(session, comparison.baseline_run_id)
    candidate_run = run_service.get_run(session, comparison.candidate_run_id)
    baseline = run_service.run_dict(baseline_run, run_service.results_for(session, baseline_run.id))
    candidate = run_service.run_dict(candidate_run, run_service.results_for(session, candidate_run.id))
    base_info = {k: v for k, v in baseline.items() if k not in {"results", "snapshot"}}
    cand_info = {k: v for k, v in candidate.items() if k not in {"results", "snapshot"}}
    data: dict[str, Any] = {"id": comparison.id, "label": comparison.label, "created_at": iso(comparison.created_at), "baseline": base_info, "candidate": cand_info}
    pending = [r for r in (baseline, candidate) if r["status"] not in run_service.TERMINAL]
    if pending:
        data["status"] = "pending"
        return data
    data["status"] = "ready"

    warnings = []
    if baseline["dataset"]["version_id"] != candidate["dataset"]["version_id"]:
        warnings.append("The runs used different dataset versions; case-level differences may come from dataset changes, not the system.")
    if baseline["evaluator_config"]["version_id"] != candidate["evaluator_config"]["version_id"]:
        warnings.append("The runs used different evaluator configurations; score changes may come from the grader, not the system.")
    if baseline["failure_mode"] != candidate["failure_mode"]:
        warnings.append("The runs used different failure injections.")

    base_results = {r["case_id"]: r for r in baseline["results"]}
    cand_results = {r["case_id"]: r for r in candidate["results"]}
    cases, counts = [], {"fixed": 0, "regressed": 0, "still_passing": 0, "still_failing": 0, "errored": 0, "added": 0, "removed": 0}
    regressed_by_evaluator: dict[str, int] = {}
    fixed_by_evaluator: dict[str, int] = {}
    for case_id in list(dict.fromkeys([*base_results, *cand_results])):
        before, after = base_results.get(case_id), cand_results.get(case_id)
        if before is None:
            change = "added"
        elif after is None:
            change = "removed"
        elif before["status"] == "error" or after["status"] == "error":
            change = "errored"
        elif before["passed"] and not after["passed"]:
            change = "regressed"
        elif not before["passed"] and after["passed"]:
            change = "fixed"
        else:
            change = "still_passing" if after["passed"] else "still_failing"
        counts[change] += 1
        flips = []
        if before and after:
            b, a = _outcome_index(before), _outcome_index(after)
            for evaluator_id in sorted(b.keys() | a.keys()):
                pb, pa = (b.get(evaluator_id) or {}).get("passed"), (a.get(evaluator_id) or {}).get("passed")
                if pb != pa:
                    flips.append({"evaluator_id": evaluator_id, "name": (a.get(evaluator_id) or b.get(evaluator_id))["name"], "before": pb, "after": pa,
                                  "before_explanation": (b.get(evaluator_id) or {}).get("explanation"), "after_explanation": (a.get(evaluator_id) or {}).get("explanation")})
                    if pb and pa is False:
                        regressed_by_evaluator[evaluator_id] = regressed_by_evaluator.get(evaluator_id, 0) + 1
                    if pb is False and pa:
                        fixed_by_evaluator[evaluator_id] = fixed_by_evaluator.get(evaluator_id, 0) + 1
        case = (after or before)["case"] or {"id": case_id}
        cases.append({"case_id": case_id, "name": case.get("name"), "input": case.get("input"), "tags": case.get("tags", []), "change": change,
                      "before": None if before is None else {"passed": before["passed"], "score": before["score"], "status": before["status"]},
                      "after": None if after is None else {"passed": after["passed"], "score": after["score"], "status": after["status"]},
                      "evaluator_flips": flips})

    bm, cm = baseline["metrics"], candidate["metrics"]
    metric_deltas = [{"id": key, "label": label, "better": better, "baseline": bm.get(key), "candidate": cm.get(key), "delta": _delta(bm.get(key), cm.get(key))}
                     for key, label, better in METRICS]
    for key in ("precision_at_k", "recall_at_k", "mrr"):
        b, c = (bm.get("retrieval") or {}).get(key), (cm.get("retrieval") or {}).get(key)
        if b is not None or c is not None:
            metric_deltas.append({"id": key, "label": key.replace("_", " ").title().replace("At K", "@K"), "better": "higher", "baseline": b, "candidate": c, "delta": _delta(b, c)})
    evaluator_deltas = []
    for evaluator_id in sorted(set(bm.get("evaluators", {})) | set(cm.get("evaluators", {}))):
        b, c = bm.get("evaluators", {}).get(evaluator_id, {}), cm.get("evaluators", {}).get(evaluator_id, {})
        evaluator_deltas.append({"evaluator_id": evaluator_id, "name": (c or b).get("name"), "baseline": b.get("pass_rate"), "candidate": c.get("pass_rate"),
                                 "delta": _delta(b.get("pass_rate"), c.get("pass_rate")), "regressions": regressed_by_evaluator.get(evaluator_id, 0),
                                 "fixes": fixed_by_evaluator.get(evaluator_id, 0)})
    performance = {
        "latency_avg_ms": {"baseline": bm.get("latency_ms", {}).get("avg"), "candidate": cm.get("latency_ms", {}).get("avg")},
        "latency_p95_ms": {"baseline": bm.get("latency_ms", {}).get("p95"), "candidate": cm.get("latency_ms", {}).get("p95")},
        "cost_usd": {"baseline": bm.get("cost_usd"), "candidate": cm.get("cost_usd")},
        "cost_per_case_usd": {"baseline": bm.get("cost_per_case_usd"), "candidate": cm.get("cost_per_case_usd")},
        "tokens": {"baseline": bm.get("tokens"), "candidate": cm.get("tokens")},
        "latency_kind": "modeled" if "simulated" in {baseline["system"]["provider"], candidate["system"]["provider"]} else "measured",
    }
    for item in performance.values():
        if isinstance(item, dict):
            item["delta"] = _delta(item.get("baseline"), item.get("candidate"))
            if item.get("baseline"):
                item["relative"] = round(item["delta"] / item["baseline"], 4) if item["delta"] is not None else None

    if counts["regressed"] and counts["fixed"]:
        verdict = "mixed"
    elif counts["regressed"]:
        verdict = "regressed"
    elif counts["fixed"]:
        verdict = "improved"
    else:
        verdict = "unchanged"
    top_regressions = sorted(regressed_by_evaluator.items(), key=lambda kv: -kv[1])
    summary = f"{counts['fixed']} fixed, {counts['regressed']} regressed, {counts['still_failing']} still failing."
    if top_regressions:
        summary += f" Regressions concentrate in: {', '.join(_evaluator_name(e) for e, _ in top_regressions[:3])}."
    recommendation = {
        "improved": "Ship candidate: it fixes cases without introducing regressions.",
        "regressed": "Do not ship: the candidate breaks cases that used to pass and fixes none.",
        "mixed": "Do not ship yet: the candidate fixes cases but introduces regressions. Investigate the regressed cases first.",
        "unchanged": "No behavioral change on this dataset. Decide on cost and latency, or add cases that exercise the change.",
    }[verdict]
    data.update({"warnings": warnings, "counts": counts, "verdict": verdict, "summary": summary, "recommendation": recommendation,
                 "cases": cases, "metric_deltas": metric_deltas, "evaluator_deltas": evaluator_deltas, "performance": performance})
    return data


def _evaluator_name(evaluator_id: str) -> str:
    from evals_lab.evaluation.base import REGISTRY

    meta = REGISTRY.get(evaluator_id)
    return meta.name if meta else evaluator_id
