"""Interactive lab endpoints used by the learning modules and the playground (synchronous, not persisted as runs)."""
from __future__ import annotations

from statistics import mean, pstdev
from typing import Any

from sqlalchemy.orm import Session

from evals_lab.evaluation.base import REGISTRY
from evals_lab.evaluation.engine import DEFAULT_EVALUATORS, evaluate
from evals_lab.evaluation.judge import CRITERIA, JUDGE_PROMPT_VERSION, JudgeConfig, judge
from evals_lab.evaluation.metrics import case_verdict, classification_metrics, confusion
from evals_lab.observability.tracing import TraceRecorder
from evals_lab.services import catalog_admin, datasets
from evals_lab.services.common import Invalid, NotFound
from evals_lab.services.execution import FAILURE_PRESETS, TASK_FAILURE_MODES, execute_case
from evals_lab.services.learning import record_event
from evals_lab.services.production import expectations_from_request
from evals_lab.services.seed_data import JUDGE_CALIBRATION, RECOMMENDATION_CASES, UNIT_TEST_EXAMPLES
from evals_lab.travel.runtime import Runtime

STRICT_JUDGE = {"provider": "simulated", "model": "sim-large", "threshold": 0.7, "temperature": 0.0, "bias_profile": "none"}


def presets() -> dict[str, Any]:
    return {
        "failure_modes": FAILURE_PRESETS,
        "task_failure_modes": TASK_FAILURE_MODES,
        "judge": {"criteria": CRITERIA, "bias_profiles": {
            "none": "Strict rubric: scores only what the evidence supports.",
            "verbosity": "Rewards long, thorough-sounding answers (a common judge bias).",
            "leniency": "Floors every score at 4/5 (a judge that rarely fails anything).",
        }, "prompt_version": JUDGE_PROMPT_VERSION, "default": STRICT_JUDGE},
        "unit_test_variants": {k: v["label"] for k, v in UNIT_TEST_EXAMPLES.items()},
        "calibration_items": len(JUDGE_CALIBRATION),
    }


def _system(session: Session, system_id: str | None, runtime: Runtime) -> dict[str, Any]:
    system = catalog_admin.get_system(session, system_id or "travel-v3")
    if not runtime.registry.is_available(system.provider):
        raise Invalid(f"Provider '{system.provider}' is not configured. Choose a simulated system or configure the provider.")
    return catalog_admin.system_snapshot(system)


def _dataset_case(session: Session, dataset_id: str, case_id: str) -> dict[str, Any]:
    version = datasets.get_version(session, dataset_id)
    case = next((c for c in version.cases if c["id"] == case_id), None)
    if case is None:
        raise NotFound(f"Case '{case_id}' not found in dataset '{dataset_id}'")
    return case


def _check_failure(task_type: str, failure_mode: str) -> None:
    if failure_mode not in TASK_FAILURE_MODES[task_type]:
        raise Invalid(f"Failure mode '{failure_mode}' is not available for {task_type}")


def unit_vs_eval(session: Session, runtime: Runtime, variant: str) -> dict[str, Any]:
    if variant not in UNIT_TEST_EXAMPLES:
        raise Invalid(f"variant must be one of {', '.join(UNIT_TEST_EXAMPLES)}")
    case = RECOMMENDATION_CASES[0]
    output = UNIT_TEST_EXAMPLES[variant]["output"]
    expected_answer = UNIT_TEST_EXAMPLES["correct"]["output"]["answer"]
    recs = output.get("recommendations") if isinstance(output.get("recommendations"), list) else None
    unit_tests = [
        {"name": "test_response_structure", "kind": "structural",
         "code": 'def test_response_structure(output):\n    assert isinstance(output["recommendations"], list)\n    assert len(output["recommendations"]) > 0\n    assert output["answer"]',
         "passed": bool(recs) and bool(output.get("answer"))},
        {"name": "test_exact_answer", "kind": "exact-match",
         "code": f'def test_exact_answer(output):\n    assert output["answer"] == "{expected_answer}"',
         "passed": output.get("answer") == expected_answer},
    ]
    tracer = TraceRecorder()
    specs = [{"evaluator_id": e} for e in DEFAULT_EVALUATORS["recommendation"]] + [{"evaluator_id": "llm_judge"}]
    outcomes = evaluate("recommendation", case, output, {}, specs, STRICT_JUDGE, runtime, tracer)
    passed, score = case_verdict([o.to_dict() for o in outcomes])
    truth = variant in {"correct", "paraphrased"}
    unit_verdict = all(t["passed"] for t in unit_tests)
    analysis = []
    for test in unit_tests:
        if test["passed"] and not truth:
            analysis.append(f"{test['name']} passed a wrong answer: it checks {'shape' if test['kind'] == 'structural' else 'wording'}, not meaning (false pass).")
        elif not test["passed"] and truth:
            analysis.append(f"{test['name']} failed a correct answer: correct answers can be worded differently (false failure).")
    analysis.append(f"The evaluation {'passed' if passed else 'failed'} the output, which is {'correct' if passed == truth else 'incorrect'}." +
                    (" It explains which criteria failed and why." if not passed else ""))
    record_event(session, "unit_vs_eval", {"variant": variant, "eval_passed": passed, "unit_passed": unit_verdict})
    return {"variant": variant, "label": UNIT_TEST_EXAMPLES[variant]["label"], "case": case, "output": output, "ground_truth_correct": truth,
            "unit_tests": unit_tests, "unit_verdict": unit_verdict,
            "evaluation": {"passed": passed, "score": score, "outcomes": [o.to_dict() for o in outcomes]}, "analysis": analysis}


