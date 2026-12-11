/**
 * Chart constructor options — the public `ChartOptions` shape plus the
 * three resolver helpers (`resolvePadding`, `resolveMaxVisibleBars`,
 * `resolvePerfOptions`) chart construction runs at instantiation time.
 *
 * Lives in its own module so chart.ts stays focused on the runtime
 * controller; option types / defaults / merge logic doesn't need to be
 * read together with the render loop.
 */

import type { AnimationsConfig } from '../animation/config';
// Type-only on purpose: a value import of PerfMonitor would drag the perf
// module into every bundle. The chart receives perf code via the option.
import type { PerfConfig } from '../perf/perf-hud';
import type { PerfMonitor } from '../perf/perf-monitor';
import type { ThemeInput } from '../theme/create';
import type { AxisConfig, HorizontalPadding, VisibleRangeSpec, YAxisConfig } from '../types';
import { DEFAULT_MAX_VISIBLE_BARS, MIN_VISIBLE_BARS } from './pan-zoom-math';

/** Which data side the user pulled past during a gesture. */
export type EdgeSide = 'left' | 'right';

/**
 * Host-controlled visual state for a chart edge:
 * - `idle`: nothing rendered (default).
 * - `loading`: a subtle spinner appears in the overshoot area.
 * - `no-data`: a dashed boundary line + "No more data" label appears at the data edge.
 * - `has-more`: reserved — currently behaves like `idle`. Use when more data exists but is not being fetched.
 */
export type EdgeState = 'idle' | 'loading' | 'no-data' | 'has-more';

/** Payload for {@link ChartOptions.onEdgeReached}. */
export interface EdgeReachedInfo {
  side: EdgeSide;
  /** Time units the view sits past the padded data edge. */
  overshoot: number;
  /** The data edge that was crossed: the first point's time on the left, the last point's on the right. */
  boundaryTime: number;
}

/** Background grid lines. Every field defaults to `true`. */
export interface GridOptions {
  /** Show the grid. */
  visible?: boolean;
  /** Horizontal lines at the Y-axis ticks. */
  horizontal?: boolean;
  /** Vertical lines at the X-axis ticks. A category axis never draws them. */
  vertical?: boolean;
}

/** Gridline directions from {@link GridOptions}; an omitted direction stays on. */
export function resolveGridLines(grid: GridOptions | undefined): { horizontal: boolean; vertical: boolean } {
  return { horizontal: grid?.horizontal !== false, vertical: grid?.vertical !== false };
}

