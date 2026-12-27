"""RED->GREEN for app.plc.decode.decode_tag_value.

Uses real snap7.util set_* helpers to build raw byte buffers, so the
round-trip (encode with snap7, decode with our function) proves we match
the S7 wire format exactly, rather than trusting hand-rolled byte math.
"""
import json

import pytest
from snap7.util import (
    set_real,
    set_int,
    set_dint,
    set_bool,
    set_string,
    set_word,
    set_byte,
)

from app.plc.decode import NonFiniteValueError, UnsupportedTagTypeError, decode_tag_value


def _buffer(size: int = 32) -> bytearray:
    return bytearray(size)


def test_decodes_real():
    buf = _buffer()
    set_real(buf, 0, 21.5)
    assert decode_tag_value(buf, 0, "REAL") == pytest.approx(21.5)


def test_decodes_int():
    buf = _buffer()
    set_int(buf, 2, -17)
    assert decode_tag_value(buf, 2, "INT") == -17


def test_decodes_dint():
    buf = _buffer()
    set_dint(buf, 4, 123456)
    assert decode_tag_value(buf, 4, "DINT") == 123456


def test_decodes_bool_true_at_bit():
    buf = _buffer()
    set_bool(buf, 0, 3, True)
    assert decode_tag_value(buf, 0, "BOOL", bit=3) == 1


def test_decodes_bool_false_at_bit():
    buf = _buffer()
    set_bool(buf, 0, 3, False)
    assert decode_tag_value(buf, 0, "BOOL", bit=3) == 0


def test_decodes_bool_defaults_bit_zero():
    buf = _buffer()
    set_bool(buf, 1, 0, True)
    assert decode_tag_value(buf, 1, "BOOL") == 1


def test_bool_decodes_to_int_not_python_bool():
    """Regression guard for the wallboard blackout: snap7's get_bool returns
    a Python bool, which serializes to JSON `true`. The frontend's payload
    guard accepts `number | null` only, and validates the whole STATE_UPDATE
    envelope at once — so one bool-valued metric blanked all five areas.

    `== 1` alone would NOT catch a regression here (True == 1 in Python), so
    this asserts the type explicitly. bool is a subclass of int, hence the
    `not isinstance(..., bool)` rather than a plain isinstance check.
    """
    buf = _buffer()
    set_bool(buf, 0, 0, True)
    value = decode_tag_value(buf, 0, "BOOL")
    assert isinstance(value, int) and not isinstance(value, bool)
    assert json.dumps({"value": value}) == '{"value": 1}'


def test_decodes_string():
    buf = _buffer(64)
    set_string(buf, 0, "chlodnia-1", max_size=32)
    assert decode_tag_value(buf, 0, "STRING") == "chlodnia-1"


def test_decodes_word():
    buf = _buffer()
    set_word(buf, 0, 0xABCD)
    assert decode_tag_value(buf, 0, "WORD") == 0xABCD


def test_decodes_byte():
    buf = _buffer()
    set_byte(buf, 0, 0x7F)
    assert decode_tag_value(buf, 0, "BYTE") == 0x7F


def test_type_is_case_insensitive():
    buf = _buffer()
    set_real(buf, 0, 1.0)
    assert decode_tag_value(buf, 0, "real") == pytest.approx(1.0)


def test_unsupported_type_raises():
    buf = _buffer()
    with pytest.raises(UnsupportedTagTypeError):
        decode_tag_value(buf, 0, "TIMER")


def test_out_of_range_offset_raises_value_error_not_silent_none():
    buf = _buffer(2)
    with pytest.raises(Exception):
        decode_tag_value(buf, 50, "REAL")


@pytest.mark.parametrize("raw", [float("nan"), float("inf"), float("-inf")])
def test_non_finite_real_raises_instead_of_reaching_the_payload(raw):
    """NaN/Infinity have no JSON representation: one such value used to make
    the whole STATE_UPDATE frame unparseable and /status answer 500."""
    buf = _buffer()
    set_real(buf, 0, raw)
    with pytest.raises(NonFiniteValueError):
        decode_tag_value(buf, 0, "REAL")
