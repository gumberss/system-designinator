from __future__ import annotations

import inspect
import textwrap
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from typing import Any


@dataclass
class EvalOutcome:
    evaluator_id: str
    name: str
    kind: str
    applicable: bool
    passed: bool | None
    score: float | None
    explanation: str
    details: dict[str, Any] = field(default_factory=dict)
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        if data["score"] is not None:
            data["score"] = round(float(data["score"]), 4)
        return data


@dataclass
class EvalContext:
    task_type: str
    case: dict[str, Any]
    output: dict[str, Any]
    app_context: dict[str, Any] = field(default_factory=dict)
    params: dict[str, Any] = field(default_factory=dict)


EvaluatorFn = Callable[[EvalContext], EvalOutcome]


@dataclass
class Evaluator:
    id: str
    name: str
    kind: str
    task_types: tuple[str, ...]
    description: str
    when_to_use: str
    fn: EvaluatorFn
    default_params: dict[str, Any] = field(default_factory=dict)

    def describe(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "kind": self.kind,
            "task_types": list(self.task_types),
            "description": self.description,
            "when_to_use": self.when_to_use,
            "default_params": self.default_params,
            "source": textwrap.dedent(inspect.getsource(self.fn)),
        }


REGISTRY: dict[str, Evaluator] = {}


def evaluator(id: str, name: str, kind: str, task_types: tuple[str, ...], description: str, when_to_use: str, **default_params: Any) -> Callable[[EvaluatorFn], EvaluatorFn]:
    def decorate(fn: EvaluatorFn) -> EvaluatorFn:
        REGISTRY[id] = Evaluator(id, name, kind, task_types, description, when_to_use, fn, default_params)
        return fn

    return decorate


def outcome(ctx: EvalContext, evaluator_id: str, passed: bool, explanation: str, score: float | None = None, **details: Any) -> EvalOutcome:
    meta = REGISTRY[evaluator_id]
    return EvalOutcome(evaluator_id, meta.name, meta.kind, True, passed, float(passed) if score is None else score, explanation, details)


def skip(evaluator_id: str, reason: str) -> EvalOutcome:
    meta = REGISTRY[evaluator_id]
    return EvalOutcome(evaluator_id, meta.name, meta.kind, False, None, None, reason)
