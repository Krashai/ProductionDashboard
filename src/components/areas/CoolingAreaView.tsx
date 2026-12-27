import { DeviceStatusTile } from '@/components/DeviceStatusTile';
import { OverviewMetricTile } from '@/components/OverviewMetricTile';
import { OverviewTankTile } from '@/components/OverviewTankTile';
import { PUMP_GROUP_ID, deriveDeviceGroupStatuses, isCoolingShutdown, runningSummary } from '@/lib/device-status';
import { areaDataState, isReadingMissing } from '@/lib/staleness';
import { cn } from '@/lib/utils';
import type { AreaDefinition } from '@/lib/areas';
import type { AreaSnapshot } from '@/lib/types';

interface CoolingAreaViewProps {
  area: AreaSnapshot;
  definition: AreaDefinition;
  /** Czas klienta do oceny wieku danych; patrz `AreaView`. */
  now?: number;
}

// Tailwind skanuje źródła statycznie — klasy muszą istnieć dosłownie (ten
// sam wzorzec co `SECTION_GRID_CLASSES` w CompressorAreaView.tsx). Liczba
// pomp obiegowych różni się per chłodnia — 1 (Chłodnia 3), 4 (Chłodnia 2),
// 5 (Chłodnia 1, zgłoszenie użytkownika: było widać tylko 3 — patrz komentarz
// przy wierszu pomp niżej) — stąd mapa zamiast jednej stałej liczby kolumn.
const PUMP_ROW_GRID_CLASSES: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
};

/**
 * Ekran szczegółowy Chłodni 1/2/3 — dotychczasowe 3 metryki analogowe
 * (temperatura/ciśnienie/poziom) razem z kaflami urządzeń (sprężarki/
 * agregaty/pompy, PRACA+AWARIA). Chłodnia 1 ma dodatkową grupę "Agregaty",
 * której Chłodnia 2/3 nie mają — `definition.deviceGroups` steruje tym
 * różnicowaniem, więc ten komponent zostaje jeden dla wszystkich trzech.
 */
