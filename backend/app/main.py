"""FastAPI app factory for the ProductionDashboard PLC backend.

A factory (`create_app`) rather than a single module-level `app` because
every layer below it (DB, PollingSupervisor, LiveStore, ws manager) needs
to be swappable per-instance for tests — see tests/conftest.py's `app`
fixture, which builds a fully isolated app per test with its own temp
SQLite file and a no-op worker factory (no real PLC threads in tests).
`app = create_app()` at the bottom is the production entry point used by
`uvicorn app.main:app` / the Dockerfile CMD — see its comment for why
that line is guarded rather than unconditional.
"""
from __future__ import annotations

import asyncio
import os
import threading
from pathlib import Path
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from app.api.admin import router as admin_router
from app.api.alarm_config import router as alarm_config_router
from app.api.areas import router as areas_router
from app.api.backup import router as backup_router
from app.api.bit_alarms import router as bit_alarms_router
from app.api.body_limit import BodySizeLimitMiddleware
from app.api.live import router as live_router
from app.api.plcs import router as plcs_router
from app.api.rate_limit import FailedAuthLimiter
from app.api.status import router as status_router
from app.api.tags import router as tags_router
from app.api.thresholds import router as thresholds_router
from app.api.websocket import ConnectionManager
from app.api.ws_route import router as ws_router
from app.db.config_loader import load_plcs, load_tags
from app.db.database import build_engine_and_sessionmaker
from app.db.migrations import ensure_schema
from app.plc.alarm_state import AlarmTracker
from app.plc.broadcaster import broadcast_loop
from app.plc.live_store import LiveStore
from app.plc.supervisor import PollingSupervisor
from app.plc.worker import PLCWorker, _default_client_factory, _default_tcp_probe


# Repeated guesses are only slowed down, never locked out (see
# app.api.deps.require_admin_token), so the token itself has to be
# unguessable. README's `secrets.token_urlsafe(32)` gives 43 characters.
MIN_ADMIN_TOKEN_LENGTH = 16

_STATIC_DIR = Path(__file__).resolve().parent / "static"


async def _validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
    """FastAPI's default 422 body minus `input`: it echoes the rejected
    value, and a NaN or Infinity there cannot be written as JSON (500)."""
    errors = [{k: v for k, v in e.items() if k != "input"} for e in exc.errors()]
    return JSONResponse({"detail": jsonable_encoder(errors)}, status_code=422)


class _RevalidatedStaticFiles(StaticFiles):
    """Admin-panel JS/CSS, revalidated on every load (ETag makes that a
    cheap 304 on the LAN). The ES modules import each other by plain
    relative path, so without this a browser could keep running an old
    module next to a new one for a while after an update on the Pi."""

    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "no-cache"
        return response


