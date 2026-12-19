import type { BandPoint, OHLCData, TimePoint } from '../types';

/** A channel at one time: the band edges and the middle line. */
export interface ChannelValue {
  time: number;
  low: number;
  middle: number;
  high: number;
}

/** The batch output of a channel indicator: data for a `BandSeries` and a `LineSeries`. */
export interface ChannelSeries {
  band: BandPoint[];
  middle: TimePoint[];
}

/** A candle field, or a typical price: `hl2` = (high + low) / 2, `hlc3`, `ohlc4`. */
export type PriceField = 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3' | 'ohlc4';

/** The input an indicator reads: a candle field, or a function of the bar. */
export type IndicatorSource<T> = PriceField | ((bar: T) => number);

/** A bar a value indicator takes: a candle, or a point of a line. Only VWAP and OBV read `volume`. */
export type IndicatorInput = OHLCData | TimePoint;

/**
 * A stateful indicator for a live feed: each `update` costs O(1) or O(period).
 *
 * A bar with the same `time` as the last bar replaces it, so a forming candle
 * can update many times. A bar with an earlier `time` throws a `RangeError`.
 * Whether a bar has an output depends only on the number of bars, so a
 * revision never removes an output.
 */
export interface Indicator<In, Out> {
  /** Adds a bar, or replaces the last one. Returns `null` while the indicator warms up, or for a non-finite input. */
  update(bar: In): Out | null;
  /** Removes all bars. */
  reset(): void;
}
