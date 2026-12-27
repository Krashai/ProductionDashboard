import { cn } from '@/lib/utils';

/**
 * Wspólna logika kolorystyki stanu (alarm/offline) dla kafli nowego layoutu
 * overview (decyzja #27, makieta `przykładLayoutuGłównegoEkranu.png`) —
 * używana przez OverviewMetricTile i OverviewTankTile, żeby reguły alarm/
 * offline (decyzja #16 + istniejący wzorzec offline) nie duplikowały się w
 * dwóch komponentach o innym kształcie karty.
 *
 * Wizualnie: biała karta + `border-slate-200` (DesignGuideline.md §5 "Karta
 * elementu listy/linii"), zamiast poprzedniego płaskiego `bg-slate-200`.
 * Alarm koloruje border na rose i włącza `animate-alarm-flash` — cała karta
 * migocze na czerwono (decyzja użytkownika, sierpień 2026: poprzedni
 * `animate-pulse-subtle` cyklował tylko opacity obramowania 0.2↔0.5, za mało
 * widoczne z dystansu kioskowego, operator miał tego nie zauważać) — kolor
 * wypełnienia karty w spoczynku pozostaje biały, akcent niesie boczny pasek
 * (patrz `overviewAccentBarClasses`).
 */
export function overviewCardStateClasses(alarm: boolean, offline: boolean, inactive = false): string {
  return overviewCardClassesForState(resolveOverviewTileState(alarm, offline, inactive));
}

/** Jak `overviewCardStateClasses`, ale dla stanu już rozstrzygniętego przez
 * `resolveOverviewTileState` — kafel, który i tak go potrzebuje do paska/
 * poświaty/tekstu, nie rozstrzyga go drugi raz. */
export function overviewCardClassesForState(state: OverviewTileState): string {
  return cn(
    // `bg-slate-50` tylko dla nieaktywnego kafla — jedyna różnica tła względem
    // białej karty; `cn` (twMerge) i tak zostawia jedno `bg-*`.
    state.inactive ? 'bg-slate-50' : 'bg-white',
    'border',
    state.alarm ? 'border-rose-200 animate-alarm-flash motion-reduce:animate-none' : 'border-slate-200',
    state.offline && 'grayscale-[0.5] opacity-75'
  );
}

export interface OverviewTileState {
  alarm: boolean;
  offline: boolean;
  inactive: boolean;
}

/**
 * Stan "nieaktywny" (`inactive`, decyzja użytkownika, listopad 2026): kafel
 * temperatury/ciśnienia wyłączonej chłodni — wartość nadal widoczna (to nie
 * "brak danych"), ale bez alarmu i przygaszona. Jedyne miejsce, które rozstrzyga
 * kolizje stanów, żeby kafel i jego klasy nigdy się nie rozjechały:
 * - `inactive` wygasza alarm (wyłączona chłodnia nie miga na czerwono),
 * - `offline` unieważnia `inactive` — brak wiarygodnych danych ("—", szarość)
 *   ma pierwszeństwo, a alarm działa wtedy jak dotąd.
 */
export function resolveOverviewTileState(alarm: boolean, offline: boolean, inactive: boolean): OverviewTileState {
  const isInactive = inactive && !offline;
  return { alarm: alarm && !isInactive, offline, inactive: isInactive };
}

/**
 * Kolory tekstu kafla metryki. Nieaktywny: wartość `slate-500` zamiast
 * `slate-900` (wyraźnie "zgaszona" obok aktywnych kafli, a kontrast na
 * `bg-slate-50` ~4.5:1 — `slate-400` dawał ~2.45:1, za mało z dystansu
 * kioskowego); jednostka i etykieta już były `slate-500`. Przyjmuje stan po
 * `resolveOverviewTileState` — offline zostaje poza tym helperem, bo pokazuje
 * własne "—".
 */
export function overviewTileTextClasses(state: OverviewTileState): { value: string; unit: string; label: string } {
  return {
    value: state.inactive ? 'text-slate-500' : 'text-slate-900',
    unit: 'text-slate-500',
    label: 'text-slate-500',
  };
}

// Poświata paska statusu po lewej stronie karty — rgba() skopiowane wprost z
// DesignGuideline.md §1/§5, nie generowane przez klasy Tailwind.
const ALARM_GLOW_SHADOW = 'shadow-[2px_0_20px_rgba(225,29,72,0.3)]';

