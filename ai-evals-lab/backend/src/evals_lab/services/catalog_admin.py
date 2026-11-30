"""System versions (prompt + model + behavior) and evaluator configuration versions."""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from evals_lab.db.base import new_id, utcnow
from evals_lab.db.models import EvaluatorConfig, EvaluatorConfigVersion, SystemVersion
from evals_lab.evaluation.base import REGISTRY
from evals_lab.evaluation.judge import JudgeConfig
from evals_lab.llm.registry import ProviderRegistry
from evals_lab.observability import audit
from evals_lab.services.common import Invalid, NotFound, canonical_hash, iso
from evals_lab.services.datasets import TASK_TYPES


def system_dict(system: SystemVersion, registry: ProviderRegistry | None = None) -> dict[str, Any]:
    data = {
        "id": system.id,
        "name": system.name,
        "description": system.description,
        "prompt_version": system.prompt_version,
        "prompt_template": system.prompt_template,
        "provider": system.provider,
        "model": system.model,
        "behavior": system.behavior,
        "is_seed": system.is_seed,
        "created_at": iso(system.created_at),
    }
    if registry is not None:
        available = {p["name"]: p["configured"] for p in registry.describe()}
        data["available"] = bool(available.get(system.provider))
    return data


def list_systems(session: Session, registry: ProviderRegistry) -> list[dict[str, Any]]:
    return [system_dict(s, registry) for s in session.scalars(select(SystemVersion).order_by(SystemVersion.is_seed.desc(), SystemVersion.created_at, SystemVersion.id))]


def get_system(session: Session, system_id: str) -> SystemVersion:
    system = session.get(SystemVersion, system_id)
    if system is None:
        raise NotFound(f"System version '{system_id}' not found")
    return system


def create_system(session: Session, registry: ProviderRegistry, payload: dict[str, Any], system_id: str | None = None, is_seed: bool = False) -> dict[str, Any]:
    providers = {p["name"] for p in registry.describe()}
    if payload.get("provider") not in providers:
        raise Invalid(f"provider must be one of {', '.join(sorted(providers))}")
    if "{request}" not in str(payload.get("prompt_template") or ""):
        raise Invalid("prompt_template must contain the {request} placeholder (and usually {candidates} and {schema})")
    if not str(payload.get("name") or "").strip():
        raise Invalid("name is required")
    behavior = payload.get("behavior") or {}
    if not isinstance(behavior, dict):
        raise Invalid("behavior must be an object")
    system = SystemVersion(
        id=system_id or new_id("sys"),
        name=payload["name"].strip(),
        description=payload.get("description", ""),
        prompt_version=payload.get("prompt_version") or "custom",
        prompt_template=payload["prompt_template"],
        provider=payload["provider"],
        model=payload.get("model") or registry.get_default_model(payload["provider"]),
        behavior=behavior,
        is_seed=is_seed,
    )
    session.add(system)
    session.flush()
    audit.record(session, "system_version.created", "system_version", system.id,
                 {"name": system.name, "provider": system.provider, "model": system.model, "prompt_version": system.prompt_version},
                 actor="seed" if is_seed else "local-user")
    return system_dict(system, registry)


def system_snapshot(system: SystemVersion) -> dict[str, Any]:
    return {k: v for k, v in system_dict(system).items() if k not in {"created_at", "is_seed"}}


