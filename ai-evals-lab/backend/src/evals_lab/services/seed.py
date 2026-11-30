"""Idempotent seeding of reference data. Existing rows are never modified."""
from __future__ import annotations

from sqlalchemy.orm import Session

from evals_lab.db.models import Dataset, EvaluatorConfig, SystemVersion
from evals_lab.llm.registry import ProviderRegistry
from evals_lab.services import catalog_admin, datasets
from evals_lab.services.seed_data import DATASETS, EVALUATOR_CONFIGS, SYSTEM_VERSIONS


def seed(session: Session, registry: ProviderRegistry) -> None:
    for system in SYSTEM_VERSIONS:
        if session.get(SystemVersion, system["id"]) is None:
            catalog_admin.create_system(session, registry, {k: v for k, v in system.items() if k != "id"}, system_id=system["id"], is_seed=True)
    for dataset in DATASETS:
        if session.get(Dataset, dataset["id"]) is None:
            datasets.create_dataset(session, dataset["name"], dataset["description"], dataset["task_type"], dataset["cases"], dataset_id=dataset["id"], is_seed=True)
    for config in EVALUATOR_CONFIGS:
        if session.get(EvaluatorConfig, config["id"]) is not None:
            continue
        first, *rest = config["versions"]
        catalog_admin.create_config(session, {"name": config["name"], "description": config["description"], "task_type": config["task_type"],
                                              "evaluators": first["evaluators"], "judge": first["judge"], "change_note": first["change_note"]},
                                    config_id=config["id"], is_seed=True)
        for version in rest:
            catalog_admin.add_config_version(session, config["id"], version, actor="seed")
    session.flush()
