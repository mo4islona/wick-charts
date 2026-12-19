import type { OHLCData, TimePoint } from '../types';
import { BarClock } from './internal/bar-clock';
import { collect } from './internal/collect';
import { PreviousValue } from './internal/previous';
import type { Indicator } from './types';

/** On-balance volume: a running total that adds a bar's volume on an up close and subtracts it on a down close. */
export function createObv(): Indicator<OHLCData, TimePoint> {
  const clock = new BarClock();
  const previous = new PreviousValue();
  let total = 0;
  let saved = 0;

  return {
    update(bar) {
      const volume = bar.volume ?? 0;
      if (!Number.isFinite(bar.close) || !Number.isFinite(volume)) return null;

      const replace = clock.next(bar.time);
      if (replace) {
        total = saved;
      } else {
        saved = total;
      }

      const before = previous.add(bar.close, replace);
      if (before !== undefined) total += Math.sign(bar.close - before) * volume;

      return { time: bar.time, value: total };
    },
    reset() {
      clock.reset();
      previous.reset();
      total = 0;
      saved = 0;
    },
  };
}

/** {@link createObv} over a full series. */
export function obv(data: readonly OHLCData[]): TimePoint[] {
  return collect(createObv(), data);
}