/** Options passed when creating a new ChartInstance. */
export interface ChartOptions {
  /** A preset (`githubLight`) or its `.theme`. */
  theme?: ThemeInput;
  axis?: AxisConfig;
  /**
   * Named secondary Y scales, keyed by id — a time series opts in with its
   * `scale` option. Each one autoscales from its own series and animates
   * like the default scale; X stays shared. Same fields as `axis.y`, except
   * `position` defaults to the side opposite the default axis. One axis
   * column fits on each side: a visible scale whose side is taken renders
   * as an overlay (no column), as does `visible: false`. Grid lines follow
   * the default scale. Live — `chart.setScales()` updates it after construction.
   */
  scales?: Record<string, YAxisConfig>;
  /**
   * Viewport padding. `top`/`bottom` are in pixels. `left`/`right` accept either pixels (`50`)
   * or data intervals (`{ intervals: 3 }`). Defaults: `{ top: 20, bottom: 20, right: { intervals: 3 }, left: { intervals: 0.5 } }`.
   */
  padding?: {
    top?: number;
    bottom?: number;
    right?: HorizontalPadding;
    left?: HorizontalPadding;
  };
  /**
   * Viewport-level streaming behavior.
   */
  viewport?: {
    /**
     * Most bars the chart's own fit shows. The first data load fits every bar
     * up to this count; while the data holds fewer, streamed bars widen the
     * window, and once it is full the window keeps its width and follows the
     * latest bar. `fitContent()` and an explicit bar count are not capped.
     * Default: 200. Values below 2 are clamped.
     */
    maxVisibleBars?: number;
    /**
     * Initial visible range applied **before** the first paint after data
     * arrives. Same shape as `ChartInstance.setVisibleRange` (a bar count,
     * an explicit `{from, to}` window, or a `{from, bars}` warm-up pair).
     * Calling `setVisibleRange` after mount via `useEffect` runs post-paint
     * and visually re-zooms the chart on the next frame; this option folds
     * the same intent into the first render so the very first paint
     * already shows the requested window.
     *
     * It stays the chart's window until the user zooms or pans or the app
     * sets a range, so a series that loads later or data set again keeps it.
     * A bar count widens with streamed bars until it holds that many; a
     * `{from, …}` window ends once streaming moves it.
     */
    initialRange?: VisibleRangeSpec;
  };
  /** Enable zoom, pan, and crosshair interactions. Defaults to true. */
  interactive?: boolean;
  /**
   * When the chart draws the crosshair lines and the series hover dots.
   * `'always'` (default): on every hover. `'component'`: only while a crosshair
   * component is attached with `chart.attachCrosshair()`. The framework
   * containers set `'component'`, so `<Crosshair />` shows and hides them.
   */
  crosshair?: 'always' | 'component';
  /**
   * Keep the chart readable without pixels. Default `true`: the main canvas gets
   * `role="img"` and an `aria-label` summary, and a visually hidden element holds
   * the full `describe()` text (with its issues outside production builds).
   * Updates at most once a second. `chart.setAccessibility()` changes it live.
   */
  accessibility?: boolean;
  /** Your own `aria-label` for the chart, in place of the generated summary. */
  ariaLabel?: string;
  /**
   * BCP 47 locale applied to the built-in time-axis / tooltip / crosshair
   * date-time formatting (e.g. `'de-DE'`). Default: `'en-US'`. Live —
   * `chart.setLocale()` updates it after construction. Ignored for a series
   * that installs a custom formatter via `chart.timeScale.setFormat()`.
   */
  locale?: string;
  /**
   * IANA timezone applied to the same built-in date-time formatting (e.g.
   * `'America/New_York'`). Default: the browser's local timezone. Live —
   * `chart.setTimeZone()` updates it after construction.
   */
  timeZone?: string;
  /** Background grid configuration. Default: `{ visible: true }`. */
  grid?: GridOptions;
  /**
   * Soft alpha fade applied at the edges of the plot area. Anything the main
   * layer draws inside a zone (series, grid, time-region bands) dissolves to
   * transparent as it approaches the edge: horizontally sliding under the
   * Y-axis labels (the axis side, **on by default**), toward a floating
   * Title / InfoBar at the top (`top`), or out the edge opposite the axis.
   * The mask *erases* pixels rather than painting a cover color,
   * so it stays correct over any container background — including the
   * optional CSS gradient. Live — `chart.setFade()` updates it after
   * construction.
   */
  fade?: FadeConfig;
  /**
   * Animation control. Grouped as `axis: { y, x, ticks }` (axis-side
   * behaviour), `toggle` (series visibility — alpha + Y refit), and
   * `series.{line,candlestick,bar,pie}` (per-series-type data tweens).
   * See {@link AnimationsConfig} for the full shape and defaults.
   *
   * Shorthands:
   * - `animations: true` (or omitted) uses built-in defaults.
   * - `animations: false` disables every animation category.
   *
   * Per-series options (`entryMs`, `smoothMs`, etc.) override chart-level
   * defaults unless the category is explicitly `false` — then the chart-
   * level gate wins.
   */
  animations?: boolean | AnimationsConfig;
  /**
   * Invoked after the user releases a pan/zoom gesture that pulled the
   * viewport past a data edge by more than 10% of the visible range. Hosts
   * typically respond by prefetching more history and calling
   * `ChartInstance.setEdgeState` to show a spinner or "no more data"
   * indicator at the corresponding edge.
   */
  onEdgeReached?: (info: EdgeReachedInfo) => void;
  /**
   * Runtime performance instrumentation. Opt-in — absent by default so the
   * hot render path stays free of timing/counting overhead, and so bundles
   * without instrumentation carry no perf code at all (the chart never
   * imports it; whatever you pass here is what ships).
   *
   * - omitted — no instrumentation, no HUD.
   * - `perfHud()` — monitor + visible HUD overlay (replaces the old `perf: true`).
   * - `PerfMonitor` instance — instrument without a HUD; useful when the host
   *   consumes stats via `monitor.onFrame` and renders its own UI, or when
   *   several charts share one telemetry sink.
   */
  perf?: PerfMonitor | PerfConfig;
}

// =============================================================================
// Edge fade mask
// =============================================================================

/** Shape of {@link ChartOptions.fade}. */
export interface FadeConfig {
  /** Fade-zone height in CSS pixels, measured down from the top of the plot
   *  area. `0` / omitted disables the mask. */
  top?: number;
  /**
   * Width in CSS pixels of the horizontal dissolve at the right edge.
   *
   * On the Y-axis side (the default `axis.y.position`) this is the total
   * width of a ramp that finishes just inside the axis column — 12px past
   * the pane edge, before the label glyphs start — so content melts on
   * approach (pan / tail-scroll exit) and is fully gone before it can cross
   * any axis text; the rest of the width runs backward into the pane as a
   * soft lead-in. **Defaults to a 60px ramp** there — on out of the box,
   * except on a category axis and on an order book (`depth`), which cannot
   * scroll under the column (the book fades its own fill, see its `fillFade`);
   * `0` disables. A no-op while the Y axis is hidden.
   *
   * On the side opposite the axis it's a plain zone at the pane edge —
   * content leaving the plot dissolves instead of hard-clipping at the
   * canvas boundary. Off by default.
   *
   * A chart whose series are all spatial (pie, heatmap) has no axis column,
   * so both sides take the plain zone, off by default.
   */
  right?: number;
  /**
   * Width in CSS pixels of the horizontal dissolve at the left edge. Same
   * rules as {@link right}, except that with `axis.y.position: 'left'` the
   * ramp (60px by default) finishes at the pane edge rather than under the
   * column: data scrolls out through the left edge and isn't drawn past it.
   */
  left?: number;
}

