// Naive textbook formulas: an independent oracle for the incremental code.
import type { OHLCData } from '../../types';

export type Maybe = number | null;

export function refSma(values: readonly number[], period: number): Maybe[] {
  return values.map((_, i) => {
    if (i < period - 1) return null;

    const window = values.slice(i - period + 1, i + 1);

    return window.reduce((sum, value) => sum + value, 0) / period;
  });
}

export function refEma(values: readonly Maybe[], period: number, alpha = 2 / (period + 1)): Maybe[] {
  const result: Maybe[] = [];
  const seen: number[] = [];
  let previous = 0;

  for (const value of values) {
    if (value === null) {
      result.push(null);
      continue;
    }

    seen.push(value);
    if (seen.length < period) {
      result.push(null);
      continue;
    }

    previous =
      seen.length === period ? seen.reduce((sum, x) => sum + x, 0) / period : previous + alpha * (value - previous);
    result.push(previous);
  }

  return result;
}

export function refWma(values: readonly number[], period: number): Maybe[] {
  return values.map((_, i) => {
    if (i < period - 1) return null;

    let weighted = 0;
    for (let j = 0; j < period; j++) {
      weighted += (j + 1) * values[i - period + 1 + j];
    }

    return weighted / ((period * (period + 1)) / 2);
  });
}

export function refStdDev(values: readonly number[], period: number): Maybe[] {
  const means = refSma(values, period);

  return values.map((_, i) => {
    const mean = means[i];
    if (mean === null) return null;

    const window = values.slice(i - period + 1, i + 1);

    return Math.sqrt(window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / period);
  });
}

export function refRsi(values: readonly number[], period: number): Maybe[] {
  const gains: Maybe[] = [null];
  const losses: Maybe[] = [null];

  for (let i = 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    gains.push(Math.max(change, 0));
    losses.push(Math.max(-change, 0));
  }

  const avgGain = refEma(gains, period, 1 / period);
  const avgLoss = refEma(losses, period, 1 / period);

  return avgGain.map((gain, i) => {
    const loss = avgLoss[i];
    if (gain === null || loss === null) return null;
    if (loss === 0) return gain === 0 ? 50 : 100;

    return 100 - 100 / (1 + gain / loss);
  });
}

export function refTrueRange(candles: readonly OHLCData[]): number[] {
  return candles.map((bar, i) => {
    if (i === 0) return bar.high - bar.low;

    const previousClose = candles[i - 1].close;

    return Math.max(bar.high - bar.low, Math.abs(bar.high - previousClose), Math.abs(bar.low - previousClose));
  });
}

export function refAtr(candles: readonly OHLCData[], period: number): Maybe[] {
  return refEma(refTrueRange(candles), period, 1 / period);
}

export function refHighest(values: readonly number[], period: number): Maybe[] {
  return values.map((_, i) => (i < period - 1 ? null : Math.max(...values.slice(i - period + 1, i + 1))));
}

export function refLowest(values: readonly number[], period: number): Maybe[] {
  return values.map((_, i) => (i < period - 1 ? null : Math.min(...values.slice(i - period + 1, i + 1))));
}

/** Drops the warm-up nulls, so the values line up with the indicator output. */
export function defined(values: readonly Maybe[]): number[] {
  return values.filter((value): value is number => value !== null);
}