def create_app(
    database_url: str | None = None,
    worker_factory=PLCWorker,
    poll_interval: float = 1.0,
    admin_token: str | None = None,
    auth_limiter: FailedAuthLimiter | None = None,
    probe_client_factory=_default_client_factory,
    probe_tcp_probe=_default_tcp_probe,
) -> FastAPI:
    """Build one fully-wired app instance.

    ``admin_token`` guards the configuration API and /status (see
    app.api.deps.require_admin_token) and is resolved from, in order: the
    explicit argument (tests), then the ``ADMIN_API_TOKEN`` env var
    (production/Docker). There is deliberately no hardcoded fallback —
    if neither is set, this raises immediately rather than silently
    running with an open write API — and the same goes for a token
    shorter than MIN_ADMIN_TOKEN_LENGTH.

    ``auth_limiter`` (HIGH #B4) is an optional pre-built
    ``FailedAuthLimiter`` — mainly so tests can inject one constructed
    with a fake ``now`` callable to control the sliding window
    deterministically. Defaults to a fresh ``FailedAuthLimiter()`` (real
    wall-clock, process-lifetime state) when not given.

    ``probe_client_factory`` builds the short-lived snap7 client used by
    POST /api/plcs/{plc_id}/probe (see app.plc.probe) — separate from
    ``worker_factory``/``PollingSupervisor`` on purpose, since a probe
    must never touch an already-running PLCWorker's connection. Defaults
    to the same lazy real-snap7 factory PLCWorker uses; tests override it
    to inject a MagicMock.

    ``probe_tcp_probe`` is the bare-TCP pre-connect reachability check
    used ahead of that snap7 connect (same fail-fast mechanism as
    ``PLCWorker``, see app.plc.worker's module docstring, HIGH #B1) —
    defaults to the same real ``_default_tcp_probe``; tests override it
    to avoid ever attempting a real socket connection.
    """
    admin_token = admin_token or os.getenv("ADMIN_API_TOKEN")
    if not admin_token:
        raise RuntimeError(
            "ADMIN_API_TOKEN must be set (env var, or admin_token= for "
            "tests) — refusing to start with an unauthenticated write API. "
            "No default token is hardcoded, by design."
        )
    if len(admin_token) < MIN_ADMIN_TOKEN_LENGTH:
        raise RuntimeError(
            f"ADMIN_API_TOKEN must have at least {MIN_ADMIN_TOKEN_LENGTH} characters "
            f"(got {len(admin_token)}) — refusing to start with a guessable token. Generate one "
            'with: python3 -c "import secrets; print(secrets.token_urlsafe(32))"'
        )

    engine, session_local = build_engine_and_sessionmaker(database_url)

    live_store = LiveStore()
    alarm_tracker = AlarmTracker()
    supervisor = PollingSupervisor(
        live_store=live_store, worker_factory=worker_factory, poll_interval=poll_interval
    )
    ws_manager = ConnectionManager()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        ensure_schema(engine)

        db = session_local()
        try:
            supervisor.reload(load_plcs(db), load_tags(db))
        finally:
            db.close()

        broadcaster_task = asyncio.create_task(
            broadcast_loop(session_local, live_store, ws_manager, poll_interval, alarm_tracker)
        )
        try:
            yield
        finally:
            broadcaster_task.cancel()
            try:
                await broadcaster_task
            except asyncio.CancelledError:
                pass
            supervisor.shutdown()
            engine.dispose()

    app = FastAPI(title="ProductionDashboard PLC Backend", lifespan=lifespan)
    app.add_middleware(BodySizeLimitMiddleware)
    app.add_exception_handler(RequestValidationError, _validation_error)
    app.state.session_local = session_local
    app.state.engine = engine
    app.state.supervisor = supervisor
    app.state.live_store = live_store
    app.state.alarm_tracker = alarm_tracker
    app.state.reload_lock = threading.Lock()
    app.state.ws_manager = ws_manager
    app.state.admin_token = admin_token
    app.state.auth_limiter = auth_limiter or FailedAuthLimiter()
    app.state.probe_client_factory = probe_client_factory
    app.state.probe_tcp_probe = probe_tcp_probe

    app.include_router(plcs_router)
    app.include_router(tags_router)
    app.include_router(thresholds_router)
    app.include_router(bit_alarms_router)
    app.include_router(alarm_config_router)
    app.include_router(live_router)
    app.include_router(backup_router)
    app.include_router(areas_router)
    app.include_router(status_router)
    app.include_router(ws_router)
    app.include_router(admin_router)
    app.mount("/static", _RevalidatedStaticFiles(directory=str(_STATIC_DIR)), name="static")

    return app


# Production entry point for `uvicorn app.main:app` / the Dockerfile CMD.
#
# Deliberately unconditional — a previous version of this line guarded
# it behind `if os.getenv("ADMIN_API_TOKEN") else None`, on the theory
# that plain imports (`from app.main import create_app`, as
# tests/conftest.py does) shouldn't require the production secret. That
# backfired: with `app = None`, uvicorn doesn't error at startup at all
# — it silently treats `None` as a lifespan-less ASGI app, binds the
# port, and logs "ASGI 'lifespan' protocol appears unsupported" instead
# of the intended fail-fast RuntimeError, only breaking on the first
# actual request. That is worse than the plain crash this line is
# supposed to guarantee. So: this now always calls create_app(), and it
# is tests/conftest.py's job (not this module's) to make plain imports
# safe — it sets a harmless placeholder ADMIN_API_TOKEN before ever
# importing this module, since every test then builds its own isolated
# app via create_app(admin_token=...) anyway and never touches this
# module-level `app` object.
app = create_app()
