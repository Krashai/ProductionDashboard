import { isReadingMissing } from '@/lib/staleness';
import type { AreaDefinition, DeviceDefinition, DeviceGroupDefinition } from '@/lib/areas';
import type { Metric } from '@/lib/types';

// Grupa pomp obiegowych steruje warunkiem "chłodnia wyłączona" — id musi być
// zgodne z `pumpGroupSpec()` w `src/lib/areas.ts`. Wyeksportowany (nie lokalny
// do jednego komponentu), bo `isCoolingShutdown`/`coolingSuppressedAlarmMetricIds`
// poniżej muszą go znać, a korzystają z niego zarówno `CoolingAreaView.tsx`
// (żeby wyciszyć kartę) jak i `AlarmBar.tsx` (żeby wyciszyć globalny pasek
// alarmów o ten sam warunek — patrz komentarz przy tych funkcjach).
export const PUMP_GROUP_ID = 'pompy';

export interface DeviceStatus {
  id: string;
  label: string;
  running: boolean;
  fault: boolean;
  /** `null` gdy urządzenie nie ma dodatkowej wartości liczbowej (np. Hz VFD
   * pompy, "poziom pracy" sprężarki Darpin) — odróżnia to od "0 zmierzone".
   * Zgeneralizowane z dawnego `frequencyHz` po dodaniu Chłodni 3 (Darpin ma
   * bezjednostkową wartość "poziom pracy", nie częstotliwość). */
  secondaryValue: number | null;
  /** Jednostka `secondaryValue` (np. "Hz"), `null` gdy `secondaryValue` też
   * `null`. Pusty string jest poprawną, jawną wartością (Darpin: "poziom
   * pracy" nie ma jednostki) — to NIE to samo co `null`. */
  secondaryUnit: string | null;
  /** Miejsca po przecinku `secondaryValue` (np. Hz: 1, "poziom pracy" Darpin:
   * 0 — to liczba całkowita, "2.0" wyglądałoby na kiosku jak pomiar, nie
   * dyskretny poziom pracy). `null` gdy `secondaryValue` też `null`. */
  secondaryDecimals: number | null;
  offline: boolean;
  /** Dany bit/wartość ma metrykę, ale bez odczytu (brak tagu albo tag
   * nieczytelny dłużej niż okno wstrzymania) — `running: false` znaczy wtedy
   * "nie wiadomo", nie "stoi". Przy `offline` nieznane jest wszystko. */
  runningUnknown: boolean;
  faultUnknown: boolean;
  secondaryUnknown: boolean;
}

export interface DeviceGroupStatus {
  id: string;
  label: string;
  devices: DeviceStatus[];
  /** Przekazane 1:1 z `DeviceGroupDefinition.note` — patrz jej komentarz. */
  note?: string;
}

function findMetric(metrics: Metric[], id: string | undefined): Metric | undefined {
  if (!id) return undefined;
  return metrics.find((m) => m.id === id);
}

/** Awaria = flaga `alarm` metryki AWARIA z backendu, NIE `value === 1`.
 * Od 2026-09 poziom awarii jest konfigurowalny (TRUE albo FALSE wzbudza
 * alarm, `BoolAlarmRule`), a sygnał bez reguły dostaje w backendzie domyślne
 * "alarm przy TRUE". Kafel, pasek alarmów i kropka w navbarze czytają więc tę
 * samą flagę i nie mogą się rozjechać.
 *
 * `device.metricIds.awaria` bywa nieobecne (Darpin, Chłodnia 3 — brak bitu
 * awarii w PLC), pojedynczym id (większość urządzeń), albo tablicą id
 * (Rhoss, Chłodnia 3 — "alarm sterowania" + "alarm pompy") — kafel ma jedną
 * kropkę Awaria, więc wiele bitów OR-uje się w jeden `fault: boolean`
 * (dowolny bit w alarmie → fault=true), mimo że każdy bit nadal istnieje osobno w
 * `area.metrics`/pasku alarmów. */
function resolveFault(metrics: Metric[], awaria: string | string[] | undefined): boolean {
  if (!awaria) return false;
  const ids = Array.isArray(awaria) ? awaria : [awaria];
  return ids.some((id) => findMetric(metrics, id)?.alarm === true);
}

/** PRACA/AWARIA płyną przez ten sam kanał co metryki analogowe — Tag typu
 * BOOL dekoduje się do liczby 0/1, więc "running"/"fault" to po prostu
 * `value === 1` na metryce PRACA; `fault` to flaga alarmu metryki AWARIA
 * (`resolveFault` powyżej — patrz jej komentarz).
 *
 * Ten kontrakt jest EGZEKWOWANY, nie tylko opisany: `int(get_bool(...))` w
 * `backend/app/plc/decode.py` (funkcja `decode_tag_value`, gałąź BOOL), a
 * pilnuje go test `test_bool_decodes_to_int_not_python_bool`. Wcześniej ten
 * komentarz opisywał kontrakt, którego nikt nie realizował — snap7 zwracał
 * pythonowego boola, na drut szło `true`, a `true === 1` to w JS `false`.
 * Jeśli zmieniasz typ wartości po stronie PLC, zacznij od tamtego testu. */
