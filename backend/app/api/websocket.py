"""WS connection registry — ported from the gateway pattern
(gateway/backend/app/api/websocket.py), including its documented fix for
the "ghost socket" bug: a send failure during broadcast must remove the
socket from active_connections immediately, not just skip it for that
one message, or every subsequent broadcast keeps paying the cost of
iterating (and failing to send to) a dead connection.

Per NewBackendPlan.md decision #9, /ws is unauthenticated (internal
network, read-only data).
"""
from __future__ import annotations

import asyncio

from fastapi import WebSocket

# A client that stops reading (sleeping tablet, frozen tab) fills its TCP
# window, after which a send may never return. The broadcast loop waits for
# all sends, so without this limit one such client can freeze data and alarm
# evaluation for everyone. Whether a send blocks depends on uvicorn's
# WebSocket implementation: "websockets" does, the 0.51 default buffers in
# memory instead until its ping timeout (~40 s) drops the client.
# Dropped clients reconnect on their own.
SEND_TIMEOUT_S = 2.0


class ConnectionManager:
    def __init__(self, send_timeout_s: float = SEND_TIMEOUT_S) -> None:
        self.active_connections: list[WebSocket] = []
        self._send_timeout_s = send_timeout_s
        # Strong references: the event loop only keeps weak ones to tasks.
        self._closing: set[asyncio.Task] = set()

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        self.active_connections.append(websocket)

    def disconnect(self, websocket: WebSocket) -> None:
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)

    async def broadcast(self, message: dict) -> None:
        if not self.active_connections:
            return

        connections = list(self.active_connections)
        results = await asyncio.gather(
            *(asyncio.wait_for(conn.send_json(message), self._send_timeout_s) for conn in connections),
            return_exceptions=True,
        )
        for conn, result in zip(connections, results):
            if isinstance(result, Exception):
                self.disconnect(conn)
            if isinstance(result, asyncio.TimeoutError):
                self._close_in_background(conn)

    def _close_in_background(self, websocket: WebSocket) -> None:
        """Closing a hung client can hang just like sending to it did, so
        it gets the same time limit and nobody waits for it."""

        async def close() -> None:
            try:
                await asyncio.wait_for(websocket.close(code=1011), self._send_timeout_s)
            except Exception:
                pass  # already gone; the server drops it on ping timeout

        task = asyncio.create_task(close())
        self._closing.add(task)
        task.add_done_callback(self._closing.discard)
