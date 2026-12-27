export type AreaType = 'cooling' | 'compressor' | 'power';

export interface Metric {
  id: string;
  label: string;
  value: number;
  unit: string;
  decimals: number;
  history: number[];
  alarm: boolean;
  /** Dlaczego jest alarm (np. "Powyżej maksimum (9.0)", opis bitu awarii) —
   * z `alarm_description` backendu. Opcjonalne: mock i starsze fixture'y go
   * nie mają, a brak opisu to zwykły chip z samą nazwą metryki. */
  alarmDescription?: string | null;
  /** Whether THIS metric's own source PLC is currently online —
   * independent of `AreaSnapshot.isOnline` (an AND across every PLC
   * feeding the area). An area can straddle several physical PLCs (e.g.
   * Sprężarkownia: one per device-group section); one going dark must not
   * blank another's still-live readings. Optional (not every producer of
   * a `Metric` sets it — mocks, most tests) — `undefined` is treated as
   * "online" by the one consumer that reads it (CompressorAreaView.tsx),
   * so call sites that never set it keep their previous behavior.
   */
  online?: boolean;
  /** Czy metryka ma przypisany tag w backendzie. Backend wysyła metrykę BEZ
   * tagu jako `value: null, online: false` — także gdy PLC obszaru działa — a
   * mapper robi z tego `value: 0`, więc sam odczyt nie odróżnia "stoi" od
   * "niepodłączone". Wyprowadzane w `mapArea` (mapPayload.ts): przy online'owym
   * obszarze `online: false` metryki = brak tagu; przy offline'owym zostaje
   * wartość z poprzedniej ramki (zerwany PLC zeruje `online` wszystkich
   * metryk, więc nic z niego nie wynika). Wymagane, żeby kompilator wskazał
   * każde miejsce budujące `Metric`. Czyta je reguła "chłodnia wyłączona"
   * (`isCoolingShutdown`): niepodłączone pompy nie dowodzą, że chłodnia stoi. */
  hasTag: boolean;
  /** Epoch ms (zegar przeglądarki) ostatniej ramki, w której TA metryka miała
   * prawdziwą wartość; `null` = nigdy albo nie ma tagu, więc `value` to zero z
   * mappera, a nie odczyt. Osobne od `AreaSnapshot.lastFreshAt`: jeden tag może
   * być nieczytelny przy działającym PLC. `undefined` (mock) = decyduje sam
   * stan obszaru. Czyta je `isReadingMissing` w staleness.ts. */
  lastFreshAt?: number | null;
}

/** Alarm tagu spoza katalogu metryk (np. bit słowa awarii) — nie ma karty
 * na wallboardzie, istnieje wyłącznie na pasku alarmów. */
export interface ExtraAlarm {
  metricId: string;
  label: string;
  description: string | null;
}

export interface AreaSnapshot {
  id: string;
  name: string;
  type: AreaType;
  metrics: Metric[];
  lastSeenAt: string | null;
  isOnline: boolean;
  /** Epoch ms (zegar PRZEGLĄDARKI) ostatniej ramki, w której ten obszar był
   * online; `null` = nigdy nie dostaliśmy z niego danych. Pole wyłącznie
   * frontendowe — nie ma go w protokole WS. Celowo osobne od `lastSeenAt`:
   * to jest znacznik czasu backendu (zegar Pi), a Pi i przeglądarka nie są
   * zsynchronizowane, więc wiek danych liczymy tylko z tego pola. */
  lastFreshAt: number | null;
  extraAlarms?: ExtraAlarm[];
}

export interface AlarmState {
  areaId: string;
  areaName: string;
  metricId: string;
  metricLabel: string;
  description: string | null;
}
