import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { AreaView } from '@/components/AreaView';
import { OverviewView } from '@/components/OverviewView';
import { useAreasData } from '@/hooks/useAreasData';
import { AREAS } from '@/lib/areas';
import { generateSnapshot } from '@/lib/mock/generateSnapshot';
import { STALE_HOLD_MS } from '@/lib/staleness';
import type { AreaSnapshot, Metric } from '@/lib/types';

vi.mock('@/hooks/useAreasData', () => ({ useAreasData: vi.fn() }));
vi.mock('@/components/Counter', () => ({
  Counter: ({ value, decimals = 1 }: { value: number; decimals?: number }) => <>{value.toFixed(decimals)}</>,
}));

const NOW = 1_700_000_000_000;
const GREY = /grayscale-\[0\.5\]/;
const POWER = 'energia-elektryczna';

type Patch = Record<string, Partial<Metric>>;

/** Zdrowa ramka: każda metryka odczytana przed chwilą; pompy i sprężarki pracują. */
function areas(patch: Patch = {}, areaPatch: Partial<AreaSnapshot> = {}): AreaSnapshot[] {
  return AREAS.map((def) => {
    const snapshot = generateSnapshot(def, { random: () => 0.5, now: () => new Date(NOW) });
    return {
      ...snapshot,
      ...areaPatch,
      metrics: snapshot.metrics.map((m) => ({
        ...m,
        online: true,
        lastFreshAt: NOW,
        ...(areaPatch.lastFreshAt !== undefined && { lastFreshAt: areaPatch.lastFreshAt }),
        ...patch[m.id],
      })),
    };
  });
}

const NO_TAG: Partial<Metric> = { value: 0, online: false, hasTag: false, lastFreshAt: null };

function byId(container: HTMLElement, testId: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!element) throw new Error(`Brak ${testId}`);
  return element;
}

function renderOverview(data: AreaSnapshot[]) {
  vi.mocked(useAreasData).mockReturnValue({ areas: data, status: 'live', lastEventAt: null });
  return render(<OverviewView />).container;
}

