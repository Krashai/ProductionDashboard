import { describe, expect, test } from 'vitest';
import config from '../../../tailwind.config';

type Keyframes = Record<string, Record<string, Record<string, string>>>;

describe('animacja kropki alarmu', () => {
  // `alarm-flash` animuje tło całego kafla (biel ↔ blady róż); nałożona na
  // kropkę nadpisywała jej `bg-rose-500` i kropka nigdy nie była czerwona.
  test('nie rusza koloru tła — kropka miga samą przezroczystością', () => {
    const keyframes = config.theme?.extend?.keyframes as unknown as Keyframes;
    const steps = Object.values(keyframes['alarm-dot']);

    expect(steps.length).toBeGreaterThan(1);
    for (const step of steps) expect(Object.keys(step)).toEqual(['opacity']);
  });
});
