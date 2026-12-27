"""Request/response shapes for GET/PUT /api/tags/{id}/alarm — a tag's
whole alarm configuration as one object (see app.api.alarm_config)."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, FiniteFloat, model_validator

AlarmKind = Literal["none", "threshold", "bool", "bits"]


class ThresholdConfig(BaseModel):
    min: FiniteFloat | None = None
    max: FiniteFloat | None = None
    hysteresis: FiniteFloat = Field(default=0.0, ge=0)
    delay_s: FiniteFloat = Field(default=0.0, ge=0, le=3600)

    @model_validator(mode="after")
    def _limits(self):
        if self.min is None and self.max is None:
            raise ValueError("Podaj co najmniej jedną granicę: min lub max.")
        if self.min is not None and self.max is not None:
            if self.max < self.min:
                raise ValueError("Max musi być większe lub równe min.")
            if self.hysteresis * 2 > self.max - self.min:
                raise ValueError("Histereza nie może przekraczać połowy zakresu min–max.")
        return self


class BoolAlarmConfig(BaseModel):
    active_value: Literal[0, 1] = 1
    description: str | None = Field(default=None, max_length=200)
    delay_s: FiniteFloat = Field(default=0.0, ge=0, le=3600)


class BitConfig(BaseModel):
    bit_index: int = Field(ge=0, le=31)
    description: str = Field(min_length=1, max_length=200)


class AlarmConfig(BaseModel):
    kind: AlarmKind
    threshold: ThresholdConfig | None = None
    bool_alarm: BoolAlarmConfig | None = None
    bits: list[BitConfig] | None = None

    @model_validator(mode="after")
    def _payload_matches_kind(self):
        if self.kind == "threshold" and self.threshold is None:
            raise ValueError("Brak ustawień progu.")
        if self.kind == "bool" and self.bool_alarm is None:
            raise ValueError("Brak ustawień alarmu dwustanowego.")
        if self.kind == "bits":
            if not self.bits:
                raise ValueError("Dodaj co najmniej jeden bit alarmu.")
            indexes = [b.bit_index for b in self.bits]
            if len(indexes) != len(set(indexes)):
                raise ValueError("Każdy bit może mieć tylko jeden opis.")
        return self


# What GET returns. No limits here on purpose: a rule stored before a limit
# existed must stay readable so that it can be corrected in the panel.
class ThresholdConfigRead(BaseModel):
    min: float | None
    max: float | None
    hysteresis: float
    delay_s: float


class BitConfigRead(BaseModel):
    bit_index: int
    description: str


class AlarmConfigRead(BaseModel):
    kind: AlarmKind
    threshold: ThresholdConfigRead | None = None
    bool_alarm: BoolAlarmConfig | None = None
    bits: list[BitConfigRead] | None = None
    tag_id: int
    # True when nothing is stored and the catalog's implicit AWARIA rule
    # ("alarm when TRUE") applies — see app.domain.alarm_kinds.
    implicit: bool = False
