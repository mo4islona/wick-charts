import type { AnimationState } from '../animation/viewport-engine';
import type { BitmapCoordinateSpace } from '../canvas-manager';
// Type-only — the runtime dependency points the other way (loading-indicator
// reads SeriesKind from here), so this does not create an import cycle.
import type { PlaceholderBar } from '../components/loading-indicator';
import type { ValueStats } from '../data/store';
import type { XScale } from '../scales/x-scale';
import type { YScale } from '../scales/y-scale';
import type { ChartTheme } from '../theme/types';
import type { BandPoint, OHLCData, StackingMode, TimePoint, ValueColor } from '../types';
import type { EdgeStrip } from './edge-strip';

/**
 * Vertical padding reserved at the top/bottom of the chart area.
 *
 * **Unitless on its own** — the unit is fixed by the call site:
 *  - In {@link SeriesRenderContext} / {@link OverlayRenderContext}: **CSS pixels**
 *    (multiply by `scope.verticalPixelRatio` to convert to bitmap pixels).
 *  - In {@link SeriesRenderer.hitTest}: **bitmap pixels** (the chart pre-scales
 *    so the values align with the `bx`/`by` bitmap-space pointer coords).
 *
 * Time-based renderers absorb this implicitly via the YScale's value range,
 * but spatial renderers (Pie) need the raw pixel reservation to keep their
 * layout out of the Title / InfoBar overlay regions.
 */
export interface RenderPadding {
  top: number;
  bottom: number;
}

export interface SeriesRenderContext {
  scope: BitmapCoordinateSpace;
  timeScale: XScale;
  yScale: YScale;
  theme: ChartTheme;
  dataInterval: number;
  /** Vertical padding in **CSS pixels** — see {@link RenderPadding}. */
  padding: RenderPadding;
  /** Height in CSS px of the header (title, info bar) floating over the plot top; `0` or absent without one. */
  headerHeight?: number;
  /**
   * Engine-owned animation state — pulse phase, live values, entry
   * progress. Optional during the Phase 2 migration: renderers that
   * haven't been ported yet keep reading their own state and ignore this.
   */
  state?: AnimationState;
  /**
   * The id under which the chart registered this series — used by
   * stateful per-series lookups (`state.pulsePhase.get(seriesId)`,
   * `state.seriesAlpha.get(seriesId)`).
   */
  seriesId?: string;
}

/** Overlay render state passed to {@link SeriesRenderer.drawOverlay}. */
export interface OverlayRenderContext {
  scope: BitmapCoordinateSpace;
  timeScale: XScale;
  yScale: YScale;
  theme: ChartTheme;
  dataInterval: number;
  /** Vertical padding in **CSS pixels** — see {@link RenderPadding}. */
  padding: RenderPadding;
  /** Current crosshair position, or null when none. */
  crosshair: { mediaX: number; mediaY: number; time: number; y: number } | null;
  /**
   * Whether to draw the hover dots on the crosshair. `false` while the chart
   * shows no crosshair (see the `crosshair` chart option). Default `true`.
   */
  crosshairDots?: boolean;
  /**
   * The strip past the pane's right edge that the overlay clip opens under a
   * Y-axis column, in pane-local bitmap px: a dot reaching into it should be
   * gone by its end, where the clip stops. Absent or `null` without one.
   */
  edgeStrip?: EdgeStrip | null;
  /**
   * Engine-owned animation state. Pulse renderers read `state.pulsePhase`
   * here so the halo cycles off the same clock the rest of the chart uses.
   */
  state?: AnimationState;
  /** The chart-side id for this series. See {@link SeriesRenderContext.seriesId}. */
  seriesId?: string;
}

/** The disk and hole of a pie or donut, in CSS pixels, in the space of `CrosshairPosition.mediaX` / `mediaY`. */
export interface PieHole {
  /** Center X. */
  x: number;
  /** Center Y. */
  y: number;
  /** Radius of the hole; 0 for a pie without one. */
  innerRadius: number;
  /** Radius of the disk. */
  outerRadius: number;
}

