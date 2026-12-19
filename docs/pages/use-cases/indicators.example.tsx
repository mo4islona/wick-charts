import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  BandSeries,
  BarSeries,
  CandlestickSeries,
  type ChannelValue,
  ChartContainer,
  type ChartInstance,
  type ChartTheme,
  Crosshair,
  type Indicator,
  LineSeries,
  type OHLCData,
  ReferenceLine,
  Title,
  Tooltip,
  XAxis,
  YAxis,
  createAtr,
  createBollinger,
  createDonchian,
  createEma,
  createKeltner,
  createMacd,
  createObv,
  createRsi,
  createStochastic,
  createVwap,
  mixColors,
  useChartInstance,
} from '@wick-charts/react';

export type Overlay = 'ema' | 'bollinger' | 'keltner' | 'donchian' | 'vwap';
export type Oscillator = 'rsi' | 'macd' | 'stochastic' | 'atr' | 'obv';

const TICK_MS = 400;
const TICKS_PER_BAR = 5;
const WINDOW = 240;
const DAY = 86_400_000;

// Module scope: a stable factory keeps the live indicator across renders.
const EMA_FAST = () => createEma<OHLCData>({ period: 9 });
const EMA_SLOW = () => createEma<OHLCData>({ period: 21 });
const CHANNELS = {
  bollinger: { label: 'BB 20 · 2', create: () => createBollinger<OHLCData>({ period: 20, multiplier: 2 }) },
  keltner: { label: 'KC 20 · 2', create: () => createKeltner({ period: 20, multiplier: 2 }) },
  donchian: { label: 'DC 20', create: () => createDonchian({ period: 20 }) },
};
const VWAP = () => createVwap({ session: (time) => Math.floor(time / DAY) });
const RSI = () => createRsi<OHLCData>({ period: 14 });
const MACD = () => createMacd<OHLCData>({ fast: 12, slow: 26, signal: 9 });
const STOCHASTIC = () => createStochastic({ period: 14, smooth: 3, signal: 3 });
const ATR = () => createAtr({ period: 14 });
const OBV = () => createObv();

// One Y-axis width on both panes keeps their time axes aligned.
const AXIS_WIDTH = 64;
const PRICE_AXIS = { y: { width: AXIS_WIDTH } };
const PERCENT_AXIS = { y: { width: AXIS_WIDTH, min: 0, max: 100 } };
const INDICATOR_LINE = { area: { visible: false }, pulse: false };

interface Palette {
  main: string;
  /** The main hue, faded: the second line of a pair. */
  soft: string;
  /** Overbought / oversold levels. */
  level: string;
  up: string;
  down: string;
}

/** One accent hue from the theme, so the indicators sit quietly next to the candles in every theme. */
function paletteOf(theme: ChartTheme): Palette {
  const fade = (color: string, amount: number) => mixColors(color, theme.background, amount);

  return {
    main: theme.line.color,
    soft: fade(theme.line.color, 0.45),
    level: fade(theme.axis.textColor, 0.35),
    up: fade(theme.candlestick.up.wick, 0.4),
    down: fade(theme.candlestick.down.wick, 0.4),
  };
}

interface LiveState<Out> {
  create: () => Indicator<OHLCData, Out>;
  indicator: Indicator<OHLCData, Out>;
  /** The time of the last candle fed to the indicator. */
  fed: number;
  output: Out[];
}

/**
 * Feeds new and revised candles to a live indicator and keeps its output.
 * Only the forming candle and the bars after it go in: the indicator keeps the rest in its state.
 */
