import { describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DeviceStatusTile } from '@/components/DeviceStatusTile';

// Patrz uzasadnienie w MetricCard.test.tsx — rAF nie odpala synchronicznie w jsdom.
vi.mock('@/components/Counter', () => ({
  Counter: ({ value, decimals = 1 }: { value: number; decimals?: number }) => (
    <>{value.toFixed(decimals)}</>
  ),
}));

describe('DeviceStatusTile', () => {
  test('renderuje etykietę urządzenia', () => {
    render(<DeviceStatusTile label="V101" running={false} fault={false} />);
    expect(screen.getByText('V101')).toBeInTheDocument();
  });

  test('running=true: kropka PRACA jest emerald', () => {
    const { getByTestId } = render(<DeviceStatusTile label="V101" running={true} fault={false} />);
    expect(getByTestId('device-running-dot').className).toMatch(/bg-emerald-500/);
  });

  test('running=false: kropka PRACA jest szara', () => {
    const { getByTestId } = render(<DeviceStatusTile label="V101" running={false} fault={false} />);
    expect(getByTestId('device-running-dot').className).toMatch(/bg-slate-300/);
  });

  test('fault=true: kropka AWARIA jest rose i miga samą przezroczystością (animate-alarm-dot)', () => {
    const { getByTestId, container } = render(<DeviceStatusTile label="V101" running={false} fault={true} />);
    expect(getByTestId('device-fault-dot').className).toMatch(/bg-rose-500/);
    expect(getByTestId('device-fault-dot').className).toMatch(/animate-alarm-dot/);
    // Cały kafel dostaje akcent/poświatę rose, tak jak MetricCard w alarmie.
    expect(container.firstChild).toHaveClass('shadow-[2px_0_20px_rgba(225,29,72,0.3)]');
  });

  test('fault=false: kropka AWARIA jest szara i nie miga', () => {
    const { getByTestId } = render(<DeviceStatusTile label="V101" running={true} fault={false} />);
    expect(getByTestId('device-fault-dot').className).toMatch(/bg-slate-300/);
    expect(getByTestId('device-fault-dot').className).not.toMatch(/animate-alarm-dot/);
  });

  // WCAG 1.4.1 (audyt review, sierpień 2026): stan PRACA/AWARIA nie może być
  // sygnalizowany wyłącznie kolorem kropki — czytnik ekranu musi dostać
  // tekstowy odpowiednik, inaczej "Praca"/"Awaria" jako statyczne etykiety są
  // bez znaczenia niezależnie od faktycznego stanu urządzenia.
  test('kropki PRACA/AWARIA są aria-hidden, stan dostępny tylko przez tekst sr-only', () => {
    const { getByTestId } = render(<DeviceStatusTile label="V101" running={true} fault={false} />);
    expect(getByTestId('device-running-dot')).toHaveAttribute('aria-hidden', 'true');
    expect(getByTestId('device-fault-dot')).toHaveAttribute('aria-hidden', 'true');
  });

  test('running=true/fault=false: tekst sr-only ogłasza "Praca: tak" i "Awaria: nie"', () => {
    const { getByTestId } = render(<DeviceStatusTile label="V101" running={true} fault={false} />);
    expect(getByTestId('device-running-status')).toHaveTextContent('Praca: tak');
    expect(getByTestId('device-fault-status')).toHaveTextContent('Awaria: nie');
  });

  test('running=false/fault=true: tekst sr-only ogłasza "Praca: nie" i "Awaria: tak"', () => {
    const { getByTestId } = render(<DeviceStatusTile label="V101" running={false} fault={true} />);
    expect(getByTestId('device-running-status')).toHaveTextContent('Praca: nie');
    expect(getByTestId('device-fault-status')).toHaveTextContent('Awaria: tak');
  });

  test('offline=true: kafel jest grayscale/przezroczysty', () => {
    const { container } = render(<DeviceStatusTile label="V101" running={true} fault={false} offline />);
    expect(container.firstChild).toHaveClass('grayscale-[0.5]');
    expect(container.firstChild).toHaveClass('opacity-75');
  });

  test('offline=true: praca i awaria to stan nieznany, nie ostatnia znana zieleń', () => {
    const { getByTestId } = render(<DeviceStatusTile label="V101" running={true} fault={false} offline />);
    expect(getByTestId('device-running-dot').className).not.toMatch(/bg-emerald|bg-slate-300/);
    expect(getByTestId('device-accent-bar').className).toMatch(/bg-transparent/);
    expect(getByTestId('device-running-status')).toHaveTextContent('Praca: brak danych');
    expect(getByTestId('device-fault-status')).toHaveTextContent('Awaria: brak danych');
  });

  test('secondaryValue=null, reserveSecondaryRow=false (domyślnie): nie renderuje wiersza wcale', () => {
    render(<DeviceStatusTile label="V101" running={true} fault={false} />);
    expect(screen.queryByTestId('device-secondary-row')).not.toBeInTheDocument();
  });

  test('secondaryValue=null, reserveSecondaryRow=true: wiersz zostaje w DOM (rezerwuje wysokość), ale jest niewidoczny', () => {
    const { getByTestId } = render(
      <DeviceStatusTile label="Pompa 2" running={true} fault={false} reserveSecondaryRow />
    );
    const secondaryRow = getByTestId('device-secondary-row');
    expect(secondaryRow).toBeInTheDocument();
    expect(secondaryRow).toHaveClass('invisible');
    expect(secondaryRow).toHaveAttribute('aria-hidden', 'true');
  });

  test('secondaryValue podane z jednostką Hz: renderuje wartość z jednostką, wiersz jest widoczny', () => {
    const { getByTestId } = render(
      <DeviceStatusTile label="Pompa 1" running={true} fault={false} secondaryValue={42.5} secondaryUnit="Hz" />
    );
    expect(screen.getByText('42.5')).toBeInTheDocument();
    expect(screen.getByText('Hz')).toBeInTheDocument();
    const secondaryRow = getByTestId('device-secondary-row');
    expect(secondaryRow).not.toHaveClass('invisible');
    expect(secondaryRow).not.toHaveAttribute('aria-hidden');
    // Herc to "Hz", nie "HZ" — asercja po klasie, bo `text-transform` nie
    // zmienia treści DOM (patrz analogiczny test w OverviewMetricTile.test).
    expect(screen.getByText('Hz').className).not.toMatch(/uppercase|lowercase|capitalize/);
  });

  test('secondaryValue podane + offline: pokazuje "—" zamiast wartości', () => {
    render(<DeviceStatusTile label="Pompa 1" running={false} fault={false} secondaryValue={42.5} secondaryUnit="Hz" offline />);
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.queryByText('42.5')).not.toBeInTheDocument();
  });

  // Chłodnia 3 (wrzesień 2026): Darpin — "poziom pracy" bez jednostki, liczba
  // całkowita (secondaryDecimals=0, tak jak realnie dostarcza CoolingAreaView
  // z `device.secondaryDecimals`) — inaczej dyskretny poziom pracy wyglądałby
  // na kiosku jak pomiar analogowy ("2.0").
  test('secondaryUnit="" (falsy): renderuje wartość BEZ elementu jednostki (brak osieroconej spacji/pustego <span>)', () => {
    const { getByTestId } = render(
      <DeviceStatusTile
        label="Darpin"
        running={true}
        fault={false}
        secondaryValue={2}
        secondaryUnit=""
        secondaryDecimals={0}
      />
    );
    const secondaryRow = getByTestId('device-secondary-row');
    expect(secondaryRow).toHaveTextContent('2');
    expect(secondaryRow).not.toHaveTextContent('2.0');
    // Dokładnie jeden potomek — wartość; brak drugiego elementu na jednostkę.
    expect(secondaryRow.children).toHaveLength(1);
  });

  test('secondaryDecimals domyślnie 1 (zgodność wsteczna z Hz), jawne 0 obcina miejsca po przecinku', () => {
    const { rerender, getByTestId } = render(
      <DeviceStatusTile label="Pompa 1" running={true} fault={false} secondaryValue={42} secondaryUnit="Hz" />
    );
    expect(getByTestId('device-secondary-row')).toHaveTextContent('42.0');

    rerender(
      <DeviceStatusTile
        label="Darpin"
        running={true}
        fault={false}
        secondaryValue={2}
        secondaryUnit=""
        secondaryDecimals={0}
      />
    );
    expect(getByTestId('device-secondary-row')).toHaveTextContent('2');
  });

  describe('pasek akcentu (deviceAccentBarClasses)', () => {
    test('running=true, fault=false: pasek jest emerald', () => {
      const { getByTestId } = render(<DeviceStatusTile label="V101" running={true} fault={false} />);
      expect(getByTestId('device-accent-bar').className).toMatch(/bg-emerald-500/);
    });

    test('running=false, fault=false: pasek jest neutralny (slate)', () => {
      const { getByTestId } = render(<DeviceStatusTile label="V101" running={false} fault={false} />);
      const bar = getByTestId('device-accent-bar').className;
      expect(bar).toMatch(/bg-slate-300/);
      expect(bar).not.toMatch(/bg-emerald-500/);
      expect(bar).not.toMatch(/bg-rose-500/);
    });

    test('fault=true ma pierwszeństwo nad running: pasek jest rose, nie emerald', () => {
      const { getByTestId } = render(<DeviceStatusTile label="V101" running={true} fault={true} />);
      const bar = getByTestId('device-accent-bar').className;
      expect(bar).toMatch(/bg-rose-500/);
      expect(bar).not.toMatch(/bg-emerald-500/);
    });
  });
  // Sprężarkownia stawia w rzędzie tylko dwa urządzenia (Chłodnia do pięciu),
  // więc kafel dostaje tam własny, większy rozmiar. `size="default"` bez
  // `fillRow` zachowuje stałą szerokość dla wierszy, które zawsze mają 2
  // urządzenia (Sprężarki/Agregaty) — `fillRow` (patrz opis niżej) jest dla
  // wierszy o zmiennej/większej liczbie kafli (Pompy obiegowe).
  describe('size', () => {
    test('domyślnie (brak propa) kafel ma stałą szerokość rzędu Chłodni', () => {
      const { container } = render(<DeviceStatusTile label="V101" running={false} fault={false} />);
      const root = container.firstElementChild as HTMLElement;
      expect(root.className).toMatch(/(^|\s)w-32(\s|$)/);
      expect(root.className).toMatch(/(^|\s)xl:w-36(\s|$)/);
      expect(root.className).toMatch(/(^|\s)2xl:w-56(\s|$)/);
    });

    test('size="lg" NIE ustawia szerokości — kafel wypełnia komórkę siatki sekcji', () => {
      const { container } = render(<DeviceStatusTile label="V101" running={false} fault={false} size="lg" />);
      const root = container.firstElementChild as HTMLElement;
      expect(root.className).not.toMatch(/(^|\s)w-32(\s|$)/);
      expect(root.className).not.toMatch(/(^|\s)2xl:w-56(\s|$)/);
    });

    test('size="lg" powiększa kropki stanu (to one są treścią czytaną z dystansu)', () => {
      const { getByTestId: getLg } = render(
        <DeviceStatusTile label="V101" running={true} fault={false} size="lg" />
      );
      expect(getLg('device-running-dot').className).toMatch(/(^|\s)2xl:w-16(\s|$)/);
      expect(getLg('device-fault-dot').className).toMatch(/(^|\s)2xl:w-16(\s|$)/);
    });

    test('size="lg" zachowuje reguły stanu i tekst sr-only (WCAG 1.4.1)', () => {
      const { getByTestId } = render(
        <DeviceStatusTile label="V101" running={false} fault={true} size="lg" />
      );
      expect(getByTestId('device-fault-dot').className).toMatch(/bg-rose-500/);
      expect(getByTestId('device-fault-dot').className).toMatch(/animate-alarm-dot/);
      expect(getByTestId('device-accent-bar').className).toMatch(/bg-rose-500/);
      expect(getByTestId('device-fault-status')).toHaveTextContent('Awaria: tak');
    });
  });

  // Regresja zgłoszenia użytkownika (wrzesień 2026): rząd 5 pomp Chłodni 1
  // ze stałą szerokością kafla miał zerowy margines na zmieszczenie się w
  // jednej linii i przy węższym oknie zawijał się — piąty kafel znikał pod
  // `overflow-hidden` na `<main>`. `fillRow` oddaje szerokość rodzicowi
  // (CSS grid w CoolingAreaView.tsx), gwarantując jeden wiersz niezależnie
  // od liczby kafli — bez zmiany rozmiaru czcionki/kropek jak `size="lg"`.
  describe('fillRow', () => {
    test('domyślnie (fillRow=false) kafel ma stałą szerokość — bez zmian', () => {
      const { container } = render(<DeviceStatusTile label="Pompa 1" running={false} fault={false} />);
      const root = container.firstElementChild as HTMLElement;
      expect(root.className).toMatch(/(^|\s)w-32(\s|$)/);
      expect(root.className).toMatch(/(^|\s)2xl:w-56(\s|$)/);
    });

    test('fillRow=true usuwa stałą szerokość, jak size="lg", ale BEZ powiększania czcionki/kropek', () => {
      const { container, getByTestId } = render(
        <DeviceStatusTile label="Pompa 1" running={false} fault={false} fillRow />
      );
      const root = container.firstElementChild as HTMLElement;
      expect(root.className).not.toMatch(/(^|\s)w-32(\s|$)/);
      expect(root.className).not.toMatch(/(^|\s)xl:w-36(\s|$)/);
      expect(root.className).not.toMatch(/(^|\s)2xl:w-56(\s|$)/);
      // Rozmiar kropek/czcionki zostaje 'default' (małe kafle Chłodni), nie
      // urośnie jak przy size="lg" (Sprężarkownia).
      expect(getByTestId('device-running-dot').className).toMatch(/(^|\s)2xl:w-8(\s|$)/);
    });

    test('fillRow=true na size="lg" nic nie zmienia (size="lg" już nie ustawia szerokości)', () => {
      const { container } = render(
        <DeviceStatusTile label="Pompa 1" running={false} fault={false} size="lg" fillRow />
      );
      const root = container.firstElementChild as HTMLElement;
      expect(root.className).not.toMatch(/(^|\s)w-32(\s|$)/);
      expect(root.className).not.toMatch(/(^|\s)2xl:w-56(\s|$)/);
    });

    // Regresja zgłoszenia użytkownika (drugi etap, wrzesień 2026): "napisy są
    // ucięte" po ściśnięciu STAŁEJ szerokości dwóch kolumn PRACA/AWARIA do
    // 1/5 kolumny gridu. Fix: PRACA/AWARIA jedna pod drugą zamiast obok
    // siebie — wymaga szerokości jednej kolumny, nie dwóch.
    test('fillRow=true: PRACA i AWARIA stoją jedna pod drugą, bez separatora między kolumnami', () => {
      const { getByTestId, container } = render(
        <DeviceStatusTile label="Pompa 1" running={true} fault={false} fillRow />
      );
      const runningDot = getByTestId('device-running-dot');
      const faultDot = getByTestId('device-fault-dot');
      // Oba kafle-dzieci (kropka+podpis) są rodzeństwem TEGO SAMEGO
      // kontenera pionowego (`flex-col`), a nie dwiema stałej-szerokości
      // kolumnami rozdzielonymi separatorem.
      const stateContainer = runningDot.parentElement!.parentElement as HTMLElement;
      expect(stateContainer.className).toMatch(/(^|\s)flex-col(\s|$)/);
      expect(stateContainer.contains(faultDot)).toBe(true);
      expect(container.querySelector('.self-stretch.w-px')).not.toBeInTheDocument();
    });

    test('fillRow=false (domyślnie): PRACA i AWARIA stoją obok siebie z separatorem', () => {
      const { container } = render(<DeviceStatusTile label="V101" running={true} fault={false} />);
      expect(container.querySelector('.self-stretch.w-px')).toBeInTheDocument();
    });

    test('fillRow=true zmniejsza czcionkę wartości dodatkowej (Hz), względem domyślnego 2xl:text-4xl', () => {
      const { getByTestId } = render(
        <DeviceStatusTile
          label="Pompa 1"
          running={true}
          fault={false}
          secondaryValue={42.5}
          secondaryUnit="Hz"
          fillRow
        />
      );
      const value = getByTestId('device-secondary-row').querySelector('.font-mono') as HTMLElement;
      expect(value.className).not.toMatch(/2xl:text-4xl/);
      expect(value.className).toMatch(/2xl:text-xl/);
    });
  });
});
