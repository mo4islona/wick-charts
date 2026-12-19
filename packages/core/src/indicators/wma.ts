import type { TimePoint } from '../types';
import { BarClock } from './internal/bar-clock';
import { collect } from './internal/collect';
import { RollingWindow } from './internal/rolling-window';
import { type SourceOption, readSource } from './internal/source';
import { assertPeriod } from './internal/validate';
import type { Indicator, IndicatorInput } from './types';

export interface WmaOptions<T extends IndicatorInput = IndicatorInput> {
  /** The number of bars to average. */
  period: number;
  /** The value to average. Default: `close` for candles, `value` for points. */
  source?: SourceOption<T>;
}

/** Linearly weighted moving average: the newest value has weight `period`, the oldest has weight 1. */
export function createWma<T extends IndicatorInput>(options: WmaOptions<T>): Indicator<T, TimePoint> {
  const { period, source } = options;
  assertPeriod('period', period);

  const clock = new BarClock();
  const window = new RollingWindow(period);
  const weightSum = (period * (period + 1)) / 2;

  return {
    update(bar) {
      const value = readSource(bar, source);
      if (!Number.isFinite(value)) return null;

      window.add(value, clock.next(bar.time));
      if (!window.full) return null;

      let weighted = 0;
      for (let i = 0; i < period; i++) {
        weighted += (i + 1) * window.at(i);
      }

      return { time: bar.time, value: weighted / weightSum };
    },
    reset() {
      clock.reset();
      window.reset();
    },
  };
}

/** {@link createWma} over a full series. */
export function wma<T extends IndicatorInput>(data: readonly T[], options: WmaOptions<T>): TimePoint[] {
  return collect(createWma(options), data);
}