function useIndicator<Out extends { time: number }>(
  candles: readonly OHLCData[],
  create: () => Indicator<OHLCData, Out>,
): Out[] {
  const live = useRef<LiveState<Out> | null>(null);

  return useMemo(() => {
    let state = live.current;
    if (state === null || state.create !== create) {
      state = { create, indicator: create(), fed: Number.NEGATIVE_INFINITY, output: [] };
      live.current = state;
    }

    let from = candles.length;
    while (from > 0 && candles[from - 1].time >= state.fed) {
      from--;
    }

    const first = candles[0]?.time ?? Number.NEGATIVE_INFINITY;
    const output = state.output.filter((point) => point.time >= first);

    for (const candle of candles.slice(from)) {
      const value = state.indicator.update(candle);
      if (value === null) continue;

      // The same time revises the forming bar: replace it, so the series eases instead of a new point.
      if (output[output.length - 1]?.time === value.time) {
        output[output.length - 1] = value;
      } else {
        output.push(value);
      }
    }

    state.fed = candles[candles.length - 1]?.time ?? state.fed;
    state.output = output;

    return output;
  }, [candles, create]);
}

/** A random-walk feed: the last candle forms over a few ticks, then a new one opens. */
function useCandleFeed(seed: OHLCData[]): OHLCData[] {
  const [candles, setCandles] = useState(seed);
  const age = useRef(0);
  const interval = seed.length > 1 ? seed[1].time - seed[0].time : 60_000;
  // Live ticks trade at the seed's pace, so VWAP and OBV keep moving.
  const tickVolume = seed.reduce((sum, bar) => sum + (bar.volume ?? 0), 0) / seed.length / TICKS_PER_BAR;

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.hidden) return;

      // Decide outside the state updater: React may call an updater twice.
      const change = 1 + (Math.random() - 0.5) * 0.006;
      const volume = Math.round(tickVolume * 2 * Math.random());
      age.current += 1;

      const opens = age.current >= TICKS_PER_BAR;
      if (opens) age.current = 0;

      setCandles((previous) => {
        const last = previous[previous.length - 1];
        const price = last.close * change;

        if (!opens) {
          const forming: OHLCData = {
            ...last,
            high: Math.max(last.high, price),
            low: Math.min(last.low, price),
            close: price,
            volume: (last.volume ?? 0) + volume,
          };

          return [...previous.slice(0, -1), forming];
        }

        const next: OHLCData = {
          time: last.time + interval,
          open: last.close,
          high: Math.max(last.close, price),
          low: Math.min(last.close, price),
          close: price,
          volume,
        };

        return [...previous, next].slice(-WINDOW);
      });
    }, TICK_MS);

    return () => window.clearInterval(id);
  }, [interval, tickVolume]);

  return candles;
}

function middleOf(channel: readonly ChannelValue[]) {
  return channel.map(({ time, middle }) => ({ time, value: middle }));
}

function EmaOverlay({ candles, colors }: { candles: OHLCData[]; colors: Palette }) {
  const fast = useIndicator(candles, EMA_FAST);
  const slow = useIndicator(candles, EMA_SLOW);

  return (
    <>
      <LineSeries id="ema-fast" data={[{ label: 'EMA 9', color: colors.main, data: fast }]} options={INDICATOR_LINE} />
      <LineSeries id="ema-slow" data={[{ label: 'EMA 21', color: colors.soft, data: slow }]} options={INDICATOR_LINE} />
    </>
  );
}

function ChannelOverlay({
  candles,
  kind,
  colors,
}: {
  candles: OHLCData[];
  kind: keyof typeof CHANNELS;
  colors: Palette;
}) {
  const { label, create } = CHANNELS[kind];
  const channel = useIndicator(candles, create);
  const middle = useMemo(() => middleOf(channel), [channel]);

  return (
    <>
      <BandSeries id="channel" data={{ label, color: colors.main, data: channel }} />
      <LineSeries
        id="channel-mid"
        data={[{ label: 'Basis', color: colors.main, data: middle }]}
        options={INDICATOR_LINE}
      />
    </>
  );
}

function VwapOverlay({ candles, colors }: { candles: OHLCData[]; colors: Palette }) {
  const vwap = useIndicator(candles, VWAP);

  return <LineSeries id="vwap" data={[{ label: 'VWAP', color: colors.main, data: vwap }]} options={INDICATOR_LINE} />;
}

