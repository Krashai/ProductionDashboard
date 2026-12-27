import { AREAS, type AreaDefinition, type MetricDefinition } from '@/lib/areas';
import { STALE_HOLD_MS, staleAgeMs } from '@/lib/staleness';
import type { AreaSnapshot, ExtraAlarm, Metric } from '@/lib/types';
import {
  isBackendAreaAlarm,
  isBackendMetric,
  metricDefect,
  type BackendArea,
  type BackendMetric,
  type BackendStateUpdate,
} from './payload';

export const DEFAULT_HISTORY_LENGTH = 30;

export interface InvalidMetricReport {
  areaId: string;
  metricId: string;
  /** `typeof` of the offending `value`, or a short reason when the whole
   * metric object is malformed. Enough to identify the culprit without
   * dumping untrusted socket data into the console. */
  reason: string;
}

export interface MapAreasPayloadOptions {
  /** Moment odbioru ramki na zegarze klienta (epoch ms). Wymagany i podawany
   * z zewnątrz, bo mapper ma zostać czysty — sam nie czyta zegara. Gdyby był
   * opcjonalny, pominięcie go przy podpinaniu po cichu zostawiłoby
   * `lastFreshAt` puste i cały wallboard szarzałby od razu po utracie danych. */
  receivedAt: number;
  historyLength?: number;
  /** Called once per metric that failed validation, so the transport layer
   * can log it. The mapper stays pure with respect to its return value —
   * this is a reporting channel, not an escape hatch for mutating state. */
  onInvalidMetric?: (report: InvalidMetricReport) => void;
}

/**
 * Pure mapper: backend `STATE_UPDATE` payload + previous frontend snapshots
 * -> next frontend snapshots. `AREAS` (areas.ts) is authoritative for
 * iteration order/`type`/metric ids — the backend payload is only ever
 * looked up by id, never iterated directly, so an unknown area_id or an
 * extra/renamed metric on the wire can never leak into the UI shape.
 *
 * This is also where each metric is narrowed individually (`isBackendMetric`)
 * rather than trusting the envelope guard: a metric that fails validation is
 * treated exactly like a missing reading — the last known value is held, the
 * rest of the wallboard keeps updating, and `onInvalidMetric` reports it so
 * the failure is loud in the console instead of silent on screen.
 */
export function mapAreasPayload(
  payload: BackendStateUpdate,
  previous: AreaSnapshot[],
  opts: MapAreasPayloadOptions
): AreaSnapshot[] {
  const historyLength = opts.historyLength ?? DEFAULT_HISTORY_LENGTH;
  const backendAreaById = new Map(payload.areas.map((area) => [area.area_id, area]));
  const previousSnapshotById = new Map(previous.map((snapshot) => [snapshot.id, snapshot]));

  return AREAS.map((areaDef) => {
    const backendArea = backendAreaById.get(areaDef.id);
    const previousSnapshot = previousSnapshotById.get(areaDef.id);

    if (!backendArea) {
      return carryForwardOffline(areaDef, previousSnapshot);
    }

    return mapArea(areaDef, backendArea, previousSnapshot, {
      timestamp: payload.timestamp,
      receivedAt: opts.receivedAt,
      historyLength,
      onInvalidMetric: opts.onInvalidMetric,
    });
  });
}

function carryForwardOffline(
  areaDef: AreaDefinition,
  previousSnapshot: AreaSnapshot | undefined
): AreaSnapshot {
  if (previousSnapshot) {
    // `lastFreshAt` zostaje z poprzedniej ramki (spread) — to od niego liczy
    // się okno wstrzymania wartości na ekranie.
    return {
      ...previousSnapshot,
      isOnline: false,
      metrics: previousSnapshot.metrics.map(offlineMetric),
    };
  }

  return {
    id: areaDef.id,
    name: areaDef.name,
    type: areaDef.type,
    metrics: areaDef.metrics.map((metricDef) => zeroedMetric(metricDef)),
    lastSeenAt: null,
    isOnline: false,
    lastFreshAt: null,
  };
}

/** Kopia metryki z `online: false`, wartość/historia/alarm bez zmian. Bez tego
 * (Z2) Sprężarkownia ignorowała utratę WS: jej kafle patrzą na `metric.online`
 * z OSTATNIEJ ramki, więc po zerwaniu połączenia dalej uchodziły za żywe. */