/** Shape returned by {@link SeriesRenderer.getHoverInfo} / per-slice entries of {@link SeriesRenderer.getSliceInfo}. */
export interface HoverInfo {
  label: string;
  value: number;
  percent: number;
  color: string;
  /** Every axis value of a hovered radar polygon, in axis order. Absent on other kinds. */
  rows?: readonly HoverRow[];
}

/** One axis of a hovered radar polygon. `value` and `percent` are `null` for no reading. */
export interface HoverRow {
  label: string;
  value: number | null;
  /** Where the value sits between the scale's `min` and `max`, 0–100. */
  percent: number | null;
}

export type SliceInfo = HoverInfo;

/**
 * One layer's sample in a multi-layer query ({@link BaseSeriesRenderer.getLayerSnapshots}).
 * `time` is the resolved sample time, not the query time. A band layer also
 * carries its `low` / `high` edges; its `value` is then their midpoint, kept
 * only for sorting and anchoring — display the edges instead.
 */
export interface LayerSnapshot {
  layerIndex: number;
  time: number;
  value: number;
  color: string;
  low?: number;
  high?: number;
  /** The sample's own X on a numeric or category axis. */
  x?: number | string;
  /** On a percent stack, the row's percent of the rows listed with it. Absent elsewhere, and when they sum to 0. */
  share?: number;
  /** The hovered histogram bin: its edges, its sample count and its share of the layer's samples (0–100). */
  bin?: { x0: number; x1: number; count: number; share: number };
}

/** Bin edges as a tick grid: X ticks step by a multiple of `step` from `origin`, so they sit on edges. */
export interface XTickGrid {
  step: number;
  origin: number;
}

/** See {@link BaseSeriesRenderer.getXFocus}. */
export interface XFocus {
  /** Where the view settles — the target the zoom and the Y fit read. */
  center: number;
  /** Where the series draws its center this frame, mid-tween; the view rides it. */
  drawnCenter: number;
  halfWidth: number;
}

/**
 * Discriminant for the {@link SeriesRenderer} union. Open-ended — a custom
 * series (see {@link CustomSpatialSeriesRenderer} / {@link TimeSeriesRenderer})
 * picks any string that isn't one of the built-ins.
 */
export type SeriesKind =
  | 'candlestick'
  | 'line'
  | 'bar'
  | 'band'
  | 'pie'
  | 'heatmap'
  | 'depth'
  | 'sankey'
  | 'gauge'
  | 'radialProgress'
  | 'radar'
  | 'histogram'
  | 'scatter'
  | (string & {});

/**
 * Members shared by every series renderer, regardless of whether it owns a
 * time axis. Chart dispatches these uniformly; type-specific behavior is
 * opted into via the optional members below.
 *
 * Single-layer renderers (Candlestick, Pie) default most layer methods to no-ops.
 * Multi-layer renderers (Line, Bar) override them against each internal store.
 *
 * Time-series data queries are NOT here — they live on {@link TimeSeriesRenderer}
 * as required methods, so Chart narrows via {@link isTimeSeriesRenderer} and
 * calls them directly (no optional chaining). Never narrow by comparing `kind`
 * against a single spatial value — new spatial kinds slip through such guards.
 */
export interface BaseSeriesRenderer {
  /** Paint the series on the main layer. */
  render(ctx: SeriesRenderContext): void;

  // --- Data ingest ---------------------------------------------------------

  /**
   * Replace the series' data. For multi-layer renderers (Line, Bar), `layerIndex`
   * selects which internal store to target; defaults to 0.
   */
  setData(data: unknown, layerIndex?: number): void;

  /**
   * Replace the data like {@link setData}, but ease each point that keeps its
   * `time` from the value on screen to its new one; a point with a new `time`
   * plays its entrance. Optional — the chart falls back to {@link setData}.
   */
  morphData?(data: unknown, layerIndex?: number): void;

  /**
   * Whether an element that {@link morphData} removed still fades out at
   * `time`. A category axis keeps that band in place until no series does.
   * Optional — without it a removed category's band goes at once.
   */
  isExiting?(time: number): boolean;

  /**
   * Move each element still fading out to `remap(time)` — a category axis
   * calls it when bands shift; one with no new time goes at once. Optional.
   */
  moveExits?(args: { layerIndex: number; remap: (time: number) => number | undefined }): void;

