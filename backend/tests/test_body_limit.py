"""Requests are read into memory before the token is checked, so their size
is capped for everyone (see app.api.body_limit)."""
from app.api.body_limit import MAX_BODY_BYTES


def test_oversized_request_is_rejected_before_authentication(anon_client):
    resp = anon_client.post("/api/config/restore", content=b"x" * (MAX_BODY_BYTES + 1))

    assert resp.status_code == 413
    assert "5 MB" in resp.json()["detail"]


def test_oversized_chunked_request_without_content_length_is_rejected(anon_client):
    def chunks():
        for _ in range(20):
            yield b"x" * 1024 * 1024

    resp = anon_client.post(
        "/api/config/restore", content=chunks(), headers={"Content-Type": "application/json"}
    )

    assert "content-length" not in resp.request.headers
    assert resp.status_code == 413


def test_request_at_the_limit_reaches_the_token_check(anon_client):
    body = b'"' + b"x" * (MAX_BODY_BYTES - 2) + b'"'

    assert anon_client.post("/api/config/restore", content=body).status_code == 401


def test_invalid_content_length_is_not_a_server_error(anon_client):
    resp = anon_client.post("/api/config/restore", content=b"{}", headers={"Content-Length": "abc"})

    assert resp.status_code == 401
