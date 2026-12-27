"""Shared FastAPI dependencies. Everything is pulled off `request.app.state`
rather than imported as module-level globals, so `app.main.create_app()`
can build fully isolated app instances for tests (own DB, own
supervisor/worker_factory, own LiveStore) without any monkeypatching.
"""
from __future__ import annotations

import hmac
import logging
from collections.abc import Iterator

from fastapi import BackgroundTasks, Header, HTTPException, Request, status
from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)


def _same_token(given: str, expected: str) -> bool:
    # As bytes: compare_digest raises TypeError for non-ASCII strings.
    return hmac.compare_digest(
        given.encode("utf-8", "surrogateescape"), expected.encode("utf-8", "surrogateescape")
    )


async def require_admin_token(
    request: Request,
    x_admin_token: str | None = Header(default=None, alias="X-Admin-Token"),
) -> None:
    """Guards every route that reads or changes the PLC configuration.

    NewBackendPlan.md decision #9 ("WS bez auth") applies ONLY to /ws —
    read-only telemetry on an internal network. An unauthenticated write
    API would let any host on the network delete PLC config (instant
    polling DoS) or repoint a PLC's IP (falsified wallboard readings), and
    open reads would hand out every PLC's address and DB layout. Only /ws,
    the panel's page and static files, and the area catalog (/api/areas)
    are left open; none of them carries addressing.

    The expected token is read from `request.app.state.admin_token`,
    which `app.main.create_app()` populates from the `ADMIN_API_TOKEN`
    env var (or an explicit constructor arg in tests) — never a
    hardcoded default, see create_app's docstring.

    HIGH #B4: repeated *failed* attempts from the same client are rate
    limited (see app.api.rate_limit.FailedAuthLimiter, wired onto
    ``app.state.auth_limiter``) to blunt naive token-guessing. The correct
    token always succeeds and resets that client's failure count — rate
    limiting only ever kicks in on the invalid-token path, so it can
    never itself lock out the legitimate token holder. A blocked client
    sending yet another invalid token gets 429 (not 401) with a
    Retry-After header instead of a further recorded failure.
    """
    limiter = request.app.state.auth_limiter
    client_key = request.client.host if request.client else "unknown"

    expected = request.app.state.admin_token
    if x_admin_token and _same_token(x_admin_token, expected):
        limiter.reset(client_key)
        return

    if limiter.is_blocked(client_key):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Zbyt wiele nieudanych prób podania tokenu — spróbuj ponownie później.",
            headers={"Retry-After": str(int(limiter.window_s))},
        )

    limiter.record_failure(client_key)
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Brak lub nieprawidłowy token administratora.",
    )


def get_db(request: Request) -> Iterator[Session]:
    session_local = request.app.state.session_local
    db = session_local()
    try:
        yield db
    finally:
        db.close()


def get_supervisor(request: Request):
    return request.app.state.supervisor


def get_live_store(request: Request):
    return request.app.state.live_store


def get_ws_manager(request: Request):
    return request.app.state.ws_manager


def get_probe_client_factory(request: Request):
    """The snap7 client factory used by POST /api/plcs/{plc_id}/probe
    (see app.plc.probe). Pulled off app.state, like every other
    swappable dependency here, so tests can inject a MagicMock-returning
    factory via ``create_app(probe_client_factory=...)`` without any
    monkeypatching — and so a probe request never shares or contends with
    the supervisor's own per-PLC worker connections.
    """
    return request.app.state.probe_client_factory


def get_probe_tcp_probe(request: Request):
    """The bare-TCP pre-connect reachability check used by POST
    /api/plcs/{plc_id}/probe (see app.plc.probe.probe_tag_value's
    ``probe`` parameter) — the actual fail-fast mechanism, since a real
    snap7 client's own ``set_param``-based timeout is a silent no-op on
    the installed python-snap7 build. Pulled off app.state like every
    other swappable dependency here so tests can inject a no-op/failing
    stub via ``create_app(probe_tcp_probe=...)`` without ever attempting
    a real socket connection.
    """
    return request.app.state.probe_tcp_probe


def schedule_supervisor_reload(request: Request, background_tasks: BackgroundTasks) -> None:
    """Queue a worker reconcile to run after the response is sent.
    Call after every CRUD write that could affect polling (Plc/Tag
    create/update/delete). Alarm-rule writes do NOT need this — see
    app.plc.broadcaster docstring, alarm evaluation re-reads the DB every
    broadcast tick regardless.

    F4 (2026-09-29): this used to run inline, so a save waited for the
    supervisor to stop the PLC's old worker — which, for an offline PLC,
    means waiting out the connect timeout (~3 s measured) on every save.
    """
    background_tasks.add_task(run_supervisor_reload, request.app)


def run_supervisor_reload(app) -> None:
    """Re-read Plc/Tag config from a fresh session and reconcile workers.

    Serialized by app.state.reload_lock and loading *inside* it, so when
    two writes land close together the reload that runs last always sees
    the latest committed config (never a stale snapshot taken earlier).

    MEDIUM #B2: the CRUD write itself has already been committed to the
    DB by the time this runs — a failure here (e.g. a worker_factory that
    raises while spinning up a new PLCWorker) is caught, logged with a
    full traceback, and reflected only as a generic health flag on
    app.state (surfaced by /status) — never re-raised.
    """
    from app.db.config_loader import load_plcs, load_tags

    with app.state.reload_lock:
        db = app.state.session_local()
        try:
            app.state.supervisor.reload(load_plcs(db), load_tags(db))
        except Exception:
            logger.exception(
                "run_supervisor_reload: PollingSupervisor.reload() failed after a "
                "successful DB write — config was committed, but polling "
                "threads may be out of sync with it"
            )
            app.state.supervisor_healthy = False
        else:
            app.state.supervisor_healthy = True
        finally:
            db.close()