function RsiPane({ candles, colors }: { candles: OHLCData[]; colors: Palette }) {
  const rsi = useIndicator(candles, RSI);

  return (
    <>
      <Title sub="14">RSI</Title>
      <LineSeries id="rsi" data={[{ label: 'RSI', color: colors.main, data: rsi }]} options={INDICATOR_LINE} />
      <ReferenceLine value={70} color={colors.level} />
      <ReferenceLine value={30} color={colors.level} />
    </>
  );
}

function MacdPane({ candles, colors }: { candles: OHLCData[]; colors: Palette }) {
  const macd = useIndicator(candles, MACD);
  const series = useMemo(() => {
    const line = macd.map(({ time, macd: value }) => ({ time, value }));
    const signal = macd.flatMap(({ time, signal: value }) => (value === null ? [] : [{ time, value }]));
    const histogram = macd.flatMap(({ time, histogram: value }) => (value === null ? [] : [{ time, value }]));

    return { line, signal, histogram };
  }, [macd]);

  return (
    <>
      <Title sub="12 · 26 · 9">MACD</Title>
      <BarSeries
        id="macd-histogram"
        data={[
          { label: 'Histogram', color: (value) => (value >= 0 ? colors.up : colors.down), data: series.histogram },
        ]}
      />
      <LineSeries
        id="macd"
        data={[{ label: 'MACD', color: colors.main, data: series.line }]}
        options={INDICATOR_LINE}
      />
      <LineSeries
        id="macd-signal"
        data={[{ label: 'Signal', color: colors.soft, data: series.signal }]}
        options={INDICATOR_LINE}
      />
    </>
  );
}

function StochasticPane({ candles, colors }: { candles: OHLCData[]; colors: Palette }) {
  const stochastic = useIndicator(candles, STOCHASTIC);
  const series = useMemo(() => {
    const k = stochastic.map(({ time, k: value }) => ({ time, value }));
    const d = stochastic.flatMap(({ time, d: value }) => (value === null ? [] : [{ time, value }]));

    return { k, d };
  }, [stochastic]);

  return (
    <>
      <Title sub="14 · 3 · 3">Stochastic</Title>
      <LineSeries id="stoch-k" data={[{ label: '%K', color: colors.main, data: series.k }]} options={INDICATOR_LINE} />
      <LineSeries id="stoch-d" data={[{ label: '%D', color: colors.soft, data: series.d }]} options={INDICATOR_LINE} />
      <ReferenceLine value={80} color={colors.level} />
      <ReferenceLine value={20} color={colors.level} />
    </>
  );
}

function AtrPane({ candles, colors }: { candles: OHLCData[]; colors: Palette }) {
  const atr = useIndicator(candles, ATR);

  return (
    <>
      <Title sub="14">ATR</Title>
      <LineSeries id="atr" data={[{ label: 'ATR', color: colors.main, data: atr }]} />
    </>
  );
}

function ObvPane({ candles, colors }: { candles: OHLCData[]; colors: Palette }) {
  const obv = useIndicator(candles, OBV);

  return (
    <>
      <Title>OBV</Title>
      <LineSeries id="obv" data={[{ label: 'OBV', color: colors.main, data: obv }]} />
    </>
  );
}

function OverlaySeries({ overlay, candles, colors }: { overlay: Overlay; candles: OHLCData[]; colors: Palette }) {
  if (overlay === 'ema') return <EmaOverlay candles={candles} colors={colors} />;
  if (overlay === 'vwap') return <VwapOverlay candles={candles} colors={colors} />;

  return <ChannelOverlay candles={candles} kind={overlay} colors={colors} />;
}

function OscillatorSeries({
  oscillator,
  candles,
  colors,
}: {
  oscillator: Oscillator;
  candles: OHLCData[];
  colors: Palette;
}) {
  switch (oscillator) {
    case 'rsi':
      return <RsiPane candles={candles} colors={colors} />;
    case 'macd':
      return <MacdPane candles={candles} colors={colors} />;
    case 'stochastic':
      return <StochasticPane candles={candles} colors={colors} />;
    case 'atr':
      return <AtrPane candles={candles} colors={colors} />;
    case 'obv':
      return <ObvPane candles={candles} colors={colors} />;
  }
}

