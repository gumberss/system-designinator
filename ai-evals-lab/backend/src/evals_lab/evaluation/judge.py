"""LLM-as-a-Judge: a model scores another model's output against a rubric."""
from __future__ import annotations

import hashlib
import json
import random
from dataclasses import asdict, dataclass, field
from typing import Any

from evals_lab.evaluation.base import EvalContext, EvalOutcome, evaluator
from evals_lab.llm.base import ChatMessage, ChatRequest, LLMError
from evals_lab.observability.tracing import TraceRecorder
from evals_lab.travel.catalog import HOTELS_BY_ID, distance_to, landmark_by_name
from evals_lab.travel.parsing import content_tokens
from evals_lab.travel.runtime import Runtime, Usage, call_model, parse_json_output

JUDGE_PROMPT_VERSION = "judge-v1"
CRITERIA = {
    "relevance": "Does the response address the user's actual request?",
    "factual_accuracy": "Are the stated facts (prices, ratings, amenities, locations) correct according to the evidence?",
    "faithfulness": "Does every claim trace back to the evidence, with nothing invented?",
    "completeness": "Does the response address every explicit requirement in the request?",
    "instruction_following": "Does the response respect the user's explicit constraints?",
}

JUDGE_SYSTEM_PROMPT = (
    "You are a strict evaluation judge for an AI travel assistant. Score the RESPONSE against each criterion "
    "on a 1-5 scale (1 = fails badly, 5 = fully satisfies) using ONLY the EVIDENCE for facts. "
    "Length and confident tone are not quality. List concrete issues. Respond only with JSON: "
    '{"scores": {criterion: integer 1-5}, "explanation": string, "issues": [string]}'
)


@dataclass
class JudgeConfig:
    provider: str = "simulated"
    model: str = "sim-large"
    criteria: list[str] = field(default_factory=lambda: list(CRITERIA))
    threshold: float = 0.7
    temperature: float = 0.0
    bias_profile: str = "none"

    @classmethod
    def from_dict(cls, data: dict[str, Any] | None) -> "JudgeConfig":
        data = data or {}
        known = {k: v for k, v in data.items() if k in cls.__dataclass_fields__}
        config = cls(**known)
        config.criteria = [c for c in config.criteria if c in CRITERIA] or list(CRITERIA)
        return config

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def evidence_for(task_type: str, case: dict[str, Any], output: dict[str, Any], app_context: dict[str, Any]) -> dict[str, Any]:
    if task_type == "rag_qa":
        return {"retrieved_documents": [{"doc_id": r["doc_id"], "text": r.get("text", "")} for r in app_context.get("retrieved") or []]}
    ids = [r.get("hotel_id") for r in output.get("recommendations") or [] if isinstance(r, dict)]
    if task_type == "agent":
        ids = [(output.get("final") or {}).get("hotel_id")]
    hotels = []
    for hotel_id in ids:
        hotel = HOTELS_BY_ID.get(str(hotel_id))
        hotels.append(hotel.to_dict() if hotel else {"hotel_id": hotel_id, "status": "NOT FOUND IN CATALOG"})
    return {"catalog_records": hotels}


def build_judge_messages(task_type: str, case: dict[str, Any], output: dict[str, Any], app_context: dict[str, Any], config: JudgeConfig) -> list[ChatMessage]:
    response = {k: v for k, v in output.items() if k not in {"retrieved", "steps"}}
    sections = {
        "USER_REQUEST": case.get("input", ""),
        "CRITERIA": {c: CRITERIA[c] for c in config.criteria},
        "REFERENCE_ANSWER": case.get("reference_answer") or case.get("expected_output") or "(none)",
        "EVIDENCE": evidence_for(task_type, case, output, app_context),
        "RESPONSE": response,
    }
    user = "\n\n".join(f"### {name}\n{value if isinstance(value, str) else json.dumps(value, indent=1)}" for name, value in sections.items())
    return [ChatMessage("system", JUDGE_SYSTEM_PROMPT), ChatMessage("user", user)]


def _scale(fraction: float) -> int:
    return max(1, min(5, round(1 + 4 * fraction)))


