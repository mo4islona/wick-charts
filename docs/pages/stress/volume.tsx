import { useMemo } from 'react';

import {
  BarSeries,
  CandlestickSeries,
  ChartContainer,
  LineSeries,
  type ScatterPointInput,
  ScatterSeries,
  TimeAxis,
  Title,
  YAxis,
} from '@wick-charts/react';

import { DEMO_INTERVAL, generateBarData, generateLineData, generateOHLCData } from '../../data';
import { useOHLCStream } from '../../hooks';
import type { PanelCtx, StressPanel } from './panel';

function Volume10k({ theme, perfHud }: PanelCtx) {
  const data = useMemo(() => generateOHLCData(10_000, 42_000), []);
  return (
    <ChartContainer theme={theme} perf={perfHud?.()} interactive={false}>
      <Title sub="static">10k candles</Title>
      <CandlestickSeries data={data} />
      <YAxis />
      <TimeAxis />
    </ChartContainer>
  );
}

function Volume100k({ theme, perfHud }: PanelCtx) {
  const data = useMemo(() => generateOHLCData(100_000, 42_000), []);
  return (
    <ChartContainer theme={theme} perf={perfHud?.()} interactive={false}>
      <Title sub="decimation path">100k candles</Title>
      <CandlestickSeries data={data} />
      <YAxis />
      <TimeAxis />
    </ChartContainer>
  );
}

function Line100k({ theme, perfHud }: PanelCtx) {
  const data = useMemo(() => generateLineData(100_000, 100), []);
  return (
    <ChartContainer theme={theme} perf={perfHud?.()} interactive={false}>
      <Title sub="single series, no area">100k line points</Title>
      <LineSeries data={[data]} options={{ area: { visible: false }, pulse: false }} />
      <YAxis />
      <TimeAxis />
    </ChartContainer>
  );
}

function BarsStacked({ theme, perfHud }: PanelCtx) {
  const layers = useMemo(
    () =>
      Array.from({ length: 4 }, (_, i) =>
        generateBarData(50_000, DEMO_INTERVAL).map((p) => ({ ...p, value: p.value * (0.5 + i * 0.25) })),
      ),
    [],
  );
  return (
    <ChartContainer theme={theme} perf={perfHud?.()} interactive={false}>
      <Title sub="4 layers, stacked">50k bars × 4</Title>
      <BarSeries data={layers} options={{ stacking: 'normal' }} />
      <YAxis />
      <TimeAxis />
    </ChartContainer>
  );
}

/** `count` trades on a random walk, two sides, log-normal quantities; a few share each timestamp. */
function scatterTrades(count: number): ScatterPointInput[] {
  const start = Date.UTC(2026, 0, 1);
  const trades: ScatterPointInput[] = [];
  let price = 42_000;
  for (let i = 0; i < count; i++) {
    price += (Math.random() - 0.5) * 40;
    const buy = Math.random() < 0.5;
    trades.push({
      time: start + Math.floor(i / 3) * 1000,
      value: price + (buy ? 1 : -1) * Math.random() * 30,
      size: Math.exp(Math.random() * 4),
      color: buy ? '#26a69a' : '#ef5350',
    });
  }

  return trades;
}

function Scatter50k({ theme, perfHud }: PanelCtx) {
  const data = useMemo(() => scatterTrades(50_000), []);
  const viewport = useMemo(() => ({ initialRange: { from: data[0].time, to: data[data.length - 1].time } }), [data]);
  return (
    <ChartContainer theme={theme} perf={perfHud?.()} viewport={viewport}>
      <Title sub="all in view, clustered, pan + zoom">50k scatter markers</Title>
      <ScatterSeries data={data} options={{ radius: { min: 1, max: 8 }, introMs: 0 }} />
      <YAxis />
      <TimeAxis />
    </ChartContainer>
  );
}

function Streaming({ theme, perfHud }: PanelCtx) {
  const seed = useMemo(() => generateOHLCData(300, 42_000), []);
  const { data } = useOHLCStream(seed, { interval: DEMO_INTERVAL, speed: 5 });
  return (
    <ChartContainer theme={theme} perf={perfHud?.()} interactive={false}>
      <Title sub="live appends">Streaming 5×</Title>
      <CandlestickSeries data={data} />
      <YAxis />
      <TimeAxis />
    </ChartContainer>
  );
}

export const volumePanels: readonly StressPanel[] = [
  {
    id: 'vol-10k',
    title: '10k candles',
    hint: 'Baseline big-dataset render. Expect sub-16ms frame time.',
    render: (ctx) => <Volume10k {...ctx} />,
  },
  {
    id: 'vol-100k',
    title: '100k candles',
    hint: 'Exercises decimation (decimateOHLCData). Pan + zoom to trigger re-decimation.',
    render: (ctx) => <Volume100k {...ctx} />,
  },
  {
    id: 'vol-line-100k',
    title: '100k line points',
    hint: 'No area fill, no pulse — pure stroke.',
    render: (ctx) => <Line100k {...ctx} />,
  },
  {
    id: 'vol-bars-stacked',
    title: '50k bars × 4 stacked',
    hint: '200k samples across 4 layers.',
    render: (ctx) => <BarsStacked {...ctx} />,
  },
  {
    id: 'vol-scatter-50k',
    title: '50k scatter markers',
    hint: 'Overlapped markers merge into clusters again on each view. Pan and zoom.',
    render: (ctx) => <Scatter50k {...ctx} />,
  },
  {
    id: 'vol-streaming',
    title: 'Streaming (speed=5)',
    hint: 'Rolling window; checks entry animation under load.',
    render: (ctx) => <Streaming {...ctx} />,
  },
];
