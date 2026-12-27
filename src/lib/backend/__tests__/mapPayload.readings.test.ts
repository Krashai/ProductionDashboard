import { describe, expect, test } from 'vitest';
import { mapAreasPayload, markAllOffline } from '@/lib/backend/mapPayload';
import type { BackendMetric, BackendStateUpdate } from '@/lib/backend/payload';
import { AREAS } from '@/lib/areas';
import { isCoolingShutdown } from '@/lib/device-status';
import { STALE_HOLD_MS } from '@/lib/staleness';
import type { AreaSnapshot, Metric } from '@/lib/types';

const T0 = 1_700_000_000_000;
const COOLING = AREAS.find((a) => a.id === 'chlodnia-1')!;
const TEMP = 'chlodnia-1-temp';
const PUMP_1 = 'chlodnia-1-pompa-1-praca';

const good = (overrides: Partial<BackendMetric> = {}): BackendMetric => ({
  label: 'L', unit: 'X', decimals: 1, value: 0, alarm: false, alarm_description: null, online: true, ...overrides,
});
const alarming = good({ value: 14, alarm: true, alarm_description: 'Powyżej maksimum (10)' });
/** PLC nie odpowiada: backend przysyła null i online:false. */
const plcDown = good({ value: null, online: false });
/** PLC działa, ale ten jeden tag nie daje się odczytać. */
const unreadable = good({ value: null, online: true });

function frame(online: boolean, patch: Record<string, unknown> = {}): BackendStateUpdate {
  const base = online ? good() : plcDown;
  return {
    type: 'STATE_UPDATE',
    timestamp: '2026-01-01T00:00:00.000Z',
    areas: [
      {
        area_id: COOLING.id,
        area_name: COOLING.name,
        online,
        alarms: [],
        metrics: { ...Object.fromEntries(COOLING.metrics.map((m) => [m.id, base])), ...patch },
      },
    ],
  };
}

const map = (payload: BackendStateUpdate, previous: AreaSnapshot[], receivedAt: number) =>
  mapAreasPayload(payload, previous, { receivedAt });
const metricOf = (areas: AreaSnapshot[], id: string): Metric =>
  areas.find((a) => a.id === COOLING.id)!.metrics.find((m) => m.id === id)!;

describe('mapAreasPayload — alarm trzyma się razem z wartością (brak odczytu)', () => {
  test('utrata PLC: w oknie wstrzymania alarm i jego opis zostają przy trzymanej wartości', () => {
    const before = map(frame(true, { [TEMP]: alarming }), [], T0);

    const held = metricOf(map(frame(false), before, T0 + 1000), TEMP);

    expect(held).toMatchObject({ value: 14, alarm: true, alarmDescription: 'Powyżej maksimum (10)' });
  });

  test('utrata PLC: po oknie wstrzymania alarm gaśnie razem z wartością ("brak danych", nie wieczne miganie)', () => {
    const before = map(frame(true, { [TEMP]: alarming }), [], T0);
    const held = map(frame(false), before, T0 + 1000);

    expect(metricOf(map(frame(false), held, T0 + STALE_HOLD_MS), TEMP).alarm).toBe(false);
  });

  test('jeden nieczytelny tag przy działającym PLC: alarm zostaje także po oknie (nic innego o nim nie mówi)', () => {
    const before = map(frame(true, { [TEMP]: alarming }), [], T0);

    const later = map(frame(true, { [TEMP]: unreadable }), before, T0 + 10 * STALE_HOLD_MS);

    expect(metricOf(later, TEMP).alarm).toBe(true);
  });

  test('prawdziwy odczyt bez alarmu kasuje trzymany alarm od razu', () => {
    const before = map(frame(true, { [TEMP]: alarming }), [], T0);
    const held = map(frame(false), before, T0 + 1000);

    const back = metricOf(map(frame(true, { [TEMP]: good({ value: 7 }) }), held, T0 + 2000), TEMP);

    expect(back).toMatchObject({ value: 7, alarm: false, alarmDescription: null });
  });

  test('alarm podtrzymany przez backend mimo braku wartości jest pokazywany z jego opisem', () => {
    const held = map(frame(false, { [TEMP]: { ...plcDown, alarm: true, alarm_description: 'Z backendu' } }), [], T0);

    expect(metricOf(held, TEMP)).toMatchObject({ alarm: true, alarmDescription: 'Z backendu' });
  });

  test('usunięty tag nie trzyma dawnego alarmu', () => {
    const before = map(frame(true, { [TEMP]: alarming }), [], T0);

    expect(metricOf(map(frame(true, { [TEMP]: plcDown }), before, T0 + 1000), TEMP).alarm).toBe(false);
  });
});

describe('mapAreasPayload — lastFreshAt metryki', () => {
  test('odczyt z wartością dostaje czas odbioru; nieczytelny zachowuje czas ostatniego odczytu', () => {
    const before = map(frame(true), [], T0);
    expect(metricOf(before, TEMP).lastFreshAt).toBe(T0);

    const after = map(frame(true, { [TEMP]: unreadable }), before, T0 + 5000);

    expect(metricOf(after, TEMP).lastFreshAt).toBe(T0);
    expect(metricOf(after, PUMP_1).lastFreshAt).toBe(T0 + 5000);
  });

  test('wadliwa metryka (niezgodna z kontraktem) też nie odświeża czasu', () => {
    const before = map(frame(true), [], T0);

    const after = map(frame(true, { [TEMP]: { ...good(), value: 'x' } }), before, T0 + 5000);

    expect(metricOf(after, TEMP).lastFreshAt).toBe(T0);
  });

  test('metryka bez tagu ma null — także gdy tag usunięto w trakcie pracy', () => {
    expect(metricOf(map(frame(true, { [TEMP]: plcDown }), [], T0), TEMP).lastFreshAt).toBeNull();

    const before = map(frame(true), [], T0);
    expect(metricOf(map(frame(true, { [TEMP]: plcDown }), before, T0 + 1000), TEMP).lastFreshAt).toBeNull();
  });

  test('obszar nigdy niewidziany ma null; markAllOffline zachowuje czas', () => {
    const areas = map(frame(true), [], T0);

    expect(areas.find((a) => a.id === 'chlodnia-2')!.metrics.every((m) => m.lastFreshAt === null)).toBe(true);
    expect(metricOf(markAllOffline(areas), TEMP).lastFreshAt).toBe(T0);
  });
});

describe('mapAreasPayload — trwale nieczytelna pompa nie dowodzi, że chłodnia stoi', () => {
  test('w oknie chłodnia zostaje "wyłączona", po oknie już nie', () => {
    const stopped = map(frame(true), [], T0);
    const broken = frame(true, { [PUMP_1]: unreadable });
    const shutdownAt = (at: number) =>
      isCoolingShutdown(COOLING, map(broken, stopped, at).find((a) => a.id === COOLING.id)!.metrics);

    expect(shutdownAt(T0 + 1000)).toBe(true);
    expect(shutdownAt(T0 + STALE_HOLD_MS)).toBe(false);
  });
});