export function CoolingAreaView({ area, definition, now = Date.now() }: CoolingAreaViewProps) {
  // Szarość i "—" dopiero po oknie wstrzymania (`unavailable`), nie od razu
  // po `isOnline: false` — w oknie kafle trzymają ostatnie wartości.
  const offline = areaDataState(area, now) === 'unavailable';
  const tempMetric = area.metrics.find((m) => m.id === `${definition.id}-temp`);
  const pressureMetric = area.metrics.find((m) => m.id === `${definition.id}-pressure`);
  const levelMetric = area.metrics.find((m) => m.id === `${definition.id}-level`);

  const groupStatuses = deriveDeviceGroupStatuses(definition.deviceGroups, area.metrics, offline, now);
  const isShutdown = isCoolingShutdown(definition, area.metrics);

  return (
    <div className="flex flex-col h-full gap-3 2xl:gap-6">
      {/* Baner mówi o stanie bieżącym, więc bez danych znika — tak samo jak
       * etykieta "Chłodnia wyłączona" na ekranie głównym. */}
      {isShutdown && !offline && (
        <div
          data-testid="cooling-shutdown-banner"
          className="shrink-0 rounded-2xl border border-slate-200 bg-slate-50 py-1.5 2xl:py-3 text-center"
        >
          <p className="font-black text-slate-500 uppercase tracking-[0.3em] text-[10px] 2xl:text-sm">
            Chłodnia wyłączona — pompy obiegowe nie pracują
          </p>
        </div>
      )}

      {/* Układ dwukolumnowy (decyzja użytkownika, sierpień 2026): parametry
       * wody dostają stałą kolumnę po prawej — 3 karty na pełną wysokość
       * zamiast ciasnego rzędu `compact` u góry — a urządzenia dostają całą
       * pozostałą wysokość ekranu po lewej, więc kafle mogą być realnie
       * większe niż w poprzedniej wersji (3 metryki nie zabierają już
       * osobnego poziomego pasa nad siatką urządzeń). */}
      {/* Wiersz pomp obiegowych używa CSS grid (`fillRow` na DeviceStatusTile,
       * `PUMP_ROW_GRID_CLASSES` niżej) zamiast `flex flex-wrap` ze stałą
       * szerokością kafla — grid o tylu kolumnach, ile jest pomp, gwarantuje
       * JEDEN wiersz niezależnie od ich liczby. Poprzednia wersja liczyła
       * piksele "na sztywno" dla dokładnie 5 kafli i przy węższym oknie
       * (kolumna urządzeń węższa niż ~1920px zakładał budżet) zawijała się —
       * `<main>` w Wallboard.tsx ma `overflow-hidden` (kiosk, brak scrolla),
       * więc zawinięty 5. kafel po prostu znikał pod dolną krawędzią ekranu
       * (zgłoszenie użytkownika, wrzesień 2026: "Chłodnia 1 ma 5 pomp, nie
       * trzy"). Sprężarki/Agregaty (zawsze 2 urządzenia) zostają przy
       * dawnym, wąskim `flex flex-wrap` — nie ma ryzyka przepełnienia rzędu
       * przy stałej liczbie 2. */}
      <div className="flex-1 min-h-0 grid grid-cols-[1fr_20rem] xl:grid-cols-[1fr_23rem] 2xl:grid-cols-[1fr_30rem] gap-4 2xl:gap-8">
        {groupStatuses.length > 0 ? (
          <div className="min-h-0 flex flex-col justify-around gap-3 2xl:gap-6">
            {groupStatuses.map((group) => (
              <section key={group.id} className="flex flex-col items-start gap-2 2xl:gap-4">
                <div className="shrink-0 flex items-center gap-2 2xl:gap-3">
                  <p className="font-black text-slate-500 uppercase tracking-[0.3em] text-[10px] 2xl:text-sm">
                    {group.label}
                  </p>
                  <span
                    data-testid={`device-group-summary-${group.id}`}
                    className={cn(
                      'rounded-full border px-2 py-0.5 2xl:px-3 2xl:py-1 text-[9px] 2xl:text-xs font-black uppercase tracking-widest',
                      group.devices.some((d) => d.fault)
                        ? 'border-rose-200 bg-rose-50 text-rose-600 animate-alarm-flash motion-reduce:animate-none'
                        : 'border-slate-200 bg-slate-50 text-slate-500'
                    )}
                  >
                    {runningSummary(group.devices)}
                  </span>
                </div>
                {group.note && (
                  // Informacja kioskowa, NIE alarmowa (np. "sprężarki w
                  // trakcie podłączania do systemu" — Chłodnia 2) — reużywa
                  // języka wizualnego banera "Chłodnia wyłączona" (rounded,
                  // border-slate-200/bg-slate-50/text-slate-500), ale
                  // wizualnie podrzędna wobec nagłówka grupy, nie na całą
                  // szerokość ekranu.
                  <p
                    data-testid={`device-group-note-${group.id}`}
                    className="shrink-0 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 2xl:px-3 2xl:py-1 text-[9px] 2xl:text-xs font-bold text-slate-500 normal-case tracking-normal"
                  >
                    {group.note}
                  </p>
                )}
                <div
                  className={cn(
                    group.id === PUMP_GROUP_ID
                      ? cn(
                          'grid w-full gap-3 2xl:gap-6',
                          PUMP_ROW_GRID_CLASSES[group.devices.length] ?? 'grid-cols-1'
                        )
                      : 'flex flex-wrap justify-start gap-3 2xl:gap-6'
                  )}
                >
                  {group.devices.map((device) => (
                    <DeviceStatusTile
                      key={device.id}
                      testId={`device-tile-${device.id}`}
                      label={device.label}
                      running={device.running}
                      fault={device.fault}
                      offline={device.offline}
                      runningUnknown={device.runningUnknown}
                      faultUnknown={device.faultUnknown}
                      secondaryUnknown={device.secondaryUnknown}
                      secondaryValue={device.secondaryValue}
                      secondaryUnit={device.secondaryUnit ?? ''}
                      secondaryDecimals={device.secondaryDecimals ?? 1}
                      // Wyrównanie wysokości kafli TYLKO wewnątrz grup, które
                      // faktycznie mają choć jedno urządzenie z dodatkową
                      // wartością liczbową (np. "Pompy obiegowe": Pompa 1 ma
                      // Hz, 2-5 nie) — patrz komentarz w DeviceStatusTile.tsx.
                      reserveSecondaryRow={group.devices.some((d) => d.secondaryValue !== null)}
                      fillRow={group.id === PUMP_GROUP_ID}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          // Obszary bez deviceGroups (nie powinno się zdarzyć dla 'cooling',
          // ale AreaDefinition.deviceGroups jest opcjonalne) — pusta lewa
          // kolumna zamiast pustego div-a bez treści.
          <div />
        )}

        {/* Karty parametrów wody reużywają dosłownie te same komponenty co
         * ekran główny (`OverviewMetricTile`/`OverviewTankTile`) — spójny
         * wygląd w całej aplikacji, zamiast osobnego stylu karuzeli
         * (`MetricCard`/`TankLevelBar`, zaokrąglenie `rounded-[2.5rem]`,
         * wyśrodkowana treść). Dodatkowa korzyść: wewnętrzny layout tych
         * kafli (`flex-1 justify-between`, wypełnienie poziomu jako warstwa
         * tła całej karty) skaluje się płynnie do dowolnej wysokości bez
         * sztywnych `h-*`, więc równy podział `flex-1` na trzy karty
         * wystarcza — bez wcześniejszego hacka z nierównymi proporcjami. */}
        <div className="min-h-0 flex flex-col gap-3 2xl:gap-6">
          {tempMetric && (
            <OverviewMetricTile
              className={cn('flex-1 min-h-0', isShutdown && 'opacity-60')}
              testId={`metric-card-${tempMetric.id}`}
              label={tempMetric.label}
              value={tempMetric.value}
              unit={tempMetric.unit}
              decimals={tempMetric.decimals}
              alarm={isShutdown ? false : tempMetric.alarm}
              offline={offline || isReadingMissing(tempMetric, now)}
              size="lg"
            />
          )}
          {pressureMetric && (
            <OverviewMetricTile
              className={cn('flex-1 min-h-0', isShutdown && 'opacity-60')}
              testId={`metric-card-${pressureMetric.id}`}
              label={pressureMetric.label}
              value={pressureMetric.value}
              unit={pressureMetric.unit}
              decimals={pressureMetric.decimals}
              alarm={isShutdown ? false : pressureMetric.alarm}
              offline={offline || isReadingMissing(pressureMetric, now)}
              size="lg"
            />
          )}
          {levelMetric && (
            // Warunek z notatek dotyczy wyłącznie temp/ciśnienia — poziom
            // zbiornika NIE wycisza się, gdy chłodnia jest wyłączona (to
            // fizyczny stan zbiornika, niezależny od pracy pomp obiegowych).
            <OverviewTankTile
              className="flex-1 min-h-0"
              testId={`tank-level-${levelMetric.id}`}
              valueCm={levelMetric.value}
              maxCm={definition.maxCm ?? 100}
              alarm={levelMetric.alarm}
              offline={offline || isReadingMissing(levelMetric, now)}
              size="lg"
            />
          )}
        </div>
      </div>
    </div>
  );
}
