import type { TimePoint } from '../types';
import { BarClock } from './internal/bar-clock';
import { collect } from './internal/collect';
import { Smoother } from './internal/smoother';
import { type SourceOption, readSource } from './internal/source';
import { assertPeriod } from './internal/validate';
import type { Indicator, IndicatorInput } from './types';

export interface EmaOptions<T extends IndicatorInput = IndicatorInput> {
  /** The smoothing period: the weight of a new value is 2 / (period + 1). */
  period: number;
  /** The value to average. Default: `close` for candles, `value` for points. */
  source?: SourceOption<T>;
}

/**
 * Exponential moving average. The first value comes at bar `period` and is
 * the SMA of the first `period` values, as in TA-Lib.
 */
export function createEma<T extends IndicatorInput>(options: EmaOptions<T>): Indicator<T, TimePoint> {
  const { period, source } = options;
  assertPeriod('period', period);

  const clock = new BarClock();
  const smoother = new Smoother(period);

  return {
    update(bar) {
      const value = readSource(bar, source);
      if (!Number.isFinite(value)) return null;

      const average = smoother.add(value, clock.next(bar.time));
      if (average === null) return null;

      return { time: bar.time, value: average };
    },
    reset() {
      clock.reset();
      smoother.reset();
    },
  };
}

/** {@link createEma} over a full series. */
export function ema<T extends IndicatorInput>(data: readonly T[], options: EmaOptions<T>): TimePoint[] {
  return collect(createEma(options), data);
}
