import {
  type CSSProperties,
  Children,
  Fragment,
  type ReactElement,
  type ReactNode,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  type AnimationsConfig,
  type AxisConfig,
  ChartInstance,
  type ChartOptions,
  type ChartTheme,
  type CrosshairPosition,
  type EdgeReachedInfo,
  type FadeConfig,
  type GridOptions,
  type PointClickInfo,
  type SeriesHoverInfo,
  type ThemePreset,
  type VisibleRange,
  type VisibleRangeSpec,
  type YAxisConfig,
  catppuccin,
  deepEqual,
  resolveTheme,
} from '@wick-charts/core';

type PerfOption = NonNullable<ChartOptions['perf']>;

/** Run-out below the measured header (CSS px) for the auto `fade` zone —
 *  content starts dissolving this far before it slides under the header. */
const FADE_AUTO_BAND = 24;

/** Root style keys the `background` shorthand resets, prefixed ones included. */
const BACKGROUND_KEY = /^(background|WebkitBackground|MozBackground)/;

function subscribeNever(): () => void {
  return () => {};
}

import { ChartContext } from './context';
import { useAxisLayout } from './store-bridge';
import { ThemeProvider, useThemeOptional } from './ThemeContext';
// Slot components (Title, Legend, PieLegend, InfoBar, Navigator) are matched
// via their static slot marker, NOT imported here — a value import would pull
// every slot component (and the core navigator stack behind <Navigator>) into
// any bundle that uses <ChartContainer>. Type-only imports are free.
import type { LegendProps } from './ui/Legend';
import type { PieLegendProps } from './ui/PieLegend';
import { slotOf } from './ui/slot';
import { useStableOptions } from './use-stable-options';