/**
 * Ujednolicenie kolorystyki (decyzja użytkownika, sierpień 2026): jedyny
 * kolor, który kiedykolwiek coś sygnalizuje, to rose przy alarmie. Dawne
 * kolorowanie paska per kategoria metryki (°C→blue, bar→emerald, kW→amber,
 * `metric-color.ts`) zostało usunięte — dla operatora na hali nie niosło
 * żadnej dodatkowej informacji ponad jednostkę widoczną obok liczby, tylko
 * sprawiało wrażenie przypadkowej "tęczy" kafli. W stanie normalnym pasek/
 * poświata są całkowicie niewidoczne.
 *
 * `z-20` — na `OverviewTankTile` pasek musi zostać widoczny ponad pełno-
 * kaflowym wypełnieniem poziomu (patrz `OverviewTankTile.tsx`), które ma
 * niższy `z-0`.
 */
export function overviewAccentBarClasses(alarm: boolean): string {
  return cn('absolute left-0 top-0 bottom-0 z-20 w-1.5 xl:w-2', alarm ? 'bg-rose-500' : 'bg-transparent');
}

/** Cień "glow" — tylko w stanie alarmu (patrz komentarz przy `overviewAccentBarClasses`). */
export function overviewAccentGlowShadow(alarm: boolean): string {
  return alarm ? ALARM_GLOW_SHADOW : '';
}

/**
 * Świadomy, udokumentowany wyjątek od zasady "tylko rose kiedykolwiek
 * sygnalizuje coś" (patrz komentarz przy `overviewAccentBarClasses`) —
 * zaakceptowany przez użytkownika przy projektowaniu kafli urządzeń
 * (Chłodnia 1/2/3, sierpień 2026). Operator musi jednym rzutem oka
 * odróżnić "urządzenie pracuje" od "urządzenie stoi", więc PRACA dostaje
 * osobny, stały (bez migania) kolor — emerald. AWARIA zostaje jedynym
 * stanem, który miga (`overviewCardStateClasses`/`animate-alarm-flash`).
 */
export function deviceRunningDotClasses(running: boolean, unknown = false): string {
  return cn('rounded-full', unknown ? UNKNOWN_DOT_CLASSES : running ? 'bg-emerald-500' : 'bg-slate-300');
}

/** Stan nieznany (brak danych): pusta obwódka zamiast wypełnionej kropki —
 * wypełniona szara znaczy "stoi"/"bez awarii", czyli potwierdzony odczyt. */
const UNKNOWN_DOT_CLASSES = 'border-2 2xl:border-[3px] border-dashed border-slate-400';

/** Kropka AWARIA. Miga samą przezroczystością (`animate-alarm-dot`):
 * `animate-alarm-flash` animuje tło kafla i nadpisywało czerwień kropki.
 * Ostatni znany alarm wygrywa z "nieznany" — tak samo jak na kaflach metryk. */
export function deviceFaultDotClasses(fault: boolean, unknown = false): string {
  return cn(
    'rounded-full',
    fault
      ? 'bg-rose-500 animate-alarm-dot motion-reduce:animate-none'
      : unknown
        ? UNKNOWN_DOT_CLASSES
        : 'bg-slate-300'
  );
}

/**
 * Pasek akcentu kafla urządzenia (decyzja użytkownika, sierpień 2026):
 * rozszerzenie wyjątku z `deviceRunningDotClasses` na pasek boczny kafla —
 * PRACA dostaje emerald (stały, bez migania — to stan normalny, nie alarm),
 * AWARIA zachowuje rose+`animate-alarm-flash` z pierwszeństwem nad PRACA
 * (urządzenie może migać AWARIA niezależnie od bitu PRACA — nie są
 * fizycznie wykluczające się w danych PLC). Bez żadnego stanu — neutralny
 * `bg-slate-300` (audyt UX, sierpień 2026 — poprzednio całkowicie
 * przezroczysty pasek był nieodróżnialny od "brak danych/nieznany stan" i
 * łamał heurystykę Nielsena "visibility of system status"; ten sam szary co
 * `deviceRunningDotClasses` w stanie spoczynku, więc kafel ma jeden spójny
 * język 3 kolorów: emerald = praca, slate-300 = stop/OK, rose = awaria).
 * Świadomie osobna funkcja od `overviewAccentBarClasses` (ta zostaje
 * generyczna, tylko alarm/brak, używana przez OverviewMetricTile/
 * OverviewTankTile) — DeviceStatusTile jest jedynym kaflem z trzecim,
 * pozytywnym stanem koloru paska. `unknown` (brak danych) — pasek przezroczysty,
 * bo każdy z trzech kolorów oznacza potwierdzony stan.
 */
export function deviceAccentBarClasses(running: boolean, fault: boolean, unknown = false): string {
  return cn(
    'absolute left-0 top-0 bottom-0 z-20 w-1.5 xl:w-2 transition-colors duration-500',
    fault ? 'bg-rose-500' : unknown ? 'bg-transparent' : running ? 'bg-emerald-500' : 'bg-slate-300'
  );
}