  /** Append a single point (real-time tick). Optional — not all renderers support streaming. */
  appendPoint?(point: unknown, layerIndex?: number): void;

  /**
   * Insert older points at the front of the series (history prepend / load-more).
   * The suffix already on screen is untouched, so — unlike {@link setData} — this
   * does NOT re-arm the intro, clear entrance/chase state, or force a Y snap.
   * Optional; not all renderers support it.
   */
  prependPoints?(points: unknown[], layerIndex?: number): void;

  /**
   * Seed the placeholder shapes a loading indicator was showing at the data
   * boundary, called by the chart right before the matching
   * {@link prependPoints}. A history reveal that supports morphing (e.g.
   * `skeletonMorphIntro`) grows the real elements out of these shapes; a
   * renderer that doesn't implement this simply plays its plain reveal.
   */
  setHistoryHandoff?(bars: PlaceholderBar[]): void;

  /** Replace the last point in place (live candle update). Optional. */
  updateLastPoint?(point: unknown, layerIndex?: number): void;

  /**
   * Keep only the last `count` points; drop the oldest. No-op when the series
   * is already at or below the cap. Smooth Y-range update — does NOT trigger
   * the snap that {@link setData} forces.
   */
  keepLast?(count: number, layerIndex?: number): void;

  // --- Layer model ---------------------------------------------------------

  /** Number of visual layers the renderer owns. Default: 1. */
  getLayerCount(): number;
  /** Show/hide a layer. No-op for single-layer renderers. */
  setLayerVisible(index: number, visible: boolean): void;
  /** Current visibility of a layer. */
  isLayerVisible(index: number): boolean;
  /** Per-layer colors. Single-layer renderers return `[primary]`. */
  getLayerColors(): string[];
  /** The color one point at `value` paints in, for its tooltip row. Optional. */
  resolvePointColor?(layerIndex: number, value: number): string;
  /** Whether a candle draws in the rising colours. Only candlestick renderers implement it. */
  isRising?(candle: OHLCData): boolean;
  /**
   * Set per-layer color overrides carried in `data` (sparse — `undefined` keeps
   * the theme base). Only multi-layer (line / bar) renderers implement it.
   */
  setColorOverrides?(overrides: (ValueColor | undefined)[]): void;

  // --- Theme ---------------------------------------------------------------

  /** Apply a new theme. Each renderer decides what that means for itself. */
  applyTheme(theme: ChartTheme, prevTheme: ChartTheme): void;

  /**
   * Shallow-merge new visual options into the renderer's configuration.
   * Each renderer narrows the parameter in its concrete signature.
   */
  // biome-ignore lint/suspicious/noExplicitAny: each renderer narrows this in its concrete signature
  updateOptions(options: any): void;

  // --- Spatial hover (pie / future scatter / heatmap) ----------------------

  /**
   * Hit-test a bitmap-space coordinate; return the hovered index or -1. Optional.
   * `padding` is in **bitmap pixels** (already scaled by `verticalPixelRatio`)
   * so its values align with the `bx`/`by`/`bitmapWidth`/`bitmapHeight` arguments
   * — the hit area then matches the painted geometry exactly.
   */
  hitTest?(bx: number, by: number, bitmapWidth: number, bitmapHeight: number, padding?: RenderPadding): number;
  /** {@link hitTest} for hover, which may keep the hovered element while the pointer stays near it. A click reads `hitTest`. Optional. */
  hoverTest?(bx: number, by: number, bitmapWidth: number, bitmapHeight: number, padding?: RenderPadding): number;
  /** Set the currently hovered index. Returns true if the value changed. Optional. */
  setHoverIndex?(index: number): boolean;
  /** Display name of a layer carried in the data (a radar polygon's `label`). Optional. */
  getLayerLabel?(index: number): string | undefined;
  /** Get info about the currently hovered element, or null. Optional. */
  getHoverInfo?(theme: ChartTheme): HoverInfo | null;

  // --- Generic data queries (tooltips/legends) -----------------------------

