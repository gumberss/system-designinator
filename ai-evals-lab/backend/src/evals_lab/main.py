from __future__ import annotations

import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from evals_lab import __version__
from evals_lab.api.routes import router
from evals_lab.config import Settings, get_settings
from evals_lab.observability.logging import configure_logging, get_logger, request_id_var
from evals_lab.services.common import ServiceError
from evals_lab.services.container import Container

logger = get_logger("evals_lab.http")


def create_app(settings: Settings | None = None, container: Container | None = None, configure_logs: bool = True) -> FastAPI:
    settings = settings or get_settings()
    if configure_logs:
        configure_logging(settings.log_level, settings.log_json)
    container = container or Container(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        container.initialize()
        container.start_worker()
        logger.info("app.started", extra={"version": __version__, "database": container.db.dialect, "inline_worker": settings.inline_worker})
        yield
        container.shutdown()

    app = FastAPI(title="AI Evals Lab API", version=__version__, lifespan=lifespan,
                  description="Interactive laboratory for learning, building, and running evaluations of AI systems.")
    app.state.container = container
    app.add_middleware(CORSMiddleware, allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
                       allow_methods=["*"], allow_headers=["*"], expose_headers=["X-Request-ID", "Idempotent-Replay"])

    @app.middleware("http")
    async def request_context(request: Request, call_next):  # type: ignore[no-untyped-def]
        request_id = request.headers.get("X-Request-ID") or uuid.uuid4().hex
        token = request_id_var.set(request_id)
        started = time.perf_counter()
        try:
            response = await call_next(request)
        finally:
            request_id_var.reset(token)
        duration = (time.perf_counter() - started) * 1000
        response.headers["X-Request-ID"] = request_id
        if request.url.path.startswith("/api"):
            logger.info("http.request", extra={"method": request.method, "path": request.url.path, "status": response.status_code,
                                               "duration_ms": round(duration, 2), "request_id": request_id})
        return response

    @app.exception_handler(ServiceError)
    async def service_error(_: Request, exc: ServiceError) -> JSONResponse:
        return JSONResponse(status_code=exc.status_code, content={"error": {"message": exc.message, "details": exc.details}})

    app.include_router(router)

    dist = Path(settings.frontend_dist)
    if (dist / "index.html").exists():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        async def spa(path: str) -> FileResponse:
            if path.startswith("api/") or path == "api":
                return JSONResponse(status_code=404, content={"error": {"message": f"No API route /{path}", "details": {}}})  # type: ignore[return-value]
            candidate = dist / path
            if path and candidate.is_file() and dist.resolve() in candidate.resolve().parents:
                return FileResponse(candidate)
            return FileResponse(dist / "index.html")

    return app
