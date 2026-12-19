import type { OHLCData } from '../types';
import { BarClock } from './internal/bar-clock';
import { toChannelSeries } from './internal/channel';
import { collect } from './internal/collect';
import { RollingWindow } from './internal/rolling-window';
import { isFiniteCandle } from './internal/source';
import { assertPeriod } from './internal/validate';
import type { ChannelSeries, ChannelValue, Indicator } from './types';

export interface DonchianOptions {
  /** The look-back in bars. Default 20. */
  period?: number;
}

/** Donchian Channel: the highest high and the lowest low over `period` bars, with their midpoint. */
export function createDonchian(options: DonchianOptions = {}): Indicator<OHLCData, ChannelValue> {
  const { period = 20 } = options;
  assertPeriod('period', period);

  const clock = new BarClock();
  const highs = new RollingWindow(period);
  const lows = new RollingWindow(period);

  return {
    update(bar) {
      if (!isFiniteCandle(bar)) return null;

      const replace = clock.next(bar.time);
      highs.add(bar.high, replace);
      lows.add(bar.low, replace);
      if (!highs.full) return null;

      const high = highs.max();
      const low = lows.min();

      return { time: bar.time, middle: (high + low) / 2, low, high };
    },
    reset() {
      clock.reset();
      highs.reset();
      lows.reset();
    },
  };
}

/** {@link createDonchian} over a full series. */
export function donchian(data: readonly OHLCData[], options?: DonchianOptions): ChannelSeries {
  return toChannelSeries(collect(createDonchian(options), data));
}
