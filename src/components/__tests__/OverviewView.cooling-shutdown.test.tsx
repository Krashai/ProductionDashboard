import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { OverviewView } from '@/components/OverviewView';
import { useAreasData, type ConnectionStatus } from '@/hooks/useAreasData';
import { AREAS } from '@/lib/areas';
import { mapAreasPayload, markAllOffline } from '@/lib/backend/mapPayload';
import type { BackendMetric, BackendStateUpdate } from '@/lib/backend/payload';
import { generateSnapshot } from '@/lib/mock/generateSnapshot';
import { STALE_HOLD_MS } from '@/lib/staleness';
import type { AreaSnapshot, Metric } from '@/lib/types';

// useAreasData mockowany — prawdziwy mock stream losuje PRACA pomp, a testy
// muszą deterministycznie ustawiać stan każdej pompy.
vi.mock('@/hooks/useAreasData', () => ({
  useAreasData: vi.fn(),
}));

// `Counter` animuje przez rAF, które w jsdom nie odpala synchronicznie (patrz
// MetricCard.test.tsx) — bez mocka asercje widziałyby tylko stan startowy.
vi.mock('@/components/Counter', () => ({
  Counter: ({ value, decimals = 1 }: { value: number; decimals?: number }) => <>{value.toFixed(decimals)}</>,
}));

const mockedUseAreasData = vi.mocked(useAreasData);

const NOW = new Date('2026-11-14T10:00:00.000Z').getTime();
const GREY = /grayscale-\[0\.5\]/;
const SHUTDOWN_LABEL = 'Chłodnia wyłączona';
const BADGE_ID = (areaId: string) => `overview-cooling-shutdown-${areaId}`;

const COOLING_IDS = ['chlodnia-1', 'chlodnia-2', 'chlodnia-3'];

/** Bazowy zestaw: wszystko online i świeże, wszystkie pompy pracują
 * (`random: () => 0.5` < 0.9 daje PRACA=1), bez alarmów. */
function liveAreas(): AreaSnapshot[] {
  return AREAS.map((area) => {
    const snapshot = generateSnapshot(area, { random: () => 0.5, now: () => new Date(NOW) });
    return {
      ...snapshot,
      metrics: snapshot.metrics.map((metric) => ({ ...metric, alarm: false, online: true })),
    };
  });
}

function patchArea(areas: AreaSnapshot[], areaId: string, patch: Partial<AreaSnapshot>): AreaSnapshot[] {
  return areas.map((area) => (area.id === areaId ? { ...area, ...patch } : area));
}

function patchMetrics(
  areas: AreaSnapshot[],
  areaId: string,
  predicate: (metric: Metric) => boolean,
  patch: Partial<Metric>
): AreaSnapshot[] {
  return areas.map((area) =>
    area.id === areaId
      ? { ...area, metrics: area.metrics.map((m) => (predicate(m) ? { ...m, ...patch } : m)) }
      : area
  );
}

const isPumpPraca = (areaId: string) => (m: Metric) => new RegExp(`^${areaId}-pompa-\\d+-praca$`).test(m.id);

/** Wszystkie pompy obiegowe danej chłodni stoją (PRACA=0). */
function shutDown(areas: AreaSnapshot[], areaId: string): AreaSnapshot[] {
  return patchMetrics(areas, areaId, isPumpPraca(areaId), { value: 0 });
}

/** Pompy bez tagu PRACA: backend wysyła `value: null`, mapper robi z tego 0,
 * `hasTag: false` — bez niego wyglądałyby jak wyłączone. */
function unwirePumps(areas: AreaSnapshot[], areaId: string, only?: string[]): AreaSnapshot[] {
  return patchMetrics(
    areas,
    areaId,
    (m) => isPumpPraca(areaId)(m) && (only === undefined || only.includes(m.id)),
    { value: 0, hasTag: false }
  );
}

const chipId = (areaId: string, metricId: string) => `alarm-chip-${areaId}-${metricId}`;

function alarmOn(areas: AreaSnapshot[], metricId: string, areaId: string): AreaSnapshot[] {
  return patchMetrics(areas, areaId, (m) => m.id === metricId, { alarm: true });
}