def validate_evaluators(task_type: str, evaluators: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not evaluators:
        raise Invalid("Select at least one evaluator")
    normalized = []
    for spec in evaluators:
        evaluator_id = spec.get("evaluator_id") if isinstance(spec, dict) else spec
        meta = REGISTRY.get(str(evaluator_id))
        if meta is None:
            raise Invalid(f"Unknown evaluator '{evaluator_id}'")
        if task_type not in meta.task_types:
            raise Invalid(f"Evaluator '{evaluator_id}' does not support task type '{task_type}'")
        params = spec.get("params") if isinstance(spec, dict) else None
        normalized.append({"evaluator_id": meta.id, **({"params": params} if params else {})})
    return normalized


def config_version_dict(version: EvaluatorConfigVersion) -> dict[str, Any]:
    return {
        "id": version.id,
        "config_id": version.config_id,
        "version": version.version,
        "evaluators": version.evaluators,
        "judge": version.judge,
        "change_note": version.change_note,
        "content_hash": version.content_hash,
        "created_at": iso(version.created_at),
    }


def get_config(session: Session, config_id: str) -> EvaluatorConfig:
    config = session.get(EvaluatorConfig, config_id)
    if config is None:
        raise NotFound(f"Evaluator configuration '{config_id}' not found")
    return config


def get_config_version(session: Session, config_id: str, version: int | None = None) -> EvaluatorConfigVersion:
    config = get_config(session, config_id)
    number = version or config.current_version
    row = session.scalar(select(EvaluatorConfigVersion).where(EvaluatorConfigVersion.config_id == config_id, EvaluatorConfigVersion.version == number))
    if row is None:
        raise NotFound(f"Evaluator configuration '{config_id}' has no version {number}")
    return row


def config_dict(session: Session, config: EvaluatorConfig, include_versions: bool = False) -> dict[str, Any]:
    data = {
        "id": config.id,
        "name": config.name,
        "description": config.description,
        "task_type": config.task_type,
        "current_version": config.current_version,
        "is_seed": config.is_seed,
        "created_at": iso(config.created_at),
        "updated_at": iso(config.updated_at),
        "current": config_version_dict(get_config_version(session, config.id)),
    }
    if include_versions:
        rows = session.scalars(select(EvaluatorConfigVersion).where(EvaluatorConfigVersion.config_id == config.id).order_by(EvaluatorConfigVersion.version.desc()))
        data["versions"] = [config_version_dict(v) for v in rows]
    return data


def list_configs(session: Session) -> list[dict[str, Any]]:
    return [config_dict(session, c) for c in session.scalars(select(EvaluatorConfig).order_by(EvaluatorConfig.is_seed.desc(), EvaluatorConfig.created_at, EvaluatorConfig.id))]


def _normalize_judge(evaluators: list[dict[str, Any]], judge: dict[str, Any] | None) -> dict[str, Any]:
    if not any(e["evaluator_id"] == "llm_judge" for e in evaluators):
        return {}
    config = JudgeConfig.from_dict(judge)
    if not 0 <= config.threshold <= 1:
        raise Invalid("judge.threshold must be between 0 and 1")
    if config.bias_profile not in {"none", "verbosity", "leniency"}:
        raise Invalid("judge.bias_profile must be none, verbosity, or leniency")
    return config.to_dict()


def create_config(session: Session, payload: dict[str, Any], config_id: str | None = None, is_seed: bool = False) -> dict[str, Any]:
    task_type = payload.get("task_type")
    if task_type not in TASK_TYPES:
        raise Invalid(f"task_type must be one of {', '.join(TASK_TYPES)}")
    if not str(payload.get("name") or "").strip():
        raise Invalid("name is required")
    evaluators = validate_evaluators(task_type, payload.get("evaluators") or [])
    judge = _normalize_judge(evaluators, payload.get("judge"))
    config = EvaluatorConfig(id=config_id or new_id("ec"), name=payload["name"].strip(), description=payload.get("description", ""), task_type=task_type,
                             current_version=1, is_seed=is_seed)
    session.add(config)
    session.add(EvaluatorConfigVersion(id=new_id("ecv"), config_id=config.id, version=1, evaluators=evaluators, judge=judge,
                                       change_note=payload.get("change_note") or "Initial version", content_hash=canonical_hash([evaluators, judge])))
    session.flush()
    audit.record(session, "evaluator_config.created", "evaluator_config", config.id, {"name": config.name, "evaluators": [e["evaluator_id"] for e in evaluators]},
                 actor="seed" if is_seed else "local-user")
    return config_dict(session, config, include_versions=True)


def add_config_version(session: Session, config_id: str, payload: dict[str, Any], actor: str = "local-user") -> dict[str, Any]:
    config = get_config(session, config_id)
    evaluators = validate_evaluators(config.task_type, payload.get("evaluators") or [])
    judge = _normalize_judge(evaluators, payload.get("judge"))
    content_hash = canonical_hash([evaluators, judge])
    if content_hash == get_config_version(session, config_id).content_hash:
        raise Invalid("No changes: the configuration is identical to the current version")
    number = config.current_version + 1
    session.add(EvaluatorConfigVersion(id=new_id("ecv"), config_id=config_id, version=number, evaluators=evaluators, judge=judge,
                                       change_note=payload.get("change_note") or f"Version {number}", content_hash=content_hash))
    config.current_version = number
    config.updated_at = utcnow()
    session.flush()
    audit.record(session, "evaluator_config.version_created", "evaluator_config", config_id, {"version": number, "change_note": payload.get("change_note")}, actor=actor)
    return config_dict(session, config, include_versions=True)
