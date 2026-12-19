import { describe, expect, it } from 'vitest';

import type { OHLCData, TimePoint } from '../../types';
import {
  atr,
  bollinger,
  createAtr,
  createBollinger,
  createDonchian,
  createEma,
  createKeltner,
  createMacd,
  createObv,
  createRsi,
  createSma,
  createStochastic,
  createVwap,
  createWma,
  donchian,
  ema,
  keltner,
  macd,
  obv,
  rsi,
  sma,
  stochastic,
  vwap,
  wma,
} from '../index';
import type { Indicator } from '../types';
import { formingTicks, randomCandles } from './fixtures';
import { defined, refAtr, refEma, refHighest, refLowest, refRsi, refSma, refStdDev, refWma } from './reference';

const candles = randomCandles(300);
const closes = candles.map((bar) => bar.close);

function values(points: readonly TimePoint[]): number[] {
  return points.map((point) => point.value);
}

function expectClose(actual: readonly number[], expected: readonly number[]): void {
  expect(actual).toHaveLength(expected.length);

  for (let i = 0; i < expected.length; i++) {
    expect(actual[i]).toBeCloseTo(expected[i], 8);
  }
}

function points(series: readonly number[]): TimePoint[] {
  return series.map((value, i) => ({ time: i * 1000, value }));
}

describe('moving averages', () => {
  it('sma averages the last period values', () => {
    expect(values(sma(points([1, 2, 3, 4, 5]), { period: 3 }))).toEqual([2, 3, 4]);
    expectClose(values(sma(candles, { period: 20 })), defined(refSma(closes, 20)));
  });

  it('ema starts from the SMA seed', () => {
    expect(values(ema(points([1, 2, 3, 4]), { period: 3 }))).toEqual([2, 3]);
    expectClose(values(ema(candles, { period: 12 })), defined(refEma(closes, 12)));
  });

  it('wma weights the newest value most', () => {
    expect(values(wma(points([1, 2, 3]), { period: 3 }))).toEqual([(1 + 4 + 9) / 6]);
    expectClose(values(wma(candles, { period: 10 })), defined(refWma(closes, 10)));
  });

  it('keeps the time of the bar that completes the window', () => {
    const result = sma(candles, { period: 5 });

    expect(result[0].time).toBe(candles[4].time);
    expect(result).toHaveLength(candles.length - 4);
  });

  it('reads a candle field or a function as the source', () => {
    const hl2 = candles.map((bar) => (bar.high + bar.low) / 2);

    expectClose(values(sma(candles, { period: 5, source: 'hl2' })), defined(refSma(hl2, 5)));
    expectClose(
      values(sma(candles, { period: 5, source: (bar) => bar.open })),
      defined(
        refSma(
          candles.map((bar) => bar.open),
          5,
        ),
      ),
    );
  });

  it('drops a replaced outlier without a trace', () => {
    const revised = [
      { time: 0, value: 1 },
      { time: 1, value: 1e16 },
      { time: 1, value: 1 },
    ];

    expect(sma(revised, { period: 2 })).toEqual([{ time: 1, value: 1 }]);
    expect(bollinger(revised, { period: 2 }).middle).toEqual([{ time: 1, value: 1 }]);
  });

  it('stays exact on a long series of large values', () => {
    const long = randomCandles(50_000, 3).map((bar) => ({ ...bar, close: bar.close * 1e6 }));
    const result = sma(long, { period: 7 });
    const last = long.slice(-7).reduce((sum, bar) => sum + bar.close, 0) / 7;

    expect(result[result.length - 1].value / last).toBeCloseTo(1, 12);
  });
});

describe('vwap', () => {
  it('weights the typical price by volume', () => {
    const bars: OHLCData[] = [
      { time: 0, open: 10, high: 12, low: 8, close: 10, volume: 100 },
      { time: 1, open: 10, high: 22, low: 18, close: 20, volume: 300 },
    ];

    expect(values(vwap(bars))).toEqual([10, (10 * 100 + 20 * 300) / 400]);
  });

  it('starts again when the session changes', () => {
    const bars: OHLCData[] = [0, 1, 2, 3].map((time) => ({
      time,
      open: time,
      high: time,
      low: time,
      close: time,
      volume: 1,
    }));

    expect(values(vwap(bars, { session: (time) => Math.floor(time / 2) }))).toEqual([0, 0.5, 2, 2.5]);
  });

  it('gives the typical price while the session has no volume', () => {
    expect(vwap([{ time: 0, open: 1, high: 3, low: 0, close: 3 }])).toEqual([{ time: 0, value: 2 }]);
  });

  it('a revision to zero volume at a session start ends at the final-only result', () => {
    const bar = (time: number, price: number, volume: number): OHLCData => ({
      time,
      open: price,
      high: price,
      low: price,
      close: price,
      volume,
    });
    const options = { session: (time: number) => Math.floor(time / 10) };
    const revised = [bar(0, 5, 1), bar(10, 10, 1), bar(10, 12, 0), bar(11, 20, 3)];
    const final = [bar(0, 5, 1), bar(10, 12, 0), bar(11, 20, 3)];

    expect(vwap(revised, options)).toEqual(vwap(final, options));
    expect(values(vwap(final, options))).toEqual([5, 12, 20]);
  });
});