  /** Pie-style breakdown of all elements. Optional. */
  getSliceInfo?(theme: ChartTheme): SliceInfo[] | null;
  /** The disk and hole that the last render drew, or null before a render with data. Optional. */
  getHole?(): PieHole | null;
  /** Last data value for the series, or null if empty. Optional. */
  getLastValue?(): number | null;
  /** Nearest data point to a given time, or null. Optional. */
  getDataAtTime?(time: number, interval: number, opts?: HoverLookupOptions): TimePoint | OHLCData | BandPoint | null;
  /** The point under the pointer, for a series that hovers by position (scatter). The tooltip reads it before {@link getDataAtTime}. */
  getHoveredData?(): TimePoint | null;

  /**
   * For multi-layer renderers: nearest data point per visible layer at `time`.
   * Each entry carries the owning `layerIndex` (so filtered hidden layers
   * don't shift the caller's identity mapping) and the **resolved sample
   * time** of the snapped point (not the query time). Used by Chart for
   * tooltips/legends.
   * Returns null for single-layer renderers or when no visible layer has data.
   */
  getLayerSnapshots?(time: number, interval: number, opts?: HoverLookupOptions): LayerSnapshot[] | null;

  /**
   * Stacked last value — cumulative top of the rendered stack for multi-layer
   * renderers. Falls back to `getLastValue()` behavior for single-layer
   * renderers (or when no layer is visible). Chart uses this to anchor a
   * `<YLabel />` at the same point the canvas paints the stack head.
   */
  getStackedLastValue?(): { value: number; isLive: boolean } | null;

  /**
   * Stacked value at an arbitrary `time` — the cumulative stack top at that
   * sample, mirroring {@link getStackedLastValue} but anywhere in the window
   * (used for the YLabel intro count-up start so it shares the stack basis).
   * Single-layer renderers return the nearest sample's value; `null` when no
   * layer has a sample near `time`.
   */
  getStackedValueAtTime?(time: number, interval: number): number | null;

  /**
   * Per-layer last snapshots, each with its own `time`. Useful for ragged
   * multi-layer series where layers advance independently — last-mode
   * overlays need to show each layer at its true last time, not at the
   * primary layer's time.
   * Returns null for single-layer renderers or when no visible layer has data.
   */
  getLayerLastSnapshots?(): LayerSnapshot[] | null;

  /** Total data points across all owned stores. */
  getTotalLength?(): number;

  /** `true` when the series holds data and all of it is whole numbers. Picks the default tooltip format. */
  hasOnlyWholeValues?(): boolean;

  /** How the series' values are written, `null` without data. The default tooltip format reads it. */
  getValueStats?(): ValueStats | null;

  /**
   * The X the view stays centered on (an order book's mid) and the default
   * half-width around it, or `null` without data. While a visible series
   * reports one, the chart centers each frame on `drawnCenter`, zooms around
   * it rather than the pointer, and turns drag-pan off. Optional.
   */
  getXFocus?(): XFocus | null;

  // --- Animation & overlays ------------------------------------------------

  /**
   * Abort in-flight entrance animations (per-point/per-bar intros). Called
   * when the user pans or zooms — continuing to tween bar fills while the
   * chart is being dragged reads as flicker.
   *
   * Live-tracking smoothing (the halo/last-value lerp) is NOT cancelled here;
   * that motion is subtle and shouldn't jump when the viewport moves.
   */
  cancelEntranceAnimations?(): void;

  /**
   * Start a series-level alpha cross-fade. Chart calls this on
   * `setSeriesVisible` so the show/hide animation lives next to the geometry
   * that owns it. `target` is the destination opacity in `[0, 1]` and
   * `durationMs <= 0` snaps. Optional — renderers that don't need a fade
   * (e.g. pie) leave it unimplemented; the chart falls back to a binary
   * visibility flag.
   */
  setAlpha?(target: number, durationMs: number): void;

  /** Current series-level opacity in `[0, 1]`. Chart applies it as `globalAlpha` during render. */
  getAlpha?(): number;

  /**
   * Start a per-layer alpha cross-fade. Chart calls this on `setLayerVisible`
   * so the toggled layer fades over the same `toggleMs` window the engine
   * uses to ease the Y axis. Renderers that don't support per-layer alpha
   * (single-store: candlestick, pie) leave it unimplemented; the chart
   * skips the call and the layer toggles binary.
   */
  setLayerAlpha?(index: number, target: number, durationMs: number): void;

