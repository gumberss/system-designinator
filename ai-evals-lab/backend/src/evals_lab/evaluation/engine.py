"""Evaluation engine: applies a versioned evaluator configuration to one application output.

The engine never calls the application under test; it receives the case, the output, and
the application's context (retrieved documents, constraints) and returns structured outcomes.
"""
from __future__ import annotations

from typing import Any

from evals_lab.evaluation import agent_evaluators, deterministic, rag_evaluators  # noqa: F401  (registration)
from evals_lab.evaluation.base import REGISTRY, EvalContext, EvalOutcome
from evals_lab.evaluation.judge import JudgeConfig, judge_outcome
from evals_lab.observability.tracing import TraceRecorder
from evals_lab.travel.runtime import Runtime

DEFAULT_EVALUATORS = {
    "recommendation": ["json_schema", "required_fields", "grounded_ids", "grounded_claims", "budget", "city", "distance", "rating",
                       "amenities", "expected_results", "conflict_caveats"],
    "rag_qa": ["precision_at_k", "recall_at_k", "mrr", "faithfulness", "answer_relevance", "context_relevance", "correctness"],
    "agent": ["tool_selection", "argument_correctness", "tool_execution", "execution_order", "unnecessary_calls", "final_answer",
              "constraint_satisfaction"],
}


def evaluate(task_type: str, case: dict[str, Any], output: dict[str, Any], app_context: dict[str, Any], specs: list[dict[str, Any]],
             judge_config: dict[str, Any] | None, runtime: Runtime, tracer: TraceRecorder) -> list[EvalOutcome]:
    outcomes: list[EvalOutcome] = []
    with tracer.span("evaluation", kind="evaluation", evaluators=[s["evaluator_id"] for s in specs]):
        for spec in specs:
            evaluator_id = spec["evaluator_id"]
            meta = REGISTRY.get(evaluator_id)
            if meta is None or task_type not in meta.task_types:
                continue
            params = {**meta.default_params, **(spec.get("params") or {})}
            ctx = EvalContext(task_type, case, output, app_context, params)
            with tracer.span(f"evaluator.{evaluator_id}", kind="evaluator") as span:
                if evaluator_id == "llm_judge":
                    result = judge_outcome(ctx, JudgeConfig.from_dict({**(judge_config or {}), **(spec.get("params") or {})}), runtime, tracer)
                else:
                    try:
                        result = meta.fn(ctx)
                    except Exception as exc:  # an evaluator bug must not abort the whole run
                        result = EvalOutcome(evaluator_id, meta.name, meta.kind, True, None, None, f"Evaluator raised {type(exc).__name__}: {exc}", error=str(exc))
                span.set(applicable=result.applicable, passed=result.passed, score=result.score)
            outcomes.append(result)
    return outcomes


def insights(task_type: str, outcomes: list[EvalOutcome]) -> dict[str, Any]:
    if task_type == "rag_qa":
        return {"diagnosis": rag_evaluators.diagnose({o.evaluator_id: o for o in outcomes})}
    if task_type == "agent":
        return {"verdicts": agent_evaluators.verdicts(outcomes)}
    return {}