function renderArea(id: string, data: AreaSnapshot[], now = NOW) {
  const definition = AREAS.find((a) => a.id === id)!;
  return render(<AreaView area={data.find((a) => a.id === id)!} definition={definition} now={now} />).container;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('metryka bez tagu pokazuje "—", nie 0', () => {
  test.each([
    ['chlodnia-1-temp', 'overview-metric-tile-chlodnia-1-temp'],
    ['chlodnia-1-level', 'overview-tank-tile-chlodnia-1-level'],
    ['trafostacja-2-active', 'overview-metric-tile-trafostacja-2-active'],
  ])('ekran główny: %s', (metricId, testId) => {
    const container = renderOverview(areas({ [metricId]: NO_TAG }));

    expect(byId(container, testId)).toHaveTextContent('—');
    expect(byId(container, testId).className).toMatch(GREY);
    expect(byId(container, 'overview-metric-tile-chlodnia-2-temp')).not.toHaveTextContent('—');
  });

  test.each([
    ['chlodnia-1', 'chlodnia-1-pressure', 'metric-card-chlodnia-1-pressure'],
    ['chlodnia-1', 'chlodnia-1-level', 'tank-level-chlodnia-1-level'],
    ['sprezarkownia', 'sprezarkownia-magazyn-bebnow-cisnienie-kolektor', 'metric-card-sprezarkownia-magazyn-bebnow-cisnienie-kolektor'],
    [POWER, 'trafostacja-2-active', 'metric-card-trafostacja-2-active'],
  ])('ekran %s: %s', (areaId, metricId, testId) => {
    const container = renderArea(areaId, areas({ [metricId]: NO_TAG }));

    expect(byId(container, testId)).toHaveTextContent('—');
    expect(container.querySelectorAll('[class*="grayscale-"]')).toHaveLength(1);
  });

  test('faza bez odczytu gasi paski asymetrii całej grupy (średnia z zerem byłaby fałszywa)', () => {
    const container = renderArea(POWER, areas({ 'trafostacja-1-l2n': NO_TAG }));

    expect(container.querySelector('[data-testid="phase-bar-trafostacja-1-l1n"]')).toBeNull();
    expect(byId(container, 'phase-bar-trafostacja-1-prad-l1')).toBeInTheDocument();
  });
});

describe('suma mocy', () => {
  const TOTAL = 'overview-metric-tile-total-active-power';
  const kw = (value: number): Partial<Metric> => ({ value });

  test('brak jednego odczytu: suma pozostałych, wyraźnie oznaczona jako niepełna', () => {
    const container = renderOverview(
      areas({ 'trafostacja-1-active': kw(100), 'trafostacja-2-active': { ...NO_TAG, value: 77 }, 'trafostacja-3-active': kw(50) })
    );

    expect(byId(container, TOTAL)).toHaveTextContent('150');
    expect(byId(container, TOTAL)).toHaveTextContent('Suma niepełna: 2 z 3');
  });

  test('brak wszystkich odczytów: "—", nie 0', () => {
    const container = renderOverview(
      areas({ 'trafostacja-1-active': NO_TAG, 'trafostacja-2-active': NO_TAG, 'trafostacja-3-active': NO_TAG })
    );

    expect(byId(container, TOTAL)).toHaveTextContent('—');
  });

  test('wartość ujemna jest widoczna na kaflu, więc składniki zgadzają się z sumą', () => {
    const container = renderOverview(
      areas({ 'trafostacja-1-active': kw(100), 'trafostacja-2-active': kw(0), 'trafostacja-3-active': kw(-35) })
    );

    expect(byId(container, 'overview-metric-tile-trafostacja-3-active')).toHaveTextContent('-35.0');
    expect(byId(container, TOTAL)).toHaveTextContent('65');
    expect(byId(container, TOTAL)).toHaveTextContent('Sumaryczne zużycie');
  });
});

describe('jedna metryka trwale nieczytelna przy działającym PLC', () => {
  test('trzyma wartość przez okno wstrzymania, potem sama przechodzi w "—"', () => {
    const container = renderOverview(areas({ 'chlodnia-1-temp': { lastFreshAt: NOW - 1000 } }));
    const temp = byId(container, 'overview-metric-tile-chlodnia-1-temp');
    expect(temp).not.toHaveTextContent('—');

    act(() => {
      vi.advanceTimersByTime(STALE_HOLD_MS);
    });

    expect(temp).toHaveTextContent('—');
  });

  test('Sprężarkownia: świeżo utracony PLC trzyma wartości, choć drugi nie działa od dawna', () => {
    const old = NOW - 60 * 60_000;
    const data = areas(
      Object.fromEntries(
        AREAS.find((a) => a.id === 'sprezarkownia')!.metrics.map((m) => [
          m.id,
          { online: false, lastFreshAt: m.id.includes('bebn') ? NOW - 1000 : old },
        ])
      )
    ).map((a) => (a.id === 'sprezarkownia' ? { ...a, isOnline: false, lastFreshAt: old } : a));

    const container = renderArea('sprezarkownia', data);

    expect(byId(container, 'metric-card-sprezarkownia-magazyn-aluminium-cisnienie-zbiornik')).toHaveTextContent('—');
    expect(byId(container, 'metric-card-sprezarkownia-magazyn-bebnow-cisnienie-zbiornik')).not.toHaveTextContent('—');
  });
});

describe('Sprężarkownia: brak ciśnienia nie gasi sprężarek', () => {
  test('jedyny odczyt sekcji bez tagu, sprężarki mają żywe dane', () => {
    const container = renderArea('sprezarkownia', areas({ 'sprezarkownia-magazyn-aluminium-cisnienie-zbiornik': NO_TAG }));

    expect(byId(container, 'device-tile-aluminium-1').className).not.toMatch(GREY);
    expect(byId(container, 'device-tile-aluminium-1')).not.toHaveTextContent('brak danych');
  });
});

describe('urządzenia bez danych: stan nieznany', () => {
  const RUNNING: Patch = Object.fromEntries(
    AREAS.flatMap((a) => a.metrics)
      .filter((m) => m.id.endsWith('-praca'))
      .map((m) => [m.id, { value: 1 }])
  );
  const LOST: Partial<AreaSnapshot> = { isOnline: false, lastFreshAt: NOW - 3 * 60 * 60_000 };

  test('Chłodnia 3 h po utracie PLC: brak zieleni, "— z 5 pracuje", pusty zbiornik', () => {
    const container = renderArea('chlodnia-1', areas(RUNNING, LOST));

    expect(byId(container, 'device-group-summary-pompy')).toHaveTextContent('— z 5 pracuje');
    expect(container.querySelectorAll('.bg-emerald-500')).toHaveLength(0);
    expect(byId(container, 'device-tile-pompa-1')).toHaveTextContent('Praca: brak danych');
    expect(byId(container, 'overview-tank-fill-tank-level-chlodnia-1-level').style.height).toBe('0%');
  });

  test('Sprężarkownia po utracie PLC: "— z 2 pracuje"', () => {
    const container = renderArea('sprezarkownia', areas(RUNNING, LOST));

    expect(byId(container, 'compressor-group-summary-magazyn-bebnow')).toHaveTextContent('— z 2 pracuje');
    expect(container.querySelectorAll('.bg-emerald-500')).toHaveLength(0);
  });

  test('baner "Chłodnia wyłączona" znika, gdy danych już nie ma', () => {
    const STOPPED = Object.fromEntries(Object.keys(RUNNING).map((id) => [id, { value: 0 }]));

    expect(renderArea('chlodnia-1', areas(STOPPED)).textContent).toContain('Chłodnia wyłączona');
    expect(renderArea('chlodnia-1', areas(STOPPED, LOST)).textContent).not.toContain('Chłodnia wyłączona');
  });

  test('jedna pompa bez tagu: nie jest liczona jako stojąca', () => {
    const container = renderArea('chlodnia-1', areas({ ...RUNNING, 'chlodnia-1-pompa-3-praca': NO_TAG }));

    expect(byId(container, 'device-group-summary-pompy')).toHaveTextContent('4 z 5 pracuje, 1 bez danych');
    expect(byId(container, 'device-tile-pompa-3')).toHaveTextContent('Praca: brak danych');
    expect(byId(container, 'device-tile-pompa-3')).toHaveTextContent('Awaria: nie');
  });

  test('bit awarii bez tagu to "brak danych", nie "nie"', () => {
    const container = renderArea('chlodnia-1', areas({ ...RUNNING, 'chlodnia-1-v101-awaria': NO_TAG }));

    expect(byId(container, 'device-tile-v101')).toHaveTextContent('Awaria: brak danych');
    expect(byId(container, 'device-tile-v101')).toHaveTextContent('Praca: tak');
  });
});
