import { useMemo, useState } from 'react';

import type { ChartTheme } from '@wick-charts/react';

import { AdvancedLayout, type Step } from '../../components/AdvancedLayout';
import { Segmented } from '../../components/kit';
import { generateOHLCData } from '../../data';
import { useIsMobile } from '../../hooks/useIsMobile';
import { IndicatorsDemo, type Oscillator, type Overlay } from './indicators.example';
import source from './indicators.example.tsx?raw';

const COUNT = 160;
const INTERVAL = 15 * 60_000;

const OVERLAYS: Array<{ value: Overlay; label: string }> = [
  { value: 'ema', label: 'EMA' },
  { value: 'bollinger', label: 'Bollinger' },
  { value: 'keltner', label: 'Keltner' },
  { value: 'donchian', label: 'Donchian' },
  { value: 'vwap', label: 'VWAP' },
];

const OSCILLATORS: Array<{ value: Oscillator; label: string }> = [
  { value: 'rsi', label: 'RSI' },
  { value: 'macd', label: 'MACD' },
  { value: 'stochastic', label: 'Stoch' },
  { value: 'atr', label: 'ATR' },
  { value: 'obv', label: 'OBV' },
];

export const STEPS: Step[] = [
  {
    heading: '01 — COMPUTE FROM HISTORY',
    body: (
      <>
        Each indicator is a function of the candles. Its output is series data as is: a line or a bar takes{' '}
        <code>{'{ time, value }[]'}</code>, a channel gives a <code>band</code> for <code>BandSeries</code> and a{' '}
        <code>middle</code> line. The first values come when the window is full.
      </>
    ),
    code: `import { bollinger, ema, rsi } from '@wick-charts/react';

const ema21 = ema(candles, { period: 21 });
const bands = bollinger(candles, { period: 20, multiplier: 2 });
const rsi14 = rsi(candles, { period: 14 });

<LineSeries data={[ema21]} />
<BandSeries data={bands.band} />
<LineSeries data={[bands.middle]} />`,
  },
  {
    heading: '02 — FEED A LIVE STREAM',
    body: (
      <>
        <code>createX()</code> gives a live indicator. <code>update(bar)</code> takes one candle. A bar with the same{' '}
        <code>time</code> as the last one replaces it, so a forming candle updates in place. The call returns{' '}
        <code>null</code> while the indicator warms up.
      </>
    ),
    code: `const live = createRsi({ period: 14 });
let lastTime = null;

socket.on('candle', (bar) => {
  const point = live.update(bar); // { time, value } | null
  if (point === null) return;

  if (point.time === lastTime) chart.updateData('rsi', point);
  else chart.appendData('rsi', point);

  lastTime = point.time;
});`,
  },
  {
    heading: '03 — KEEP THE OUTPUT IN STATE',
    body: (
      <>
        In React, feed only the forming candle and the bars after it, and keep the output array next to the candles.
        Replace the last point when its time repeats: the series then eases the bar instead of adding a point.
      </>
    ),
    code: `const output = state.output.filter((p) => p.time >= candles[0].time);

for (const candle of candles.slice(from)) {
  const value = state.indicator.update(candle);
  if (value === null) continue;

  if (output.at(-1)?.time === value.time) output[output.length - 1] = value;
  else output.push(value);
}`,
  },
  {
    heading: '04 — PUT OSCILLATORS IN A PANE',
    body: (
      <>
        An oscillator has its own units, so give it a second chart below the price. Fix RSI and stochastic to 0..100 and
        mark the levels with <code>ReferenceLine</code>. Mirror <code>viewportChange</code> and{' '}
        <code>crosshairMove</code> between the two charts, as in Multi-chart Sync.
      </>
    ),
    code: `<ChartContainer axis={{ y: { min: 0, max: 100 } }}>
  <LineSeries data={[rsi14]} />
  <ReferenceLine value={70} />
  <ReferenceLine value={30} />
</ChartContainer>`,
  },
  {
    heading: '05 — THE SET',
    body: (
      <>
        Each call shows its defaults. Every batch function has a <code>createX</code> twin for live data. Import only
        the ones you use: the rest stay out of the bundle.
      </>
    ),
    code: `sma(data, { period })              ema(data, { period })
wma(data, { period })              vwap(candles, { session })
bollinger(data, { period: 20, multiplier: 2 })
keltner(candles, { period: 20, multiplier: 2, atrPeriod: 10 })
donchian(candles, { period: 20 })
rsi(data, { period: 14 })
macd(data, { fast: 12, slow: 26, signal: 9 })    // { macd, signal, histogram }
stochastic(candles, { period: 14, smooth: 1, signal: 3 })  // { k, d }
atr(candles, { period: 14 })       obv(candles)`,
  },
];

export function IndicatorsPage({ theme }: { theme: ChartTheme }) {
  const mobile = useIsMobile();
  const seed = useMemo(() => generateOHLCData(COUNT, 64_000, INTERVAL), []);
  const [overlay, setOverlay] = useState<Overlay>('bollinger');
  const [oscillator, setOscillator] = useState<Oscillator>('rsi');

  const demo = <IndicatorsDemo theme={theme} seed={seed} overlay={overlay} oscillator={oscillator} />;

  return (
    <AdvancedLayout
      theme={theme}
      source={source}
      framedChart={false}
      chartHeight="clamp(380px, 58vh, 600px)"
      lead={
        <p style={{ margin: 0 }}>
          Moving averages, channels and oscillators from the candles you already have. Compute them once over history,
          then feed each live tick: the forming candle revises the last value in place.
        </p>
      }
      chartControls={
        <>
          <Segmented<Overlay>
            theme={theme}
            value={overlay}
            onChange={setOverlay}
            ariaLabel="Price overlay"
            options={OVERLAYS}
          />
          <Segmented<Oscillator>
            theme={theme}
            value={oscillator}
            onChange={setOscillator}
            ariaLabel="Lower pane"
            options={OSCILLATORS}
          />
        </>
      }
      chart={mobile ? <div style={{ height: 560, display: 'flex', flexDirection: 'column' }}>{demo}</div> : demo}
      steps={STEPS}
    />
  );
}
