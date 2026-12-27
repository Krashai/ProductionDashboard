import json

import pytest

from app.db.models import ThresholdRule


def _plc(client):
    payload = dict(
        name="Chłodnia 1", area_id="chlodnia-1", ip="10.10.0.10",
        rack=0, slot=1, plc_type="S7-1200",
    )
    return client.post("/api/plcs", json=payload).json()


def _tag(client, plc_id, **overrides):
    payload = dict(
        plc_id=plc_id, name="Temp", db=1, offset=0, bit=0, type="REAL",
        metric_id="chlodnia-1-temp", label="Temp", unit="°C", decimals=1,
    )
    payload.update(overrides)
    return client.post("/api/tags", json=payload).json()


def test_create_threshold_rule(client):
    plc = _plc(client)
    tag = _tag(client, plc["id"])

    resp = client.post("/api/thresholds", json={"tag_id": tag["id"], "min": 2.0, "max": 8.0})

    assert resp.status_code == 201
    assert resp.json()["min"] == 2.0
    assert resp.json()["max"] == 8.0


def test_create_threshold_rule_rejects_unknown_tag(client):
    resp = client.post("/api/thresholds", json={"tag_id": 9999, "min": 0, "max": 1})
    assert resp.status_code == 404


def test_create_second_threshold_rule_for_same_tag_is_rejected(client):
    plc = _plc(client)
    tag = _tag(client, plc["id"])
    client.post("/api/thresholds", json={"tag_id": tag["id"], "min": 0, "max": 10})

    resp = client.post("/api/thresholds", json={"tag_id": tag["id"], "min": 1, "max": 9})

    assert resp.status_code == 409


def test_create_threshold_rule_rejects_tag_that_already_has_bit_alarm():
    pass  # covered in test_api_bit_alarms.py (mutual exclusivity, symmetric)


def test_max_below_min_is_rejected(client):
    plc = _plc(client)
    tag = _tag(client, plc["id"])

    resp = client.post("/api/thresholds", json={"tag_id": tag["id"], "min": 10, "max": 1})

    assert resp.status_code == 422


def test_update_threshold_rule(client):
    plc = _plc(client)
    tag = _tag(client, plc["id"])
    rule = client.post("/api/thresholds", json={"tag_id": tag["id"], "min": 0, "max": 10}).json()

    resp = client.put(f"/api/thresholds/{rule['id']}", json={"min": 1, "max": 9})

    assert resp.status_code == 200
    assert resp.json()["min"] == 1
    assert resp.json()["max"] == 9


def test_delete_threshold_rule(client):
    plc = _plc(client)
    tag = _tag(client, plc["id"])
    rule = client.post("/api/thresholds", json={"tag_id": tag["id"], "min": 0, "max": 10}).json()

    resp = client.delete(f"/api/thresholds/{rule['id']}")

    assert resp.status_code == 204
    assert client.get(f"/api/thresholds/{rule['id']}").status_code == 404


def test_list_and_get_threshold_rules(client):
    plc = _plc(client)
    tag = _tag(client, plc["id"])
    rule = client.post("/api/thresholds", json={"tag_id": tag["id"], "min": 0, "max": 10}).json()

    assert client.get("/api/thresholds").status_code == 200
    assert client.get(f"/api/thresholds/{rule['id']}").json()["tag_id"] == tag["id"]


# --- same rules as the alarm editor (PUT /api/tags/{id}/alarm) ---------------

def _rule(client, **limits):
    tag = _tag(client, _plc(client)["id"])
    resp = client.post("/api/thresholds", json={"tag_id": tag["id"], **(limits or {"min": 0, "max": 10})})
    assert resp.status_code == 201, resp.text
    return resp.json()


@pytest.mark.parametrize("limits", [
    {}, {"min": None, "max": None}, {"min": 0, "max": 10, "hysteresis": 6},
])
def test_create_rejects_limits_the_alarm_editor_would_reject(client, limits):
    tag = _tag(client, _plc(client)["id"])

    assert client.post("/api/thresholds", json={"tag_id": tag["id"], **limits}).status_code == 422
    assert client.get("/api/alarm-configs").json()[0]["kind"] == "none"


@pytest.mark.parametrize("change", [
    {"min": None, "max": None}, {"min": 11}, {"max": -1}, {"hysteresis": 6},
    {"hysteresis": None}, {"delay_s": None},
])
def test_update_rejects_a_change_that_leaves_an_invalid_rule(client, change):
    rule = _rule(client)

    assert client.put(f"/api/thresholds/{rule['id']}", json=change).status_code == 422
    assert client.get(f"/api/thresholds/{rule['id']}").json() == rule


def test_update_of_one_field_keeps_the_others(client):
    rule = _rule(client, min=0, max=10, hysteresis=2, delay_s=5)

    resp = client.put(f"/api/thresholds/{rule['id']}", json={"max": 20})

    assert resp.json() == {**rule, "max": 20}


@pytest.mark.parametrize("number", ["NaN", "Infinity", "1e999"])
@pytest.mark.parametrize("field", ["min", "max", "hysteresis", "delay_s"])
def test_non_finite_numbers_are_rejected(client, number, field):
    tag = _tag(client, _plc(client)["id"])
    rest = {"max": 1} if field == "min" else {"min": 1}
    body = json.dumps({"tag_id": tag["id"], **rest})[:-1] + f', "{field}": {number}}}'

    assert client.post("/api/thresholds", content=body, headers={"Content-Type": "application/json"}).status_code == 422


def test_invalid_rule_saved_by_an_older_version_stays_readable_and_repairable(client, app):
    tag = _tag(client, _plc(client)["id"])
    with app.state.session_local() as db:
        db.add(ThresholdRule(tag_id=tag["id"], min=10, max=1))
        db.commit()

    assert client.get("/api/alarm-configs").json()[0]["threshold"]["min"] == 10
    assert client.get("/api/thresholds").status_code == 200
    assert client.get("/api/config/export").status_code == 200
    fixed = client.put(f"/api/tags/{tag['id']}/alarm", json={"kind": "threshold", "threshold": {"min": 1, "max": 10}})
    assert fixed.status_code == 200
