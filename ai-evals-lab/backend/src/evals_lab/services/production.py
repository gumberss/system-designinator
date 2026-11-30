"""Simulated production monitoring: traffic, sampling, online evaluation, feedback, alerts, and trace promotion."""
from __future__ import annotations

import random
from datetime import datetime, timedelta
from statistics import mean
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from evals_lab.db.base import Database, new_id, utcnow
from evals_lab.db.models import ProductionTrace
from evals_lab.evaluation.engine import evaluate
from evals_lab.evaluation.metrics import case_verdict, percentile
from evals_lab.observability import audit
from evals_lab.observability.tracing import TraceRecorder
from evals_lab.services import catalog_admin, datasets
from evals_lab.services.common import Invalid, NotFound, iso
from evals_lab.services.seed_data import PRODUCTION_QUERIES
from evals_lab.travel.assistant import recommend
from evals_lab.travel.parsing import parse_request
from evals_lab.travel.runtime import Runtime

SCENARIOS = {
    "steady": "Healthy traffic on the selected version.",
    "hallucination_spike": "A silent model-provider update makes the assistant invent hotels during the most recent quarter of the window.",
    "bad_deploy": "Version A is redeployed by mistake halfway through the window.",
}
ONLINE_EVALUATORS = ["json_schema", "grounded_ids", "grounded_claims", "budget", "city", "distance", "rating", "amenities"]
HALLUCINATION_CHECKS = {"grounded_ids", "grounded_claims"}
ALERT_RULES = [
    {"id": "quality_drop", "metric": "pass_rate", "operator": "<", "threshold": 0.8, "severity": "critical", "min_samples": 5,
     "title": "Online quality dropped", "explanation": "Fewer than 80% of sampled requests pass online evaluators.",
     "action": "Inspect failing traces, compare with the last deploy, and roll back if a version change correlates."},
    {"id": "hallucinations", "metric": "hallucination_rate", "operator": ">", "threshold": 0.05, "severity": "critical", "min_samples": 5,
     "title": "Hallucinations detected", "explanation": "More than 5% of sampled responses mention hotels or facts absent from the catalog.",
     "action": "Check provider/model changes and grounding; promote failing traces into the regression dataset."},
    {"id": "negative_feedback", "metric": "negative_feedback_rate", "operator": ">", "threshold": 0.3, "severity": "warning", "min_samples": 5,
     "title": "Users are unhappy", "explanation": "More than 30% of explicit feedback is negative.",
     "action": "Read thumbs-down comments; feedback often reveals failure modes your evaluators do not cover yet."},
    {"id": "latency", "metric": "latency_p95_ms", "operator": ">", "threshold": 1200, "severity": "warning", "min_samples": 5,
     "title": "Slow responses", "explanation": "95th percentile latency is above 1.2 seconds.",
     "action": "Check model size, prompt length, and retries."},
]


def expectations_from_request(text: str) -> dict[str, Any]:
    """Online evaluation has no reference answers, so expectations are derived from the request itself."""
    c = parse_request(text)
    case = {"id": "online", "input": text, "expected_city": c.city, "max_price": c.max_price, "landmark": c.landmark,
            "max_distance_km": c.max_distance_km, "min_rating": c.min_rating, "required_amenities": c.amenities}
    return {k: v for k, v in case.items() if v not in (None, [], "")}


