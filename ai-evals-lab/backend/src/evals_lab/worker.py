"""Standalone worker process: `python -m evals_lab.worker` (used by Docker Compose)."""
from __future__ import annotations

import signal
import threading

from evals_lab.config import get_settings
from evals_lab.observability.logging import configure_logging, get_logger
from evals_lab.services.container import Container


def main() -> None:
    settings = get_settings()
    configure_logging(settings.log_level, settings.log_json)
    logger = get_logger("evals_lab.worker")
    container = Container(settings)
    container.initialize()
    stop = threading.Event()

    def handle_signal(signum: int, _frame: object) -> None:
        logger.info("worker.stopping", extra={"signal": signum})
        stop.set()

    signal.signal(signal.SIGINT, handle_signal)
    signal.signal(signal.SIGTERM, handle_signal)
    logger.info("worker.started", extra={"worker_id": container.worker.worker_id})
    while not stop.is_set():
        try:
            busy = container.worker.run_once()
        except Exception:
            logger.exception("worker.loop_error")
            busy = False
        if not busy:
            stop.wait(settings.worker_poll_seconds)
    container.shutdown()


if __name__ == "__main__":
    main()