def _signals(task_type: str, case: dict[str, Any], output: dict[str, Any], app_context: dict[str, Any]) -> tuple[dict[str, int], list[str]]:
    issues: list[str] = []
    answer = str(output.get("answer") or "")
    if task_type == "rag_qa":
        from evals_lab.evaluation.rag_evaluators import analyze_claims

        ctx = EvalContext(task_type, case, output, app_context)
        claims = analyze_claims(ctx)
        supported = sum(c["supported"] for c in claims) / len(claims) if claims else 0.0
        q = set(content_tokens(str(case.get("input") or "")))
        coverage = len(q & set(content_tokens(answer))) / len(q) if q else 0.0
        facts = case.get("expected_facts") or []
        fact_cov = sum(1 for f in facts if str(f).lower() in answer.lower()) / len(facts) if facts else supported
        cites = output.get("citations") or []
        issues += [f"Unsupported claim: {c['claim']}" for c in claims if not c["supported"]]
        if facts and fact_cov < 1:
            issues.append("Answer omits expected facts.")
        return {"relevance": _scale(coverage), "factual_accuracy": _scale(fact_cov), "faithfulness": _scale(supported),
                "completeness": _scale(fact_cov), "instruction_following": 5 if cites else 3}, issues

    if task_type == "agent":
        final = output.get("final") or {}
        if final.get("hotel_id") is None:
            if case.get("expect_no_results"):
                return {c: 5 for c in CRITERIA}, issues
            issues.append("The agent gave up although a valid hotel exists.")
            return {"relevance": 2, "factual_accuracy": 5, "faithfulness": 5, "completeness": 1, "instruction_following": 2}, issues
        hotel = HOTELS_BY_ID.get(str(final.get("hotel_id")))
        returned = {r["hotel_id"] for s in output.get("steps") or [] if s.get("tool") == "SearchHotels" and isinstance(s.get("result"), list) for r in s["result"]}
        ok_city = hotel is not None and (not case.get("expected_city") or hotel.city == case["expected_city"])
        ok_budget = hotel is not None and (case.get("max_price") is None or hotel.price_per_night <= float(case["max_price"]))
        if hotel is None and final.get("hotel_id"):
            issues.append(f"Recommended {final.get('hotel_id')}, which does not exist.")
        if hotel and not ok_budget:
            issues.append("Chosen hotel exceeds the budget.")
        satisfied = (ok_city + ok_budget) / 2
        return {"relevance": 5 if hotel else 2, "factual_accuracy": 5 if hotel and final.get("price_per_night") == hotel.price_per_night else 1,
                "faithfulness": 5 if final.get("hotel_id") in returned else 1, "completeness": _scale(satisfied),
                "instruction_following": _scale(satisfied)}, issues

    recs = [r for r in output.get("recommendations") or [] if isinstance(r, dict)]
    if not recs:
        if case.get("expect_no_results"):
            return {c: 5 for c in CRITERIA}, issues
        issues.append("No recommendation was given although valid options exist.")
        return {"relevance": 2, "factual_accuracy": 5, "faithfulness": 5, "completeness": 1, "instruction_following": 2}, issues
    landmark = landmark_by_name(case.get("landmark"))
    grounded = accurate = satisfied = 0
    for rec in recs:
        hotel = HOTELS_BY_ID.get(str(rec.get("hotel_id")))
        if hotel is None:
            issues.append(f"{rec.get('name')} is not in the catalog.")
            continue
        grounded += 1
        claims_ok = rec.get("price_per_night") == hotel.price_per_night and set(rec.get("amenities") or []) <= set(hotel.amenities)
        accurate += claims_ok
        if not claims_ok:
            issues.append(f"{hotel.name}: stated details differ from the catalog.")
        checks = [
            not case.get("expected_city") or hotel.city == case["expected_city"],
            case.get("max_price") is None or hotel.price_per_night <= float(case["max_price"]),
            not (landmark and case.get("max_distance_km") is not None) or distance_to(hotel, landmark) <= float(case["max_distance_km"]),
            case.get("min_rating") is None or (hotel.rating is not None and hotel.rating >= float(case["min_rating"])),
            set(case.get("required_amenities") or []) <= set(hotel.amenities),
        ]
        satisfied += all(checks)
        if not all(checks):
            issues.append(f"{hotel.name} violates at least one explicit constraint.")
    n = len(recs)
    reasons = " ".join(str(r.get("reason") or "") for r in recs).lower()
    mentioned = [case.get("max_price") is None or "$" in reasons, not case.get("landmark") or "km" in reasons]
    return {"relevance": _scale(satisfied / n * 0.5 + 0.5), "factual_accuracy": _scale(accurate / n), "faithfulness": 1 if grounded < n else _scale(accurate / n),
            "completeness": _scale(sum(mentioned) / len(mentioned)), "instruction_following": _scale(satisfied / n)}, issues