def simulate(db: Database, runtime: Runtime, payload: dict[str, Any]) -> dict[str, Any]:
    count = int(payload.get("count") or 120)
    hours = float(payload.get("hours") or 24)
    sample_rate = float(payload.get("sample_rate") if payload.get("sample_rate") is not None else 0.3)
    judge_rate = float(payload.get("judge_sample_rate") if payload.get("judge_sample_rate") is not None else 0.1)
    scenario = payload.get("scenario") or "steady"
    if not 1 <= count <= 500:
        raise Invalid("count must be between 1 and 500")
    if not 1 <= hours <= 168:
        raise Invalid("hours must be between 1 and 168")
    if not (0 <= sample_rate <= 1 and 0 <= judge_rate <= 1):
        raise Invalid("sample rates must be between 0 and 1")
    if scenario not in SCENARIOS:
        raise Invalid(f"scenario must be one of {', '.join(SCENARIOS)}")
    with db.session() as session:
        primary = catalog_admin.system_snapshot(catalog_admin.get_system(session, payload.get("system_version_id") or "travel-v3"))
        fallback = catalog_admin.system_snapshot(catalog_admin.get_system(session, "travel-v1"))
    if not runtime.registry.is_available(primary["provider"]):
        raise Invalid(f"Provider '{primary['provider']}' is not configured")
    batch_id = new_id("batch")
    rng = random.Random(payload.get("seed") if payload.get("seed") is not None else batch_id)
    now = utcnow()
    start = now - timedelta(hours=hours)
    specs = [{"evaluator_id": e} for e in ONLINE_EVALUATORS]
    rows = []
    for index in range(count):
        progress = index / count
        occurred = start + timedelta(hours=hours * (index + rng.random()) / count)
        query = rng.choice(PRODUCTION_QUERIES)
        system = fallback if scenario == "bad_deploy" and progress >= 0.5 else primary
        failure = "hallucination" if scenario == "hallucination_spike" and progress >= 0.75 and rng.random() < 0.5 else "none"
        tracer = TraceRecorder()
        app = recommend(system, query, failure, runtime, tracer)
        case = expectations_from_request(query)
        sampled = rng.random() < sample_rate
        use_judge = sampled and rng.random() < judge_rate
        run_specs = specs + ([{"evaluator_id": "llm_judge"}] if use_judge else [])
        # Ground truth is computed for every request (to drive realistic feedback) but only stored for sampled ones.
        outcomes = evaluate("recommendation", case, app.output, app.context, run_specs, {"provider": "simulated", "model": "sim-small"}, runtime, tracer)
        passed, score = case_verdict([o.to_dict() for o in outcomes])
        hallucinated = any(o.evaluator_id in HALLUCINATION_CHECKS and o.applicable and o.passed is False for o in outcomes)
        bad = passed is False
        roll = rng.random()
        feedback = ("down" if roll < 0.55 else "up" if roll > 0.95 else None) if bad else ("down" if roll < 0.05 else "up" if roll > 0.72 else None)
        comment = None
        if feedback == "down":
            comment = rng.choice(["That hotel is way over my budget.", "This place doesn't exist?", "Too far from where I asked.", "Not what I asked for."]) if bad \
                else rng.choice(["Prices seem high.", "I wanted more options."])
        usage = app.usage.to_dict()
        rows.append(ProductionTrace(
            id=new_id("tr"), batch_id=batch_id, scenario=scenario, occurred_at=occurred, system_version_id=system["id"], provider=system["provider"],
            model=system["model"], input=query, output=app.output, trace={**tracer.to_dict(), "usage": usage, "app_context": {"constraints": app.context.get("constraints")}},
            latency_ms=float(usage["latency_ms"]), cost_usd=float(usage["cost_usd"]), tokens=int(usage["tokens"]), sampled=sampled,
            online_eval=[o.to_dict() for o in outcomes] if sampled else [], passed=passed if sampled else None, score=score if sampled else None,
            hallucinated=hallucinated if sampled else None, feedback=feedback, feedback_comment=comment))
    with db.session() as session:
        session.add_all(rows)
        audit.record(session, "production.traffic_simulated", "production_batch", batch_id,
                     {"count": count, "hours": hours, "scenario": scenario, "sample_rate": sample_rate, "system_version_id": primary["id"]})
    return {"batch_id": batch_id, "count": count, "sampled": sum(r.sampled for r in rows), "scenario": scenario}


def _stats(traces: list[ProductionTrace]) -> dict[str, Any]:
    sampled = [t for t in traces if t.sampled and t.passed is not None]
    feedback = [t for t in traces if t.feedback]
    down = sum(1 for t in feedback if t.feedback == "down")
    latencies = [t.latency_ms for t in traces]
    return {
        "requests": len(traces),
        "sampled": len(sampled),
        "pass_rate": round(sum(1 for t in sampled if t.passed) / len(sampled), 4) if sampled else None,
        "hallucination_rate": round(sum(1 for t in sampled if t.hallucinated) / len(sampled), 4) if sampled else None,
        "feedback_count": len(feedback),
        "negative_feedback_rate": round(down / len(feedback), 4) if feedback else None,
        "latency_avg_ms": round(mean(latencies), 2) if latencies else None,
        "latency_p95_ms": percentile(latencies, 95),
        "cost_usd": round(sum(t.cost_usd for t in traces), 6),
    }


