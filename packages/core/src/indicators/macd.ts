import type { TimePoint } from '../types';
import { BarClock } from './internal/bar-clock';
import { collect } from './internal/collect';
import { Smoother } from './internal/smoother';
import { type SourceOption, readSource } from './internal/source';
import { assertPeriod } from './internal/validate';
import type { Indicator, IndicatorInput } from './types';

export interface MacdOptions<T extends IndicatorInput = IndicatorInput> {
  /** The fast EMA period. Default 12. */
  fast?: number;
  /** The slow EMA period. Default 26. */
  slow?: number;
  /** The signal EMA period. Default 9. */
  signal?: number;
  /** Default: `close` for candles, `value` for points. */
  source?: SourceOption<T>;
}

export interface MacdValue {
  time: number;
  /** Fast EMA − slow EMA. */
  macd: number;
  /** The EMA of `macd`; `null` until it warms up. */
  signal: number | null;
  /** `macd` − `signal`; `null` until the signal warms up. */
  histogram: number | null;
}

/** The batch output of {@link macd}, one array for each series. */
export interface MacdSeries {
  macd: TimePoint[];
  signal: TimePoint[];
  histogram: TimePoint[];
}

/** Moving average convergence / divergence. */
export function createMacd<T extends IndicatorInput>(options: MacdOptions<T> = {}): Indicator<T, MacdValue> {
  const { fast = 12, slow = 26, signal = 9, source } = options;
  assertPeriod('fast', fast);
  assertPeriod('slow', slow);
  assertPeriod('signal', signal);

  const clock = new BarClock();
  const fastEma = new Smoother(fast);
  const slowEma = new Smoother(slow);
  const signalEma = new Smoother(signal);

  return {
    update(bar) {
      const value = readSource(bar, source);
      if (!Number.isFinite(value)) return null;

      const replace = clock.next(bar.time);
      const fastValue = fastEma.add(value, replace);
      const slowValue = slowEma.add(value, replace);
      if (fastValue === null || slowValue === null) return null;

      const line = fastValue - slowValue;
      const signalValue = signalEma.add(line, replace);
      const histogram = signalValue === null ? null : line - signalValue;

      return { time: bar.time, macd: line, signal: signalValue, histogram };
    },
    reset() {
      clock.reset();
      fastEma.reset();
      slowEma.reset();
      signalEma.reset();
    },
  };
}

/** {@link createMacd} over a full series. */
export function macd<T extends IndicatorInput>(data: readonly T[], options?: MacdOptions<T>): MacdSeries {
  const result: MacdSeries = { macd: [], signal: [], histogram: [] };

  for (const value of collect(createMacd(options), data)) {
    result.macd.push({ time: value.time, value: value.macd });
    if (value.signal !== null) result.signal.push({ time: value.time, value: value.signal });
    if (value.histogram !== null) result.histogram.push({ time: value.time, value: value.histogram });
  }

  return result;
}