  /** Current per-layer opacity in `[0, 1]`. Multiplied into `globalAlpha` by the renderer at draw time. */
  getLayerAlpha?(index: number): number;

  /** True while the renderer has an active animation (Chart polls per frame). */
  readonly needsAnimation?: boolean;
  /**
   * Reveal-front position in `[0, 1]` of the initial-load intro across the
   * visible window — `1` once settled (or when the renderer has no intro).
   * Overlays (the Y-label badge, annotations) key their own entrance off this
   * so they reveal in step with the series draw. Omitted → treated as `1`.
   */
  getIntroFront?(): number;
  /**
   * Optional overlay hook. Chart invokes this during the overlay pass so each
   * renderer can paint type-specific overlays (crosshair dots, pulse dots).
   */
  drawOverlay?(ctx: OverlayRenderContext): void;
  /** True when the renderer wants the overlay layer to keep ticking (pulse animations, etc.). */
  readonly overlayNeedsAnimation?: boolean;
  /**
   * True if the renderer has overlay content (e.g. pulse dots) whose positions fall within
   * [from, to]. Chart uses this to stop scheduling overlay frames when animated content is
   * fully off-screen. Default when omitted: assume visible (safe, may waste CPU).
   */
  hasOverlayContentInRange?(from: number, to: number): boolean;

  // --- Lifecycle -----------------------------------------------------------

  /**
   * Subscribe to data-changed notifications (any internal store update).
   * Returns an unsubscribe function.
   */
  onDataChanged?(listener: () => void): () => void;
  /** Tear down listeners and any owned resources. */
  dispose(): void;
}

/**
 * A renderer with a time axis (Candlestick, Line, Bar). Owns its data and
 * answers the time-series queries directly — Chart never reaches into a store.
 * Multi-layer renderers (Line, Bar) aggregate across their layers internally;
 * `getLastDataPoint` / `getSecondLastDataPoint` / `getVisibleDataPoints` are
 * pinned to layer 0 (see {@link BaseMultiLayerSeries}).
 */
export interface TimeSeriesRenderer extends BaseSeriesRenderer {
  readonly kind: 'candlestick' | 'line' | 'bar' | 'band' | 'depth' | 'scatter' | (string & {});

  /** Earliest/latest sample time across all owned layers, or null when empty. */
  getTimeBounds(): { first: number; last: number } | null;
  /** Last data point (layer 0 for multi-layer), or null when empty. */
  getLastDataPoint(): OHLCData | TimePoint | BandPoint | null;
  /** Second-to-last data point (layer 0 for multi-layer), or null. */
  getSecondLastDataPoint(): OHLCData | TimePoint | BandPoint | null;
  /**
   * First `maxCount` sample times from the first populated layer — feeds
   * interval detection. With `'end'`, the last `maxCount` of that same layer.
   * With `layer`, that layer's times instead (empty when it holds none).
   */
  sampleTimes(maxCount: number, from?: 'start' | 'end', layer?: number): number[];
  /** Visible points in `[from, to]` (layer 0 for multi-layer). */
  getVisibleDataPoints(from: number, to: number): readonly (OHLCData | TimePoint | BandPoint)[];
  /**
   * Effective min/max for auto-range (stacked totals for multi-layer; raw
   * min/max otherwise). With `opts.plottable` (a non-linear Y scale) values
   * it rejects are left out, so the range covers only what the scale can
   * place; `null` when nothing plottable is in view.
   */
  getValueRange(from: number, to: number, opts?: ValueRangeOptions): { min: number; max: number } | null;
  /** Whether a finite value lies in `[from, to]`. Without it the chart reads a non-null {@link getValueRange} as one. */
  hasValueIn?(from: number, to: number): boolean;
  /**
   * Every data change reshapes the whole series (a histogram re-bins its samples),
   * so on a replace or an append alike the chart re-fits X to the data and eases
   * Y as for a morph, instead of snapping or following the right edge. Optional.
   */
  readonly reshapesOnData?: boolean;
  /**
   * The X step the series knows from its own shape (a histogram's narrowest bin), or `null`.
   * It wins over the step the chart reads from point spacing, which needs two points. Optional.
   */
  getXStep?(): number | null;
  /** Edges the X ticks should sit on (a histogram's bin edges), or `null` for the axis' own nice ticks. Optional. */
  getXTickGrid?(): XTickGrid | null;
  /** Stacking mode of a multi-layer series — the chart rejects `'percent'` on a Y scale with no 0. */
  readonly stacking?: StackingMode;
  /**
   * The options {@link getValueRange} reads, as one comparable value. An options
   * update that changes it re-fits Y; one that doesn't costs no data scan.
   */
  readonly valueRangeKey?: string;
}