def overview(session: Session, hours: float = 24) -> dict[str, Any]:
    now = utcnow()
    since = now - timedelta(hours=hours)
    traces = list(session.scalars(select(ProductionTrace).where(ProductionTrace.occurred_at >= since).order_by(ProductionTrace.occurred_at)))
    bucket_hours = 1 if hours <= 24 else 3 if hours <= 72 else 6
    buckets: dict[datetime, list[ProductionTrace]] = {}
    for trace in traces:
        offset = int((trace.occurred_at - since).total_seconds() // (bucket_hours * 3600))
        buckets.setdefault(since + timedelta(hours=offset * bucket_hours), []).append(trace)
    trend = []
    for bucket_start in sorted(buckets):
        items = buckets[bucket_start]
        by_version: dict[str, int] = {}
        for t in items:
            by_version[t.system_version_id] = by_version.get(t.system_version_id, 0) + 1
        trend.append({"start": iso(bucket_start), **_stats(items), "by_version": by_version})

    recent_window = max(2.0, hours / 4)
    recent = [t for t in traces if t.occurred_at >= now - timedelta(hours=recent_window)]
    recent_stats = _stats(recent)
    alerts = []
    for rule in ALERT_RULES:
        value = recent_stats.get(rule["metric"])
        samples = recent_stats["sampled"] if rule["metric"] in {"pass_rate", "hallucination_rate"} else recent_stats["feedback_count"] if rule["metric"] == "negative_feedback_rate" else recent_stats["requests"]
        if value is None or samples < rule["min_samples"]:
            continue
        firing = value < rule["threshold"] if rule["operator"] == "<" else value > rule["threshold"]
        if firing:
            alerts.append({**{k: rule[k] for k in ("id", "title", "severity", "metric", "operator", "threshold", "explanation", "action")},
                           "value": value, "window_hours": recent_window, "samples": samples})

    versions: dict[str, dict[str, Any]] = {}
    for trace in traces:
        entry = versions.setdefault(trace.system_version_id, {"system_version_id": trace.system_version_id, "model": trace.model, "provider": trace.provider,
                                                               "first_seen": trace.occurred_at, "last_seen": trace.occurred_at, "items": []})
        entry["last_seen"] = max(entry["last_seen"], trace.occurred_at)
        entry["items"].append(trace)
    version_rows = []
    for entry in versions.values():
        stats = _stats(entry.pop("items"))
        version_rows.append({**entry, "first_seen": iso(entry["first_seen"]), "last_seen": iso(entry["last_seen"]), **stats})

    flagged = [t for t in traces if (t.sampled and t.passed is False) or t.feedback == "down"]
    pipeline = [
        {"stage": "traffic", "label": "Production requests", "count": len(traces), "description": "Every request is traced (input, output, spans, latency, cost)."},
        {"stage": "sampled", "label": "Sampled for online evals", "count": sum(1 for t in traces if t.sampled), "description": "A random sample runs cheap guardrail evaluators."},
        {"stage": "judged", "label": "Judged by LLM", "count": sum(1 for t in traces if any(o.get("evaluator_id") == "llm_judge" for o in t.online_eval or [])),
         "description": "A smaller sample also gets an LLM judge (costly, so sampled less)."},
        {"stage": "flagged", "label": "Flagged for review", "count": len(flagged), "description": "Failed online evals or negative user feedback."},
        {"stage": "promoted", "label": "Promoted to datasets", "count": sum(1 for t in traces if t.promoted_case_id), "description": "Reviewed traces become offline regression cases."},
    ]
    return {"window_hours": hours, "bucket_hours": bucket_hours, "totals": _stats(traces), "recent": {"window_hours": recent_window, **recent_stats},
            "trend": trend, "alerts": alerts, "alert_rules": ALERT_RULES, "versions": version_rows, "pipeline": pipeline, "scenarios": SCENARIOS}


def trace_dict(trace: ProductionTrace, full: bool = False) -> dict[str, Any]:
    data = {
        "id": trace.id, "occurred_at": iso(trace.occurred_at), "system_version_id": trace.system_version_id, "model": trace.model, "provider": trace.provider,
        "scenario": trace.scenario, "input": trace.input, "latency_ms": trace.latency_ms, "cost_usd": trace.cost_usd, "tokens": trace.tokens,
        "sampled": trace.sampled, "passed": trace.passed, "score": trace.score, "hallucinated": trace.hallucinated, "feedback": trace.feedback,
        "feedback_comment": trace.feedback_comment, "promoted_dataset_id": trace.promoted_dataset_id, "promoted_case_id": trace.promoted_case_id,
        "recommendations": [r.get("hotel_id") for r in (trace.output or {}).get("recommendations") or [] if isinstance(r, dict)],
    }
    if full:
        data.update({"output": trace.output, "online_eval": trace.online_eval, "trace": trace.trace, "derived_expectations": expectations_from_request(trace.input)})
    return data


def list_traces(session: Session, filter_: str = "all", limit: int = 100) -> list[dict[str, Any]]:
    query = select(ProductionTrace).order_by(ProductionTrace.occurred_at.desc())
    if filter_ == "failed":
        query = query.where(ProductionTrace.passed.is_(False))
    elif filter_ == "negative_feedback":
        query = query.where(ProductionTrace.feedback == "down")
    elif filter_ == "sampled":
        query = query.where(ProductionTrace.sampled.is_(True))
    elif filter_ == "hallucinated":
        query = query.where(ProductionTrace.hallucinated.is_(True))
    elif filter_ == "promoted":
        query = query.where(ProductionTrace.promoted_case_id.is_not(None))
    elif filter_ != "all":
        raise Invalid("filter must be all, failed, negative_feedback, sampled, hallucinated, or promoted")
    return [trace_dict(t) for t in session.scalars(query.limit(min(max(limit, 1), 500)))]


def get_trace(session: Session, trace_id: str) -> ProductionTrace:
    trace = session.get(ProductionTrace, trace_id)
    if trace is None:
        raise NotFound(f"Trace '{trace_id}' not found")
    return trace


def record_feedback(session: Session, trace_id: str, feedback: str, comment: str | None) -> dict[str, Any]:
    if feedback not in {"up", "down"}:
        raise Invalid("feedback must be 'up' or 'down'")
    trace = get_trace(session, trace_id)
    trace.feedback, trace.feedback_comment = feedback, comment
    audit.record(session, "production.feedback_recorded", "trace", trace_id, {"feedback": feedback})
    return trace_dict(trace, full=True)


def promote(session: Session, trace_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    trace = get_trace(session, trace_id)
    if trace.promoted_case_id:
        raise Invalid(f"Trace already promoted as case '{trace.promoted_case_id}'")
    dataset_id = payload.get("dataset_id") or "ds-travel-reco"
    dataset = datasets.get_dataset(session, dataset_id)
    if dataset.task_type != "recommendation":
        raise Invalid("Production traces can only be promoted into recommendation datasets")
    version = datasets.get_version(session, dataset_id)
    case = {
        "id": f"prod-{trace.id[-8:]}",
        "name": payload.get("name") or f"Production: {trace.input[:48]}",
        "input": trace.input,
        "category": "production-feedback",
        "polarity": payload.get("polarity") or "positive",
        "tags": ["production-trace", "needs-review"] + (["negative-feedback"] if trace.feedback == "down" else []),
        "source": {"trace_id": trace.id, "feedback": trace.feedback, "feedback_comment": trace.feedback_comment, "system_version_id": trace.system_version_id},
        **{k: v for k, v in expectations_from_request(trace.input).items() if k not in {"id", "input"}},
        **(payload.get("expectations") or {}),
    }
    detail = datasets.add_version(session, dataset_id, [*version.cases, case], f"Promoted production trace {trace.id}")
    trace.promoted_dataset_id, trace.promoted_case_id = dataset_id, case["id"]
    audit.record(session, "production.trace_promoted", "trace", trace.id, {"dataset_id": dataset_id, "case_id": case["id"], "dataset_version": detail["current_version"]})
    return {"trace": trace_dict(trace, full=True), "dataset": {k: detail[k] for k in ("id", "name", "current_version")}, "case": case}


def reset(session: Session) -> int:
    count = session.execute(delete(ProductionTrace)).rowcount or 0
    audit.record(session, "production.reset", "production", "all", {"deleted": count})
    return count