/** Props for the {@link ChartContainer} component. */
export interface ChartContainerProps {
  /** Series components and UI overlays (Tooltip, XAxis, etc.) rendered inside the chart. */
  children?: ReactNode;
  /** Visual theme: a preset (`githubLight`) or its `.theme`. Live — changing this at runtime updates all themed elements. */
  theme?: ChartTheme | ThemePreset;
  /** Grouped axis configuration (Y/X visibility, bounds, sizing). Live. */
  axis?: AxisConfig;
  /**
   * Named secondary Y scales, keyed by id — a series opts in with its `scale`
   * prop and autoscales on its own, sharing the time axis. Same fields as
   * `axis.y`; `position` defaults to the side opposite the default axis. One
   * axis column fits on each side — render it with `<YAxis scale="id" />`.
   * Live.
   */
  scales?: Record<string, YAxisConfig>;
  /**
   * Viewport padding around the plot area. Live — a later change re-applies
   * via `chart.setPadding`. Set every side to `0` for an edge-to-edge
   * sparkline.
   *
   * @default `{ top: 20, bottom: 20, right: { intervals: 3 }, left: { intervals: 0.5 } }`
   */
  padding?: {
    /** Pixels of empty space above the plot area. Default `20`. */
    top?: number;
    /** Pixels of empty space below the plot area. Default `20`. */
    bottom?: number;
    /**
     * Empty space on the right edge. A `number` is pixels (e.g. `50`); an
     * object pads by data intervals on the time axis (e.g. `{ intervals: 3 }`
     * leaves room for three more bars/candles past the latest point). Default
     * `{ intervals: 3 }`.
     */
    right?: number | { intervals: number };
    /**
     * Empty space on the left edge. A `number` is pixels; an object pads by
     * data intervals on the time axis. Default `{ intervals: 0.5 }` — half a slot, so the first bar or candle is not cut in half.
     */
    left?: number | { intervals: number };
  };
  /**
   * Viewport-level streaming behavior. Captured at mount only — changing this
   * prop after the chart is created is ignored.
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
     * Initial visible range applied before the first paint with data. Same
     * shape as the imperative `chart.setVisibleRange` — pass a bar count
     * (e.g. `35`), an explicit `{from, to}` window, or `{from, bars}` for
     * a warm-up pair. The standard alternative is calling
     * `setVisibleRange` from a `useEffect`, but that runs post-paint and
     * makes the chart visibly re-zoom on the next RAF.
     *
     * It stays the chart's window until the user zooms or pans or the app
     * sets a range, so a series that loads later or data set again keeps it.
     * A bar count widens with streamed bars until it holds that many; a
     * `{from, …}` window ends once streaming moves it. Captured at mount.
     */
    initialRange?: VisibleRangeSpec;
  };
  /**
   * Controlled visible range. Same shape as the imperative
   * `chart.setVisibleRange` — a bar count, an explicit `{from, to}` window, or
   * `{from, bars}`. Every reference/value change applies via
   * `chart.setVisibleRange`, so pair it with {@link onVisibleRangeChange} for a
   * two-way binding; a same-value literal (compared structurally) is a no-op,
   * so an inline object from a parent re-render doesn't re-apply.
   *
   * For an initial window that isn't re-applied on every prop change,
   * use `viewport.initialRange` instead.
   */
  visibleRange?: VisibleRangeSpec;
  /** Show the chart background gradient. Live. Defaults to false. */
  gradient?: boolean;
  /**
   * Enable zoom, pan, and crosshair interactions. Defaults to true.
   *
   * Mount-only — core has no `setInteractive`, so changing this prop after
   * mount is ignored.
   */
  interactive?: boolean;
  /**
   * Background grid configuration. Live. Default: `{ visible: true }`.
   * `{ vertical: false }` keeps only the horizontal lines.
   */
  grid?: GridOptions;
  /**
   * Keep the chart readable without pixels. Live. Default `true`: the canvas gets
   * `role="img"` with a summary `aria-label`, and a visually hidden element holds
   * the full `chart.describe()` text. Updates at most once a second.
   */
  accessibility?: boolean;
  /** Your own `aria-label` for the chart, in place of the generated summary. Live. */
  ariaLabel?: string;
  /**
   * Soft fade-out at the top of the plot area, so series content dissolves
   * under a floating `<Title>` / `<InfoBar>` instead of colliding with it —
   * a Y-axis spring lag, a streaming spike, or a warm-up burst glides into
   * transparency. The mask erases canvas alpha rather than painting a cover
   * color, so it stays correct over a background gradient. Live.
   *
   * Two directions, independently controlled:
   *
   * **X (under the axis)** — panning content slides under the Y-axis column
   * and dissolves instead of hard-clipping at the pane edge. **On by
   * default** as a 60px ramp that finishes just inside the axis column,
   * before the label glyphs — on whichever side `axis.y.position` puts it
   * (a left-axis ramp ends at the pane edge instead). The axis side's key
   * (`{ right }` by default, `{ left }` for a left axis) overrides the total
   * ramp width in CSS px (`0` disables); the other key adds a plain zone at
   * the opposite pane edge (default off). A chart with only pie / heatmap
   * series has no axis column, so both keys add plain zones there.
   *
   * **Top (under the header)** — opt-in. `true` enables the auto zone
   * (measured header + 24px run-out, half the header fold-in released so
   * data rides up into the zone at rest), `{ top }` sets the zone height
   * explicitly, and `{ overlap }` tunes how many px of the fold-in to
   * release (0 keeps the strict fold-in). Off unless one of those is set.
   *
   * `false` — every mask off, strict edges everywhere.
   */
  fade?: boolean | { top?: number; overlap?: number; right?: number; left?: number };
  /**
   * How `<Title>` and `<InfoBar>` are positioned relative to the canvas. Live.
   * - `'overlay'` (default): absolute overlays on top of the canvas — the grid
   *   and Y-axis labels render full-height behind the header strip.
   * - `'inline'`: flex siblings above the canvas — the canvas (and grid) are
   *   shifted down by the measured header height, so nothing renders behind
   *   the title. The chart background still spans the full container.
   */
  headerLayout?: 'overlay' | 'inline';
  /**
   * Animation control. `true` / omitted uses built-in defaults; `false`
   * disables every category. Per-series options on `<LineSeries>` /
   * `<CandlestickSeries>` / `<BarSeries>` override these chart-level
   * defaults unless the category here is explicitly `false`.
   *
   * **Init-only, but diffed by value, not reference.** A same-value inline
   * object literal is a no-op — only a genuine change to the resolved
   * config recreates the underlying `ChartInstance` (and its canvas), since
   * the animation engine doesn't support live reconfiguration yet. Still
   * worth a stable reference (`useMemo(() => ({...}), [deps])`) to avoid the
   * per-render deep-equal check, but forgetting it no longer tears the chart
   * down. In dev mode the container emits a console warning if it detects
   * >3 *genuine* recreates/s.
   */
  animations?: boolean | AnimationsConfig;
  /**
   * Runtime performance instrumentation. Off by default — pass a config
   * factory, not a plain object (that pulls the perf module into your bundle
   * only when you actually use it):
   *
   * - `perfHud()` — attach a {@link PerfMonitor} and render a visible HUD overlay on this chart.
   * - `perfHud({ windowMs, maxSamples, ... })` — same, with monitor options.
   * - `perfHud(existingMonitor)` — attach a visible HUD to an already-created monitor.
   * - a raw {@link PerfMonitor} instance — instrumentation without the HUD.
   *
   * Only read at mount; changing this prop after the chart is created is ignored.
   */
  perf?: PerfOption;
  /**
   * Fired after the user releases a pan/zoom gesture that pulled the viewport
   * past a data edge by more than ~10% of the visible range. Hosts typically
   * respond by prefetching more history.
   *
   * For threshold-based prefetch (load *before* the user fully overshoots),
   * use `<EdgeLoader>` instead — that component subscribes to `viewportChange`
   * and arms when the visible range nears the data edge.
   *
   * Captured at mount only; changing the prop identity later is ignored.
   */
  onEdgeReached?: (info: EdgeReachedInfo) => void;
  /**
   * Fired on a click (or tap) on the chart canvas that isn't the tail end of
   * a pan drag. `info.spatialHit` resolves a pie/heatmap/custom-spatial
   * series directly under the pointer; for a time-series series, resolve the
   * point yourself from `info.time` (`chart.getDataAtTime` /
   * `buildHoverSnapshots`). Live — the latest callback is always used.
   */
  onPointClick?: (info: PointClickInfo) => void;
  /**
   * Fired on a double-click on the chart canvas. The chart also responds by
   * calling `fitContent()`. Live — the latest callback is always used.
   */
  onPointDoubleClick?: (info: PointClickInfo) => void;
  /**
   * Fired when the spatially-hovered series/index changes (pie, heatmap, or
   * a custom spatial kind) — `null` when the pointer leaves every hit area.
   * Live — the latest callback is always used.
   */
  onSeriesHover?: (hit: SeriesHoverInfo | null) => void;
  /**
   * Fired once the underlying `ChartInstance` is constructed — on mount, and
   * again if the chart is ever rebuilt (a genuine `animations` value change).
   * Use this to reach for imperative APIs the declarative props don't cover
   * yet. Live — the latest callback is always used for the next rebuild.
   */
  onReady?: (chart: ChartInstance) => void;
  /**
   * Fired whenever the committed visible range changes — pan, zoom,
   * `fitContent()`, a data update that shifts the tail-scroll window, or a
   * `visibleRange` prop change. Live — the latest callback is always used.
   */
  onVisibleRangeChange?: (range: VisibleRange) => void;
  /**
   * Fired on every crosshair move, with `null` when the pointer leaves the
   * chart. Live — the latest callback is always used.
   */
  onCrosshairMove?: (position: CrosshairPosition | null) => void;
  /**
   * Inline style for the chart's outer wrapper element. The wrapper fills its
   * parent (`height: 100%`) and keeps a 240px `minHeight` floor; pass
   * `minHeight: 0` for a smaller chart. Live.
   */
  style?: CSSProperties;
  /** Extra class for the chart's outer wrapper element. Live. */
  className?: string;
}

