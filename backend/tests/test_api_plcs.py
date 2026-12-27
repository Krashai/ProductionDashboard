from app.db.models import Plc


def _plc_payload(**overrides):
    payload = dict(
        name="Chłodnia 1", area_id="chlodnia-1", ip="10.10.0.10",
        rack=0, slot=1, plc_type="S7-1200",
    )
    payload.update(overrides)
    return payload


def test_create_plc_returns_201_with_id(client):
    resp = client.post("/api/plcs", json=_plc_payload())
    assert resp.status_code == 201
    body = resp.json()
    assert body["id"] is not None
    assert body["name"] == "Chłodnia 1"


def test_create_plc_rejects_unknown_area_id(client):
    resp = client.post("/api/plcs", json=_plc_payload(area_id="not-a-real-area"))
    assert resp.status_code == 422


def test_list_plcs_returns_all_created(client):
    client.post("/api/plcs", json=_plc_payload(name="A"))
    client.post("/api/plcs", json=_plc_payload(name="B", area_id="chlodnia-2"))

    resp = client.get("/api/plcs")

    assert resp.status_code == 200
    names = {p["name"] for p in resp.json()}
    assert names == {"A", "B"}


def test_get_single_plc_by_id(client):
    created = client.post("/api/plcs", json=_plc_payload()).json()

    resp = client.get(f"/api/plcs/{created['id']}")

    assert resp.status_code == 200
    assert resp.json()["id"] == created["id"]


def test_get_missing_plc_returns_404(client):
    resp = client.get("/api/plcs/999")
    assert resp.status_code == 404


def test_update_plc_changes_fields(client):
    created = client.post("/api/plcs", json=_plc_payload()).json()

    resp = client.put(
        f"/api/plcs/{created['id']}", json=_plc_payload(name="Renamed", ip="10.10.0.99")
    )

    assert resp.status_code == 200
    assert resp.json()["name"] == "Renamed"
    assert resp.json()["ip"] == "10.10.0.99"


def test_update_missing_plc_returns_404(client):
    resp = client.put("/api/plcs/999", json=_plc_payload())
    assert resp.status_code == 404


def test_delete_plc_removes_it(client):
    created = client.post("/api/plcs", json=_plc_payload()).json()

    resp = client.delete(f"/api/plcs/{created['id']}")

    assert resp.status_code == 204
    assert client.get(f"/api/plcs/{created['id']}").status_code == 404


def test_delete_missing_plc_returns_404(client):
    resp = client.delete("/api/plcs/999")
    assert resp.status_code == 404


def test_delete_plc_cascades_to_its_tags(client):
    plc = client.post("/api/plcs", json=_plc_payload()).json()
    tag_payload = dict(
        plc_id=plc["id"], name="Temp", db=1, offset=0, bit=0, type="REAL",
        metric_id="chlodnia-1-temp", label="Temp", unit="°C", decimals=1,
    )
    tag = client.post("/api/tags", json=tag_payload).json()

    client.delete(f"/api/plcs/{plc['id']}")

    assert client.get(f"/api/tags/{tag['id']}").status_code == 404


# --- MEDIUM #B2: a CRUD write must not 500 just because the post-commit
# PollingSupervisor.reload() side effect failed — the DB write already
# committed successfully by that point.

def test_create_plc_still_returns_201_and_persists_when_supervisor_reload_raises(client, app):
    app.state.supervisor.reload = lambda *a, **kw: (_ for _ in ()).throw(
        RuntimeError("worker_factory exploded")
    )

    resp = client.post("/api/plcs", json=_plc_payload())

    assert resp.status_code == 201
    plc_id = resp.json()["id"]
    assert client.get(f"/api/plcs/{plc_id}").status_code == 200


def test_update_plc_still_returns_200_and_persists_when_supervisor_reload_raises(client, app):
    created = client.post("/api/plcs", json=_plc_payload()).json()
    app.state.supervisor.reload = lambda *a, **kw: (_ for _ in ()).throw(
        RuntimeError("worker_factory exploded")
    )

    resp = client.put(f"/api/plcs/{created['id']}", json=_plc_payload(name="Renamed"))

    assert resp.status_code == 200
    assert client.get(f"/api/plcs/{created['id']}").json()["name"] == "Renamed"


