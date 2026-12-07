import { useEffect, useMemo, useState } from 'react';

import {
  type AxisConfig,
  ChartContainer,
  type ChartTheme,
  Crosshair,
  LineSeries,
  type ScatterPointInput,
  ScatterSeries,
  type ScatterSeriesOptions,
  type ScatterShape,
  type TimePoint,
  type TimeValue,
  Title,
  Tooltip,
  XAxis,
  YAxis,
  logScale,
  perfHud,
  pointsWhere,
  resolveCandlestickBodyColor,
  ringPoint,
} from '@wick-charts/react';

import { Cell } from '../components/Cell';
import type { ChartCodeConfig, PropValue } from '../components/CodePreview';
import { buildCartesianContainerProps, useAnimationsProp } from '../components/playground/codeMappings';
import { ICONS } from '../components/playground/icons';
import { Playground, type PlaygroundCard, type PlaygroundChartProps } from '../components/playground/Playground';
import { Slider, Toggle, ToggleGroup } from '../components/playground/primitives';
import type { RowSpec, SectionSpec } from '../components/playground/sections';

interface ScatterSettings {
  shape: ScatterShape;
  minRadius: number;
  maxRadius: number;
  fillOpacity: number;
  outline: boolean;
  cluster: boolean;
  tooltipVisible: boolean;
  crosshairVisible: boolean;
}

type ChartProps = PlaygroundChartProps & ScatterSettings;

const MIN_RADIUS_DEFAULT = 2;
const MAX_RADIUS_DEFAULT = 20;
const FILL_OPACITY_DEFAULT = 0.3;

/** Feed updates a second, the calm default of the demo pages. */
const RATE = 3;

interface ScatterCard {
  id: string;
  title: string;
  sub: string;
}

const LIQUIDATIONS: ScatterCard = { id: 'liquidations', title: 'Liquidations', sub: 'sized by USD' };
const LATENCY: ScatterCard = { id: 'latency', title: 'Latency, ms', sub: '50K requests, errors as triangles' };

// A fixed start, so the prerendered and the hydrated first frame paint the same values.
const T0 = Date.UTC(2026, 11, 7, 10, 0, 0);
const SECOND = 1000;