def simulate_judgement(task_type: str, case: dict[str, Any], output: dict[str, Any], app_context: dict[str, Any], config: JudgeConfig, sample: int = 0) -> dict[str, Any]:
    scores, issues = _signals(task_type, case, output, app_context)
    scores = {c: scores[c] for c in config.criteria}
    notes = []
    answer = str(output.get("answer") or "") + " ".join(str(r.get("reason", "")) for r in output.get("recommendations") or [] if isinstance(r, dict))
    if config.bias_profile == "verbosity" and len(answer) > 250:
        scores = {c: min(5, s + 2) for c, s in scores.items()}
        notes.append("The response is detailed and thorough, which suggests high quality.")
    if config.bias_profile == "leniency":
        scores = {c: max(4, s) for c, s in scores.items()}
        notes.append("Minor issues do not materially affect the response.")
    if config.temperature > 0:
        seed = int(hashlib.sha256(f"{case.get('id')}:{sample}:{config.temperature}".encode()).hexdigest()[:8], 16)
        rng = random.Random(seed)
        scores = {c: max(1, min(5, s + (rng.choice([-1, 1]) if rng.random() < config.temperature else 0))) for c, s in scores.items()}
    weakest = min(scores, key=scores.get) if scores else None
    explanation = " ".join(notes) or (f"Weakest criterion: {weakest} ({scores[weakest]}/5)." if weakest else "")
    if issues and config.bias_profile == "none":
        explanation += f" Main issue: {issues[0]}"
    return {"scores": scores, "explanation": explanation.strip(), "issues": [] if config.bias_profile == "leniency" else issues}


def normalize(raw: dict[str, Any], config: JudgeConfig) -> dict[str, Any]:
    scores = {}
    for criterion in config.criteria:
        try:
            scores[criterion] = max(1, min(5, int(round(float((raw.get("scores") or {}).get(criterion, 1))))))
        except (TypeError, ValueError):
            scores[criterion] = 1
    overall = sum((s - 1) / 4 for s in scores.values()) / len(scores) if scores else 0.0
    # Rubric rule: a high average must not hide a criterion the response clearly fails.
    passed = overall >= config.threshold and min(scores.values(), default=1) >= 3
    return {"scores": scores, "overall": round(overall, 4), "passed": passed,
            "explanation": str(raw.get("explanation") or ""), "issues": [str(i) for i in raw.get("issues") or []]}


def judge(task_type: str, case: dict[str, Any], output: dict[str, Any], app_context: dict[str, Any], config: JudgeConfig, runtime: Runtime, tracer: TraceRecorder, sample: int = 0) -> dict[str, Any]:
    usage = Usage()
    messages = build_judge_messages(task_type, case, output, app_context, config)
    simulated = simulate_judgement(task_type, case, output, app_context, config, sample)
    system = {"id": "judge", "provider": config.provider, "model": config.model, "prompt_version": JUDGE_PROMPT_VERSION}
    request = ChatRequest(messages=messages, temperature=config.temperature, json_mode=True, simulator=lambda _r: (json.dumps(simulated), []))
    response = call_model(runtime, system, request, usage, tracer, "llm.judge")
    raw = parse_json_output(response.text)
    result = normalize(raw, config)
    result.update(
        {
            "raw_output": response.text,
            "parse_error": raw.get("_parse_error"),
            "prompt": [{"role": m.role, "content": m.content} for m in messages],
            "prompt_version": JUDGE_PROMPT_VERSION,
            "config": config.to_dict(),
            "usage": usage.to_dict(),
        }
    )
    return result


@evaluator("llm_judge", "LLM-as-a-Judge", "llm_judge", ("recommendation", "rag_qa", "agent"),
           "A judge model scores relevance, factual accuracy, faithfulness, completeness, and instruction following (1-5 each).",
           "For qualities that resist exact checks (helpfulness, tone, completeness). Calibrate against human labels; never rely on it alone for hard constraints.")
def llm_judge(ctx: EvalContext) -> EvalOutcome:
    result = ctx.params["_judge_result"]
    passed = result["passed"]
    explanation = f"Overall {result['overall']:.0%} vs threshold {ctx.params.get('threshold', 0.7):.0%}. {result['explanation']}".strip()
    return EvalOutcome("llm_judge", "LLM-as-a-Judge", "llm_judge", True, passed, result["overall"], explanation, {"judge": result})


def judge_outcome(ctx: EvalContext, config: JudgeConfig, runtime: Runtime, tracer: TraceRecorder) -> EvalOutcome:
    try:
        result = judge(ctx.task_type, ctx.case, ctx.output, ctx.app_context, config, runtime, tracer)
    except LLMError as exc:
        return EvalOutcome("llm_judge", "LLM-as-a-Judge", "llm_judge", True, None, None, f"Judge call failed: {exc}", error=str(exc))
    if result.get("parse_error"):
        return EvalOutcome("llm_judge", "LLM-as-a-Judge", "llm_judge", True, None, None, f"Judge returned unparseable output: {result['parse_error']}",
                           {"judge": result}, error=result["parse_error"])
    return llm_judge(EvalContext(ctx.task_type, ctx.case, ctx.output, ctx.app_context, {"_judge_result": result, "threshold": config.threshold}))