/**
 * Split children into `<Title>`, `<Legend>`, `<InfoBar>`, and the rest.
 *
 * Transparently walks through `<React.Fragment>` wrappers so the caller can
 * use normal React patterns — e.g. wrapping children in a conditional
 * fragment or returning fragments from parent components — and still get
 * hoisting. Deeper component boundaries are left alone on purpose: a custom
 * component that internally renders a `<Title>` / `<InfoBar>` is its own DOM
 * subtree and should stay there.
 *
 * Exported for testing — this is pure React-children iteration with no DOM
 * dependencies, so it can be asserted in Node.
 */
export function siftContainerChildren(children: ReactNode): {
  titleEl: ReactElement | null;
  legendEl: ReactElement<LegendProps> | null;
  pieLegendEl: ReactElement<PieLegendProps> | null;
  tooltipLegendEl: ReactElement | null;
  navigatorEl: ReactElement | null;
  overlay: ReactNode[];
} {
  let titleEl: ReactElement | null = null;
  let legendEl: ReactElement<LegendProps> | null = null;
  let pieLegendEl: ReactElement<PieLegendProps> | null = null;
  let tooltipLegendEl: ReactElement | null = null;
  let navigatorEl: ReactElement | null = null;
  const overlay: ReactNode[] = [];

  const visit = (child: ReactNode): void => {
    if (isValidElement(child) && child.type === Fragment) {
      // Unwrap fragments recursively — fragments don't produce DOM nodes,
      // so a Title/Legend/InfoBar nested in one is still a layout-level sibling.
      Children.forEach((child as ReactElement<{ children?: ReactNode }>).props.children, visit);
      return;
    }
    if (isValidElement(child)) {
      const slot = slotOf(child.type);
      if (slot === 'title') {
        titleEl = child;
        return;
      }
      if (slot === 'legend') {
        legendEl = child as ReactElement<LegendProps>;
        return;
      }
      if (slot === 'pieLegend') {
        // `position='overlay'` opts back into the old absolute-positioned
        // layout, so we leave it in the overlay array for that path only.
        const typed = child as ReactElement<PieLegendProps>;
        if (typed.props.position === 'overlay') {
          overlay.push(child);
        } else {
          pieLegendEl = typed;
        }
        return;
      }
      if (slot === 'infoBar') {
        tooltipLegendEl = child;
        return;
      }
      if (slot === 'navigator') {
        navigatorEl = child;
        return;
      }
    }
    overlay.push(child);
  };

  Children.forEach(children, visit);
  return { titleEl, legendEl, pieLegendEl, tooltipLegendEl, navigatorEl, overlay };
}