def try_recommendation(session: Session, runtime: Runtime, payload: dict[str, Any]) -> dict[str, Any]:
    text = str(payload.get("input") or "").strip()
    if not text:
        raise Invalid("input is required")
    failure_mode = payload.get("failure_mode") or "none"
    _check_failure("recommendation", failure_mode)
    system = _system(session, payload.get("system_version_id"), runtime)
    expectations = payload.get("expectations")
    derived = not expectations
    case = {**(expectations or expectations_from_request(text)), "id": "playground", "input": text}
    if payload.get("evaluator_config_id"):
        version = catalog_admin.get_config_version(session, payload["evaluator_config_id"])
        specs, judge_config = version.evaluators, version.judge or None
    else:
        specs = [{"evaluator_id": e} for e in payload.get("evaluators") or DEFAULT_EVALUATORS["recommendation"]]
        judge_config = payload.get("judge") or STRICT_JUDGE
    execution = execute_case("recommendation", system, case, failure_mode, specs, judge_config, runtime)
    return {"case": case, "expectations_derived": derived, "system": system, **execution.to_dict(), "app_context": execution.app_context}


def rag_lab(session: Session, runtime: Runtime, payload: dict[str, Any]) -> dict[str, Any]:
    failure_mode = payload.get("failure_mode") or "none"
    _check_failure("rag_qa", failure_mode)
    system = _system(session, payload.get("system_version_id"), runtime)
    if payload.get("case_id"):
        case = _dataset_case(session, payload.get("dataset_id") or "ds-travel-rag", payload["case_id"])
    elif str(payload.get("question") or "").strip():
        case = {"id": "adhoc", "input": payload["question"].strip()}
    else:
        raise Invalid("Provide case_id or question")
    if payload.get("k"):
        system = {**system, "behavior": {**(system.get("behavior") or {}), "rag_k": max(1, min(8, int(payload["k"])))}}
    specs = [{"evaluator_id": e} for e in DEFAULT_EVALUATORS["rag_qa"]]
    execution = execute_case("rag_qa", system, case, failure_mode, specs, None, runtime)
    relevant = set(case.get("relevant_doc_ids") or [])
    retrieved = [{**r, "relevant": (r["doc_id"] in relevant) if relevant else None} for r in execution.app_context.get("retrieved", [])]
    outcomes = [o.to_dict() for o in execution.outcomes]
    claims = next((o["details"].get("claims") for o in outcomes if o["evaluator_id"] == "faithfulness"), [])
    diagnosis = execution.insights.get("diagnosis", {})
    record_event(session, "rag_lab", {"failure_mode": failure_mode, "case_id": case["id"], "stage": diagnosis.get("stage")})
    return {
        "case": case, "failure_mode": failure_mode, "status": execution.status, "error": execution.error,
        "stages": {
            "query": {"question": case["input"]},
            "retrieval": {"k": len(retrieved), "documents": retrieved},
            "context": {"text": execution.app_context.get("context", "")},
            "generation": {"answer": execution.output.get("answer"), "citations": execution.output.get("citations", []), "claims": claims},
        },
        "retrieval_outcomes": [o for o in outcomes if o["kind"] == "rag_retrieval"],
        "generation_outcomes": [o for o in outcomes if o["kind"] == "rag_generation"],
        "diagnosis": diagnosis, "passed": execution.passed, "usage": execution.usage, "trace": execution.trace,
    }