describe('channels', () => {
  it('bollinger is SMA ± k standard deviations', () => {
    const result = bollinger(candles, { period: 20, multiplier: 2 });
    const middle = defined(refSma(closes, 20));
    const deviation = defined(refStdDev(closes, 20));

    expectClose(values(result.middle), middle);
    expectClose(
      result.band.map((band) => band.high),
      middle.map((mean, i) => mean + 2 * deviation[i]),
    );
    expectClose(
      result.band.map((band) => band.low),
      middle.map((mean, i) => mean - 2 * deviation[i]),
    );
  });

  it('bollinger collapses on a flat series', () => {
    const result = bollinger(points([5, 5, 5]), { period: 3 });

    expect(result.band).toEqual([{ time: 2000, low: 5, high: 5 }]);
  });

  it('keltner is EMA ± k ATR', () => {
    const result = keltner(candles, { period: 20, multiplier: 1.5, atrPeriod: 10 });
    const center = refEma(closes, 20);
    const range = refAtr(candles, 10);
    const expected: Array<[number, number]> = [];

    for (let i = 0; i < candles.length; i++) {
      const c = center[i];
      const r = range[i];
      if (c !== null && r !== null) expected.push([c, r]);
    }

    expectClose(
      values(result.middle),
      expected.map(([c]) => c),
    );
    expectClose(
      result.band.map((band) => band.high),
      expected.map(([c, r]) => c + 1.5 * r),
    );
  });

  it('donchian tracks the highest high and the lowest low', () => {
    const result = donchian(candles, { period: 20 });
    const highs = defined(
      refHighest(
        candles.map((bar) => bar.high),
        20,
      ),
    );
    const lows = defined(
      refLowest(
        candles.map((bar) => bar.low),
        20,
      ),
    );

    expectClose(
      result.band.map((band) => band.high),
      highs,
    );
    expectClose(
      result.band.map((band) => band.low),
      lows,
    );
    expectClose(
      values(result.middle),
      highs.map((high, i) => (high + lows[i]) / 2),
    );
  });
});

describe('oscillators', () => {
  it('rsi matches Wilder smoothing', () => {
    expectClose(values(rsi(candles, { period: 14 })), defined(refRsi(closes, 14)));
  });

  it('rsi is 100 on a rising series and 50 on a flat one', () => {
    expect(values(rsi(points([1, 2, 3, 4]), { period: 3 }))).toEqual([100]);
    expect(values(rsi(points([1, 1, 1, 1]), { period: 3 }))).toEqual([50]);
  });

  it('macd is the fast EMA minus the slow EMA, with a signal EMA', () => {
    const result = macd(candles);
    const fast = refEma(closes, 12);
    const slow = refEma(closes, 26);
    const line: Array<number | null> = fast.map((f, i) => {
      const s = slow[i];

      return f === null || s === null ? null : f - s;
    });
    const signal = refEma(line, 9);

    expectClose(values(result.macd), defined(line));
    expectClose(values(result.signal), defined(signal));

    const lastLine = result.macd[result.macd.length - 1].value;
    const lastSignal = result.signal[result.signal.length - 1].value;

    expect(result.histogram[result.histogram.length - 1].value).toBeCloseTo(lastLine - lastSignal, 10);
    expect(result.macd[0].time).toBe(candles[25].time);
    expect(result.signal[0].time).toBe(candles[33].time);
  });

  it('stochastic places the close in the high-low range', () => {
    const result = stochastic(candles, { period: 14, smooth: 3, signal: 3 });
    const highs = refHighest(
      candles.map((bar) => bar.high),
      14,
    );
    const lows = refLowest(
      candles.map((bar) => bar.low),
      14,
    );
    const raw = defined(
      candles.map((bar, i) => {
        const high = highs[i];
        const low = lows[i];

        return high === null || low === null ? null : (100 * (bar.close - low)) / (high - low);
      }),
    );
    const k = defined(refSma(raw, 3));

    expectClose(values(result.k), k);
    expectClose(values(result.d), defined(refSma(k, 3)));
  });

  it('stochastic is 100 at the high and 50 in a flat range', () => {
    const rising: OHLCData[] = [1, 2, 3].map((v, time) => ({ time, open: v, high: v, low: v - 1, close: v }));
    const flat: OHLCData[] = [1, 1].map((v, time) => ({ time, open: v, high: v, low: v, close: v }));

    expect(values(stochastic(rising, { period: 2 }).k)).toEqual([100, 100]);
    expect(values(stochastic(flat, { period: 2 }).k)).toEqual([50]);
  });
});