/**
 * Top-level React wrapper that creates a {@link ChartInstance} and provides it to children via context.
 * Owns the DOM container and canvas lifecycle; renders children as an overlay layer.
 *
 * Detects `<Title>`, `<InfoBar>`, and `<Legend>` children and positions them as:
 *   - Title + InfoBar — absolutely-positioned *overlays* stacked at the top of the canvas
 *     block, so the canvas (and therefore the grid) fills the full container height. The stacked
 *     height is measured and fed back into `chart.setPadding({ top })` so series data stays below
 *     them.
 *   - Legend — flex sibling at the bottom (or right, when `position="right"`), so its height is
 *     reserved by browser layout.
 */
export function ChartContainer({
  children,
  theme,
  axis,
  scales,
  padding,
  viewport,
  gradient = false,
  interactive,
  grid,
  accessibility,
  ariaLabel,
  fade,
  headerLayout = 'overlay',
  perf,
  animations,
  visibleRange,
  onEdgeReached,
  onPointClick,
  onPointDoubleClick,
  onSeriesHover,
  onReady,
  onVisibleRangeChange,
  onCrosshairMove,
  style,
  className,
}: ChartContainerProps) {
  // Mount-only: capture the initial perf option in a ref so later renders with
  // a new object identity don't recreate the chart or remount the HUD.
  const perfRef = useRef(perf);
  // Same mount-only capture for the edge callback — the chart binds it once.
  const onEdgeReachedRef = useRef(onEdgeReached);
  // Live callback refs — updated every render (not just at mount), read from
  // a single stable listener registered once the chart exists. Unlike
  // `onEdgeReachedRef` above, a fresh inline callback here is picked up on
  // the next event without re-subscribing or recreating the chart.
  const onPointClickRef = useRef(onPointClick);
  onPointClickRef.current = onPointClick;
  const onPointDoubleClickRef = useRef(onPointDoubleClick);
  onPointDoubleClickRef.current = onPointDoubleClick;
  const onSeriesHoverRef = useRef(onSeriesHover);
  onSeriesHoverRef.current = onSeriesHover;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onVisibleRangeChangeRef = useRef(onVisibleRangeChange);
  onVisibleRangeChangeRef.current = onVisibleRangeChange;
  const onCrosshairMoveRef = useRef(onCrosshairMove);
  onCrosshairMoveRef.current = onCrosshairMove;
  const contextTheme = useThemeOptional();
  const resolvedTheme = theme ? resolveTheme(theme) : (contextTheme ?? undefined);
  // What the chart and its overlays show: the prop, else the default the chart starts with.
  const activeTheme = resolvedTheme ?? catppuccin.theme;

  const rootRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ChartInstance | null>(null);
  const [_, setRevision] = useState(0);

  // Deep-compare latch: a fresh inline `animations` literal has a new
  // reference every render but usually the same values. Reassign the ref
  // only when the structural content actually differs, so `stableAnimations`
  // keeps its old reference (and the rebuild effect below doesn't re-fire)
  // across renders that don't really change anything.
  const animationsIdentityRef = useRef(animations);
  if (!deepEqual(animationsIdentityRef.current, animations)) {
    animationsIdentityRef.current = animations;
  }
  const stableAnimations = animationsIdentityRef.current;

  // Dev-only: warn when `animations` reference identity changes more than
  // three times per second. The most common cause is a parent re-rendering
  // with a fresh inline object; ChartInstance is no longer reconfigurable
  // post-construction, so each new reference is a full canvas teardown.
  const recreateStampsRef = useRef<number[]>([]);

  // useLayoutEffect — synchronous, runs before paint. Re-runs when
  // `stableAnimations` changes by reference — which, thanks to the deep-equal
  // latch above, only happens when the resolved values actually differ, not
  // on every render of a caller that passes a fresh inline object literal.
  // Chart-level animation timings, the Y transition factory, and per-series
  // timings are still init-only contracts in Phase 2, so a genuine value
  // change is still a full rebuild.
  useLayoutEffect(() => {
    if (!containerRef.current) return;

    const options: ChartOptions = {};
    if (axis) options.axis = axis;
    if (scales) options.scales = scales;
    if (resolvedTheme) options.theme = resolvedTheme;
    if (padding) options.padding = padding;
    if (viewport) options.viewport = viewport;
    if (interactive !== undefined) options.interactive = interactive;
    if (grid !== undefined) options.grid = grid;
    if (accessibility !== undefined) options.accessibility = accessibility;
    if (ariaLabel !== undefined) options.ariaLabel = ariaLabel;
    if (perfRef.current !== undefined) options.perf = perfRef.current;
    if (stableAnimations !== undefined) options.animations = stableAnimations;
    if (onEdgeReachedRef.current) options.onEdgeReached = onEdgeReachedRef.current;
    // Seed the fade config so the very first frame is already correct — the
    // setFade effect below lands the header-measured top zone, but an
    // opted-out chart must not flash the default X mask for one paint.
    if (fade === false) {
      options.fade = { top: 0, right: 0, left: 0 };
    } else if (typeof fade === 'object') {
      const seed: FadeConfig = {};
      if (fade.top !== undefined) seed.top = fade.top;
      if (fade.right !== undefined) seed.right = fade.right;
      if (fade.left !== undefined) seed.left = fade.left;
      options.fade = seed;
    }
    // `<Crosshair />` shows the crosshair lines and the series hover dots.
    options.crosshair = 'component';
    chartRef.current = new ChartInstance(containerRef.current, options);
    onReadyRef.current?.(chartRef.current);

    if (process.env.NODE_ENV !== 'production') {
      const now = performance.now();
      const stamps = recreateStampsRef.current;
      stamps.push(now);
      while (stamps.length > 0 && now - stamps[0] > 1000) stamps.shift();
      if (stamps.length > 3) {
        console.warn(
          '[wick-charts] <ChartContainer> recreated the chart >3 times in the last second. ' +
            'The `animations` prop is init-only — its resolved value is genuinely changing on ' +
            'every render (a deep-equal check already ignores same-value object literals). ' +
            'Wrap it in useMemo(() => ({...}), [deps]) so it only changes when you mean it to.',
        );
      }
    }

    // The init path above already propagated `grid` into the chart. The
    // effect below also writes it for live updates, but it needs to fire
    // on the same commit so an initial `grid={{visible:false}}` isn't
    // silently reset.
    setRevision((r) => r + 1);

    return () => {
      chartRef.current?.destroy();
      chartRef.current = null;
    };
  }, [stableAnimations]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    // Dropping the prop restores the default theme the chart was built with.
    if (chart.getTheme() !== activeTheme) chart.setTheme(activeTheme);
  }, [activeTheme]);

  useEffect(() => {
    if (chartRef.current && axis) {
      chartRef.current.setAxis(axis);
    }
  }, [
    axis?.y?.position,
    axis?.y?.width,
    axis?.y?.scale,
    axis?.y?.min,
    axis?.y?.max,
    axis?.y?.visible,
    axis?.x?.height,
    axis?.x?.visible,
    axis?.x?.type,
    axis?.x?.panZoom,
    axis?.x?.padding?.inner,
    axis?.x?.padding?.outer,
  ]);

  // Deep-compare latch: a fresh inline `scales` literal must not refit every render.
  const stableScales = useStableOptions(scales);
  useEffect(() => {
    chartRef.current?.setScales(stableScales);
  }, [stableScales]);

  // Top-overlay height (title + info bar) — measured below. Declared here so
  // the padding effect can fold it into `padding.top`.
  const topOverlayRef = useRef<HTMLDivElement>(null);
  const [topOverlayHeight, setTopOverlayHeight] = useState(0);

  // Fade resolution — shared by the header fold-in below and the `setFade`
  // effect further down. The top mask is opt-in: `true`, `{ top }`, or
  // `{ overlap }` arms it (a pure X config like `{ right: 0 }` does not).
  // In auto mode the overlap defaults to half the measured header — with the
  // full fold-in intact the zone would cover only padding, and enabling the
  // fade would change nothing visible at rest. Explicit `overlap` (including
  // 0) wins; `overlap` applies only while the mask is on, since without it
  // data under the header would just recreate the collision the strict
  // fold-in exists to prevent.
  const fadeConf = typeof fade === 'object' ? fade : {};
  const fadeTopRequested =
    typeof fade === 'object' ? fade.top !== undefined || fade.overlap !== undefined : fade === true;
  const fadeEnabled = fade !== false && fadeTopRequested;
  const autoOverlap = topOverlayHeight / 2;
  const fadeOverlap = fadeEnabled ? Math.max(0, fadeConf.overlap ?? autoOverlap) : 0;
  const autoFadeTop =
    headerLayout === 'overlay' && topOverlayHeight > 0 ? topOverlayHeight + FADE_AUTO_BAND : FADE_AUTO_BAND;
  const resolvedFadeTop = fadeEnabled ? (fadeConf.top ?? autoFadeTop) : 0;

  // In 'inline' mode the canvas itself is shorter (browser flex reserves the
  // header height), so adding topOverlayHeight here would double-shift the
  // data. Only the overlay mode needs the fold-in. Depend on `headerExtra`
  // below instead of `topOverlayHeight` so inline-mode header resizes don't
  // fire redundant `chart.setPadding(...)` calls (headerExtra stays 0).
  const headerExtra = headerLayout === 'overlay' ? Math.max(0, topOverlayHeight - fadeOverlap) : 0;

  // useLayoutEffect (not useEffect) so the header-height fold-in lands
  // before the browser paints the chart for the first time. With
  // `useEffect` the padding update would fire AFTER paint, causing a
  // visible "chart drawn, then everything shifts down by the header
  // height on the next frame" jump on initial mount.
  useLayoutEffect(() => {
    const current = chartRef.current;
    if (!current) return;
    const userTop = padding?.top ?? 20;
    const merged: ChartOptions['padding'] = {
      top: userTop + headerExtra,
      ...(padding?.bottom !== undefined ? { bottom: padding.bottom } : {}),
      ...(padding?.right !== undefined ? { right: padding.right } : {}),
      ...(padding?.left !== undefined ? { left: padding.left } : {}),
    };
    current.setPadding(merged);
  }, [
    padding?.top,
    padding?.bottom,
    typeof padding?.right === 'object' ? padding.right.intervals : padding?.right,
    typeof padding?.left === 'object' ? padding.left.intervals : padding?.left,
    headerExtra,
  ]);

  useEffect(() => {
    if (chartRef.current && grid !== undefined) {
      chartRef.current.setGrid(grid);
    }
  }, [grid?.visible, grid?.horizontal, grid?.vertical]);

  useEffect(() => {
    chartRef.current?.setAccessibility({ enabled: accessibility, label: ariaLabel });
  }, [accessibility, ariaLabel]);

  const chart = chartRef.current;
  const axisLayout = useAxisLayout(chart);

  // `chart` in the deps hands a rebuilt instance the current height too.
  const floatingHeaderHeight = headerLayout === 'overlay' ? topOverlayHeight : 0;
  useLayoutEffect(() => {
    chart?.setHeaderHeight(floatingHeaderHeight);
  }, [chart, floatingHeaderHeight]);

  // Edge fades — `chart` is in the deps so a rebuilt instance (a genuine
  // `animations` change) receives the current zones again; `setFade` no-ops
  // on unchanged values, so the extra fires are free. useLayoutEffect lands
  // the zones before the browser paints the first frame with data. Omitting
  // a side keeps the core's auto default (the under-the-axis ramp on the
  // Y-axis side); only `false` (every mask off) or an explicit value
  // overrides it.
  const fadeRight = typeof fade === 'object' ? fade.right : undefined;
  const fadeLeft = typeof fade === 'object' ? fade.left : undefined;
  const fadeAllOff = fade === false;
  useLayoutEffect(() => {
    if (!chart) return;

    if (fadeAllOff) {
      chart.setFade({ top: 0, right: 0, left: 0 });

      return;
    }

    const next: FadeConfig = { top: resolvedFadeTop };
    if (fadeRight !== undefined) next.right = fadeRight;
    if (fadeLeft !== undefined) next.left = fadeLeft;
    chart.setFade(next);
  }, [chart, resolvedFadeTop, fadeRight, fadeLeft, fadeAllOff]);

  useEffect(() => {
    if (!chart) return;

    const handleClick = (info: PointClickInfo) => onPointClickRef.current?.(info);
    const handleDoubleClick = (info: PointClickInfo) => onPointDoubleClickRef.current?.(info);
    const handleSeriesHover = (hit: SeriesHoverInfo | null) => onSeriesHoverRef.current?.(hit);
    const handleCrosshairMove = (position: CrosshairPosition | null) => onCrosshairMoveRef.current?.(position);
    const handleVisibleRangeChange = () => {
      const range = chart.getVisibleRange();
      // The range has no span until the first viewport commit.
      if (range.to <= range.from) return;

      onVisibleRangeChangeRef.current?.(range);
    };
    chart.on('pointClick', handleClick);
    chart.on('pointDoubleClick', handleDoubleClick);
    chart.on('seriesHover', handleSeriesHover);
    chart.on('crosshairMove', handleCrosshairMove);
    chart.on('viewportChange', handleVisibleRangeChange);
    chart.on('dataUpdate', handleVisibleRangeChange);
    chart.on('seriesChange', handleVisibleRangeChange);

    return () => {
      chart.off('pointClick', handleClick);
      chart.off('pointDoubleClick', handleDoubleClick);
      chart.off('seriesHover', handleSeriesHover);
      chart.off('crosshairMove', handleCrosshairMove);
      chart.off('viewportChange', handleVisibleRangeChange);
      chart.off('dataUpdate', handleVisibleRangeChange);
      chart.off('seriesChange', handleVisibleRangeChange);
    };
  }, [chart]);

  // Controlled visible range: only re-apply when the resolved value actually
  // differs from what we last applied ourselves, so feeding the range from
  // `onVisibleRangeChange` back into this prop (the standard two-way-binding
  // shape) doesn't re-trigger `setVisibleRange` with an unchanged spec on
  // every render. The latch remembers which instance it applied to — a chart
  // rebuild (e.g. an `animations` change) must receive the range again even
  // though the spec's value hasn't moved.
  const lastAppliedVisibleRangeRef = useRef<{ chart: ChartInstance; spec: VisibleRangeSpec } | undefined>(undefined);
  useEffect(() => {
    if (!chart || visibleRange === undefined) return;

    const last = lastAppliedVisibleRangeRef.current;
    if (last !== undefined && last.chart === chart && deepEqual(last.spec, visibleRange)) return;

    lastAppliedVisibleRangeRef.current = { chart, spec: visibleRange };
    chart.setVisibleRange(visibleRange);
  }, [chart, visibleRange]);

  const { titleEl, legendEl, pieLegendEl, tooltipLegendEl, navigatorEl, overlay } = siftContainerChildren(children);
  const legendPosition = legendEl?.props.position ?? 'bottom';
  const pieLegendPosition = pieLegendEl?.props.position ?? 'bottom';
  // Either legend type can pull the layout into row-mode. `Legend` and
  // `PieLegend` are mutually exclusive in practice (line vs pie chart), so we
  // just OR the two position checks.
  const isLegendRight = legendPosition === 'right' || pieLegendPosition === 'right';

  const [gtop, gbot] = activeTheme.chartGradient;
  const bg = activeTheme.background;
  const backgroundStyle = gradient ? `linear-gradient(to bottom, ${gtop} 0%, ${bg} 70%, ${gbot} 100%)` : bg;

  // Measure the stacked overlay (Title + InfoBar) height and feed it
  // into the padding effect above so data stays below them even though the
  // canvas itself fills the whole container. Only needed in 'overlay' mode —
  // 'inline' mode lets browser flex layout reserve header height directly,
  // so we skip the ResizeObserver entirely and clear any stale measurement.
  useLayoutEffect(() => {
    if (headerLayout !== 'overlay') {
      setTopOverlayHeight(0);
      return;
    }
    const el = topOverlayRef.current;
    if (!el) {
      // When neither Title nor InfoBar is present the overlay wrapper
      // isn't rendered — clear any stale measured height so `padding.top`
      // drops back to the user's configured value on the next effect run.
      setTopOverlayHeight(0);
      return;
    }
    const update = () => setTopOverlayHeight(el.getBoundingClientRect().height);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
    // `chart !== null` is in deps so the measurement re-runs once the
    // ChartInstance is attached — on the first pass the overlay wrapper is
    // gated behind `chart && (...)` so the ref is null; without this dep
    // React wouldn't re-fire when the overlay finally mounts.
  }, [titleEl !== null, tooltipLegendEl !== null, headerLayout, chart !== null]);

  const headerStack = (titleEl || tooltipLegendEl) && (
    <div
      data-chart-header=""
      data-chart-top-overlay={headerLayout === 'overlay' ? '' : undefined}
      ref={topOverlayRef}
      style={
        headerLayout === 'overlay'
          ? {
              position: 'absolute',
              top: 0,
              left: 0,
              // Stops at a right Y-axis column, so the InfoBar wraps before the tick labels.
              right: axisLayout?.rightAxisWidth ?? 0,
              // Lower than the series-overlay layer below, so the floating
              // <Tooltip> glass panel renders *above* Title/InfoBar
              // when the cursor hovers near them.
              zIndex: 2,
              pointerEvents: 'none',
              display: 'flex',
              flexDirection: 'column',
            }
          : {
              flexShrink: 0,
              display: 'flex',
              flexDirection: 'column',
              pointerEvents: 'none',
            }
      }
    >
      {titleEl}
      {tooltipLegendEl}
    </div>
  );

  const chartInner = (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        overflow: 'hidden',
      }}
    >
      {chart && (
        <ChartContext.Provider value={chart}>
          <ThemeProvider value={activeTheme}>
            {headerLayout === 'overlay' && headerStack}
            <div
              data-chart-series-overlay=""
              style={{
                position: 'absolute',
                inset: 0,
                pointerEvents: 'none',
                zIndex: 3,
              }}
            >
              {overlay}
            </div>
          </ThemeProvider>
        </ChartContext.Provider>
      )}
    </div>
  );

  const canvasBlock =
    headerLayout === 'inline' ? (
      <div
        data-chart-canvas-block=""
        style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 }}
      >
        {chart && headerStack && (
          <ChartContext.Provider value={chart}>
            <ThemeProvider value={activeTheme}>{headerStack}</ThemeProvider>
          </ChartContext.Provider>
        )}
        {chartInner}
      </div>
    ) : (
      chartInner
    );

  const hoistedLegend = chart && legendEl && (
    <ChartContext.Provider value={chart}>
      <ThemeProvider value={activeTheme}>{legendEl}</ThemeProvider>
    </ChartContext.Provider>
  );

  const hoistedPieLegend = chart && pieLegendEl && (
    <ChartContext.Provider value={chart}>
      <ThemeProvider value={activeTheme}>{pieLegendEl}</ThemeProvider>
    </ChartContext.Provider>
  );

  const hoistedNavigator = chart && navigatorEl && (
    <ChartContext.Provider value={chart}>
      <ThemeProvider value={activeTheme}>{navigatorEl}</ThemeProvider>
    </ChartContext.Provider>
  );

  const rootStyle: CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    width: '100%',
    height: '100%',
    // `height: 100%` resolves to 0 when the parent has no defined height
    // (the common copy-paste-into-an-empty-div case) — a floor keeps the
    // chart visible instead of silently collapsing. Override via `style`.
    minHeight: '240px',
    overflow: 'hidden',
    background: backgroundStyle,
    ...style,
  };

  // Hydration keeps a server background that differs (another theme resolved on the client): React does not patch it.
  // The server snapshot answers while React hydrates.
  const hydrating = !useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!hydrating || !root) return;

    // In style order: the shorthand first, then the longhands it reset.
    for (const [key, value] of Object.entries(rootStyle)) {
      if (!BACKGROUND_KEY.test(key) || value === undefined || value === null) continue;

      const property = key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
      // As React writes it: no background property takes a unitless number.
      const css = typeof value === 'number' ? `${value}px` : String(value);
      root.style.setProperty(property, css);
    }
  }, []);

  return (
    <div ref={rootRef} className={className} style={rootStyle}>
      {/* One stable wrapper for both legend positions. Keeping the tree
          structure identical means React reconciles canvasBlock in place
          when `isLegendRight` flips, preserving the canvas element and
          letting its ResizeObserver re-layout the chart in response to
          the new flex bounds. A branching <> ↔ <div> swap would remount
          the canvas and throw away chart state. */}
      <div
        style={{
          display: 'flex',
          flexDirection: isLegendRight ? 'row' : 'column',
          flex: 1,
          minHeight: 0,
          minWidth: 0,
        }}
      >
        {canvasBlock}
        {hoistedLegend}
        {hoistedPieLegend}
      </div>
      {hoistedNavigator}
    </div>
  );
}
