import type { OHLCData, TimePoint } from '../types';
import { BarClock } from './internal/bar-clock';
import { collect } from './internal/collect';
import { RollingWindow } from './internal/rolling-window';
import { isFiniteCandle } from './internal/source';
import { assertPeriod } from './internal/validate';
import type { Indicator } from './types';

export interface StochasticOptions {
  /** The %K look-back in bars. Default 14. */
  period?: number;
  /** The SMA period that smooths %K. 1 gives the fast stochastic, 3 the slow one. Default 1. */
  smooth?: number;
  /** The SMA period of %D. Default 3. */
  signal?: number;
}

export interface StochasticValue {
  time: number;
  /** Where the close sits in the high-low range, 0..100. A flat range gives 50. */
  k: number;
  /** The SMA of `k`; `null` until it warms up. */
  d: number | null;
}

/** The batch output of {@link stochastic}. */
export interface StochasticSeries {
  k: TimePoint[];
  d: TimePoint[];
}

/** Stochastic oscillator %K and %D. */
export function createStochastic(options: StochasticOptions = {}): Indicator<OHLCData, StochasticValue> {
  const { period = 14, smooth = 1, signal = 3 } = options;
  assertPeriod('period', period);
  assertPeriod('smooth', smooth);
  assertPeriod('signal', signal);

  const clock = new BarClock();
  const highs = new RollingWindow(period);
  const lows = new RollingWindow(period);
  const rawK = new RollingWindow(smooth);
  const kValues = new RollingWindow(signal);

  return {
    update(bar) {
      if (!isFiniteCandle(bar)) return null;

      const replace = clock.next(bar.time);
      highs.add(bar.high, replace);
      lows.add(bar.low, replace);
      if (!highs.full) return null;

      const high = highs.max();
      const low = lows.min();
      const raw = high === low ? 50 : (100 * (bar.close - low)) / (high - low);

      rawK.add(raw, replace);
      if (!rawK.full) return null;

      const k = rawK.sum / smooth;
      kValues.add(k, replace);
      const d = kValues.full ? kValues.sum / signal : null;

      return { time: bar.time, k, d };
    },
    reset() {
      clock.reset();
      highs.reset();
      lows.reset();
      rawK.reset();
      kValues.reset();
    },
  };
}

/** {@link createStochastic} over a full series. */
export function stochastic(data: readonly OHLCData[], options?: StochasticOptions): StochasticSeries {
  const result: StochasticSeries = { k: [], d: [] };

  for (const value of collect(createStochastic(options), data)) {
    result.k.push({ time: value.time, value: value.k });
    if (value.d !== null) result.d.push({ time: value.time, value: value.d });
  }

  return result;
}