function offlineMetric(metric: Metric): Metric {
  return { ...metric, online: false };
}

function zeroedMetric(metricDef: MetricDefinition): Metric {
  return {
    id: metricDef.id,
    label: metricDef.label,
    unit: metricDef.unit,
    decimals: metricDef.decimals,
    value: 0,
    history: [],
    alarm: false,
    online: false,
    // Nigdy nie widzieliśmy tego obszaru — nie wiadomo, czy tag istnieje, więc
    // zera z tego mappera nie mogą uchodzić za odczyt (patrz `Metric.hasTag`).
    hasTag: false,
    lastFreshAt: null,
  };
}

/** Narrows one raw entry of `backendArea.metrics`, reporting why it was
 * rejected. Returns `undefined` for both "absent" and "malformed" — the
 * caller treats them identically (hold the last known value), because to
 * the wallboard an unreadable metric and an unsent one mean the same thing. */
function validateMetric(
  raw: unknown,
  areaId: string,
  metricId: string,
  onInvalidMetric: ((report: InvalidMetricReport) => void) | undefined
): BackendMetric | undefined {
  if (raw === undefined) return undefined;
  if (isBackendMetric(raw)) return raw;

  onInvalidMetric?.({ areaId, metricId, reason: metricDefect(raw) ?? 'nieznany' });
  return undefined;
}

/** Czas ostatniego prawdziwego odczytu metryki. `null` też po usunięciu tagu w
 * panelu — wtedy trzymana wartość nie jest już niczyim odczytem. */
function resolveLastFreshAt(
  backendMetric: BackendMetric | undefined,
  previousMetric: Metric | undefined,
  isUntagged: boolean,
  receivedAt: number
): number | null {
  if (backendMetric !== undefined && backendMetric.value !== null) return receivedAt;
  return isUntagged ? null : (previousMetric?.lastFreshAt ?? null);
}

/**
 * Alarm degraduje się dokładnie tak jak wartość: dopóki na ekranie stoi
 * ostatnia znana liczba, stoi przy niej jej ostatni alarm. Backend dla
 * metryki bez wartości przysyła `alarm: false`, co znaczy "nie wiem", a nie
 * "alarm ustąpił" — przepisane wprost robiło z 14 °C w alarmie zdrowy odczyt.
 *
 * - metryka nieobecna/wadliwa → ostatni znany stan,
 * - brak wartości, PLC działa → ostatni znany stan do następnego odczytu (o
 *   jednym nieczytelnym tagu nie mówi żaden inny komunikat na ekranie),
 * - brak wartości, PLC nie odpowiada → tylko przez okno wstrzymania; później
 *   kafel pokazuje "—", a pasek "brak danych".
 */
function resolveAlarm(
  backendMetric: BackendMetric | undefined,
  previousMetric: Metric | undefined,
  isUntagged: boolean,
  isWithinHold: boolean
): Pick<Metric, 'alarm' | 'alarmDescription'> {
  const held = {
    alarm: previousMetric?.alarm ?? false,
    alarmDescription: previousMetric?.alarmDescription ?? null,
  };
  if (backendMetric === undefined) return held;

  const reported = { alarm: backendMetric.alarm, alarmDescription: backendMetric.alarm_description };
  if (backendMetric.value !== null || backendMetric.alarm || isUntagged) return reported;
  return held.alarm && (backendMetric.online || isWithinHold) ? held : reported;
}

interface MapAreaContext {
  timestamp: string;
  receivedAt: number;
  historyLength: number;
  onInvalidMetric: ((report: InvalidMetricReport) => void) | undefined;
}

