from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from evals_lab.db.models import AuditEvent
from evals_lab.observability.logging import get_logger, request_id_var

logger = get_logger("evals_lab.audit")


def record(session: Session, action: str, entity_type: str, entity_id: str, details: dict[str, Any] | None = None, actor: str = "local-user") -> None:
    """Append an immutable audit event in the same transaction as the change it describes."""
    event = AuditEvent(actor=actor, action=action, entity_type=entity_type, entity_id=entity_id, details=details or {}, request_id=request_id_var.get())
    session.add(event)
    logger.info("audit", extra={"action": action, "entity_type": entity_type, "entity_id": entity_id})