function mockData(areas: AreaSnapshot[], status: ConnectionStatus = 'live') {
  mockedUseAreasData.mockReturnValue({ areas, status, lastEventAt: new Date(NOW) });
}

/** Wartość metryki z fixture'a w postaci, w jakiej kafel ją wyświetla —
 * zamiast zahardkodowanych "5.0"/"7.00" zależnych od generatora mocka. */
function displayedValue(areas: AreaSnapshot[], areaId: string, metricId: string): string {
  const metric = areas.find((a) => a.id === areaId)?.metrics.find((m) => m.id === metricId);
  if (!metric) throw new Error(`Brak metryki ${metricId}`);
  return metric.value.toFixed(metric.decimals);
}

function byTestId(container: HTMLElement, testId: string): HTMLElement {
  const element = container.querySelector(`[data-testid="${testId}"]`);
  if (!element) throw new Error(`Brak elementu ${testId}`);
  return element as HTMLElement;
}

const tempTile = (c: HTMLElement, areaId: string) => byTestId(c, `overview-metric-tile-${areaId}-temp`);
const pressureTile = (c: HTMLElement, areaId: string) => byTestId(c, `overview-metric-tile-${areaId}-pressure`);
const levelTile = (c: HTMLElement, areaId: string) => byTestId(c, `overview-tank-tile-${areaId}-level`);
const levelFill = (c: HTMLElement, areaId: string) =>
  byTestId(c, `overview-tank-fill-overview-tank-tile-${areaId}-level`);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mockData(liveAreas());
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('OverviewView — Chłodnia wyłączona (wszystkie pompy obiegowe stoją)', () => {
  function shutdownChlodnia1WithAlarms(): AreaSnapshot[] {
    let areas = shutDown(liveAreas(), 'chlodnia-1');
    areas = alarmOn(areas, 'chlodnia-1-temp', 'chlodnia-1');
    areas = alarmOn(areas, 'chlodnia-1-pressure', 'chlodnia-1');
    return areas;
  }

  test('kafle temperatury i ciśnienia nie alarmują, mimo alarm=true z backendu', () => {
    mockData(shutdownChlodnia1WithAlarms());

    const { container } = render(<OverviewView />);

    for (const tile of [tempTile(container, 'chlodnia-1'), pressureTile(container, 'chlodnia-1')]) {
      expect(tile).not.toHaveClass('animate-alarm-flash');
      expect(tile.className).not.toMatch(/rose/);
      expect(tile.querySelector('[aria-hidden="true"]')?.className).not.toMatch(/bg-rose/);
    }
  });

  test('kafle temperatury i ciśnienia są wyszarzone (nieaktywne), ale pokazują prawdziwą wartość', () => {
    const areas = shutdownChlodnia1WithAlarms();
    mockData(areas);

    const { container } = render(<OverviewView />);

    const temp = tempTile(container, 'chlodnia-1');
    const pressure = pressureTile(container, 'chlodnia-1');
    for (const tile of [temp, pressure]) {
      expect(tile.className).toMatch(/bg-slate-50/);
      expect(tile.className).not.toMatch(/bg-white/);
      // Nieaktywny to nie offline: brak szarości offline i brak "—".
      expect(tile.className).not.toMatch(GREY);
      expect(tile.textContent).not.toContain('—');
    }
    expect(temp.textContent).toContain(displayedValue(areas, 'chlodnia-1', 'chlodnia-1-temp'));
    expect(pressure.textContent).toContain(displayedValue(areas, 'chlodnia-1', 'chlodnia-1-pressure'));
  });

  test('pokazuje etykietę "Chłodnia wyłączona" przy nagłówku tej chłodni, w jednym rzędzie z jej nazwą', () => {
    mockData(shutDown(liveAreas(), 'chlodnia-1'));

    const { container } = render(<OverviewView />);

    const badge = byTestId(container, BADGE_ID('chlodnia-1'));
    expect(badge).toHaveTextContent(SHUTDOWN_LABEL);
    const heading = screen.getByRole('heading', { name: 'Chłodnia 1' });
    expect(badge.parentElement).toBe(heading.parentElement);
    // Etykieta nie wchodzi do samego <h2> (nazwa dostępna nagłówka bez zmian).
    expect(heading).not.toContainElement(badge);
    expect(heading.closest('section')).toContainElement(badge);
  });

  test('etykieta pojawia się tylko przy wyłączonej chłodni — sąsiednie chłodnie jej nie mają', () => {
    mockData(shutDown(liveAreas(), 'chlodnia-1'));

    const { container } = render(<OverviewView />);

    expect(screen.getAllByText(SHUTDOWN_LABEL)).toHaveLength(1);
    expect(container.querySelector(`[data-testid="${BADGE_ID('chlodnia-2')}"]`)).not.toBeInTheDocument();
    expect(container.querySelector(`[data-testid="${BADGE_ID('chlodnia-3')}"]`)).not.toBeInTheDocument();
  });

  test('wyłączenie jednej chłodni nie rusza kafli sąsiedniej: jej alarm miga normalnie', () => {
    mockData(alarmOn(shutDown(liveAreas(), 'chlodnia-1'), 'chlodnia-2-temp', 'chlodnia-2'));

    const { container } = render(<OverviewView />);

    const neighbour = tempTile(container, 'chlodnia-2');
    expect(neighbour).toHaveClass('animate-alarm-flash');
    expect(neighbour.className).toMatch(/bg-white/);
    expect(neighbour.className).not.toMatch(/bg-slate-50/);
  });

  test('etykieta jest neutralna i stała: bg-slate-600 + biały tekst, bez rose/czerwieni, bez migania', () => {
    mockData(shutDown(liveAreas(), 'chlodnia-1'));

    const { container } = render(<OverviewView />);

    const badge = byTestId(container, BADGE_ID('chlodnia-1'));
    expect(badge).toHaveClass('bg-slate-600', 'text-white');
    expect(badge.className).not.toMatch(/rose|red/);
    expect(badge.className).not.toMatch(/animate-/);
    // Ikona jest dekoracją — nie wchodzi do nazwy dostępnej.
    expect(badge.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(badge.textContent?.trim()).toBe(SHUTDOWN_LABEL);
  });

  // Wysokość/szerokość mierzone Playwrightem (jsdom nie ma layoutu): rząd
  // nagłówka z etykietą ma identyczną wysokość jak bez niej (36/42/46 px) w
  // oknach 800–2560 px. Test pilnuje klas, od których to zależy.
  test('etykieta nie powiększa rzędu nagłówka: bez zawijania, line-height wyzerowany na każdym progu, mniejsza w narrow:', () => {
    mockData(shutDown(liveAreas(), 'chlodnia-1'));

    const { container } = render(<OverviewView />);

    const badge = byTestId(container, BADGE_ID('chlodnia-1'));
    const row = badge.parentElement as HTMLElement;
    // Rząd nagłówka zostaje jednorzędowym flexem — etykieta nie jest nowym wierszem.
    expect(row.className).toMatch(/(^|\s)flex(\s|$)/);
    expect(row.className).not.toMatch(/flex-wrap|flex-col/);
    // `xl:text-base`/`2xl:text-xl` niosą własny line-height i bez powtórzonego
    // `leading-none` nadpisują bazowe — etykieta rosła do 40/48 px (regresja).
    expect(badge.className).toMatch(/(^|\s)leading-none(\s|$)/);
    expect(badge.className).toMatch(/(^|\s)xl:leading-none(\s|$)/);
    expect(badge.className).toMatch(/(^|\s)2xl:leading-none(\s|$)/);
    // Nigdy nie zawija się do drugiej linii i nie jest ściskana przez nazwę.
    expect(badge).toHaveClass('whitespace-nowrap', 'shrink-0');
    // Okno obok drugiego okna: mniejsza etykieta, bez ikony — mieści się obok nazwy.
    expect(badge.className).toMatch(/(^|\s)narrow:text-/);
    expect(badge.querySelector('svg')?.getAttribute('class')).toMatch(/narrow:hidden/);
  });

  test('kafel poziomu zbiornika zostaje niebieski i niezmieniony (bez wyszarzenia)', () => {
    const areas = shutDown(liveAreas(), 'chlodnia-1');
    mockData(areas);

    const { container } = render(<OverviewView />);

    const tank = levelTile(container, 'chlodnia-1');
    expect(tank.className).toMatch(/bg-white/);
    expect(tank.className).not.toMatch(/bg-slate-50|grayscale/);
    expect(tank).not.toHaveClass('animate-alarm-flash');
    expect(levelFill(container, 'chlodnia-1').className).toMatch(/bg-blue-400/);
    // Poziom zaokrąglany do pełnych cm (jak w OverviewTankTile), nie "—".
    expect(tank.textContent).toContain(
      String(Math.round(areas.find((a) => a.id === 'chlodnia-1')!.metrics.find((m) => m.id === 'chlodnia-1-level')!.value))
    );
  });

  test('alarm poziomu zbiornika działa jak dotąd, także przy wyłączonej chłodni', () => {
    mockData(alarmOn(shutDown(liveAreas(), 'chlodnia-1'), 'chlodnia-1-level', 'chlodnia-1'));

    const { container } = render(<OverviewView />);

    const tank = levelTile(container, 'chlodnia-1');
    expect(tank).toHaveClass('animate-alarm-flash');
    expect(levelFill(container, 'chlodnia-1').className).toMatch(/bg-rose-400/);
    expect(tank.className).not.toMatch(/bg-slate-50/);
  });

  test('Chłodnia 3 (jedna pompa): pompa stoi → etykieta i nieaktywne kafle tylko w jej sekcji', () => {
    mockData(alarmOn(shutDown(liveAreas(), 'chlodnia-3'), 'chlodnia-3-temp', 'chlodnia-3'));

    const { container } = render(<OverviewView />);

    expect(byTestId(container, BADGE_ID('chlodnia-3'))).toHaveTextContent(SHUTDOWN_LABEL);
    expect(screen.getAllByText(SHUTDOWN_LABEL)).toHaveLength(1);
    const temp = tempTile(container, 'chlodnia-3');
    expect(temp).not.toHaveClass('animate-alarm-flash');
    expect(temp.className).toMatch(/bg-slate-50/);
    expect(tempTile(container, 'chlodnia-1').className).toMatch(/bg-white/);
  });

  test('Chłodnia 3 (jedna pompa): pompa pracuje → brak etykiety, alarm jak dotąd', () => {
    mockData(alarmOn(liveAreas(), 'chlodnia-3-temp', 'chlodnia-3'));

    const { container } = render(<OverviewView />);

    expect(container.querySelector(`[data-testid="${BADGE_ID('chlodnia-3')}"]`)).not.toBeInTheDocument();
    expect(tempTile(container, 'chlodnia-3')).toHaveClass('animate-alarm-flash');
  });

  test('wszystkie trzy chłodnie wyłączone: etykieta przy każdej z nich', () => {
    let areas = liveAreas();
    for (const id of COOLING_IDS) areas = shutDown(areas, id);
    mockData(areas);

    const { container } = render(<OverviewView />);

    for (const id of COOLING_IDS) {
      expect(byTestId(container, BADGE_ID(id))).toHaveTextContent(SHUTDOWN_LABEL);
    }
    expect(screen.getAllByText(SHUTDOWN_LABEL)).toHaveLength(3);
  });
});

describe('OverviewView — praca częściowa i powrót pomp', () => {
  test('jedna z pięciu pomp pracuje: brak etykiety, alarmy temperatury/ciśnienia jak dotąd', () => {
    let areas = shutDown(liveAreas(), 'chlodnia-1');
    areas = patchMetrics(areas, 'chlodnia-1', (m) => m.id === 'chlodnia-1-pompa-3-praca', { value: 1 });
    areas = alarmOn(alarmOn(areas, 'chlodnia-1-temp', 'chlodnia-1'), 'chlodnia-1-pressure', 'chlodnia-1');
    mockData(areas);

    const { container } = render(<OverviewView />);

    expect(container.querySelector(`[data-testid="${BADGE_ID('chlodnia-1')}"]`)).not.toBeInTheDocument();
    expect(screen.queryByText(SHUTDOWN_LABEL)).not.toBeInTheDocument();
    for (const tile of [tempTile(container, 'chlodnia-1'), pressureTile(container, 'chlodnia-1')]) {
      expect(tile).toHaveClass('animate-alarm-flash');
      expect(tile.className).toMatch(/border-rose-200/);
      expect(tile.className).toMatch(/bg-white/);
    }
  });

  test('wszystkie pompy pracują: nic się nie zmienia względem dotychczasowego ekranu', () => {
    const { container } = render(<OverviewView />);

    expect(screen.queryByText(SHUTDOWN_LABEL)).not.toBeInTheDocument();
    for (const id of COOLING_IDS) {
      expect(tempTile(container, id).className).toMatch(/bg-white/);
      expect(pressureTile(container, id).className).toMatch(/bg-white/);
    }
  });

  test('po powrocie pompy wszystko wraca natychmiast: bez opóźnienia i histerezy', () => {
    const stopped = alarmOn(shutDown(liveAreas(), 'chlodnia-1'), 'chlodnia-1-temp', 'chlodnia-1');
    mockData(stopped);
    const { container, rerender } = render(<OverviewView />);
    expect(screen.getByText(SHUTDOWN_LABEL)).toBeInTheDocument();
    expect(tempTile(container, 'chlodnia-1')).not.toHaveClass('animate-alarm-flash');

    // Jedna pompa wraca — ta sama ramka czasu, żadne timery nie upływają.
    mockData(
      patchMetrics(stopped, 'chlodnia-1', (m) => m.id === 'chlodnia-1-pompa-1-praca', { value: 1 })
    );
    rerender(<OverviewView />);

    expect(screen.queryByText(SHUTDOWN_LABEL)).not.toBeInTheDocument();
    const temp = tempTile(container, 'chlodnia-1');
    expect(temp).toHaveClass('animate-alarm-flash');
    expect(temp.className).toMatch(/bg-white/);
  });

  test('pompy znów stają: etykieta wraca natychmiast', () => {
    mockData(liveAreas());
    const { container, rerender } = render(<OverviewView />);
    expect(screen.queryByText(SHUTDOWN_LABEL)).not.toBeInTheDocument();

    mockData(shutDown(liveAreas(), 'chlodnia-2'));
    rerender(<OverviewView />);

    expect(byTestId(container, BADGE_ID('chlodnia-2'))).toHaveTextContent(SHUTDOWN_LABEL);
  });
});

describe('OverviewView — Chłodnia wyłączona vs brak danych', () => {
  test('obszar niedostępny (offline po oknie wstrzymania): wygląd offline wygrywa, bez etykiety', () => {
    mockData(
      patchArea(shutDown(liveAreas(), 'chlodnia-1'), 'chlodnia-1', {
        isOnline: false,
        lastFreshAt: NOW - STALE_HOLD_MS - 60_000,
      })
    );

    const { container } = render(<OverviewView />);

    expect(screen.queryByText(SHUTDOWN_LABEL)).not.toBeInTheDocument();
    expect(container.querySelector(`[data-testid="${BADGE_ID('chlodnia-1')}"]`)).not.toBeInTheDocument();
    const temp = tempTile(container, 'chlodnia-1');
    expect(temp.className).toMatch(GREY);
    expect(temp.className).not.toMatch(/bg-slate-50/);
    expect(temp.textContent).toContain('—');
    expect(pressureTile(container, 'chlodnia-1').textContent).toContain('—');
    expect(levelTile(container, 'chlodnia-1').textContent).toContain('—');
  });

  test('obszar, który nigdy nie miał danych (lastFreshAt=null): zera z mappera to nie "chłodnia wyłączona"', () => {
    const zeroed = liveAreas().map((area) =>
      area.id === 'chlodnia-1'
        ? {
            ...area,
            isOnline: false,
            lastFreshAt: null,
            metrics: area.metrics.map((m) => ({ ...m, value: 0, online: false })),
          }
        : area
    );
    mockData(zeroed);

    const { container } = render(<OverviewView />);

    expect(screen.queryByText(SHUTDOWN_LABEL)).not.toBeInTheDocument();
    expect(tempTile(container, 'chlodnia-1').textContent).toContain('—');
  });

  test('w oknie wstrzymania (offline od 30 s) ekran trzyma ostatni stan, więc etykieta zostaje', () => {
    const areas = patchArea(shutDown(liveAreas(), 'chlodnia-1'), 'chlodnia-1', {
      isOnline: false,
      lastFreshAt: NOW - 30_000,
    });
    mockData(areas);

    const { container } = render(<OverviewView />);

    expect(byTestId(container, BADGE_ID('chlodnia-1'))).toHaveTextContent(SHUTDOWN_LABEL);
    const temp = tempTile(container, 'chlodnia-1');
    expect(temp.className).toMatch(/bg-slate-50/);
    expect(temp.className).not.toMatch(GREY);
    expect(temp.textContent).not.toContain('—');
    expect(temp.textContent).toContain(displayedValue(areas, 'chlodnia-1', 'chlodnia-1-temp'));
  });

  test('w oknie wstrzymania + alarm + wyłączona: etykieta jest, kafle temp/ciśnienia nie alarmują', () => {
    let areas = shutDown(liveAreas(), 'chlodnia-1');
    areas = alarmOn(alarmOn(areas, 'chlodnia-1-temp', 'chlodnia-1'), 'chlodnia-1-pressure', 'chlodnia-1');
    mockData(patchArea(areas, 'chlodnia-1', { isOnline: false, lastFreshAt: NOW - 30_000 }));

    const { container } = render(<OverviewView />);

    expect(byTestId(container, BADGE_ID('chlodnia-1'))).toHaveTextContent(SHUTDOWN_LABEL);
    for (const tile of [tempTile(container, 'chlodnia-1'), pressureTile(container, 'chlodnia-1')]) {
      expect(tile).not.toHaveClass('animate-alarm-flash');
      expect(tile.className).not.toMatch(/rose/);
      expect(tile.className).toMatch(/bg-slate-50/);
    }
  });

  // Po oknie wstrzymania dane są niewiarygodne: wygląd offline, żadnej
  // etykiety i żadnego wyciszania. Kafel zachowuje się dokładnie jak przed
  // dodaniem "Chłodni wyłączonej" — offline NIE gasi alarmu, więc dostaje
  // jednocześnie szarość/"—" i miganie rose (`resolveOverviewTileState`).
  test('obszar niedostępny + alarm + wyłączona: bez etykiety, kafel jak dotąd (offline "—" i nadal alarm)', () => {
    let areas = shutDown(liveAreas(), 'chlodnia-1');
    areas = alarmOn(alarmOn(areas, 'chlodnia-1-temp', 'chlodnia-1'), 'chlodnia-1-pressure', 'chlodnia-1');
    mockData(patchArea(areas, 'chlodnia-1', { isOnline: false, lastFreshAt: NOW - STALE_HOLD_MS - 1 }));

    const { container } = render(<OverviewView />);

    expect(screen.queryByText(SHUTDOWN_LABEL)).not.toBeInTheDocument();
    for (const tile of [tempTile(container, 'chlodnia-1'), pressureTile(container, 'chlodnia-1')]) {
      expect(tile.className).toMatch(GREY);
      expect(tile.className).toMatch(/bg-white/);
      expect(tile.className).not.toMatch(/bg-slate-50/);
      expect(tile.textContent).toContain('—');
      expect(tile).toHaveClass('animate-alarm-flash');
      expect(tile.className).toMatch(/border-rose-200/);
    }
  });

  test('przed pierwszą ramką (brak snapshotów): żadnej etykiety', () => {
    mockData([], 'connecting');

    const { container } = render(<OverviewView />);

    expect(screen.queryByText(SHUTDOWN_LABEL)).not.toBeInTheDocument();
    expect(container.querySelector('[data-testid^="overview-cooling-shutdown-"]')).not.toBeInTheDocument();
    // Nagłówki sekcji nadal są — nic nie rozpycha rzędu przed pierwszą ramką.
    expect(screen.getByRole('heading', { name: 'Chłodnia 1' })).toBeInTheDocument();
  });

  test('inny obszar niedostępny nie wpływa na etykietę wyłączonej chłodni', () => {
    mockData(
      patchArea(shutDown(liveAreas(), 'chlodnia-2'), 'energia-elektryczna', {
        isOnline: false,
        lastFreshAt: NOW - 10 * STALE_HOLD_MS,
      })
    );

    const { container } = render(<OverviewView />);

    expect(byTestId(container, BADGE_ID('chlodnia-2'))).toHaveTextContent(SHUTDOWN_LABEL);
  });
});

// Pompy bez tagu PRACA (backend: `value: null`, mapper: 0, `hasTag: false`) nie
// dowodzą, że chłodnia stoi — nieznana pompa mogła pracować. Wtedy nic nie jest
// wyciszane ani szarzone, a etykiety nie ma.
describe('OverviewView — niepodłączone tagi PRACA pomp (hasTag)', () => {
  function shutdownWithAlarms(areaId: string): AreaSnapshot[] {
    let areas = shutDown(liveAreas(), areaId);
    areas = alarmOn(areas, `${areaId}-temp`, areaId);
    return alarmOn(areas, `${areaId}-pressure`, areaId);
  }

  test('wszystkie pompy podłączone i stoją: etykieta jest, a chipy temp/ciśnienie w AlarmBar wyciszone', () => {
    mockData(shutdownWithAlarms('chlodnia-1'));

    const { container } = render(<OverviewView />);

    expect(byTestId(container, BADGE_ID('chlodnia-1'))).toHaveTextContent(SHUTDOWN_LABEL);
    expect(screen.queryByTestId(chipId('chlodnia-1', 'chlodnia-1-temp'))).not.toBeInTheDocument();
    expect(screen.queryByTestId(chipId('chlodnia-1', 'chlodnia-1-pressure'))).not.toBeInTheDocument();
  });

  test('wszystkie pompy stoją, ale jeden PRACA bez tagu: brak etykiety, alarmy na kaflach i w AlarmBar', () => {
    mockData(unwirePumps(shutdownWithAlarms('chlodnia-1'), 'chlodnia-1', ['chlodnia-1-pompa-3-praca']));

    const { container } = render(<OverviewView />);

    expect(screen.queryByText(SHUTDOWN_LABEL)).not.toBeInTheDocument();
    for (const tile of [tempTile(container, 'chlodnia-1'), pressureTile(container, 'chlodnia-1')]) {
      expect(tile).toHaveClass('animate-alarm-flash');
      expect(tile.className).toMatch(/bg-white/);
      expect(tile.className).not.toMatch(/bg-slate-50/);
    }
    expect(screen.getByTestId(chipId('chlodnia-1', 'chlodnia-1-temp'))).toBeInTheDocument();
    expect(screen.getByTestId(chipId('chlodnia-1', 'chlodnia-1-pressure'))).toBeInTheDocument();
  });

  test('żaden PRACA pomp nie ma tagu: brak etykiety, alarmy jak dotąd', () => {
    mockData(unwirePumps(shutdownWithAlarms('chlodnia-2'), 'chlodnia-2'));

    const { container } = render(<OverviewView />);

    expect(screen.queryByText(SHUTDOWN_LABEL)).not.toBeInTheDocument();
    expect(tempTile(container, 'chlodnia-2')).toHaveClass('animate-alarm-flash');
    expect(pressureTile(container, 'chlodnia-2')).toHaveClass('animate-alarm-flash');
    expect(screen.getByTestId(chipId('chlodnia-2', 'chlodnia-2-temp'))).toBeInTheDocument();
  });

  test('Chłodnia 3 (jedna pompa) bez tagu PRACA: brak etykiety', () => {
    mockData(unwirePumps(shutDown(liveAreas(), 'chlodnia-3'), 'chlodnia-3'));

    render(<OverviewView />);

    expect(screen.queryByText(SHUTDOWN_LABEL)).not.toBeInTheDocument();
  });

  test('niepodłączone pompy jednej chłodni nie wpływają na etykietę drugiej', () => {
    mockData(unwirePumps(shutDown(shutDown(liveAreas(), 'chlodnia-1'), 'chlodnia-2'), 'chlodnia-1'));

    const { container } = render(<OverviewView />);

    expect(container.querySelector(`[data-testid="${BADGE_ID('chlodnia-1')}"]`)).not.toBeInTheDocument();
    expect(byTestId(container, BADGE_ID('chlodnia-2'))).toHaveTextContent(SHUTDOWN_LABEL);
  });
});

// Ścieżka z prawdziwym mapperem (`mapAreasPayload`): w oknie wstrzymania po
// utracie danych wszystkie `online` metryk spadają do false — etykieta ma
// zachować ostatni znany stan, a NIE pojawić się/zniknąć z tego powodu.
describe('OverviewView — okno wstrzymania z danymi z mappera (hasTag przeżywa utratę danych)', () => {
  const RECEIVED_AT = NOW - 30_000;

  /** Ramka backendu dla wszystkich obszarów: pompy stoją, `unwired` bez tagu. */
  function frame(areaOnline: boolean, unwired: string[] = []): BackendStateUpdate {
    return {
      type: 'STATE_UPDATE',
      timestamp: new Date(NOW).toISOString(),
      areas: AREAS.map((def) => ({
        area_id: def.id,
        area_name: def.name,
        online: areaOnline,
        alarms: [],
        metrics: Object.fromEntries(
          def.metrics.map((m): [string, BackendMetric] => {
            const noTag = unwired.includes(m.id);
            return [
              m.id,
              {
                label: m.label,
                unit: m.unit,
                decimals: m.decimals,
                value: noTag || !areaOnline ? null : 0,
                alarm: false,
                alarm_description: null,
                online: areaOnline && !noTag,
              },
            ];
          })
        ),
      })),
    };
  }

  const allPumps = ['chlodnia-1', 'chlodnia-2', 'chlodnia-3'].flatMap((id) =>
    Array.from({ length: id === 'chlodnia-1' ? 5 : id === 'chlodnia-2' ? 4 : 1 }, (_, i) => `${id}-pompa-${i + 1}-praca`)
  );

  test('utrata całego WS: pompy podłączone i stoją → etykieta zostaje w oknie wstrzymania', () => {
    const online = mapAreasPayload(frame(true), [], { receivedAt: RECEIVED_AT });
    mockData(markAllOffline(online), 'offline');

    const { container } = render(<OverviewView />);

    expect(byTestId(container, BADGE_ID('chlodnia-1'))).toHaveTextContent(SHUTDOWN_LABEL);
    expect(tempTile(container, 'chlodnia-1').className).not.toMatch(GREY);
  });

  test('offline\'owa ramka PLC (area.online=false): pompy podłączone i stoją → etykieta zostaje', () => {
    const online = mapAreasPayload(frame(true), [], { receivedAt: RECEIVED_AT });
    mockData(mapAreasPayload(frame(false), online, { receivedAt: NOW - 1000 }));

    const { container } = render(<OverviewView />);

    expect(byTestId(container, BADGE_ID('chlodnia-2'))).toHaveTextContent(SHUTDOWN_LABEL);
  });

  test('pompy bez tagów: utrata danych nie wywołuje etykiety (online=false wszędzie nic nie dowodzi)', () => {
    const online = mapAreasPayload(frame(true, allPumps), [], { receivedAt: RECEIVED_AT });
    mockData(markAllOffline(online), 'offline');

    const { container, rerender } = render(<OverviewView />);
    expect(screen.queryByText(SHUTDOWN_LABEL)).not.toBeInTheDocument();

    mockData(mapAreasPayload(frame(false), online, { receivedAt: NOW - 1000 }));
    rerender(<OverviewView />);
    expect(container.querySelector('[data-testid^="overview-cooling-shutdown-"]')).not.toBeInTheDocument();
  });

  test('pierwsza ramka od razu offline (zera z mappera): brak etykiety, mimo świeżego lastFreshAt', () => {
    const areas = mapAreasPayload(frame(false), [], { receivedAt: RECEIVED_AT }).map((a) => ({
      ...a,
      lastFreshAt: NOW - 1000,
    }));
    mockData(areas, 'offline');

    render(<OverviewView />);

    expect(screen.queryByText(SHUTDOWN_LABEL)).not.toBeInTheDocument();
  });
});