function mapArea(
  areaDef: AreaDefinition,
  backendArea: BackendArea,
  previousSnapshot: AreaSnapshot | undefined,
  ctx: MapAreaContext
): AreaSnapshot {
  const previousMetricById = new Map(
    (previousSnapshot?.metrics ?? []).map((metric) => [metric.id, metric])
  );

  const metrics: Metric[] = areaDef.metrics.map((metricDef) => {
    const backendMetric = validateMetric(
      backendArea.metrics[metricDef.id],
      areaDef.id,
      metricDef.id,
      ctx.onInvalidMetric
    );
    const previousMetric = previousMetricById.get(metricDef.id);
    // Never let a null backend reading (tag not yet polled, PLC offline,
    // etc.) corrupt the trend history — hold the last known value instead.
    const value = backendMetric?.value ?? previousMetric?.value ?? 0;
    // Przy online'owym obszarze (WSZYSTKIE jego PLC odpowiadają) `online: false`
    // metryki może znaczyć tylko brak tagu — patrz `hasTag` niżej.
    const isUntagged = backendArea.online && backendMetric?.online === false;
    const lastFreshAt = resolveLastFreshAt(backendMetric, previousMetric, isUntagged, ctx.receivedAt);
    const isWithinHold = lastFreshAt !== null && staleAgeMs(lastFreshAt, ctx.receivedAt) < STALE_HOLD_MS;
    const { alarm, alarmDescription } = resolveAlarm(backendMetric, previousMetric, isUntagged, isWithinHold);
    // Same "hold last known state" degrade as `value`/`alarm` above — a
    // missing/invalid reading must not flip a metric to look online.
    const online = backendMetric?.online ?? previousMetric?.online ?? false;
    // Przy online'owym obszarze (WSZYSTKIE jego PLC odpowiadają) `online: false`
    // metryki może znaczyć tylko brak tagu — backend wysyła taką metrykę jako
    // `value: null, online: false`. Metryka nieobecna/wadliwa też nie dowodzi
    // tagu (konserwatywnie false). Przy offline'owym obszarze `online` jest
    // false dla KAŻDEJ metryki, więc nic nie mówi o tagu — trzymamy ostatnią
    // znaną wartość, żeby utrata PLC nie zmieniała stanu "chłodnia wyłączona".
    // Tag nieczytelny dłużej niż okno też niczego już nie dowodzi (pompa mogła
    // w tym czasie ruszyć).
    const hasTag = backendArea.online
      ? backendMetric?.online === true && isWithinHold
      : (previousMetric?.hasTag ?? false);
    const history = [...(previousMetric?.history ?? []), value].slice(-ctx.historyLength);

    return {
      id: metricDef.id,
      label: backendMetric?.label ?? metricDef.label,
      unit: backendMetric?.unit ?? metricDef.unit,
      decimals: backendMetric?.decimals ?? metricDef.decimals,
      value,
      history,
      alarm,
      alarmDescription,
      online,
      hasTag,
      lastFreshAt,
    };
  });

  return {
    id: areaDef.id,
    name: areaDef.name,
    type: areaDef.type,
    metrics,
    lastSeenAt: ctx.timestamp,
    isOnline: backendArea.online,
    // Świeży znacznik tylko dla obszaru online; offline trzyma poprzedni
    // (albo null, gdy nigdy nie miał danych) — wiek rośnie od ostatniej
    // ramki, w której obszar naprawdę odpowiadał.
    lastFreshAt: backendArea.online ? ctx.receivedAt : (previousSnapshot?.lastFreshAt ?? null),
    extraAlarms: mapExtraAlarms(areaDef, backendArea),
  };
}

/** Alarms of tags outside the metric catalog (fault words etc.). Catalog
 * metrics are already covered by their own `alarm` flag, so they are
 * skipped here to avoid a duplicate chip; a malformed entry costs only
 * itself, like a malformed metric. */
function mapExtraAlarms(areaDef: AreaDefinition, backendArea: BackendArea): ExtraAlarm[] {
  const catalogIds = new Set(areaDef.metrics.map((m) => m.id));
  return backendArea.alarms
    .filter(isBackendAreaAlarm)
    .filter((entry) => !catalogIds.has(entry.metric_id))
    .map((entry) => ({ metricId: entry.metric_id, label: entry.label, description: entry.description }));
}

/** Pure: never mutates `snapshots`, always returns new area + metric objects.
 * Wartości, historia i `lastFreshAt` zostają — ekran trzyma je przez okno
 * wstrzymania, a po jego upływie sam decyduje o szarości. */
export function markAllOffline(snapshots: AreaSnapshot[]): AreaSnapshot[] {
  return snapshots.map((snapshot) => ({
    ...snapshot,
    isOnline: false,
    metrics: snapshot.metrics.map(offlineMetric),
  }));
}
