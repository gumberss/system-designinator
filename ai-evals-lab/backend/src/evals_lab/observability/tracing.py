from __future__ import annotations

import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any


@dataclass
class Span:
    span_id: str
    parent_id: str | None
    name: str
    kind: str
    start_ms: float
    duration_ms: float = 0.0
    status: str = "ok"
    attributes: dict[str, Any] = field(default_factory=dict)
    events: list[dict[str, Any]] = field(default_factory=list)

    def set(self, **attributes: Any) -> None:
        self.attributes.update(attributes)

    def event(self, name: str, **attributes: Any) -> None:
        self.events.append({"name": name, **attributes})

    def to_dict(self) -> dict[str, Any]:
        return {
            "span_id": self.span_id,
            "parent_id": self.parent_id,
            "name": self.name,
            "kind": self.kind,
            "start_ms": round(self.start_ms, 3),
            "duration_ms": round(self.duration_ms, 3),
            "status": self.status,
            "attributes": self.attributes,
            "events": self.events,
        }


class TraceRecorder:
    """Records a tree of spans for one unit of work (an evaluated case, a production request).

    The spans are persisted with results so engineers can inspect *how* an output was produced,
    not just the output itself. The structure mirrors OpenTelemetry spans.
    """

    def __init__(self, trace_id: str | None = None) -> None:
        self.trace_id = trace_id or uuid.uuid4().hex
        self._origin = time.perf_counter()
        self._spans: list[Span] = []
        self._stack: list[Span] = []

    @contextmanager
    def span(self, name: str, kind: str = "internal", **attributes: Any) -> Iterator[Span]:
        parent = self._stack[-1].span_id if self._stack else None
        span = Span(uuid.uuid4().hex[:16], parent, name, kind, (time.perf_counter() - self._origin) * 1000, attributes=dict(attributes))
        self._spans.append(span)
        self._stack.append(span)
        started = time.perf_counter()
        try:
            yield span
        except Exception as exc:
            span.status = "error"
            span.event("exception", type=type(exc).__name__, message=str(exc))
            raise
        finally:
            span.duration_ms = (time.perf_counter() - started) * 1000
            self._stack.pop()

    def to_dict(self) -> dict[str, Any]:
        return {"trace_id": self.trace_id, "spans": [span.to_dict() for span in self._spans]}
