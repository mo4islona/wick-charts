import type { OHLCData } from '../../types';

/** Deterministic PRNG, so every run sees the same candles. */
export function mulberry32(seed: number): () => number {
  let state = seed;

  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomCandles(count: number, seed = 1): OHLCData[] {
  const random = mulberry32(seed);
  const candles: OHLCData[] = [];
  let close = 100;

  for (let i = 0; i < count; i++) {
    const open = close;
    close = open * (1 + (random() - 0.5) * 0.04);
    const high = Math.max(open, close) * (1 + random() * 0.01);
    const low = Math.min(open, close) * (1 - random() * 0.01);
    const volume = Math.round(1000 + random() * 9000);

    candles.push({ time: 1_700_000_000_000 + i * 60_000, open, high, low, close, volume });
  }

  return candles;
}

/** Splits each candle into forming ticks that end at the final candle, as a live feed sends them. */
export function formingTicks(candles: readonly OHLCData[], ticksPerBar: number, seed = 7): OHLCData[] {
  const random = mulberry32(seed);
  const ticks: OHLCData[] = [];

  for (const candle of candles) {
    for (let i = 1; i < ticksPerBar; i++) {
      const close = candle.low + random() * (candle.high - candle.low);
      const volume = Math.round(((candle.volume ?? 0) * i) / ticksPerBar);

      ticks.push({ ...candle, high: Math.max(candle.open, close), low: Math.min(candle.open, close), close, volume });
    }

    ticks.push(candle);
  }

  return ticks;
}
