import type { OHLCData, TimePoint } from '../types';
import { BarClock } from './internal/bar-clock';
import { collect } from './internal/collect';
import { isFiniteCandle, priceOf } from './internal/source';
import type { Indicator } from './types';

export interface VwapOptions {
  /**
   * Maps a bar time to its session. VWAP starts again when the key changes,
   * for example `(time) => Math.floor(time / 86_400_000)` for UTC days.
   * Default: one session over all bars.
   */
  session?: (time: number) => string | number;
}

interface VwapState {
  priceVolume: number;
  volume: number;
  session: string | number | undefined;
}

/**
 * Volume-weighted average price of the typical price (hlc3). Bars without
 * `volume` count as zero volume; while a session has no volume, the value is
 * the typical price.
 */
export function createVwap(options: VwapOptions = {}): Indicator<OHLCData, TimePoint> {
  const { session } = options;
  const clock = new BarClock();
  let state: VwapState = { priceVolume: 0, volume: 0, session: undefined };
  let saved = state;

  return {
    update(bar) {
      const volume = bar.volume ?? 0;
      if (!isFiniteCandle(bar) || !Number.isFinite(volume)) return null;

      if (clock.next(bar.time)) {
        state = saved;
      } else {
        saved = state;
      }

      const key = session ? session(bar.time) : undefined;
      const start = key !== state.session;
      const price = priceOf(bar, 'hlc3');

      state = {
        priceVolume: (start ? 0 : state.priceVolume) + price * volume,
        volume: (start ? 0 : state.volume) + volume,
        session: key,
      };

      // Without volume the price is the only estimate. An output here also keeps a revision from removing one.
      const value = state.volume > 0 ? state.priceVolume / state.volume : price;

      return { time: bar.time, value };
    },
    reset() {
      clock.reset();
      state = { priceVolume: 0, volume: 0, session: undefined };
      saved = state;
    },
  };
}

/** {@link createVwap} over a full series. */
export function vwap(data: readonly OHLCData[], options?: VwapOptions): TimePoint[] {
  return collect(createVwap(options), data);
}
