from __future__ import annotations

import logging
from datetime import datetime, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.deps import (
    get_db,
    get_probe_client_factory,
    get_probe_tcp_probe,
    schedule_supervisor_reload,
    require_admin_token,
)
from app.db.models import Plc
from app.db.schemas import PlcCreate, PlcRead, PlcUpdate, ProbeRequest
from app.domain.areas import METRIC_TO_AREA
from app.plc.probe import ProbeConnectError, ProbeReadError, probe_tag_value

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/plcs", tags=["plcs"], dependencies=[Depends(require_admin_token)])


def _get_or_404(db: Session, plc_id: int) -> Plc:
    plc = db.get(Plc, plc_id)
    if plc is None:
        raise HTTPException(status_code=404, detail=f"Nie znaleziono sterownika PLC {plc_id}.")
    return plc


def _assert_tags_fit_area(plc: Plc, area_id: str) -> None:
    """Moving a PLC to another area must not strand its tags on metrics of
    the old one: their readings would vanish from the wallboard, and a
    backup exported afterwards could not be restored."""
    misfits = sorted(t.metric_id for t in plc.tags if METRIC_TO_AREA.get(t.metric_id, area_id) != area_id)
    if misfits:
        shown = ", ".join(misfits[:5]) + ("…" if len(misfits) > 5 else "")
        raise HTTPException(
            status_code=409,
            detail=(
                f"Nie można przenieść sterownika do obszaru {area_id!r}: zmienne przypisane do metryk "
                f"innego obszaru ({len(misfits)}): {shown}. Najpierw usuń te zmienne lub zmień ich metryki."
            ),
        )


@router.get("", response_model=list[PlcRead])
def list_plcs(db: Session = Depends(get_db)):
    return db.query(Plc).all()


@router.get("/{plc_id}", response_model=PlcRead)
def get_plc(plc_id: int, db: Session = Depends(get_db)):
    return _get_or_404(db, plc_id)


@router.post("", response_model=PlcRead, status_code=201)
def create_plc(payload: PlcCreate, request: Request, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    plc = Plc(**payload.model_dump())
    db.add(plc)
    db.commit()
    db.refresh(plc)
    schedule_supervisor_reload(request, background_tasks)
    return plc


@router.put("/{plc_id}", response_model=PlcRead)
def update_plc(
    plc_id: int, payload: PlcUpdate, request: Request, background_tasks: BackgroundTasks, db: Session = Depends(get_db)
):
    plc = _get_or_404(db, plc_id)
    if payload.area_id != plc.area_id:
        _assert_tags_fit_area(plc, payload.area_id)
    for field, value in payload.model_dump().items():
        setattr(plc, field, value)
    db.commit()
    db.refresh(plc)
    schedule_supervisor_reload(request, background_tasks)
    return plc


@router.delete("/{plc_id}", status_code=204)
def delete_plc(plc_id: int, request: Request, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    plc = _get_or_404(db, plc_id)
    db.delete(plc)
    db.commit()
    schedule_supervisor_reload(request, background_tasks)


@router.post("/{plc_id}/probe")
def probe_plc_address(
    plc_id: int,
    payload: ProbeRequest,
    db: Session = Depends(get_db),
    client_factory=Depends(get_probe_client_factory),
    tcp_probe=Depends(get_probe_tcp_probe),
):
    """Test-read an arbitrary S7 address on `plc_id` before committing it
    as a Tag (VariableAssignmentWizard.md §5.1). Uses its own short-lived
    snap7 client (app.plc.probe) — never the PollingSupervisor's already-
    running per-PLC worker connection, and never touches LiveStore.

    Never returns a 500: connect failures and read/decode failures both
    map to 502 with a bare error code, and the underlying exception is
    only ever logged server-side (never echoed back in the response
    body), even though this route is already admin-token-gated.
    """
    plc = _get_or_404(db, plc_id)

    try:
        value = probe_tag_value(
            plc={"ip": plc.ip, "rack": plc.rack, "slot": plc.slot},
            db=payload.db,
            offset=payload.offset,
            bit=payload.bit,
            tag_type=payload.type,
            client_factory=client_factory,
            probe=tcp_probe,
        )
    except ProbeConnectError:
        logger.exception(
            "PLC probe connect failed: plc_id=%s ip=%s", plc_id, plc.ip
        )
        return JSONResponse(status_code=502, content={"error": "connect_failed"})
    except ProbeReadError:
        logger.exception(
            "PLC probe read failed: plc_id=%s ip=%s db=%s offset=%s bit=%s type=%s",
            plc_id, plc.ip, payload.db, payload.offset, payload.bit, payload.type,
        )
        return JSONResponse(status_code=502, content={"error": "read_failed"})

    return {"value": value, "read_at": datetime.now(timezone.utc).isoformat()}