function RegisterChart({ onReady }: { onReady: (chart: ChartInstance | null) => void }) {
  const chart = useChartInstance();

  useEffect(() => {
    onReady(chart);

    return () => onReady(null);
  }, [chart, onReady]);

  return null;
}

/** Pan, zoom and hover on one pane move the other pane too. */
function useSyncedPanes(price: ChartInstance | null, pane: ChartInstance | null) {
  useEffect(() => {
    if (price === null || pane === null) return;

    let syncing = false;
    const mirror = (apply: () => void) => {
      if (syncing) return;

      syncing = true;
      try {
        apply();
      } finally {
        syncing = false;
      }
    };

    const follow = (source: ChartInstance, target: ChartInstance) => ({
      viewport: () => mirror(() => target.setVisibleRange(source.getVisibleRange(), { gesture: true })),
      crosshair: () =>
        mirror(() => {
          const position = source.getCrosshairPosition();
          target.setCrosshair(position ? { time: position.time } : null);
        }),
    });

    const fromPrice = follow(price, pane);
    const fromPane = follow(pane, price);

    price.on('viewportChange', fromPrice.viewport);
    price.on('crosshairMove', fromPrice.crosshair);
    pane.on('viewportChange', fromPane.viewport);
    pane.on('crosshairMove', fromPane.crosshair);

    return () => {
      price.off('viewportChange', fromPrice.viewport);
      price.off('crosshairMove', fromPrice.crosshair);
      pane.off('viewportChange', fromPane.viewport);
      pane.off('crosshairMove', fromPane.crosshair);
    };
  }, [price, pane]);
}

function Pane({ flex, theme, children }: { flex: number; theme: ChartTheme; children: ReactNode }) {
  return (
    <div
      style={{
        flex,
        minHeight: 0,
        borderRadius: 8,
        overflow: 'hidden',
        border: `1px solid ${theme.tooltip.borderColor}`,
      }}
    >
      {children}
    </div>
  );
}

export function IndicatorsDemo({
  theme,
  seed,
  overlay,
  oscillator,
}: {
  theme: ChartTheme;
  seed: OHLCData[];
  overlay: Overlay;
  oscillator: Oscillator;
}) {
  const candles = useCandleFeed(seed);
  const colors = useMemo(() => paletteOf(theme), [theme]);
  const [priceChart, setPriceChart] = useState<ChartInstance | null>(null);
  const [paneChart, setPaneChart] = useState<ChartInstance | null>(null);
  const onPriceReady = useCallback((chart: ChartInstance | null) => setPriceChart(chart), []);
  const onPaneReady = useCallback((chart: ChartInstance | null) => setPaneChart(chart), []);

  useSyncedPanes(priceChart, paneChart);

  const bounded = oscillator === 'rsi' || oscillator === 'stochastic';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0, height: '100%' }}>
      <Pane flex={2} theme={theme}>
        <ChartContainer theme={theme} style={{ minHeight: 0 }} axis={PRICE_AXIS}>
          <Title sub="15m · live">BTC/USD</Title>
          <CandlestickSeries id="price" data={candles} />
          <OverlaySeries overlay={overlay} candles={candles} colors={colors} />
          <RegisterChart onReady={onPriceReady} />
          <Crosshair />
          <Tooltip />
          <YAxis />
          <XAxis />
        </ChartContainer>
      </Pane>
      <Pane flex={1} theme={theme}>
        {/* A new key remounts the pane, so its Y axis starts fresh for each oscillator. */}
        <ChartContainer
          key={oscillator}
          theme={theme}
          style={{ minHeight: 0 }}
          axis={bounded ? PERCENT_AXIS : PRICE_AXIS}
        >
          <OscillatorSeries oscillator={oscillator} candles={candles} colors={colors} />
          <RegisterChart onReady={onPaneReady} />
          <Crosshair />
          <Tooltip />
          <YAxis />
          <XAxis />
        </ChartContainer>
      </Pane>
    </div>
  );
}
