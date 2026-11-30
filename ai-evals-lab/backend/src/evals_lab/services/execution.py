"""Executes one test case: run the application under test, then evaluate its output independently."""
from __future__ import annotations

import hashlib
import time
from dataclasses import dataclass, field
from typing import Any

from evals_lab.evaluation.base import EvalOutcome
from evals_lab.evaluation.engine import evaluate, insights
from evals_lab.evaluation.metrics import case_verdict
from evals_lab.llm.base import LLMError
from evals_lab.observability.tracing import TraceRecorder
from evals_lab.travel.agent import run_agent
from evals_lab.travel.assistant import recommend
from evals_lab.travel.rag import answer_question
from evals_lab.travel.runtime import AppResult, Runtime

TASK_FAILURE_MODES = {
    "recommendation": ["none", "hallucination", "constraint", "tool", "flaky_provider"],
    "rag_qa": ["none", "retrieval_miss", "unfaithful_generation", "flaky_provider"],
    "agent": ["none", "hallucination", "constraint", "tool", "wrong_path", "skipped_tool", "redundant_calls", "flaky_provider"],
}

FAILURE_PRESETS: list[dict[str, Any]] = [
    {"id": "none", "name": "No injected failure", "task_types": ["recommendation", "rag_qa", "agent"],
     "description": "The system behaves as its prompt and model dictate.", "detected_by": []},
    {"id": "hallucination", "name": "Hallucination", "task_types": ["recommendation", "agent"],
     "description": "The model invents a hotel that is not in the catalog and claims amenities that do not exist.",
     "detected_by": ["grounded_ids", "grounded_claims", "constraint_satisfaction", "llm_judge"]},
    {"id": "constraint", "name": "Incorrect constraint following", "task_types": ["recommendation", "agent"],
     "description": "The model ignores the budget (or distance) and puts a violating hotel first.",
     "detected_by": ["budget", "distance", "expected_results", "constraint_satisfaction"]},
    {"id": "tool", "name": "Incorrect tool execution", "task_types": ["recommendation", "agent"],
     "description": "The search tool is called with the wrong city, so every downstream step works on the wrong data.",
     "detected_by": ["city", "argument_correctness", "final_answer"]},
    {"id": "wrong_path", "name": "Right answer, wrong path", "task_types": ["agent"],
     "description": "The agent searches the wrong city, drops filters, inspects an irrelevant hotel, and repeats calls before reaching the correct answer.",
     "detected_by": ["argument_correctness", "unnecessary_calls"]},
    {"id": "skipped_tool", "name": "Skipped verification tool", "task_types": ["agent"],
     "description": "The agent never measures distance and picks the best-rated hotel, which may be far away.",
     "detected_by": ["tool_selection", "final_answer", "constraint_satisfaction"]},
    {"id": "redundant_calls", "name": "Redundant tool calls", "task_types": ["agent"],
     "description": "The agent repeats identical calls. The answer is right, but cost and latency are not.",
     "detected_by": ["unnecessary_calls"]},
    {"id": "retrieval_miss", "name": "Retrieval miss", "task_types": ["rag_qa"],
     "description": "A partial re-index lost the hotel fact sheets; the generator never sees the evidence.",
     "detected_by": ["recall_at_k", "mrr", "correctness"]},
    {"id": "unfaithful_generation", "name": "Unfaithful generation", "task_types": ["rag_qa"],
     "description": "Retrieval is correct, but the generator alters a price and adds claims absent from the context.",
     "detected_by": ["faithfulness", "correctness"]},
    {"id": "flaky_provider", "name": "Transient provider errors", "task_types": ["recommendation", "rag_qa", "agent"],
     "description": "The model endpoint returns HTTP 503 on early attempts. Retries with backoff recover most cases; some exhaust retries.",
     "detected_by": ["retries", "error_rate"]},
]


def transient_failures_for(case_id: str, failure_mode: str, max_attempts: int) -> int:
    if failure_mode != "flaky_provider":
        return 0
    bucket = int(hashlib.sha256(case_id.encode()).hexdigest()[:6], 16) % 5
    return {0: max_attempts, 1: 0, 2: 1, 3: 2, 4: 1}[bucket]


@dataclass
class CaseExecution:
    status: str
    output: dict[str, Any]
    outcomes: list[EvalOutcome]
    passed: bool | None
    score: float | None
    trace: dict[str, Any]
    usage: dict[str, Any]
    insights: dict[str, Any] = field(default_factory=dict)
    app_context: dict[str, Any] = field(default_factory=dict)
    error: str | None = None
    duration_ms: float = 0.0

    @property
    def attempts(self) -> int:
        return max(1, int(self.usage.get("attempts") or 1) - max(0, int(self.usage.get("calls") or 1) - 1))

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "output": self.output,
            "outcomes": [o.to_dict() for o in self.outcomes],
            "passed": self.passed,
            "score": self.score,
            "trace": self.trace,
            "usage": self.usage,
            "insights": self.insights,
            "error": self.error,
        }


def run_application(task_type: str, system: dict[str, Any], case: dict[str, Any], failure_mode: str, runtime: Runtime, tracer: TraceRecorder) -> AppResult:
    transient = transient_failures_for(str(case.get("id", "")), failure_mode, runtime.max_attempts)
    mode = "none" if failure_mode == "flaky_provider" else failure_mode
    text = str(case.get("input") or "")
    if task_type == "recommendation":
        return recommend(system, text, mode, runtime, tracer, transient)
    if task_type == "rag_qa":
        return answer_question(system, text, mode, runtime, tracer, transient_failures=transient)
    if task_type == "agent":
        return run_agent(system, text, mode, runtime, tracer, transient_failures=transient)
    raise ValueError(f"Unknown task type '{task_type}'")


def execute_case(task_type: str, system: dict[str, Any], case: dict[str, Any], failure_mode: str, specs: list[dict[str, Any]],
                 judge_config: dict[str, Any] | None, runtime: Runtime) -> CaseExecution:
    tracer = TraceRecorder()
    started = time.perf_counter()
    with tracer.span("case", kind="case", case_id=case.get("id"), task_type=task_type) as root:
        try:
            app = run_application(task_type, system, case, failure_mode, runtime, tracer)
        except LLMError as exc:
            root.status = "error"
            return CaseExecution("error", {}, [], None, None, tracer.to_dict(), {"attempts": runtime.max_attempts, "error": str(exc)},
                                 error=f"Application failed after retries: {exc}", duration_ms=(time.perf_counter() - started) * 1000)
        outcomes = evaluate(task_type, case, app.output, app.context, specs, judge_config, runtime, tracer)
        passed, score = case_verdict([o.to_dict() for o in outcomes])
        root.set(passed=passed, score=score)
    usage = app.usage.to_dict()
    for outcome in outcomes:
        judge = (outcome.details or {}).get("judge")
        if judge and judge.get("usage"):
            usage["judge"] = judge["usage"]
    return CaseExecution("completed", app.output, outcomes, passed, score, tracer.to_dict(), usage, insights(task_type, outcomes), app.context,
                         duration_ms=(time.perf_counter() - started) * 1000)
