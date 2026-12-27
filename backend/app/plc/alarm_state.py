"""Per-tag alarm state carried across broadcast ticks.

Everything else in alarm evaluation is a pure function of (config, live
values) — see app.plc.aggregator. Two rule options need memory of the
previous ticks, and live here:
  - `delay_s`: a condition must hold continuously for that long before the
    alarm raises (a single clear tick restarts the wait),
  - hysteresis: whether an alarm is currently active changes which band
    counts as "breached" (see aggregator._threshold_breached).

A tick without a reading (one failed poll, a PLC reconnecting) says nothing
about the condition, so `hold` freezes the state for up to ALARM_HOLD_S
instead of clearing it: a standing alarm stays up, and a running delay is
paused rather than restarted.

One tracker is owned by the app and advanced (`commit=True`) only by the
broadcast loop, once per tick. Read-only callers (/status, the admin live
view) pass `commit=False` and get the same answer without disturbing it.
"""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass, replace
from typing import Callable


# Same 2 minutes for which the wallboard keeps showing the last value after
# losing data (STALE_HOLD_MS in src/lib/staleness.ts), so a tile's value and
# its alarm expire together.
ALARM_HOLD_S = 120.0


@dataclass(frozen=True)
class _TagState:
    active: bool = False
    pending_since: float | None = None
    description: str | None = None
    # When readings stopped arriving; None while they do.
    gap_since: float | None = None


class AlarmTracker:
    def __init__(
        self, clock: Callable[[], float] = time.monotonic, hold_s: float = ALARM_HOLD_S
    ) -> None:
        self._clock = clock
        self._hold_s = hold_s
        self._lock = threading.Lock()
        self._states: dict[int, _TagState] = {}
        self._failed_rules: set[int] = set()

    def is_active(self, tag_id: int) -> bool:
        with self._lock:
            return self._resumed(tag_id, self._clock()).active

    def _resumed(self, tag_id: int, now: float) -> _TagState:
        """State to continue from now that a reading is back. Time spent
        without readings does not count towards `delay_s`."""
        state = self._states.get(tag_id) or _TagState()
        if state.gap_since is None:
            return state
        gap = now - state.gap_since
        if gap >= self._hold_s:
            return _TagState()
        pending = state.pending_since + gap if state.pending_since is not None else None
        return replace(state, pending_since=pending, gap_since=None)

    def step(
        self,
        tag_id: int,
        raw: bool,
        delay_s: float,
        *,
        commit: bool = True,
        description: str | None = None,
    ) -> bool:
        """Debounced alarm state for this tick's raw condition.
        `description` is only remembered, for `hold` to return."""
        now = self._clock()
        with self._lock:
            state = self._resumed(tag_id, now)
            if not raw:
                next_state = _TagState()
            elif state.active:
                next_state = replace(state, description=description)
            else:
                pending_since = state.pending_since if state.pending_since is not None else now
                raised = now - pending_since >= delay_s
                next_state = _TagState(
                    active=raised,
                    pending_since=None if raised else pending_since,
                    description=description,
                )
            if commit:
                self._states[tag_id] = next_state
            return next_state.active

    def hold(self, tag_id: int, *, commit: bool = True) -> tuple[bool, str | None]:
        """(alarm, description) for a tick without a reading."""
        now = self._clock()
        with self._lock:
            state = self._states.get(tag_id)
            if state is None:
                return False, None
            if state.gap_since is None:
                state = replace(state, gap_since=now)
            elif now - state.gap_since >= self._hold_s:
                state = _TagState()
            if commit:
                self._states[tag_id] = state
            return (True, state.description) if state.active else (False, None)

    def first_rule_failure(self, tag_id: int) -> bool:
        """True once per tag, so a rule that can never be evaluated is
        logged once instead of on every tick."""
        with self._lock:
            if tag_id in self._failed_rules:
                return False
            self._failed_rules.add(tag_id)
            return True

    def retain(self, tag_ids: set[int]) -> None:
        """Drop state for tags that no longer exist."""
        with self._lock:
            self._failed_rules &= tag_ids
            for tag_id in list(self._states):
                if tag_id not in tag_ids:
                    del self._states[tag_id]