def agent_lab(session: Session, runtime: Runtime, payload: dict[str, Any]) -> dict[str, Any]:
    failure_mode = payload.get("failure_mode") or "none"
    _check_failure("agent", failure_mode)
    system = _system(session, payload.get("system_version_id"), runtime)
    if payload.get("case_id"):
        case = _dataset_case(session, payload.get("dataset_id") or "ds-travel-agent", payload["case_id"])
    elif str(payload.get("input") or "").strip():
        text = payload["input"].strip()
        case = {"id": "adhoc", "input": text, **{k: v for k, v in expectations_from_request(text).items() if k not in {"id", "input"}}}
    else:
        raise Invalid("Provide case_id or input")
    specs = [{"evaluator_id": e} for e in DEFAULT_EVALUATORS["agent"]]
    execution = execute_case("agent", system, case, failure_mode, specs, None, runtime)
    outcomes = [o.to_dict() for o in execution.outcomes]
    verdicts = execution.insights.get("verdicts", {})
    record_event(session, "agent_lab", {"failure_mode": failure_mode, "case_id": case["id"], **{k: verdicts.get(k) for k in ("final_answer_only", "full_trajectory")}})
    return {
        "case": case, "failure_mode": failure_mode, "status": execution.status, "error": execution.error,
        "steps": execution.output.get("steps", []), "final": execution.output.get("final"), "answer": execution.output.get("answer"),
        "trajectory_outcomes": [o for o in outcomes if o["kind"] == "agent_trajectory"],
        "final_outcomes": [o for o in outcomes if o["kind"] == "agent_final"],
        "verdicts": verdicts, "passed": execution.passed, "usage": execution.usage, "trace": execution.trace,
    }


def _judge_subject(session: Session, runtime: Runtime, payload: dict[str, Any]) -> tuple[str, dict[str, Any], dict[str, Any], dict[str, Any], dict[str, Any] | None]:
    if payload.get("calibration_item_id"):
        item = next((i for i in JUDGE_CALIBRATION if i["id"] == payload["calibration_item_id"]), None)
        if item is None:
            raise NotFound(f"Calibration item '{payload['calibration_item_id']}' not found")
        return "recommendation", item["case"], item["output"], {}, item
    case = _dataset_case(session, "ds-travel-reco", payload.get("case_id") or "reco-01")
    failure_mode = payload.get("failure_mode") or "none"
    _check_failure("recommendation", failure_mode)
    system = _system(session, payload.get("system_version_id"), runtime)
    execution = execute_case("recommendation", system, case, failure_mode, [{"evaluator_id": "json_schema"}], None, runtime)
    if execution.status != "completed":
        raise Invalid(f"The application failed: {execution.error}")
    return "recommendation", case, execution.output, execution.app_context, None


def judge_lab(session: Session, runtime: Runtime, payload: dict[str, Any]) -> dict[str, Any]:
    config = JudgeConfig.from_dict(payload.get("judge") or STRICT_JUDGE)
    if not runtime.registry.is_available(config.provider):
        raise Invalid(f"Judge provider '{config.provider}' is not configured")
    task_type, case, output, app_context, item = _judge_subject(session, runtime, payload)
    result = judge(task_type, case, output, app_context, config, runtime, TraceRecorder())
    deterministic = evaluate(task_type, case, output, app_context, [{"evaluator_id": e} for e in DEFAULT_EVALUATORS[task_type]], None, runtime, TraceRecorder())
    det_passed, _ = case_verdict([o.to_dict() for o in deterministic])
    agreement = None if det_passed is None else det_passed == result["passed"]
    return {"case": case, "output": output, "judge": result, "human_label": item["human_label"] if item else None,
            "deterministic": {"passed": det_passed, "outcomes": [o.to_dict() for o in deterministic]}, "agrees_with_deterministic": agreement}