/** Options for the hover lookups ({@link BaseSeriesRenderer.getDataAtTime}, {@link BaseSeriesRenderer.getLayerSnapshots}). */
export interface HoverLookupOptions {
  /**
   * Find a layer's nearest point anywhere between its first and last points,
   * however far — a time axis draws a line across a gap in the timestamps.
   * `interval` still limits the reach past either end.
   */
  bridgeGaps?: boolean;
}

/** Options for {@link TimeSeriesRenderer.getValueRange}. */
export interface ValueRangeOptions {
  /** Whether a value has a position on the Y scale (e.g. `v > 0` on log); others are left out. */
  plottable?: (value: number) => boolean;
}

/** A spatial renderer with no time axis (Pie). Has no time-series queries. */
export interface PieSeriesRenderer extends BaseSeriesRenderer {
  readonly kind: 'pie';
}

/** A spatial matrix renderer with no time axis (Heatmap). Has no time-series queries. */
export interface HeatmapSeriesRenderer extends BaseSeriesRenderer {
  readonly kind: 'heatmap';
}

/** A spatial flow renderer with no time axis (Sankey). Has no time-series queries. */
export interface SankeySeriesRenderer extends BaseSeriesRenderer {
  readonly kind: 'sankey';
}

/** A single-value arc renderer with no time axis (Gauge). Has no time-series queries. */
export interface GaugeSeriesRenderer extends BaseSeriesRenderer {
  readonly kind: 'gauge';
}

/** A concentric-ring renderer with no time axis (Radial progress). Has no time-series queries. */
export interface RadialProgressSeriesRenderer extends BaseSeriesRenderer {
  readonly kind: 'radialProgress';
}

/** A multi-polygon renderer on radial axes, with no time axis (Radar). Has no time-series queries. */
export interface RadarSeriesRenderer extends BaseSeriesRenderer {
  readonly kind: 'radar';
}

/**
 * A custom spatial renderer with no time axis — implement this (rather than
 * {@link PieSeriesRenderer} / {@link HeatmapSeriesRenderer} / {@link SankeySeriesRenderer} and the other built-ins, which are reserved
 * for the built-ins) when writing a new non-time-axis series from scratch,
 * e.g. a treemap chart. Pick any `kind` that isn't a built-in one.
 */
export interface CustomSpatialSeriesRenderer extends BaseSeriesRenderer {
  readonly kind: string;
}

/**
 * Every series renderer is one of these. Discriminated on `kind`: narrow with
 * {@link isTimeSeriesRenderer} to reach the time-axis surface — spatial kinds
 * (pie, heatmap, sankey, gauge, radial progress, radar, and any custom spatial kind) have no time-series queries.
 */
export type SeriesRenderer =
  | TimeSeriesRenderer
  | PieSeriesRenderer
  | HeatmapSeriesRenderer
  | SankeySeriesRenderer
  | GaugeSeriesRenderer
  | RadialProgressSeriesRenderer
  | RadarSeriesRenderer
  | CustomSpatialSeriesRenderer;

/**
 * Narrow a renderer to the time-axis variant. A capability check, not a
 * `kind` allowlist — any renderer implementing the required time-series
 * queries (own a `getTimeBounds()`) counts, including custom series kinds.
 * The chart's viewport, crosshair, interval detection, and Y autoscale all
 * dispatch through this guard.
 */
export function isTimeSeriesRenderer(renderer: SeriesRenderer): renderer is TimeSeriesRenderer {
  return typeof (renderer as { getTimeBounds?: unknown }).getTimeBounds === 'function';
}