export interface ResolvedFade {
  top: number;
  /** `null` = auto: the built-in 60px ramp on the Y-axis side, off on the other;
   *  off on both sides of a spatial-only chart, a category axis or an order book. */
  right: number | null;
  left: number | null;
}

/** Non-negative finite pixels, or `0` for anything else. */
function resolveFadeSize(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 0;

  return value;
}

/** Collapse the `fade` option into concrete pixel sizes — negative and
 *  non-finite values resolve to `0` (mask off). An omitted side resolves to
 *  `null` (auto): which side that turns on depends on the Y-axis position,
 *  so the draw pass decides. */
export function resolveFade(input: ChartOptions['fade']): ResolvedFade {
  return {
    top: resolveFadeSize(input?.top),
    right: input?.right === undefined ? null : resolveFadeSize(input.right),
    left: input?.left === undefined ? null : resolveFadeSize(input.left),
  };
}

// =============================================================================
// Perf
// =============================================================================

export interface ResolvedPerfOptions {
  monitor: PerfMonitor | null;
  /** True when the config constructed the monitor; false for caller-supplied
   *  monitors we must not destroy. */
  ownsMonitor: boolean;
  /** HUD mount carried by the config, or `null` when no HUD was requested. */
  hud: PerfConfig['hud'] | null;
}

/**
 * Collapse the `perf` option into a concrete monitor + HUD decision.
 * Returning `{ monitor: null }` preserves the zero-instrumentation path —
 * no Proxy, no timing, no HUD. Duck-types on purpose: an `instanceof
 * PerfMonitor` check would be a value import and drag the perf module into
 * every bundle.
 */
export function resolvePerfOptions(input: ChartOptions['perf']): ResolvedPerfOptions {
  if (!input) return { monitor: null, ownsMonitor: false, hud: null };

  if (typeof input !== 'object' || !('monitor' in input || 'recordFrame' in input)) {
    throw new Error(
      '[wick-charts] The `perf: true` / option-object forms were replaced by config factories — ' +
        'pass `perf: perfHud()` for a monitor with the HUD overlay, or a `PerfMonitor` instance ' +
        'for HUD-less instrumentation. Importing the factory is what pulls perf code into the bundle.',
    );
  }

  // Bare monitor — instrument without a HUD, caller owns the lifecycle.
  if ('recordFrame' in input) return { monitor: input, ownsMonitor: false, hud: null };

  return { monitor: input.monitor, ownsMonitor: input.ownsMonitor ?? false, hud: input.hud ?? null };
}

// =============================================================================
// Padding
// =============================================================================

export interface ResolvedPadding {
  top: number;
  bottom: number;
  right: HorizontalPadding;
  left: HorizontalPadding;
}

const DEFAULT_PADDING: ResolvedPadding = {
  top: 20,
  bottom: 20,
  right: { intervals: 3 },
  left: { intervals: 0.5 },
};

export function resolvePadding(input: ChartOptions['padding']): ResolvedPadding {
  return {
    top: input?.top ?? DEFAULT_PADDING.top,
    bottom: input?.bottom ?? DEFAULT_PADDING.bottom,
    right: input?.right ?? DEFAULT_PADDING.right,
    left: input?.left ?? DEFAULT_PADDING.left,
  };
}

/**
 * Shallow-compare two horizontal padding values (pixels or `{ intervals }`).
 * Used by `setPadding` to decide whether a viewport refit is needed.
 */
export function isSameHorizontalPadding(a: HorizontalPadding, b: HorizontalPadding): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (typeof a === 'object' && typeof b === 'object') return a.intervals === b.intervals;

  return false;
}

// =============================================================================
// Viewport / data
// =============================================================================

/**
 * Resolve the `options.viewport.maxVisibleBars` config into a clamped
 * integer. Mirrors the validation the viewport used to do in its constructor.
 */
export function resolveMaxVisibleBars(input?: number): number {
  if (input === undefined) return DEFAULT_MAX_VISIBLE_BARS;
  if (!Number.isFinite(input)) return DEFAULT_MAX_VISIBLE_BARS;

  return Math.max(MIN_VISIBLE_BARS, Math.floor(input));
}