def test_delete_plc_still_returns_204_and_persists_when_supervisor_reload_raises(client, app):
    created = client.post("/api/plcs", json=_plc_payload()).json()
    app.state.supervisor.reload = lambda *a, **kw: (_ for _ in ()).throw(
        RuntimeError("worker_factory exploded")
    )

    resp = client.delete(f"/api/plcs/{created['id']}")

    assert resp.status_code == 204
    assert client.get(f"/api/plcs/{created['id']}").status_code == 404


# --- HIGH #B3/B5: ip must be a syntactically valid IPv4 or IPv6 address;
# rack/slot must be within S7's real bounds.

def test_create_plc_rejects_non_ip_string(client):
    resp = client.post("/api/plcs", json=_plc_payload(ip="not-an-ip"))
    assert resp.status_code == 422


def test_create_plc_rejects_empty_ip(client):
    resp = client.post("/api/plcs", json=_plc_payload(ip=""))
    assert resp.status_code == 422


def test_create_plc_rejects_injection_style_ip_string(client):
    resp = client.post("/api/plcs", json=_plc_payload(ip="10.0.0.1; rm -rf /"))
    assert resp.status_code == 422


def test_create_plc_accepts_valid_ipv4(client):
    resp = client.post("/api/plcs", json=_plc_payload(ip="192.168.1.42"))
    assert resp.status_code == 201


def test_create_plc_accepts_valid_ipv6(client):
    resp = client.post("/api/plcs", json=_plc_payload(ip="fe80::1"))
    assert resp.status_code == 201


def test_create_plc_rejects_rack_above_bounds(client):
    resp = client.post("/api/plcs", json=_plc_payload(rack=8))
    assert resp.status_code == 422


def test_create_plc_rejects_slot_above_bounds(client):
    resp = client.post("/api/plcs", json=_plc_payload(slot=99))
    assert resp.status_code == 422


# --- changing the area must not orphan the PLC's tags ------------------------

def _add_tag(client, plc_id, metric_id):
    resp = client.post("/api/tags", json=dict(
        plc_id=plc_id, name=metric_id, db=1, offset=0, bit=0, type="REAL",
        metric_id=metric_id, label="L", unit="", decimals=1,
    ))
    assert resp.status_code == 201, resp.text


def test_area_change_is_rejected_while_tags_belong_to_the_old_area(client):
    plc = client.post("/api/plcs", json=_plc_payload()).json()
    _add_tag(client, plc["id"], "chlodnia-1-temp")

    resp = client.put(f"/api/plcs/{plc['id']}", json=_plc_payload(area_id="chlodnia-2"))

    assert resp.status_code == 409
    assert "chlodnia-1-temp" in resp.json()["detail"]
    assert client.get(f"/api/plcs/{plc['id']}").json()["area_id"] == "chlodnia-1"


def test_area_change_is_allowed_with_only_diagnostic_tags(client):
    plc = client.post("/api/plcs", json=_plc_payload()).json()
    _add_tag(client, plc["id"], "diagnostyka-wlasna")

    resp = client.put(f"/api/plcs/{plc['id']}", json=_plc_payload(area_id="chlodnia-2"))

    assert resp.status_code == 200


def test_plc_orphaned_by_an_older_version_can_be_edited_and_moved_back(client, app):
    plc = client.post("/api/plcs", json=_plc_payload()).json()
    _add_tag(client, plc["id"], "chlodnia-1-temp")
    with app.state.session_local() as db:
        db.get(Plc, plc["id"]).area_id = "chlodnia-2"
        db.commit()

    url = f"/api/plcs/{plc['id']}"
    assert client.put(url, json=_plc_payload(area_id="chlodnia-2", name="Nowa")).status_code == 200
    assert client.put(url, json=_plc_payload(area_id="chlodnia-1")).status_code == 200