describe('volatility and volume', () => {
  it('atr is the Wilder average of the true range', () => {
    expectClose(values(atr(candles, { period: 14 })), defined(refAtr(candles, 14)));
  });

  it('obv adds volume on up closes and subtracts it on down closes', () => {
    const bars: OHLCData[] = [10, 11, 11, 9].map((close, time) => ({
      time,
      open: close,
      high: close,
      low: close,
      close,
      volume: 100 * (time + 1),
    }));

    expect(values(obv(bars))).toEqual([0, 200, 200, -200]);
  });
});

describe('live updates', () => {
  type Factory = () => Indicator<OHLCData, { time: number }>;

  const factories: Record<string, Factory> = {
    sma: () => createSma<OHLCData>({ period: 9 }),
    ema: () => createEma<OHLCData>({ period: 9 }),
    wma: () => createWma<OHLCData>({ period: 9 }),
    vwap: () => createVwap({ session: (time) => Math.floor(time / 3_600_000) }),
    bollinger: () => createBollinger<OHLCData>(),
    keltner: () => createKeltner(),
    donchian: () => createDonchian(),
    rsi: () => createRsi<OHLCData>(),
    macd: () => createMacd<OHLCData>(),
    stochastic: () => createStochastic({ smooth: 3 }),
    atr: () => createAtr(),
    obv: () => createObv(),
  };

  function finalOutputs(indicator: Indicator<OHLCData, { time: number }>, bars: readonly OHLCData[]) {
    const byTime = new Map<number, unknown>();

    for (const bar of bars) {
      const value = indicator.update(bar);
      if (value !== null) byTime.set(value.time, value);
    }

    return [...byTime.values()];
  }

  for (const [name, create] of Object.entries(factories)) {
    it(`${name}: revisions of a forming bar end at the batch result`, () => {
      const streamed = finalOutputs(create(), formingTicks(candles, 5));
      const batch = finalOutputs(create(), candles);

      expect(streamed).toHaveLength(batch.length);

      for (let i = 0; i < batch.length; i++) {
        for (const [key, value] of Object.entries(batch[i] as Record<string, number | null>)) {
          const got = (streamed[i] as Record<string, number | null>)[key];

          if (value === null) {
            expect(got).toBeNull();
          } else {
            expect(got).toBeCloseTo(value, 8);
          }
        }
      }
    });

    it(`${name}: reset starts again`, () => {
      const indicator = create();
      const first = finalOutputs(indicator, candles);
      indicator.reset();

      expect(finalOutputs(indicator, candles)).toEqual(first);
    });
  }
});

describe('input checks', () => {
  it('rejects a bar older than the last bar', () => {
    const indicator = createSma<TimePoint>({ period: 2 });
    indicator.update({ time: 10, value: 1 });

    expect(() => indicator.update({ time: 5, value: 1 })).toThrow(RangeError);
  });

  it('rejects a bad period', () => {
    expect(() => createSma({ period: 0 })).toThrow(RangeError);
    expect(() => createEma({ period: 2.5 })).toThrow(RangeError);
    expect(() => createBollinger({ multiplier: Number.NaN })).toThrow(RangeError);
  });

  it('rejects a candle field on line points', () => {
    const misuse = { period: 2, source: 'hl2' } as unknown as Parameters<typeof sma<TimePoint>>[1];

    expect(() => sma(points([1, 2]), misuse)).toThrow(TypeError);
  });

  it('skips a non-finite value without a state change', () => {
    const result = sma(points([1, Number.NaN, 3, 5]), { period: 2 });

    expect(result).toEqual([
      { time: 2000, value: 2 },
      { time: 3000, value: 4 },
    ]);
  });

  it('treats a repeated time in a batch as a revision', () => {
    const data = [
      { time: 0, value: 1 },
      { time: 1, value: 100 },
      { time: 1, value: 3 },
    ];

    expect(sma(data, { period: 2 })).toEqual([{ time: 1, value: 2 }]);
  });
});
