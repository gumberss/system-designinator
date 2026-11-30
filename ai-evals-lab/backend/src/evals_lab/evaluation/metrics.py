"""Metrics and scoring: turn per-case outcomes into decision-ready numbers."""
from __future__ import annotations

from statistics import mean
from typing import Any

HALLUCINATION_EVALUATORS = {"grounded_ids", "grounded_claims", "faithfulness"}
REFERENCE_EVALUATORS = {"expected_results", "final_answer", "correctness"}
RETRIEVAL_EVALUATORS = {"precision_at_k": "precision_at_k", "recall_at_k": "recall_at_k", "mrr": "mrr"}


def _ratio(numerator: float, denominator: float) -> float | None:
    return round(numerator / denominator, 4) if denominator else None


def classification_metrics(tp: int, fp: int, fn: int, tn: int) -> dict[str, Any]:
    precision = _ratio(tp, tp + fp)
    recall = _ratio(tp, tp + fn)
    f1 = round(2 * precision * recall / (precision + recall), 4) if precision and recall else (0.0 if precision is not None and recall is not None else None)
    return {
        "tp": tp, "fp": fp, "fn": fn, "tn": tn, "total": tp + fp + fn + tn,
        "accuracy": _ratio(tp + tn, tp + fp + fn + tn),
        "precision": precision,
        "recall": recall,
        "f1": f1,
    }


def confusion(pairs: list[tuple[bool, bool]]) -> dict[str, Any]:
    """pairs of (predicted_positive, actually_positive)."""
    tp = sum(1 for p, a in pairs if p and a)
    fp = sum(1 for p, a in pairs if p and not a)
    fn = sum(1 for p, a in pairs if not p and a)
    tn = sum(1 for p, a in pairs if not p and not a)
    return classification_metrics(tp, fp, fn, tn)


def percentile(values: list[float], pct: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, round(pct / 100 * (len(ordered) - 1))))
    return round(ordered[index], 2)


def case_verdict(outcomes: list[dict[str, Any]]) -> tuple[bool | None, float | None]:
    applicable = [o for o in outcomes if o.get("applicable") and o.get("passed") is not None]
    if not applicable:
        return None, None
    return all(o["passed"] for o in applicable), round(mean(float(o["score"] or 0) for o in applicable), 4)


def aggregate_run(results: list[dict[str, Any]]) -> dict[str, Any]:
    completed = [r for r in results if r["status"] == "completed"]
    errored = [r for r in results if r["status"] == "error"]
    judged = [r for r in completed if r.get("passed") is not None]
    passed = [r for r in judged if r["passed"]]

    evaluators: dict[str, dict[str, Any]] = {}
    for result in completed:
        for o in result.get("outcomes") or []:
            entry = evaluators.setdefault(o["evaluator_id"], {"name": o["name"], "kind": o["kind"], "applicable": 0, "passed": 0, "failed": 0, "errors": 0, "scores": []})
            if not o.get("applicable"):
                continue
            entry["applicable"] += 1
            if o.get("passed") is None:
                entry["errors"] += 1
            elif o["passed"]:
                entry["passed"] += 1
            else:
                entry["failed"] += 1
            if o.get("score") is not None:
                entry["scores"].append(float(o["score"]))
    for entry in evaluators.values():
        scores = entry.pop("scores")
        entry["pass_rate"] = _ratio(entry["passed"], entry["passed"] + entry["failed"])
        entry["avg_score"] = round(mean(scores), 4) if scores else None

    def outcome_map(result: dict[str, Any]) -> dict[str, dict[str, Any]]:
        return {o["evaluator_id"]: o for o in result.get("outcomes") or [] if o.get("applicable") and o.get("passed") is not None}

    hallucination_checked = hallucinated = 0
    reference_checked = reference_ok = 0
    judge_pairs: list[tuple[bool, bool]] = []
    relevance_scores, faithfulness_scores = [], []
    retrieval: dict[str, list[float]] = {k: [] for k in RETRIEVAL_EVALUATORS}
    for result in completed:
        outcomes = outcome_map(result)
        checks = [outcomes[k] for k in HALLUCINATION_EVALUATORS if k in outcomes]
        if checks:
            hallucination_checked += 1
            hallucinated += any(not o["passed"] for o in checks)
        refs = [outcomes[k] for k in REFERENCE_EVALUATORS if k in outcomes]
        if refs:
            reference_checked += 1
            reference_ok += all(o["passed"] for o in refs)
        judge_outcome = outcomes.get("llm_judge")
        deterministic = [o for k, o in outcomes.items() if o["kind"] in {"deterministic", "agent_final", "agent_trajectory", "rag_generation"} and k != "llm_judge"]
        if judge_outcome and deterministic:
            judge_pairs.append((bool(judge_outcome["passed"]), all(o["passed"] for o in deterministic)))
        if judge_outcome:
            scores = (judge_outcome.get("details") or {}).get("judge", {}).get("scores", {})
            if "relevance" in scores:
                relevance_scores.append((scores["relevance"] - 1) / 4)
            if "faithfulness" in scores:
                faithfulness_scores.append((scores["faithfulness"] - 1) / 4)
        if "answer_relevance" in outcomes:
            relevance_scores.append(float(outcomes["answer_relevance"]["score"]))
        if "faithfulness" in outcomes:
            faithfulness_scores.append(float(outcomes["faithfulness"]["score"]))
        for key in RETRIEVAL_EVALUATORS:
            if key in outcomes:
                retrieval[key].append(float(outcomes[key]["score"]))

    latencies = [float(r.get("latency_ms") or 0) for r in completed]
    costs = [float(r.get("cost_usd") or 0) for r in results]
    return {
        "total": len(results),
        "completed": len(completed),
        "errored": len(errored),
        "passed": len(passed),
        "failed": len(judged) - len(passed),
        "pass_rate": _ratio(len(passed), len(judged)),
        "error_rate": _ratio(len(errored), len(results)),
        "avg_score": round(mean(float(r["score"]) for r in judged if r.get("score") is not None), 4) if any(r.get("score") is not None for r in judged) else None,
        "accuracy": _ratio(reference_ok, reference_checked),
        "hallucination_rate": _ratio(hallucinated, hallucination_checked),
        "relevance": round(mean(relevance_scores), 4) if relevance_scores else None,
        "faithfulness": round(mean(faithfulness_scores), 4) if faithfulness_scores else None,
        "retrieval": {k: (round(mean(v), 4) if v else None) for k, v in retrieval.items()},
        "judge_agreement": confusion(judge_pairs) if judge_pairs else None,
        "evaluators": evaluators,
        "latency_ms": {"avg": round(mean(latencies), 2) if latencies else None, "p50": percentile(latencies, 50), "p95": percentile(latencies, 95)},
        "cost_usd": round(sum(costs), 8),
        "cost_per_case_usd": round(sum(costs) / len(results), 8) if results else None,
        "tokens": sum(int(r.get("tokens") or 0) for r in results),
        "retries": sum(max(0, int(r.get("attempts") or 1) - 1) for r in results),
    }
