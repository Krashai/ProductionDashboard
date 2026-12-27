"""AlarmTracker — the only stateful piece of alarm evaluation: it turns a
per-tick raw "limit breached" condition into a debounced alarm (delay_s)
and remembers which alarms are active (needed for hysteresis)."""
from app.plc.alarm_state import AlarmTracker


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def test_without_delay_alarm_follows_the_raw_condition():
    tracker = AlarmTracker(clock=Clock())

    assert tracker.step(1, True, delay_s=0) is True
    assert tracker.is_active(1) is True
    assert tracker.step(1, False, delay_s=0) is False
    assert tracker.is_active(1) is False


def test_delay_raises_only_after_the_condition_held_long_enough():
    clock = Clock()
    tracker = AlarmTracker(clock=clock)

    assert tracker.step(1, True, delay_s=5) is False
    clock.now += 4.9
    assert tracker.step(1, True, delay_s=5) is False
    clock.now += 0.1
    assert tracker.step(1, True, delay_s=5) is True


def test_a_single_clear_tick_restarts_the_delay():
    clock = Clock()
    tracker = AlarmTracker(clock=clock)

    tracker.step(1, True, delay_s=5)
    clock.now += 4
    tracker.step(1, False, delay_s=5)
    clock.now += 2
    assert tracker.step(1, True, delay_s=5) is False
    clock.now += 4.9
    assert tracker.step(1, True, delay_s=5) is False


def test_peek_reports_the_same_answer_without_changing_state():
    clock = Clock()
    tracker = AlarmTracker(clock=clock)
    tracker.step(1, True, delay_s=5)
    clock.now += 6

    assert tracker.step(1, True, delay_s=5, commit=False) is True
    assert tracker.is_active(1) is False  # peek did not commit
    assert tracker.step(2, True, delay_s=0, commit=False) is True
    assert tracker.is_active(2) is False


def test_forget_drops_state_of_deleted_tags():
    tracker = AlarmTracker(clock=Clock())
    tracker.step(1, True, delay_s=0)
    tracker.step(2, True, delay_s=0)

    tracker.retain({2})

    assert tracker.is_active(1) is False
    assert tracker.is_active(2) is True


# --- hold(): no reading this tick ------------------------------------------

def test_active_alarm_and_its_description_survive_a_short_gap():
    clock = Clock()
    tracker = AlarmTracker(clock=clock, hold_s=120)
    tracker.step(1, True, delay_s=0, description="Przegrzanie")

    assert tracker.hold(1) == (True, "Przegrzanie")
    clock.now += 119
    assert tracker.hold(1) == (True, "Przegrzanie")


def test_alarm_is_released_once_the_gap_outlasts_the_hold():
    clock = Clock()
    tracker = AlarmTracker(clock=clock, hold_s=120)
    tracker.step(1, True, delay_s=0)
    tracker.hold(1)
    clock.now += 120

    assert tracker.hold(1) == (False, None)
    assert tracker.is_active(1) is False


def test_repeated_short_gaps_each_get_the_full_hold():
    clock = Clock()
    tracker = AlarmTracker(clock=clock, hold_s=120)
    for _ in range(3):
        tracker.step(1, True, delay_s=0)
        tracker.hold(1)
        clock.now += 100
        assert tracker.hold(1)[0] is True


def test_pending_delay_is_paused_not_restarted_by_a_gap():
    clock = Clock()
    tracker = AlarmTracker(clock=clock, hold_s=120)
    tracker.step(1, True, delay_s=300)
    clock.now += 200
    tracker.hold(1)
    clock.now += 10
    assert tracker.step(1, True, delay_s=300) is False  # 200 s seen so far
    clock.now += 99
    assert tracker.step(1, True, delay_s=300) is False
    clock.now += 1
    assert tracker.step(1, True, delay_s=300) is True


def test_pending_delay_starts_over_after_a_long_gap():
    clock = Clock()
    tracker = AlarmTracker(clock=clock, hold_s=120)
    tracker.step(1, True, delay_s=300)
    clock.now += 299
    tracker.hold(1)
    clock.now += 121
    assert tracker.step(1, True, delay_s=300) is False
    clock.now += 299
    assert tracker.step(1, True, delay_s=300) is False


def test_hold_without_commit_does_not_start_the_gap():
    clock = Clock()
    tracker = AlarmTracker(clock=clock, hold_s=120)
    tracker.step(1, True, delay_s=0)

    assert tracker.hold(1, commit=False) == (True, None)
    clock.now += 500
    assert tracker.hold(1) == (True, None)  # the gap starts only now


def test_hold_of_an_unknown_tag_is_no_alarm():
    assert AlarmTracker(clock=Clock()).hold(1) == (False, None)
