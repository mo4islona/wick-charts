import type { TimePoint } from '../types';
import { BarClock } from './internal/bar-clock';
import { collect } from './internal/collect';
import { PreviousValue } from './internal/previous';
import { Smoother } from './internal/smoother';
import { type SourceOption, readSource } from './internal/source';
import { assertPeriod } from './internal/validate';
import type { Indicator, IndicatorInput } from './types';

export interface RsiOptions<T extends IndicatorInput = IndicatorInput> {
  /** Wilder's smoothing period. Default 14. */
  period?: number;
  /** Default: `close` for candles, `value` for points. */
  source?: SourceOption<T>;
}

/**
 * Wilder's relative strength index, 0..100. The first value comes at bar
 * `period + 1`. A flat window gives 50.
 */
export function createRsi<T extends IndicatorInput>(options: RsiOptions<T> = {}): Indicator<T, TimePoint> {
  const { period = 14, source } = options;
  assertPeriod('period', period);

  const clock = new BarClock();
  const previous = new PreviousValue();
  const gains = new Smoother(period, 1 / period);
  const losses = new Smoother(period, 1 / period);

  return {
    update(bar) {
      const value = readSource(bar, source);
      if (!Number.isFinite(value)) return null;

      const replace = clock.next(bar.time);
      const before = previous.add(value, replace);
      if (before === undefined) return null;

      const change = value - before;
      const gain = gains.add(Math.max(change, 0), replace);
      const loss = losses.add(Math.max(-change, 0), replace);
      if (gain === null || loss === null) return null;

      return { time: bar.time, value: rsiOf(gain, loss) };
    },
    reset() {
      clock.reset();
      previous.reset();
      gains.reset();
      losses.reset();
    },
  };
}

function rsiOf(gain: number, loss: number): number {
  if (loss === 0) return gain === 0 ? 50 : 100;

  return 100 - 100 / (1 + gain / loss);
}

/** {@link createRsi} over a full series. */
export function rsi<T extends IndicatorInput>(data: readonly T[], options?: RsiOptions<T>): TimePoint[] {
  return collect(createRsi(options), data);
}
