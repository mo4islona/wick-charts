import type { OHLCData } from '../types';
import { AtrKernel } from './atr';
import { BarClock } from './internal/bar-clock';
import { toChannelSeries } from './internal/channel';
import { collect } from './internal/collect';
import { Smoother } from './internal/smoother';
import { type SourceOption, isFiniteCandle, readSource } from './internal/source';
import { assertFinite, assertPeriod } from './internal/validate';
import type { ChannelSeries, ChannelValue, Indicator } from './types';

export interface KeltnerOptions {
  /** The EMA period of the middle line. Default 20. */
  period?: number;
  /** The band width in ATRs. Default 2. */
  multiplier?: number;
  /** The ATR period. Default 10. */
  atrPeriod?: number;
  /** The middle line's input. Default `close`. */
  source?: SourceOption<OHLCData>;
}

/** Keltner Channel: EMA ± `multiplier` × ATR. */
export function createKeltner(options: KeltnerOptions = {}): Indicator<OHLCData, ChannelValue> {
  const { period = 20, multiplier = 2, atrPeriod = 10, source } = options;
  assertPeriod('period', period);
  assertPeriod('atrPeriod', atrPeriod);
  assertFinite('multiplier', multiplier);

  const clock = new BarClock();
  const middle = new Smoother(period);
  const range = new AtrKernel(atrPeriod);

  return {
    update(bar) {
      const value = readSource(bar, source);
      if (!isFiniteCandle(bar) || !Number.isFinite(value)) return null;

      const replace = clock.next(bar.time);
      const center = middle.add(value, replace);
      const atr = range.add(bar, replace);
      if (center === null || atr === null) return null;

      const width = multiplier * atr;

      return { time: bar.time, middle: center, low: center - width, high: center + width };
    },
    reset() {
      clock.reset();
      middle.reset();
      range.reset();
    },
  };
}

/** {@link createKeltner} over a full series. */
export function keltner(data: readonly OHLCData[], options?: KeltnerOptions): ChannelSeries {
  return toChannelSeries(collect(createKeltner(options), data));
}
