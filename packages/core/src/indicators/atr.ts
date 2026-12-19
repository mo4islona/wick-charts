import type { OHLCData, TimePoint } from '../types';
import { BarClock } from './internal/bar-clock';
import { collect } from './internal/collect';
import { PreviousValue } from './internal/previous';
import { Smoother } from './internal/smoother';
import { isFiniteCandle } from './internal/source';
import { assertPeriod } from './internal/validate';
import type { Indicator } from './types';

export interface AtrOptions {
  /** Wilder's smoothing period. Default 14. */
  period?: number;
}

/** Wilder-smoothed true range. The first bar's true range is high − low. */
export class AtrKernel {
  readonly #previousClose = new PreviousValue();
  readonly #smoother: Smoother;

  constructor(period: number) {
    this.#smoother = new Smoother(period, 1 / period);
  }

  add(bar: OHLCData, replace: boolean): number | null {
    const previousClose = this.#previousClose.add(bar.close, replace);
    const range = bar.high - bar.low;

    const trueRange =
      previousClose === undefined
        ? range
        : Math.max(range, Math.abs(bar.high - previousClose), Math.abs(bar.low - previousClose));

    return this.#smoother.add(trueRange, replace);
  }

  reset(): void {
    this.#previousClose.reset();
    this.#smoother.reset();
  }
}

/** Average true range: a volatility measure in price units. The first value comes at bar `period`. */
export function createAtr(options: AtrOptions = {}): Indicator<OHLCData, TimePoint> {
  const { period = 14 } = options;
  assertPeriod('period', period);

  const clock = new BarClock();
  const kernel = new AtrKernel(period);

  return {
    update(bar) {
      if (!isFiniteCandle(bar)) return null;

      const value = kernel.add(bar, clock.next(bar.time));
      if (value === null) return null;

      return { time: bar.time, value };
    },
    reset() {
      clock.reset();
      kernel.reset();
    },
  };
}

/** {@link createAtr} over a full series. */
export function atr(data: readonly OHLCData[], options?: AtrOptions): TimePoint[] {
  return collect(createAtr(options), data);
}
