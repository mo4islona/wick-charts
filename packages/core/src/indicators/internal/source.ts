import type { OHLCData } from '../../types';
import type { IndicatorInput, IndicatorSource, PriceField } from '../types';

/** A candle input takes any {@link IndicatorSource}; a line point takes only a function. */
export type SourceOption<T> = T extends OHLCData ? IndicatorSource<T> : (bar: T) => number;

export function priceOf(bar: OHLCData, field: PriceField): number {
  switch (field) {
    case 'hl2':
      return (bar.high + bar.low) / 2;
    case 'hlc3':
      return (bar.high + bar.low + bar.close) / 3;
    case 'ohlc4':
      return (bar.open + bar.high + bar.low + bar.close) / 4;
    default:
      return bar[field];
  }
}

/** Reads `source` from a bar. Without a source, a candle gives `close` and a point gives `value`. */
export function readSource<T extends IndicatorInput>(bar: T, source: SourceOption<T> | undefined): number {
  // TypeScript does not narrow a conditional type; at run time it is one of these.
  const pick = source as IndicatorSource<T> | undefined;
  if (typeof pick === 'function') return pick(bar);

  const candle = 'close' in bar;
  if (pick === undefined) return candle ? bar.close : bar.value;

  if (!candle) throw new TypeError(`Source '${pick}' needs candles, but the bar has no OHLC fields.`);

  return priceOf(bar, pick);
}

export function isFiniteCandle(bar: OHLCData): boolean {
  return Number.isFinite(bar.high) && Number.isFinite(bar.low) && Number.isFinite(bar.close);
}