def judge_consistency(session: Session, runtime: Runtime, payload: dict[str, Any]) -> dict[str, Any]:
    samples = int(payload.get("samples") or 8)
    if not 2 <= samples <= 20:
        raise Invalid("samples must be between 2 and 20")
    config = JudgeConfig.from_dict({**(payload.get("judge") or STRICT_JUDGE), "temperature": float(payload.get("temperature", 0.7))})
    if not runtime.registry.is_available(config.provider):
        raise Invalid(f"Judge provider '{config.provider}' is not configured")
    task_type, case, output, app_context, item = _judge_subject(session, runtime, payload)
    results = []
    for index in range(samples):
        result = judge(task_type, case, output, app_context, config, runtime, TraceRecorder(), sample=index)
        results.append({"sample": index + 1, "scores": result["scores"], "overall": result["overall"], "passed": result["passed"]})
    overall = [r["overall"] for r in results]
    passes = sum(1 for r in results if r["passed"])
    majority = passes >= samples / 2
    per_criterion = {c: {"min": min(r["scores"][c] for r in results), "max": max(r["scores"][c] for r in results)} for c in config.criteria}
    stats = {"pass": passes, "fail": samples - passes, "agreement_with_majority": round(max(passes, samples - passes) / samples, 4),
             "mean": round(mean(overall), 4), "stdev": round(pstdev(overall), 4), "min": min(overall), "max": max(overall),
             "verdict_flips": passes not in {0, samples}, "majority_verdict": majority, "per_criterion": per_criterion}
    record_event(session, "judge_consistency", {"temperature": config.temperature, "samples": samples, "flips": stats["verdict_flips"]})
    return {"case": case, "output": output, "config": config.to_dict(), "samples": results, "stats": stats, "human_label": item["human_label"] if item else None}


def judge_calibration(session: Session, runtime: Runtime, payload: dict[str, Any]) -> dict[str, Any]:
    config = JudgeConfig.from_dict(payload.get("judge") or STRICT_JUDGE)
    if not runtime.registry.is_available(config.provider):
        raise Invalid(f"Judge provider '{config.provider}' is not configured")
    items, pairs = [], []
    for item in JUDGE_CALIBRATION:
        result = judge("recommendation", item["case"], item["output"], {}, config, runtime, TraceRecorder())
        human_pass = item["human_label"] == "pass"
        pairs.append((bool(result["passed"]), human_pass))
        outcome = "TP" if result["passed"] and human_pass else "FP" if result["passed"] else "FN" if human_pass else "TN"
        items.append({"id": item["id"], "input": item["case"]["input"], "note": item["note"], "human_label": item["human_label"],
                      "judge_passed": result["passed"], "overall": result["overall"], "scores": result["scores"], "explanation": result["explanation"],
                      "outcome": outcome, "answer": item["output"].get("answer"), "answer_length": len(str(item["output"].get("answer") or ""))})
    metrics = confusion(pairs)
    record_event(session, "judge_calibration", {"bias_profile": config.bias_profile, "fp": metrics["fp"], "fn": metrics["fn"], "precision": metrics["precision"]})
    insight = "The judge agrees with every human label." if metrics["fp"] == 0 and metrics["fn"] == 0 else (
        f"{metrics['fp']} false positive(s): the judge passed answers humans rejected." if metrics["fp"] else "") + (
        f" {metrics['fn']} false negative(s): the judge failed answers humans accepted." if metrics["fn"] else "")
    return {"config": config.to_dict(), "items": items, "metrics": metrics, "positive_class": "pass", "insight": insight.strip()}


def compute_metrics(session: Session, payload: dict[str, Any]) -> dict[str, Any]:
    if payload.get("items"):
        pairs = [(bool(i.get("predicted")), bool(i.get("actual"))) for i in payload["items"]]
        metrics = confusion(pairs)
    else:
        try:
            values = {k: int(payload.get(k) or 0) for k in ("tp", "fp", "fn", "tn")}
        except (TypeError, ValueError) as exc:
            raise Invalid("tp, fp, fn, tn must be integers") from exc
        if any(v < 0 for v in values.values()):
            raise Invalid("Counts cannot be negative")
        metrics = classification_metrics(**values)
    notes = []
    if metrics["total"] and (metrics["accuracy"] or 0) >= 0.8 and metrics["recall"] is not None and metrics["recall"] < 0.5:
        notes.append("Accuracy looks great only because negatives dominate; recall shows most real positives are missed.")
    if metrics["precision"] is not None and metrics["recall"] is not None and abs(metrics["precision"] - metrics["recall"]) > 0.3:
        notes.append("Precision and recall diverge; F1 punishes the imbalance.")
    record_event(session, "metrics", {k: metrics[k] for k in ("accuracy", "precision", "recall", "f1", "total")})
    return {**metrics, "notes": notes}


def evaluator_catalog() -> list[dict[str, Any]]:
    return [meta.describe() for meta in REGISTRY.values()]
