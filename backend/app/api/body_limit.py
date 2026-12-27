"""Caps the size of every HTTP request body.

FastAPI reads and parses the whole body before running route dependencies,
so without a cap anyone on the network could make the server buffer an
arbitrarily large upload just to answer 401. The largest legitimate request
is a configuration restore, far below the limit even for a full plant.
"""
from __future__ import annotations

from fastapi import HTTPException
from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

MAX_BODY_BYTES = 5 * 1024 * 1024
_DETAIL = f"Żądanie jest za duże (limit {MAX_BODY_BYTES // 1024 // 1024} MB)."


class BodySizeLimitMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        declared = Headers(scope=scope).get("content-length", "")
        if declared.isdecimal() and int(declared) > MAX_BODY_BYTES:
            await JSONResponse({"detail": _DETAIL}, status_code=413)(scope, receive, send)
            return

        received = 0

        async def limited_receive() -> Message:
            # A chunked request declares no length, so count what arrives.
            # FastAPI passes an HTTPException raised here on to the client.
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > MAX_BODY_BYTES:
                    raise HTTPException(status_code=413, detail=_DETAIL)
            return message

        await self.app(scope, limited_receive, send)
