from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class SystemVersionIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    description: str = ""
    prompt_version: str = Field(default="custom", max_length=64)
    prompt_template: str = Field(min_length=1)
    provider: str
    model: str | None = None
    behavior: dict[str, Any] = Field(default_factory=dict)


class DatasetIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    description: str = ""
    task_type: str
    cases: list[dict[str, Any]] = Field(default_factory=list)


class DatasetVersionIn(BaseModel):
    cases: list[dict[str, Any]]
    change_note: str = Field(default="", max_length=500)
    name: str | None = Field(default=None, max_length=160)
    description: str | None = None


class EvaluatorSpec(BaseModel):
    evaluator_id: str
    params: dict[str, Any] | None = None


class EvaluatorConfigIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    description: str = ""
    task_type: str
    evaluators: list[EvaluatorSpec]
    judge: dict[str, Any] | None = None
    change_note: str = ""


class EvaluatorConfigVersionIn(BaseModel):
    evaluators: list[EvaluatorSpec]
    judge: dict[str, Any] | None = None
    change_note: str = ""


class RunIn(BaseModel):
    system_version_id: str
    dataset_id: str
    dataset_version: int | None = None
    evaluator_config_id: str
    evaluator_config_version: int | None = None
    failure_mode: str = "none"
    label: str = Field(default="", max_length=200)


class ComparisonIn(BaseModel):
    baseline_run_id: str
    candidate_run_id: str
    label: str = Field(default="", max_length=200)


class RegressionIn(BaseModel):
    dataset_id: str
    dataset_version: int | None = None
    evaluator_config_id: str
    baseline_system_version_id: str
    candidate_system_version_id: str
    failure_mode: str = "none"


class UnitVsEvalIn(BaseModel):
    variant: str


class TryIn(BaseModel):
    input: str = Field(min_length=1, max_length=2000)
    system_version_id: str | None = None
    failure_mode: str = "none"
    evaluator_config_id: str | None = None
    evaluators: list[str] | None = None
    judge: dict[str, Any] | None = None
    expectations: dict[str, Any] | None = None


class RagLabIn(BaseModel):
    case_id: str | None = None
    dataset_id: str | None = None
    question: str | None = Field(default=None, max_length=1000)
    failure_mode: str = "none"
    k: int | None = Field(default=None, ge=1, le=8)
    system_version_id: str | None = None


class AgentLabIn(BaseModel):
    case_id: str | None = None
    dataset_id: str | None = None
    input: str | None = Field(default=None, max_length=1000)
    failure_mode: str = "none"
    system_version_id: str | None = None


class JudgeLabIn(BaseModel):
    case_id: str | None = None
    calibration_item_id: str | None = None
    system_version_id: str | None = None
    failure_mode: str = "none"
    judge: dict[str, Any] | None = None
    samples: int | None = None
    temperature: float | None = Field(default=None, ge=0, le=1)


class MetricsIn(BaseModel):
    tp: int | None = None
    fp: int | None = None
    fn: int | None = None
    tn: int | None = None
    items: list[dict[str, Any]] | None = None


class SimulateIn(BaseModel):
    count: int = Field(default=120, ge=1, le=500)
    hours: float = Field(default=24, ge=1, le=168)
    system_version_id: str = "travel-v3"
    scenario: str = "steady"
    sample_rate: float = Field(default=0.3, ge=0, le=1)
    judge_sample_rate: float = Field(default=0.1, ge=0, le=1)
    seed: int | None = None


class FeedbackIn(BaseModel):
    feedback: str
    comment: str | None = Field(default=None, max_length=1000)


class PromoteIn(BaseModel):
    dataset_id: str = "ds-travel-reco"
    name: str | None = None
    polarity: str = "positive"
    expectations: dict[str, Any] | None = None


class QuizIn(BaseModel):
    answers: dict[str, int] = Field(default_factory=dict)
