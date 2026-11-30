"""Durable background jobs stored in the database (works with PostgreSQL and SQLite)."""
from __future__ import annotations

import os
import socket
import threading
import time
import traceback
from collections.abc import Callable
from datetime import timedelta
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from evals_lab.config import Settings
from evals_lab.db.base import Database, new_id, utcnow
from evals_lab.db.models import Job
from evals_lab.observability.logging import get_logger

logger = get_logger("evals_lab.jobs")
Handler = Callable[[dict[str, Any]], None]


class PermanentJobError(Exception):
    """Raised by handlers for failures that retrying cannot fix."""


def enqueue(session: Session, kind: str, payload: dict[str, Any], max_attempts: int = 3) -> Job:
    job = Job(id=new_id("job"), kind=kind, payload=payload, status="queued", attempts=0, max_attempts=max_attempts, run_after=utcnow())
    session.add(job)
    return job


class JobQueue:
    def __init__(self, db: Database, settings: Settings) -> None:
        self.db = db
        self.settings = settings

    def recover_stale(self) -> int:
        cutoff = utcnow() - timedelta(seconds=self.settings.job_lease_seconds)
        with self.db.session() as session:
            result = session.execute(
                update(Job).where(Job.status == "running", Job.locked_at < cutoff)
                .values(status="queued", locked_by=None, locked_at=None, last_error="Lease expired; worker presumed dead", updated_at=utcnow())
            )
            return result.rowcount or 0

    def claim(self, worker_id: str) -> Job | None:
        now = utcnow()
        with self.db.session() as session:
            query = select(Job.id).where(Job.status == "queued", Job.run_after <= now).order_by(Job.created_at).limit(1)
            if self.db.dialect == "postgresql":
                query = query.with_for_update(skip_locked=True)
            job_id = session.scalar(query)
            if job_id is None:
                return None
            # Conditional update: only one worker can move a job from queued to running.
            claimed = session.execute(
                update(Job).where(Job.id == job_id, Job.status == "queued")
                .values(status="running", locked_by=worker_id, locked_at=now, attempts=Job.attempts + 1, updated_at=now)
            )
            if claimed.rowcount != 1:
                return None
            return session.get(Job, job_id)

    def complete(self, job_id: str) -> None:
        with self.db.session() as session:
            session.execute(update(Job).where(Job.id == job_id).values(status="succeeded", locked_by=None, updated_at=utcnow(), last_error=None))

    def fail(self, job: Job, error: str, permanent: bool = False) -> str:
        with self.db.session() as session:
            row = session.get(Job, job.id)
            if row is None:
                return "missing"
            row.last_error = error[-4000:]
            row.locked_by = None
            row.updated_at = utcnow()
            if permanent or row.attempts >= row.max_attempts:
                row.status = "dead"
            else:
                delay = self.settings.retry_base_seconds * (2 ** (row.attempts - 1))
                row.status = "queued"
                row.run_after = utcnow() + timedelta(seconds=delay)
            return row.status

    def cancel_for_run(self, session: Session, run_id: str) -> None:
        for job in session.scalars(select(Job).where(Job.status == "queued", Job.kind == "evaluation_run")):
            if job.payload.get("run_id") == run_id:
                job.status = "cancelled"
                job.updated_at = utcnow()

    def stats(self) -> dict[str, int]:
        with self.db.session() as session:
            counts: dict[str, int] = {}
            for status in session.scalars(select(Job.status)):
                counts[status] = counts.get(status, 0) + 1
            return counts


class Worker:
    def __init__(self, queue: JobQueue, handlers: dict[str, Handler], on_dead: Callable[[Job, str], None] | None = None) -> None:
        self.queue = queue
        self.handlers = handlers
        self.on_dead = on_dead
        self.worker_id = f"{socket.gethostname()}:{os.getpid()}:{new_id('w')}"
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.last_heartbeat: float | None = None
        self.processed = 0

    def run_once(self) -> bool:
        self.last_heartbeat = time.time()
        self.queue.recover_stale()
        job = self.queue.claim(self.worker_id)
        if job is None:
            return False
        handler = self.handlers.get(job.kind)
        try:
            if handler is None:
                raise PermanentJobError(f"No handler for job kind '{job.kind}'")
            logger.info("job.started", extra={"job_id": job.id, "kind": job.kind, "attempt": job.attempts})
            handler(job.payload)
            self.queue.complete(job.id)
            logger.info("job.succeeded", extra={"job_id": job.id, "kind": job.kind})
        except Exception as exc:
            permanent = isinstance(exc, PermanentJobError)
            status = self.queue.fail(job, f"{type(exc).__name__}: {exc}\n{traceback.format_exc()}", permanent)
            logger.warning("job.failed", extra={"job_id": job.id, "kind": job.kind, "attempt": job.attempts, "next_status": status, "error": str(exc)})
            if status == "dead" and self.on_dead:
                self.on_dead(job, str(exc))
        self.processed += 1
        return True

    def run_until_idle(self, max_jobs: int = 1000) -> int:
        processed = 0
        while processed < max_jobs and self.run_once():
            processed += 1
        return processed

    def _loop(self, poll_seconds: float) -> None:
        while not self._stop.is_set():
            try:
                busy = self.run_once()
            except Exception:  # keep the worker alive through transient database errors
                logger.exception("worker.loop_error")
                busy = False
            if not busy:
                self._stop.wait(poll_seconds)

    def start(self, poll_seconds: float) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, args=(poll_seconds,), name="evals-worker", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 10.0) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout)

    @property
    def running(self) -> bool:
        return bool(self._thread and self._thread.is_alive())