// Deterministic PRNG (mulberry32).
function mulberry32(seed: number): () => number {
  let a = seed;

  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(rand: () => number): number {
  const u = Math.max(1e-9, rand());

  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

interface SideColors {
  up: string;
  down: string;
}

function sideColors(theme: ChartTheme): SideColors {
  return {
    up: resolveCandlestickBodyColor(theme.candlestick.up.body),
    down: resolveCandlestickBodyColor(theme.candlestick.down.body),
  };
}

/** Drop the items before `from`; the same array when none is that old. */
function since<T extends { time: TimeValue }>(items: T[], from: number): T[] {
  let first = 0;
  while (first < items.length && Number(items[first].time) < from) {
    first++;
  }

  return first === 0 ? items : items.slice(first);
}

// --- Liquidations ---------------------------------------------------------

const MARKET_WINDOW_S = 3600;
/** A price point every this many seconds. */
const PRICE_STEP_S = 10;
/** A live update moves the market this many seconds. */
const MARKET_TICK_S = 10;
/** A move over this many dollars in 10 s sets off a cascade of liquidations. */
const CASCADE_MOVE = 50;

interface Market {
  price: TimePoint[];
  liquidations: ScatterPointInput[];
}

/**
 * A BTC price with sharp sell-offs and squeezes, and the forced liquidations
 * they cause: longs below the price on a sell-off, shorts above it on a squeeze.
 */
class MarketFeed {
  readonly #rand = mulberry32(31);
  readonly #colors: SideColors;
  /** The last 10 s of prices, one a second. */
  readonly #recent: number[] = [];
  #second = 0;
  #price = 42000;
  #drift = 0;
  #driftLeft = 0;
  #market: Market = { price: [], liquidations: [] };

  constructor(colors: SideColors) {
    this.#colors = colors;
    this.#advance(MARKET_WINDOW_S);
  }

  get market(): Market {
    return this.#market;
  }

  tick(): void {
    this.#advance(MARKET_TICK_S);
  }

  #advance(seconds: number): void {
    const price: TimePoint[] = [];
    const liquidations: ScatterPointInput[] = [];

    for (let i = 0; i < seconds; i++) {
      this.#step();
      const time = T0 + this.#second * SECOND;
      if (this.#second % PRICE_STEP_S === 0) price.push({ time, value: this.#price });
      if (this.#second % 5 === 0) liquidations.push(...this.#liquidationsAt(time));
    }

    const from = T0 + (this.#second - MARKET_WINDOW_S) * SECOND;
    this.#market = {
      price: since([...this.#market.price, ...price], from),
      liquidations: since([...this.#market.liquidations, ...liquidations], from),
    };
  }

  #step(): void {
    const rand = this.#rand;
    this.#second++;

    if (this.#driftLeft > 0) {
      this.#driftLeft--;
    } else {
      this.#drift = 0;
      // About one sell-off or squeeze in 15 minutes; the first one at 30 min.
      const start = this.#second === 1800 || rand() < 1 / 900;
      if (start) {
        this.#drift = (rand() < 0.55 ? -1 : 1) * (8 + rand() * 4);
        this.#driftLeft = 60 + Math.floor(rand() * 60);
      }
    }

    this.#price += this.#drift + normal(rand) * 4;
    this.#recent.push(this.#price);
    if (this.#recent.length > PRICE_STEP_S) this.#recent.shift();
  }

  #liquidationsAt(time: number): ScatterPointInput[] {
    const rand = this.#rand;
    const move = this.#price - this.#recent[0];
    const cascade = Math.abs(move) > CASCADE_MOVE;
    const hits = cascade ? 3 : rand() < 0.04 ? 1 : 0;
    const out: ScatterPointInput[] = [];

    for (let i = 0; i < hits; i++) {
      const longs = move < 0;
      const usd = Math.exp(normal(rand) * 0.9) * (cascade ? 400_000 : 40_000);
      out.push({
        time,
        value: this.#price + (longs ? -1 : 1) * (8 + rand() * 30),
        size: usd,
        color: longs ? this.#colors.down : this.#colors.up,
        label: `${longs ? 'Longs' : 'Shorts'} $${(usd / 1e6).toFixed(2)}M`,
      });
    }

    return out;
  }
}

// --- Latency --------------------------------------------------------------

const LATENCY_WINDOW_S = 1200;
/** One update holds the requests of this share of a second: real time at {@link RATE} updates a second. */
const LATENCY_SLICE_S = 1 / RATE;
/** The p95 line takes a point every this many seconds. */
const P95_STEP_S = 10;

interface Requests {
  requests: ScatterPointInput[];
  p95: TimePoint[];
}

/**
 * Request latency of one endpoint, about 42 a second. Now and then a slow
 * spell raises the latency and the share of errors, which draw as triangles.
 */
class LatencyFeed {
  readonly #rand = mulberry32(23);
  readonly #ok: string;
  readonly #error: string;
  #slice = 0;
  #slowLeft = 0;
  /** Latencies of the open p95 bucket. */
  #bucket: number[] = [];
  #requests: Requests = { requests: [], p95: [] };

  constructor(args: { ok: string; error: string }) {
    this.#ok = args.ok;
    this.#error = args.error;
    this.#advance(LATENCY_WINDOW_S / LATENCY_SLICE_S);
  }

  get requests(): Requests {
    return this.#requests;
  }

  tick(): void {
    this.#advance(1);
  }

  #advance(slices: number): void {
    const requests: ScatterPointInput[] = [];
    const p95: TimePoint[] = [];

    for (let i = 0; i < slices; i++) {
      requests.push(...this.#sliceRequests());
      const bucketEnds = (this.#slice * LATENCY_SLICE_S) % P95_STEP_S < LATENCY_SLICE_S / 2;
      if (bucketEnds) p95.push(this.#closeBucket());
    }

    const from = T0 + (this.#slice * LATENCY_SLICE_S - LATENCY_WINDOW_S) * SECOND;
    this.#requests = {
      requests: since([...this.#requests.requests, ...requests], from),
      p95: since([...this.#requests.p95, ...p95], from),
    };
  }

  /** 9 to 19 requests: an update stays a stream append, not a bulk load. */
  #sliceRequests(): ScatterPointInput[] {
    const rand = this.#rand;
    const start = T0 + this.#slice * LATENCY_SLICE_S * SECOND;
    this.#slice++;

    if (this.#slowLeft > 0) {
      this.#slowLeft--;
    } else if (this.#slice === 720 || rand() < 1 / 1500) {
      // A slow spell of 1 to 2 minutes, the first one at 4 min.
      this.#slowLeft = Math.round((60 + rand() * 60) / LATENCY_SLICE_S);
    }

    const slow = this.#slowLeft > 0;
    const count = 9 + Math.floor(rand() * 10.8);
    const out: ScatterPointInput[] = [];

    for (let i = 0; i < count; i++) {
      const ms = Math.exp(Math.log(60) + normal(rand) * 0.55 + (slow ? 1.1 * rand() : 0));
      const error = rand() < (slow ? 0.06 : 0.004);
      const value = Math.round(error ? ms * 3 : ms);
      this.#bucket.push(value);
      out.push({
        time: start + Math.floor(rand() * LATENCY_SLICE_S * SECOND),
        value,
        color: error ? this.#error : this.#ok,
        shape: error ? 'triangle' : undefined,
        label: error ? '500 GET /api/orders' : '200 GET /api/orders',
      });
    }

    return out.sort((a, b) => Number(a.time) - Number(b.time));
  }

  #closeBucket(): TimePoint {
    const sorted = this.#bucket.sort((a, b) => a - b);
    const value = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
    this.#bucket = [];

    return { time: T0 + Math.round(this.#slice * LATENCY_SLICE_S - P95_STEP_S) * SECOND, value };
  }
}

/** A feed made for the theme's colors, ticking {@link RATE} times a second while live. */
function useFeed<F extends { tick(): void }>(args: { create: () => F; key: string; live: boolean }): F {
  const { create, key, live } = args;
  // Each key gets a fresh feed: the same seed draws the same history in the new colors.
  const feed = useMemo(create, [key]);
  const [, setVersion] = useState(0);

  useEffect(() => {
    if (!live) return;

    const timer = window.setInterval(() => {
      // A hidden tab throttles timers, then fires a burst on return.
      if (document.hidden) return;

      feed.tick();
      setVersion((version) => version + 1);
    }, 1000 / RATE);

    return () => window.clearInterval(timer);
  }, [feed, live]);

  return feed;
}

// --- Charts ---------------------------------------------------------------

// The whole window of each feed; it ends at the newest point, so the chart follows the feed.
// The chart takes its bar step from the densest series: for requests a few ms apart, a bar
// cap of the window in ms (1 ms is the finest step) keeps the follow from narrowing the window.
const MARKET_VIEW = { initialRange: { from: T0, to: T0 + MARKET_WINDOW_S * SECOND } };
const LATENCY_VIEW = {
  initialRange: { from: T0, to: T0 + LATENCY_WINDOW_S * SECOND },
  maxVisibleBars: LATENCY_WINDOW_S * SECOND,
};

function scatterOptions(props: ChartProps): Partial<ScatterSeriesOptions> {
  return {
    radius: { min: props.minRadius, max: props.maxRadius },
    shape: props.shape,
    fillOpacity: props.fillOpacity,
    stroke: { width: props.outline ? 1 : 0 },
    cluster: props.cluster,
  };
}

/**
 * Small markers with no outline, never merged: the density of the cloud is
 * the message. The radius sliders do not apply.
 */
function latencyOptions(props: ChartProps): Partial<ScatterSeriesOptions> {
  return { radius: 2, shape: props.shape, fillOpacity: props.fillOpacity, stroke: { width: 0 }, cluster: false };
}

/** A hollow hovered dot: a filled one reads as a smudge on a translucent bubble. */
const hoveredRing = pointsWhere((point) => point.hovered, ringPoint());

function quietLine(theme: ChartTheme) {
  return {
    color: theme.axis.textColor,
    options: { area: { visible: false }, strokeWidth: 1, points: { visible: true, pointPainter: hoveredRing } },
  };
}

// A plain call, not a component: ChartContainer finds its slots only through Fragments.
function renderOverlays(props: ChartProps) {
  return (
    <>
      {props.tooltipVisible && <Tooltip />}
      {props.crosshairVisible && <Crosshair />}
      {props.axis?.y?.visible !== false && <YAxis />}
      {props.axis?.x?.visible !== false && <XAxis />}
    </>
  );
}

function LiquidationsChart(props: ChartProps) {
  const colors = sideColors(props.theme);
  const feed = useFeed({
    create: () => new MarketFeed(colors),
    key: `${colors.up}|${colors.down}`,
    live: props.streaming,
  });
  const { price, liquidations } = feed.market;
  const line = quietLine(props.theme);
  const animations = useAnimationsProp(props);

  return (
    <ChartContainer
      theme={props.theme}
      axis={props.axis}
      gradient={props.gradient}
      headerLayout={props.headerLayout}
      perf={props.perfHudVisible ? perfHud() : undefined}
      animations={animations}
      viewport={MARKET_VIEW}
    >
      <Title sub={LIQUIDATIONS.sub}>{LIQUIDATIONS.title}</Title>
      <LineSeries data={{ label: 'BTC', color: line.color, data: price }} options={line.options} />
      {/* Declared after the line, so the markers draw on top. */}
      <ScatterSeries data={{ label: 'Liquidations', data: liquidations }} options={scatterOptions(props)} />
      {renderOverlays(props)}
    </ChartContainer>
  );
}

function withLogY(axis: AxisConfig, scale: ReturnType<typeof logScale>): AxisConfig {
  return { ...axis, y: { ...axis.y, scale } };
}

function LatencyChart(props: ChartProps) {
  const colors = sideColors(props.theme);
  const ok = props.theme.seriesColors[0];
  const feed = useFeed({
    create: () => new LatencyFeed({ ok, error: colors.down }),
    key: `${ok}|${colors.down}`,
    live: props.streaming,
  });
  const { requests, p95 } = feed.requests;
  const scale = useMemo(() => logScale(), []);
  const axis = useMemo(() => withLogY(props.axis, scale), [props.axis, scale]);
  const line = quietLine(props.theme);
  const animations = useAnimationsProp(props);

  return (
    <ChartContainer
      theme={props.theme}
      axis={axis}
      gradient={props.gradient}
      headerLayout={props.headerLayout}
      perf={props.perfHudVisible ? perfHud() : undefined}
      animations={animations}
      viewport={LATENCY_VIEW}
    >
      <Title sub={LATENCY.sub}>{LATENCY.title}</Title>
      <ScatterSeries data={{ label: 'Requests', data: requests }} options={latencyOptions(props)} />
      <LineSeries data={{ label: 'p95', color: line.color, data: p95 }} options={line.options} />
      {renderOverlays(props)}
    </ChartContainer>
  );
}

// --- Controls -------------------------------------------------------------

const DISPLAY_EXTRA: SectionSpec = {
  id: 'display-scatter',
  title: 'Display',
  extend: 'display',
  icon: ICONS.display,
  rows: [
    {
      key: 'tooltipVisible',
      label: 'Tooltip',
      hint: 'The marker under the pointer',
      render: (v, onChange) => <Toggle checked={v as boolean} onChange={onChange as (v: boolean) => void} />,
    },
    {
      key: 'crosshairVisible',
      label: 'Crosshair',
      render: (v, onChange) => <Toggle checked={v as boolean} onChange={onChange as (v: boolean) => void} />,
    },
  ] as RowSpec[],
};

const SERIES_SECTION: SectionSpec = {
  id: 'series',
  title: 'Series',
  icon: ICONS.series,
  rows: [
    {
      key: 'shape',
      label: 'Shape',
      hint: 'Points with no own shape',
      render: (v, onChange) => (
        <ToggleGroup<ScatterShape>
          value={v as ScatterShape}
          options={[
            { value: 'circle', label: 'Circle' },
            { value: 'square', label: 'Square' },
            { value: 'triangle', label: 'Triangle' },
            { value: 'diamond', label: 'Diamond' },
          ]}
          onChange={onChange as (v: ScatterShape) => void}
        />
      ),
    },
    {
      key: 'minRadius',
      label: 'Min radius',
      hint: 'Liquidations only',
      render: (v, onChange) => (
        <Slider value={v as number} min={1} max={8} step={1} suffix="px" onChange={onChange as (v: number) => void} />
      ),
    },
    {
      key: 'maxRadius',
      label: 'Max radius',
      hint: 'The largest size',
      render: (v, onChange) => (
        <Slider value={v as number} min={8} max={32} step={2} suffix="px" onChange={onChange as (v: number) => void} />
      ),
    },
    {
      key: 'fillOpacity',
      label: 'Fill opacity',
      render: (v, onChange) => (
        <Slider value={v as number} min={0.1} max={1} step={0.1} onChange={onChange as (v: number) => void} />
      ),
    },
    {
      key: 'outline',
      label: 'Outline',
      render: (v, onChange) => <Toggle checked={v as boolean} onChange={onChange as (v: boolean) => void} />,
    },
    {
      key: 'cluster',
      label: 'Cluster',
      hint: 'Merge overlapped markers',
      render: (v, onChange) => <Toggle checked={v as boolean} onChange={onChange as (v: boolean) => void} />,
    },
  ] as RowSpec[],
};

// --- Code -----------------------------------------------------------------

function liquidationsCodeOptions(s: ChartProps): Record<string, PropValue> {
  const options: Record<string, PropValue> = {};
  if (s.minRadius !== MIN_RADIUS_DEFAULT || s.maxRadius !== MAX_RADIUS_DEFAULT) {
    options.radius = { min: s.minRadius, max: s.maxRadius };
  }

  if (s.shape !== 'circle') options.shape = s.shape;
  if (s.fillOpacity !== FILL_OPACITY_DEFAULT) options.fillOpacity = s.fillOpacity;
  if (!s.outline) options.stroke = { width: 0 };
  if (!s.cluster) options.cluster = false;

  return options;
}

function latencyCodeOptions(s: ChartProps): Record<string, PropValue> {
  const options: Record<string, PropValue> = { radius: 2 };
  if (s.shape !== 'circle') options.shape = s.shape;
  if (s.fillOpacity !== FILL_OPACITY_DEFAULT) options.fillOpacity = s.fillOpacity;
  options.stroke = { width: 0 };
  options.cluster = false;

  return options;
}

const QUIET_LINE_CODE: Record<string, PropValue> = {
  area: { visible: false },
  strokeWidth: 1,
  points: { visible: true, pointPainter: 'pointsWhere((point) => point.hovered, ringPoint())' },
};

function scatterCode(s: ChartProps, card: ScatterCard): ChartCodeConfig {
  const latency = card === LATENCY;
  const axis = latency ? withLogY(s.axis, logScale()) : s.axis;
  const containerProps = buildCartesianContainerProps({ ...s, axis }) ?? {};
  const scatter = {
    component: 'ScatterSeries',
    props: latency
      ? { data: 'requests', options: latencyCodeOptions(s) }
      : { data: 'liquidations', ...withOptions(liquidationsCodeOptions(s)) },
  };
  const line = {
    component: 'LineSeries',
    props: { data: latency ? 'latencyP95' : 'price', options: QUIET_LINE_CODE },
  };

  return {
    title: { text: card.title, sub: card.sub },
    theme: 'catppuccin.theme',
    containerProps: Object.keys(containerProps).length > 0 ? containerProps : undefined,
    components: [
      ...(latency ? [scatter, line] : [line, scatter]),
      ...(s.tooltipVisible ? [{ component: 'Tooltip' }] : []),
      ...(s.crosshairVisible ? [{ component: 'Crosshair' }] : []),
      ...(s.axis?.y?.visible !== false ? [{ component: 'YAxis' }] : []),
      ...(s.axis?.x?.visible !== false ? [{ component: 'XAxis' }] : []),
    ],
  };
}

function withOptions(options: Record<string, PropValue>): { options?: Record<string, PropValue> } {
  return Object.keys(options).length > 0 ? { options } : {};
}

export function ScatterPage({ theme }: { theme: ChartTheme }) {
  return (
    <Playground<ScatterSettings>
      id="scatter"
      theme={theme}
      animationKinds={['line']}
      mobileRowHeight={300}
      extraDefaults={() => ({
        shape: 'circle',
        minRadius: MIN_RADIUS_DEFAULT,
        maxRadius: MAX_RADIUS_DEFAULT,
        fillOpacity: FILL_OPACITY_DEFAULT,
        outline: true,
        cluster: true,
        tooltipVisible: true,
        crosshairVisible: true,
      })}
      sections={[DISPLAY_EXTRA, SERIES_SECTION]}
      charts={(props) => (
        <>
          <Cell theme={props.theme} cardId={LIQUIDATIONS.id}>
            <LiquidationsChart key={`${props.perfHudVisible}-l`} {...props} />
          </Cell>
          <Cell theme={props.theme} cardId={LATENCY.id}>
            <LatencyChart key={`${props.perfHudVisible}-r`} {...props} />
          </Cell>
        </>
      )}
      cards={(s): PlaygroundCard[] =>
        [LIQUIDATIONS, LATENCY].map((card) => ({
          id: card.id,
          title: card.title,
          sub: card.sub,
          code: scatterCode(s, card),
        }))
      }
    />
  );
}
