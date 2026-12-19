import { BarClock } from './internal/bar-clock';
import { toChannelSeries } from './internal/channel';
import { collect } from './internal/collect';
import { RollingWindow } from './internal/rolling-window';
import { type SourceOption, readSource } from './internal/source';
import { assertFinite, assertPeriod } from './internal/validate';
import type { ChannelSeries, ChannelValue, Indicator, IndicatorInput } from './types';

export interface BollingerOptions<T extends IndicatorInput = IndicatorInput> {
  /** The SMA period. Default 20. */
  period?: number;
  /** The band width in standard deviations. Default 2. */
  multiplier?: number;
  /** Default: `close` for candles, `value` for points. */
  source?: SourceOption<T>;
}

/** Bollinger Bands: SMA ± `multiplier` × the population standard deviation over `period` bars. */
export function createBollinger<T extends IndicatorInput>(
  options: BollingerOptions<T> = {},
): Indicator<T, ChannelValue> {
  const { period = 20, multiplier = 2, source } = options;
  assertPeriod('period', period);
  assertFinite('multiplier', multiplier);

  const clock = new BarClock();
  const window = new RollingWindow(period);

  return {
    update(bar) {
      const value = readSource(bar, source);
      if (!Number.isFinite(value)) return null;

      window.add(value, clock.next(bar.time));
      if (!window.full) return null;

      const mean = window.sum / period;
      let squares = 0;
      for (let i = 0; i < period; i++) {
        const deviation = window.at(i) - mean;
        squares += deviation * deviation;
      }

      const width = multiplier * Math.sqrt(squares / period);

      return { time: bar.time, middle: mean, low: mean - width, high: mean + width };
    },
    reset() {
      clock.reset();
      window.reset();
    },
  };
}

/** {@link createBollinger} over a full series. */
export function bollinger<T extends IndicatorInput>(data: readonly T[], options?: BollingerOptions<T>): ChannelSeries {
  return toChannelSeries(collect(createBollinger(options), data));
}
