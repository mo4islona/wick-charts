import type { TimePoint } from '../types';
import { BarClock } from './internal/bar-clock';
import { collect } from './internal/collect';
import { RollingWindow } from './internal/rolling-window';
import { type SourceOption, readSource } from './internal/source';
import { assertPeriod } from './internal/validate';
import type { Indicator, IndicatorInput } from './types';

export interface SmaOptions<T extends IndicatorInput = IndicatorInput> {
  /** The number of bars to average. */
  period: number;
  /** The value to average. Default: `close` for candles, `value` for points. */
  source?: SourceOption<T>;
}

/** Simple moving average: the mean of the last `period` values. The first value comes at bar `period`. */
export function createSma<T extends IndicatorInput>(options: SmaOptions<T>): Indicator<T, TimePoint> {
  const { period, source } = options;
  assertPeriod('period', period);

  const clock = new BarClock();
  const window = new RollingWindow(period);

  return {
    update(bar) {
      const value = readSource(bar, source);
      if (!Number.isFinite(value)) return null;

      window.add(value, clock.next(bar.time));
      if (!window.full) return null;

      return { time: bar.time, value: window.sum / period };
    },
    reset() {
      clock.reset();
      window.reset();
    },
  };
}

/** {@link createSma} over a full series. */
export function sma<T extends IndicatorInput>(data: readonly T[], options: SmaOptions<T>): TimePoint[] {
  return collect(createSma(options), data);
}
