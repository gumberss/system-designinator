"""Composition root: wires settings, database, providers, runtime, queue, and worker."""
from __future__ import annotations

from typing import Any

from evals_lab.config import Settings
from evals_lab.db.base import Database
from evals_lab.db.migrate import upgrade_to_head
from evals_lab.db.models import Job
from evals_lab.llm.registry import ProviderRegistry
from evals_lab.services import runs
from evals_lab.services.jobs import JobQueue, Worker
from evals_lab.services.seed import seed
from evals_lab.travel.runtime import Runtime


class Container:
    def __init__(self, settings: Settings, database: Database | None = None, registry: ProviderRegistry | None = None) -> None:
        self.settings = settings
        self.db = database or Database(settings.database_url)
        self.registry = registry or ProviderRegistry(settings)
        self.runtime = Runtime(self.registry, settings.case_max_attempts, settings.retry_base_seconds)
        self.queue = JobQueue(self.db, settings)
        self.worker = Worker(self.queue, {"evaluation_run": self._handle_run}, on_dead=self._on_dead)

    def _handle_run(self, payload: dict[str, Any]) -> None:
        runs.process_run(self.db, self.runtime, payload["run_id"])

    def _on_dead(self, job: Job, error: str) -> None:
        if job.kind == "evaluation_run":
            runs.mark_failed(self.db, job.payload["run_id"], f"Run failed after {job.attempts} attempt(s): {error}")

    def initialize(self) -> None:
        if self.settings.auto_migrate:
            upgrade_to_head(self.db)
        if self.settings.seed_data:
            with self.db.session() as session:
                seed(session, self.registry)

    def start_worker(self) -> None:
        if self.settings.inline_worker:
            self.worker.start(self.settings.worker_poll_seconds)

    def shutdown(self) -> None:
        self.worker.stop()
        self.db.dispose()