export function deriveDeviceStatus(
  device: DeviceDefinition,
  metrics: Metric[],
  areaOffline: boolean,
  now: number = Date.now()
): DeviceStatus {
  const isUnknown = (metric: Metric | undefined) => metric !== undefined && isReadingMissing(metric, now);
  const pracaMetric = findMetric(metrics, device.metricIds.praca);
  const secondaryMetric = findMetric(metrics, device.metricIds.secondary);

  const awariaIds = [device.metricIds.awaria ?? []].flat();

  return {
    id: device.id,
    label: device.label,
    running: pracaMetric?.value === 1,
    fault: resolveFault(metrics, device.metricIds.awaria),
    secondaryValue: secondaryMetric ? secondaryMetric.value : null,
    secondaryUnit: secondaryMetric ? secondaryMetric.unit : null,
    secondaryDecimals: secondaryMetric ? secondaryMetric.decimals : null,
    offline: areaOffline,
    runningUnknown: isUnknown(pracaMetric),
    faultUnknown: awariaIds.some((id) => isUnknown(findMetric(metrics, id))),
    secondaryUnknown: isUnknown(secondaryMetric),
  };
}

export function deriveDeviceGroupStatuses(
  groups: DeviceGroupDefinition[] | undefined,
  metrics: Metric[],
  areaOffline: boolean,
  now: number = Date.now()
): DeviceGroupStatus[] {
  if (!groups) return [];
  return groups.map((group) => ({
    id: group.id,
    label: group.label,
    devices: group.devices.map((device) => deriveDeviceStatus(device, metrics, areaOffline, now)),
    note: group.note,
  }));
}

/** Podsumowanie grupy ("3 z 5 pracuje"). Liczy tylko urządzenia o znanym
 * stanie: bez danych nie wolno podać ani "5 z 5", ani "0 z 5". */
export function runningSummary(devices: DeviceStatus[]): string {
  const known = devices.filter((device) => !device.offline && !device.runningUnknown);
  if (known.length === 0) return `— z ${devices.length} pracuje`;

  const summary = `${known.filter((device) => device.running).length} z ${devices.length} pracuje`;
  const unknownCount = devices.length - known.length;
  return unknownCount === 0 ? summary : `${summary}, ${unknownCount} bez danych`;
}

export type CoolingOperationalState = 'running' | 'shutdown';

/**
 * Warunek z notatek (Dane szczegółowe/Chłodnia {1,2,3}.md): jeśli pompy
 * obiegowe są wyłączone, chłodnia jest "wyłączona" — brak alarmów
 * temperatury/ciśnienia. Pusta lista pomp (grupa jeszcze nie skonfigurowana)
 * świadomie rozstrzyga się do `'running'` — nigdy nie oznaczaj chłodni jako
 * wyłączonej tylko dlatego, że nie znaleziono żadnej pompy. Funkcja widzi tylko
 * `running`; to, czy bity PRACA w ogóle mają tagi, sprawdza `isCoolingShutdown`.
 */
export function deriveCoolingOperationalState(pumpDevices: DeviceStatus[]): CoolingOperationalState {
  if (pumpDevices.length === 0) return 'running';
  return pumpDevices.some((pump) => pump.running) ? 'running' : 'shutdown';
}

/**
 * Czy dana chłodnia jest "wyłączona" — jedyne, autorytatywne miejsce liczące
 * ten warunek z surowych `metrics`. Wcześniej `CoolingAreaView.tsx` liczył to
 * lokalnie, a `AlarmBar.tsx` w ogóle o tym nie wiedział — efekt: karta chłodni
 * poprawnie ukrywała alarm temperatury/ciśnienia dla wyłączonej chłodni, ale
 * globalny pasek alarmów u dołu ekranu (widoczny niezależnie od tego, który
 * obszar akurat pokazuje karuzela) nadal pulsował chipem dla tej samej
 * metryki — sprzeczny sygnał dla operatora. Jedna funkcja, trzech
 * konsumentów (ekran główny, karta chłodni, pasek alarmów), zero duplikacji.
 *
 * Wyłączona = KAŻDY bit PRACA pomp obiegowych ma tag (`Metric.hasTag`) ORAZ
 * żadna pompa nie pracuje. Pompa bez tagu (backend: `value: null`, mapper: 0)
 * wygląda jak stojąca, ale to brak wiedzy, nie dowód — mogła pracować — więc
 * gdy choć jeden PRACA nie ma tagu (albo metryki w ogóle brak w danych),
 * warunek NIE zachodzi: żadnej etykiety, żadnego wyciszania alarmów.
 * Celowo ostrożnie: lepiej pokazać alarm przy chłodni, która faktycznie stoi,
 * niż ukryć go przy takiej, która pracuje.
 */
export function isCoolingShutdown(definition: AreaDefinition, metrics: Metric[]): boolean {
  if (definition.type !== 'cooling') return false;
  const pumpGroup = definition.deviceGroups?.find((g) => g.id === PUMP_GROUP_ID);
  if (!pumpGroup) return false;
  const allPumpsHaveTag = pumpGroup.devices.every(
    (device) => findMetric(metrics, device.metricIds.praca)?.hasTag === true
  );
  if (!allPumpsHaveTag) return false;
  const pumpDevices = deriveDeviceGroupStatuses([pumpGroup], metrics, false)[0].devices;
  return deriveCoolingOperationalState(pumpDevices) === 'shutdown';
}

/**
 * Id metryk, których alarm ma być zignorowany, gdy chłodnia jest wyłączona —
 * z notatek: warunek dotyczy WYŁĄCZNIE temperatury/ciśnienia, NIE poziomu
 * zbiornika (to fizyczny stan zbiornika, niezależny od pracy pomp). Zwraca
 * pusty zbiór dla obszarów innych niż 'cooling' albo gdy chłodnia pracuje.
 */
export function coolingSuppressedAlarmMetricIds(
  definition: AreaDefinition,
  metrics: Metric[]
): ReadonlySet<string> {
  if (!isCoolingShutdown(definition, metrics)) return new Set();
  return new Set([`${definition.id}-temp`, `${definition.id}-pressure`]);
}
