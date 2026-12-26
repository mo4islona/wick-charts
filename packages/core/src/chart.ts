import { Animator } from './animation/animator';
import { AnimationConfig, DEFAULT_LINE_PULSE } from './animation/config';
import { easeOutCubic } from './animation/easing';
import { prefersReducedMotion } from './animation/reduced-motion';
import type { Transition } from './animation/transition';
import { type AnimationState, type ViewportEngine, createViewportEngine } from './animation/viewport-engine';
import { AxisLabelMeter, type ColumnReach, measureColumnReach } from './axis/column-width';
import { type BitmapCoordinateSpace, CanvasManager, type ChartSurface, isChartSurface } from './canvas-manager';
import { type AccessibilityConfig, ChartAccessibility } from './chart/accessibility';
import { drawEdgeIndicators, resolveEdgeAnchorValue, resolveEdgeBoundary } from './chart/edge-indicators';
import { computeFitToData } from './chart/fit-to-data';
import { getLastValue, getPreviousClose, getStackedLastValue } from './chart/last-value';
import {
  type ChartOptions,
  type EdgeReachedInfo,
  type EdgeSide,
  type EdgeState,
  type GridOptions,
  type ResolvedFade,
  type ResolvedPadding,
  isSameHorizontalPadding,
  resolveFade,
  resolveGridLines,
  resolveMaxVisibleBars,
  resolvePadding,
  resolvePerfOptions,
} from './chart/options';
import { computeEdgeOvershoot, computePan, computeZoom } from './chart/pan-zoom-math';
import {
  assertStackingFitsScale,
  warnScaleSideTaken,
  warnStackingOffScale,
  warnUnknownScale,
  warnUnplottableBounds,
  warnUnplottableValues,
} from './chart/scale-guards';
import { StreamingCadence } from './chart/streaming-cadence';
import { computeStreamingTarget } from './chart/streaming-target';
import { resolvePaddingTime } from './chart/viewport-padding';
import {
  assertSeriesFitsXAxis,
  warnRangeTooNarrow,
  warnTimeOnlyFeature,
  warnXMisfit,
  warnXTimeMixed,
  warnXTypeChange,
} from './chart/x-guards';
import { type YBounds, computeTargetYRange, fromScaleSpace, resolveYTarget, widenFlatRange } from './chart/y-target';
import { type CrosshairXLabel, crosshairLineX, crosshairXLabel, renderCrosshair } from './components/crosshair';
import { type RenderGridArgs, renderGrid } from './components/grid';
import type { LoadingIndicatorFn, PlaceholderBar } from './components/loading-indicator';
import { type MarkerConfig, type MarkerShape, renderMarker } from './components/marker';
import {
  type ReferenceLineConfig,
  type ReferenceLineOrientation,
  type ReferenceLineStyle,
  renderReferenceLine,
} from './components/reference-line';
import { type TimeRegionConfig, renderTimeRegion, resolveTimeRegionColors } from './components/time-region';
import { type ChartDescription, describeChart } from './describe';
import { EventEmitter } from './events';
import { InteractionHandler, type PointerPosition } from './interactions/handler';
import type { PanZoomTarget } from './interactions/pan-zoom-target';
import type { PerfMonitor } from './perf';
import type { PerfHudHandle } from './perf/perf-hud';
import { RenderScheduler } from './render-scheduler';
import type { TickTrackerSnapshot } from './scales/tick-tracker';
import { type XAxisFormatter, XScale } from './scales/x-scale';
import { YScale, isPlottableOn } from './scales/y-scale';
import { type SeriesDefinition, resolveSeriesDefinition } from './series/definition';
import {
  type HoverInfo,
  type HoverLookupOptions,
  type LayerSnapshot,
  type PieHole,
  type SeriesKind,
  type SeriesRenderer,
  type SliceInfo,
  type TimeSeriesRenderer,
  type XFocus,
  type XTickGrid,
  isTimeSeriesRenderer,
} from './series/types';
import { type ThemeInput, resolveTheme } from './theme/create';
import { resolveAxisFontSize, resolveAxisTextColor } from './theme/resolve';
import { catppuccin } from './theme/themes/catppuccin';
import type { ChartTheme } from './theme/types';
import type {
  AxisBound,
  AxisConfig,
  BandPoint,
  BandPointInput,
  BandSeriesOptions,
  BarSeriesOptions,
  CandlestickSeriesOptions,
  ChartLayout,
  CrosshairPosition,
  DepthBookDelta,
  DepthSeriesOptions,
  GaugeSeriesOptions,
  HeatmapSeriesOptions,
  HistogramBin,
  HistogramSeriesOptions,
  HorizontalPadding,
  LineSeriesOptions,
  OHLCData,
  OHLCInput,
  PieSeriesOptions,
  RadarSeriesOptions,
  RadialProgressSeriesOptions,
  SankeySeriesOptions,
  ScatterPointInput,
  ScatterSeriesOptions,
  SeriesType,
  TimePoint,
  TimePointInput,
  TimeValue,
  ValueColor,
  VisibleRangeSpec,
  XAxisType,
  XBandPointInput,
  XPointInput,
  XRange,
  YAxisConfig,
  YAxisPosition,
  YRange,
} from './types';
import { deriveBarHoverBackground } from './utils/color';
import { deepEqual } from './utils/deep-equal';
import { COMPACT_VALUES_FROM, type ValueFormatter, type ValueStyle } from './utils/format';
import { clamp, lerp } from './utils/math';
import { crispCenterOffset, crispLineWidth } from './utils/pixel-grid';
import { isBandPoint, pointValue } from './utils/point';
import { type DataNote, type DataNoteSink, noteData, swapDataNoteSink } from './utils/poisoned-data-reporter';
import { detectInterval, normalizeTime } from './utils/time';

export type { ChartOptions, EdgeReachedInfo, EdgeSide, EdgeState, FadeConfig, GridOptions } from './chart/options';

/** Exit-fade duration for the edge `loading` indicator — long enough to read
 *  as a hand-off to the arriving data's reveal, short enough not to linger
 *  over it. */
const EDGE_EXIT_FADE_MS = 200;

/** How recent a loading-indicator placeholder snapshot must be for
 *  {@link ChartInstance.prependData} to hand it to the series' history
 *  reveal. The indicator reports every overlay frame while `loading`, so a
 *  fresh fetch always qualifies; a stale snapshot from a long-finished load
 *  must not anchor a morph for an unrelated prepend. */
const EDGE_HANDOFF_FRESH_MS = 1500;

/** Lead-in the auto axis-side fade runs inside the pane (CSS px): the
 *  dissolve ramp starts this far before the Y-axis column, so the exit reads
 *  as a melt instead of a cliff right after the pane edge. Kept short — the
 *  newest candles live at the right edge, and a long ramp visibly washes
 *  them out at rest; paired with the ease-in cube below, dimming inside the
 *  pane stays subtle and the aggressive erase concentrates under the axis
 *  column. */
const AXIS_FADE_LEAD_IN_PX = 48;

/** Where the axis-side fade ramp *finishes*, in CSS px past the pane edge.
 *  The Y-axis labels are anchored 8px from the canvas edge, so with the
 *  default 55px column a typical 5-digit price's glyphs start ~13-15px past
 *  the pane edge — the ramp completes just before that, and content never
 *  crosses the axis text at visible opacity. */
const AXIS_FADE_END_GAP_PX = 12;

/** How far the vertical gridlines run past the pane floor (CSS px), toward
 *  the time-axis labels. Mirrors the X-fade treatment of the horizontal
 *  gridlines under the Y-axis column: the stubs dissolve to transparent
 *  along this run and are fully gone before the label glyphs — centered in
 *  the default 30px axis row, their cap height starts ~10px down. */
const GRID_TAIL_PX = 9;

const BOTH_EDGE_SIDES: readonly EdgeSide[] = ['left', 'right'];

const NO_TICKS: TickTrackerSnapshot = { entries: [], isAnimating: false };
const NO_EDGE_SIDES: readonly EdgeSide[] = [];
const LEFT_EDGE_SIDE: readonly EdgeSide[] = ['left'];
const RIGHT_EDGE_SIDE: readonly EdgeSide[] = ['right'];

/** Y-axis column width in CSS px before an `'auto'` column first measures its labels, or where it can't. */
const DEFAULT_Y_AXIS_WIDTH = 55;

/**
 * Time in ms after a shrink request in which a narrower column cover still narrows
 * its column. A `YLabel` badge holds a removed digit's width for 1 s, then collapses.
 */
const COVER_SETTLE_MS = 2000;

/** A series up to this long re-reads every step on each data change; a longer one reads its tail on an append. */
const FULL_INTERVAL_SCAN_POINTS = 2_000;
/** Points of the tail an append reads: one full detection window. */
const INTERVAL_TAIL_POINTS = 20;

/** The layout the DOM axis / label components anchor to. */
interface AxisGutters {
  yAxisWidth: number;
  xAxisHeight: number;
  yAxisPosition: YAxisPosition;
  leftWidth: number;
  rightWidth: number;
}

/** Per-scale Y state — the default scale's and each named scale's. */
interface YScaleSlot {
  readonly yScale: YScale;
  /** User-pinned bounds from the scale's config. */
  bounds: YBounds;
  /** Padded Y range in values — what `yScale` maps. */
  range: YRange;
  /** Last engine Y (scale space) landed in {@link range}; NaN before the first. */
  prevMin: number;
  prevMax: number;
  /** The plot height, CSS px, that {@link range} took its pixel padding at; NaN before the first. */
  paddedHeight: number;
  /** {@link range} as the last main paint drew it; NaN before the first. */
  paintedMin: number;
  paintedMax: number;
  /** Width of an `'auto'` axis column, CSS px; NaN before the first measure. */
  fitWidth: number;
  columnEase: ColumnEase | null;
}

/** An `'auto'` column on its way to the width it needs once Y lands on `to`. */
interface ColumnEase {
  /** Unrounded CSS px at Y sample `at`. */
  width: number;
  /** Y ranges in scale space, before the pixel padding. */
  at: YRange;
  to: YRange;
}

/** How far `current` went from `from` to `to`, 0 to 1, on the bound that moves the most. */
function rangeProgress(args: { from: YRange; to: YRange; current: YRange }): number {
  const { from, to, current } = args;
  const minTravel = to.min - from.min;
  const maxTravel = to.max - from.max;
  const byMin = Math.abs(minTravel) > Math.abs(maxTravel);
  const travel = byMin ? minTravel : maxTravel;
  if (travel === 0) return 1;

  const done = byMin ? current.min - from.min : current.max - from.max;

  return clamp(done / travel, 0, 1);
}

/** A named scale from `options.scales`. */
interface NamedScaleSlot extends YScaleSlot {
  config: YAxisConfig;
  /** Side of the axis column the scale owns, `null` for an overlay scale (no column). */
  column: YAxisPosition | null;
}

/** A bar count `setVisibleRange` accepts: an integer of at least 2. */
function isBarCount(value: number): boolean {
  return Number.isInteger(value) && value >= 2;
}

/** A window with finite edges, `to` after `from`. */
function isUsableWindow(from: number, to: number): boolean {
  return Number.isFinite(from) && Number.isFinite(to) && to > from;
}

/** `initialRange` with an unusable bar count or window dropped, as `setVisibleRange` ignores one. */
function validRangeSpec(spec: VisibleRangeSpec | undefined): VisibleRangeSpec | undefined {
  if (typeof spec === 'number') return isBarCount(spec) ? spec : undefined;
  if (spec === undefined) return undefined;
  if ('bars' in spec) {
    const usable = isBarCount(spec.bars) && Number.isFinite(normalizeTime(spec.from));

    return usable ? spec : undefined;
  }

  return isUsableWindow(normalizeTime(spec.from), normalizeTime(spec.to)) ? spec : undefined;
}

/** The explicit `{ from, to }` form of a {@link VisibleRangeSpec}. */
function isTimeWindow(spec: VisibleRangeSpec): spec is { from: TimeValue; to: TimeValue } {
  return typeof spec === 'object' && 'to' in spec;
}

function createScaleSlot(yScale: YScale, config: YAxisConfig | undefined): YScaleSlot {
  return {
    yScale,
    bounds: { min: config?.min, max: config?.max },
    range: { min: 0, max: 0 },
    prevMin: Number.NaN,
    prevMax: Number.NaN,
    paddedHeight: Number.NaN,
    paintedMin: Number.NaN,
    paintedMax: Number.NaN,
    fitWidth: Number.NaN,
    columnEase: null,
  };
}

/** Record the range a paint draws for one scale; `true` when it moved since the last paint. */
function takePaintedRange(slot: YScaleSlot): boolean {
  const moved = slot.range.min !== slot.paintedMin || slot.range.max !== slot.paintedMax;
  slot.paintedMin = slot.range.min;
  slot.paintedMax = slot.range.max;

  return moved;
}

function oppositeSide(side: YAxisPosition): YAxisPosition {
  return side === 'left' ? 'right' : 'left';
}

function isPinnedBound(bound: AxisBound | undefined, yScale: YScale): boolean {
  if (bound === undefined || bound === 'auto') return false;

  // A fixed bound the scale can't place falls back to auto (see `resolveYTarget`).
  const dropped = typeof bound === 'number' && !yScale.isPlottable(bound);

  return !dropped;
}

/**
 * Payload for `pointClick` / `pointDoubleClick`. `spatialHit` resolves a
 * no-time-axis series (pie, heatmap, or a custom spatial kind) directly
 * under the pointer — for time-series series (line/bar/candlestick, or a
 * custom time-axis kind), resolve the point yourself from `time`, e.g. via
 * `buildHoverSnapshots(chart, { time: info.time, cacheKey: '…' })` or
 * `chart.getDataAtTime(seriesId, info.time)`.
 */
export interface PointClickInfo {
  mediaX: number;
  mediaY: number;
  /** Internal X coordinate — epoch ms on a time axis, the number on a numeric axis, the band index on a category axis. */
  time: number;
  /** X in the axis domain: epoch ms on a time axis, the number on a numeric axis, the category name on a category axis. */
  x: number | string;
  y: number;
  spatialHit: { seriesId: string; index: number } | null;
}

/** Which spatial series (pie, heatmap, or a custom spatial kind) is currently hovered, and its slice/cell info. */
export interface SeriesHoverInfo {
  seriesId: string;
  index: number;
  info: HoverInfo | null;
}

/** Events emitted by {@link ChartInstance}. */
interface ChartEvents {
  crosshairMove: (pos: CrosshairPosition | null) => void;
  /** Fired on a click (or tap) on the chart canvas that isn't the tail end of a pan drag. */
  pointClick: (info: PointClickInfo) => void;
  /** Fired on a double-click on the chart canvas. Chart also responds by calling `fitContent()`. */
  pointDoubleClick: (info: PointClickInfo) => void;
  /**
   * Fired when the spatially-hovered series/index changes (pie, heatmap, or
   * a custom spatial kind) — `null` when the pointer leaves every hit area.
   * Time-series series have no pixel geometry to hover this way; read
   * `crosshairMove` + `getDataAtTime`/`buildHoverSnapshots` for those.
   */
  seriesHover: (hit: SeriesHoverInfo | null) => void;
  viewportChange: () => void;
  dataUpdate: () => void;
  seriesChange: () => void;
  /**
   * Fired whenever any state that affects **overlay components** (InfoBar,
   * Tooltip, Legend, YLabel, PieLegend, PieTooltip) changes. Superset of
   * `dataUpdate` and `seriesChange` — also fires on visibility toggles,
   * series option changes, and theme swaps. Overlay components should
   * subscribe to this instead of stacking multiple listeners.
   */
  overlayChange: () => void;
  /**
   * Fired once per main-layer frame *while* an axis tick is still in the
   * middle of its fade-in/out animation. DOM axis components (`<TimeAxis>`,
   * `<YAxis>`) listen to this to re-read the per-tick opacity from
   * `timeScale.tickTracker` / `yScale.tickTracker` so the DOM labels and
   * canvas grid lines fade in lockstep. Stops firing as soon as every
   * tracked tick has reached its target opacity.
   */
  tickFrame: () => void;
  /**
   * Fired once per main-layer frame while a series' displayed values animate
   * (value smoothing, entrance, layer fade, intro), and once on the frame they
   * settle. Snapshot readers (`InfoBar`, `Tooltip`) refresh off it, as
   * `buildHoverSnapshots` / `buildLastSnapshots` report those animated values.
   */
  seriesFrame: () => void;
  /** An element registered with {@link ChartInstance.coverAxisLabels} came, moved or left. */
  axisLabelCoverChange: () => void;
}

/** Options of {@link ChartInstance.coverAxisLabels}. */
export interface AxisLabelCoverOptions {
  /**
   * Widen an `'auto'` Y-axis column to hold the element — for an overlay
   * pinned to the chart's edge, such as a value badge. The column on the
   * side nearer the element grows to the element's inner edge.
   */
  fitColumn?: boolean;
}

/** Handle {@link ChartInstance.coverAxisLabels} returns. */
export interface AxisLabelCover {
  /** Re-check the tick labels after the element moved or resized. */
  update(): void;
  remove(): void;
}

/** Internal bookkeeping for a registered series. */
interface SeriesEntry {
  id: string;
  /** Per-layer display names; index = layer. A hole / `undefined` entry means "unnamed". */
  labels?: (string | undefined)[];
  /**
   * Per-layer color overrides carried in `data` (sparse — `undefined` where the
   * layer specifies no color). Mirrored to the renderer, which keeps them
   * separate from the theme base; held here only for change detection.
   */
  colorOverrides?: (ValueColor | undefined)[];
  renderer: SeriesRenderer;
  visible: boolean;
  /** Requested named Y scale; an id `options.scales` doesn't define falls back to the default scale. */
  scale?: string;
  /** Point keys seen on a numeric / category axis — both set means the series mixes `x` and `time`. */
  xKeys: { x: boolean; time: boolean };
  /** Category axis: each layer's points in input order — the source of truth the store is mapped from. */
  categoryPoints: XKeyedPoint[][];
  /** The `theme.seriesColors` slots the series' default colours start from — see `SeriesCreateEnv.paletteIndex`. */
  palette: { type: SeriesType; start: number; count: number };
  /** Each layer's detected time step; `undefined` while the layer has fewer than two points. */
  intervals: (number | undefined)[];
  /** What the chart dropped, fixed or misread in this series' input, by `${layer}:${topic}`. */
  notes: Map<string, DataNote>;
  /** Files render-time notes under {@link RENDER_NOTES}; one per entry so a frame allocates none. */
  renderNoteSink: DataNoteSink;
}

/** Note-key prefix of the notes a renderer reports while it paints, not while it takes data. */
const RENDER_NOTES = 'render';

/** One layer of one series on a category axis. */
type CategoryLayer = { entry: SeriesEntry; layerIndex: number };

/** An ingested point on a numeric / category axis — `x` and `time` as passed in. */
type XKeyedPoint = { x?: unknown; time?: unknown };

/** Any point `appendData` / `prependData` / `updateData` take. */
/** A histogram takes a raw sample, or a bin on a pre-binned layer. */
type SeriesPointInput =
  | OHLCInput
  | TimePointInput
  | BandPointInput
  | XPointInput
  | XBandPointInput
  | DepthBookDelta
  | number
  | HistogramBin
  | ScatterPointInput;

/** Internal bookkeeping for a registered marker. `time` is normalized to epoch ms; `shape`/`pulse` carry resolved defaults. */
interface MarkerEntry {
  id: string;
  time: number;
  value?: number;
  seriesId?: string;
  shape: MarkerShape;
  pulse: boolean;
  label?: string;
  color?: string;
  scale?: string;
}

/** Internal bookkeeping for a registered time region. `from`/`to` are normalized to epoch ms; `to: null` is open-ended. */
interface RegionEntry {
  id: string;
  from: number;
  to: number | null;
  fill?: string;
  color?: string;
  label?: string;
}

/** Internal bookkeeping for a registered reference line. `coord` is a Y value (horizontal) or normalized epoch ms (vertical). */
interface LineEntry {
  id: string;
  orientation: ReferenceLineOrientation;
  coord: number;
  color?: string;
  label?: string;
  style: ReferenceLineStyle;
  width: number;
  scale?: string;
}

let seriesIdCounter = 0;
let markerIdCounter = 0;
let regionIdCounter = 0;
let lineIdCounter = 0;

/** The finest step among a series' layers, or `null` before any layer has two points. */
function seriesInterval(entry: SeriesEntry): number | null {
  let finest: number | null = null;
  for (const interval of entry.intervals) {
    if (interval !== undefined && (finest === null || interval < finest)) finest = interval;
  }

  return finest;
}

/** The step of one layer. Past {@link FULL_INTERVAL_SCAN_POINTS}, an append can only refine it from the tail. */
function layerInterval(args: {
  renderer: TimeSeriesRenderer;
  layer: number;
  head: number[];
  full: boolean;
  previous: number | undefined;
}): number {
  const { renderer, layer, head, full, previous } = args;
  if (head.length <= FULL_INTERVAL_SCAN_POINTS) return detectInterval(head);

  const readWhole = full || previous === undefined;
  if (readWhole) return detectInterval(renderer.sampleTimes(Number.POSITIVE_INFINITY, 'start', layer));

  // A full window is there unless the renderer cannot read its tail.
  const tail = renderer.sampleTimes(INTERVAL_TAIL_POINTS, 'end', layer);
  if (tail.length < INTERVAL_TAIL_POINTS) return previous;

  return Math.min(previous, detectInterval(tail));
}

/** Shallow equality for per-layer label arrays (handles the `undefined` holes). */
function labelsEqual(a: (string | undefined)[] | undefined, b: (string | undefined)[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;

  return a.every((label, i) => label === b[i]);
}

/** A time series' {@link TimeSeriesRenderer.valueRangeKey}; `undefined` for spatial kinds. */
function valueRangeKey(renderer: SeriesRenderer): string | undefined {
  return isTimeSeriesRenderer(renderer) ? renderer.valueRangeKey : undefined;
}

/** Whether a time series re-shapes on any data change (a histogram re-bins). */
function reshapesOnData(renderer: SeriesRenderer): boolean {
  return isTimeSeriesRenderer(renderer) && renderer.reshapesOnData === true;
}

/** Side padding of a whole-data fit a histogram's app left unset: half a bin past each outer edge. */
const WHOLE_DATA_PADDING: HorizontalPadding = { intervals: 1 };

/** A time series' stacking mode; `undefined` for spatial kinds. */
function seriesStacking(renderer: SeriesRenderer): unknown {
  return isTimeSeriesRenderer(renderer) ? renderer.stacking : undefined;
}

/** Shallow equality for per-layer color-override arrays (string compare; functions by reference). */
function colorOverridesEqual(
  a: (ValueColor | undefined)[] | undefined,
  b: (ValueColor | undefined)[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;

  return a.every((color, i) => color === b[i]);
}

/**
 * Core chart controller. Manages series, viewport, scales, and rendering.
 * Create one per chart container and call {@link destroy} on unmount.
 */
export class ChartInstance extends EventEmitter<ChartEvents> implements PanZoomTarget {
  /** Canvas lifecycle and DPR-aware sizing. */
  #canvasManager: CanvasManager;
  /** Schedules main-layer redraws (background, grid, series). */
  #mainScheduler: RenderScheduler;
  /** Schedules overlay redraws (crosshair). */
  #overlayScheduler: RenderScheduler;
  /** Maps time values to horizontal pixel coordinates. */
  readonly timeScale: XScale;
  /** Maps price/value to vertical pixel coordinates — the default Y scale. */
  readonly yScale: YScale;
  /** Default-scale Y state; `yScale` is its scale. */
  readonly #defaultSlot: YScaleSlot;
  /** Named Y scales from `options.scales`, in declaration order. */
  #scales = new Map<string, NamedScaleSlot>();
  /** Copy of the `scales` option as last applied — `setScales` skips a deep-equal replay,
   *  and the copy keeps an in-place edit of the caller's object from comparing equal. */
  #scalesConfig: Readonly<Record<string, YAxisConfig>> = {};
  /** Set when a named scale's range moved, so the crosshair re-emits for its axis label. */
  #scaleRangeMoved = false;
  /** Keys of dev warnings already printed, so each fires once. */
  #warned = new Set<string>();
  /** What the X axis maps — read from `axis.x.type` once, at construction. */
  readonly #xType: XAxisType;
  /** Category axis: name → band index, in first-seen order across the series. */
  #categoryIndex = new Map<string, number>();
  /** Category axis: names gone from the data that keep their band while a series fades their bars out. */
  #leavingCategories = new Set<string>();
  /** Category axis: layers changed inside a `batch`, synced once it ends so one layer's half-done update can't reorder the bands. */
  #pendingCategoryLayers: CategoryLayer[] = [];
  /** Category axis: bands sliding to a new index after a layout change, on the X curve and settle. */
  #bandSlide: {
    transition: Transition<XRange>;
    from: ReadonlyMap<number, number>;
    entering: ReadonlySet<number>;
  } | null = null;
  /** Category axis: the band under the crosshair, which gets the hover backdrop. */
  #hoverBand: number | null = null;
  /** What the last `seriesHover` reported. */
  #lastSeriesHover: SeriesHoverInfo | null = null;
  /** Zoom, pan, crosshair — null when interactive=false. */
  #interactions: InteractionHandler | null;

  /** `null` on a {@link ChartSurface}: no DOM to describe the chart in. */
  readonly #accessibility: ChartAccessibility | null;
  /** On a {@link ChartSurface}, only {@link flush} paints: a target such as SVG cannot erase a frame. */
  readonly #paintsOnFlushOnly: boolean;
  /** All registered series (candlestick, line, bar, pie). */
  #series: SeriesEntry[] = [];
  /** Point annotations (event markers) drawn on the overlay layer, kept out of the series model. */
  #markers: MarkerEntry[] = [];
  /** Time-region bands drawn on the main layer behind the series, kept out of the series model. */
  #regions: RegionEntry[] = [];
  /** Reference lines (horizontal threshold / vertical event) drawn on the overlay layer, kept out of the series model. */
  #lines: LineEntry[] = [];
  /**
   * Overlay-intro latch. Annotations ride the *initial* reveal, then stay put.
   * `#overlayIntroSeen` flips once we've actually watched an intro in progress
   * (guards against latching on an empty chart before any data arrives);
   * `#overlayIntroSettled` freezes the front at `1` afterward so a series added
   * later — which re-arms `getIntroFront()`'s global min — can't blink settled
   * markers / reference lines back out.
   */
  #overlayIntroSeen = false;
  #overlayIntroSettled = false;
  /** Active visual theme (colors, fonts, grid style). */
  #theme: ChartTheme;
  /** Whether to render the background grid. */
  #grid: boolean;
  /** Which gridline directions render while the grid is visible. */
  #gridLines = { horizontal: true, vertical: true };
  /**
   * Gridline layer opacity, multiplied into every per-tick fade: `0 → 1` on
   * the opening reveal, `1 → 0` when {@link setGrid} hides the grid. The
   * per-tick fades stay snapped during mount (see the tracker's arming), so
   * this is what keeps `fitToData` tick churn from flickering the reveal.
   */
  #gridFade: Animator<number>;
  /** Whether a tick fade ran on the last main frame — the frame it settles on still owes the DOM labels a sync. */
  #tickFadeRunning = false;
  /** Resolved edge-fade zones — a `null` side is auto: the axis-column ramp on the Y-axis side, off on the other. */
  #fade: ResolvedFade;
  /** See {@link headerHeight}. */
  #headerHeight = 0;
  /** See {@link coverAxisLabels}. */
  #labelCovers = new Set<HTMLElement>();
  #labelCoverChangePending = false;
  /** Covers an `'auto'` axis column widens to hold, such as a value badge. */
  #columnCovers = new Set<HTMLElement>();
  /** How far {@link #columnCovers} reach in from each side, as last measured. */
  #coverReach: ColumnReach = { left: 0, right: 0 };
  readonly #container: HTMLElement | null;
  readonly #labelMeter: AxisLabelMeter;
  /** An `'auto'` column only widens while this is off, so streaming ticks can't make the plot breathe. */
  #columnShrinkPending = false;
  /** Until this `performance.now()` time, a narrower column cover renews {@link #columnShrinkPending}. */
  #coverSettleUntil = 0;
  /** Memoized destination-out mask gradients, one per edge, keyed by the
   *  zone's bitmap geometry so a resize / DPR change / `setFade` rebuilds
   *  them and steady frames reuse them. */
  #fadeGradientCache: {
    top: { height: number; gradient: CanvasGradient } | null;
    /** Ramp under each Y-axis column. */
    axis: Record<EdgeSide, { inner: number; outer: number; gradient: CanvasGradient } | null>;
    /** Plain zones at the canvas edges without an axis ramp. */
    edge: Record<EdgeSide, { edge: number; inner: number; gradient: CanvasGradient } | null>;
    /** Erase ramp for the below-pane gridline tail stubs. */
    tail: { start: number; height: number; gradient: CanvasGradient } | null;
    /** Erase ramp for the gridlines running under a left Y-axis column. */
    overhang: { start: number; end: number; gradient: CanvasGradient } | null;
  } = { top: null, axis: { left: null, right: null }, edge: { left: null, right: null }, tail: null, overhang: null };
  /** Detected time interval between data points (milliseconds). */
  #dataInterval = 60_000;
  /** Current crosshair position, null when cursor is outside the chart. */
  #crosshairPos: CrosshairPosition | null = null;
  #crosshairMode: 'always' | 'component' = 'always';
  /** Crosshair components attached now. */
  #crosshairAttached = 0;
  /**
   * What the crosshair is anchored to, deciding which half of the position
   * survives a viewport move (see {@link #syncCrosshairToViewport}):
   * `'pointer'` (real hover) keeps `mediaX`/`mediaY` and re-resolves
   * `time`/`y`; `'time'` (programmatic {@link setCrosshair}) keeps
   * `time`/`y` and re-projects the pixel position.
   */
  #crosshairAnchor: 'pointer' | 'time' = 'pointer';
  /** Whether the last overlay pass painted anything — gates the full-bitmap
   *  clear so an empty overlay isn't cleared again every main frame. */
  #overlayHasContent = false;
  /** Whether the last overlay pass had a crosshair; see `renderOverlay`. */
  #overlayHadCrosshair = false;
  /** Cached series ID list — invalidated on add/remove. */
  #seriesIdCache: string[] | null = null;
  /** Axis visibility and sizing configuration. */
  #axis: AxisConfig = {};
  /** Host-declared state per edge — drives the edge-indicator overlay. */
  #edgeStates: Record<EdgeSide, EdgeState> = { left: 'idle', right: 'idle' };
  /** Wall-clock start of a `loading` exit fade per side — set when the host
   *  drops `loading` back to `idle`/`has-more`, so the indicator fades out
   *  over {@link EDGE_EXIT_FADE_MS} instead of vanishing the same frame the
   *  fetched data lands. `null` = no fade in flight. */
  #edgeFadeStarts: Record<EdgeSide, number | null> = { left: null, right: null };
  /** Cached boundary timestamps from the last `edgeReached` emission, by side. */
  #edgeBoundaries: Record<EdgeSide, number | null> = { left: null, right: null };
  /** Latest placeholder shapes a `loading` indicator reported per side —
   *  the morph hand-off candidate consumed by {@link prependData}. */
  #edgePlaceholders: Record<EdgeSide, { bars: PlaceholderBar[]; at: number } | null> = { left: null, right: null };
  /** True after a prepend consumed a side's placeholder snapshot: the series'
   *  reveal owns those pixels now, so the still-`loading` indicator is hidden
   *  and the upcoming `loading → idle` transition skips its exit fade. Reset
   *  by the next {@link setEdgeState} call. */
  #edgeHandoff: Record<EdgeSide, boolean> = { left: false, right: false };
  /** Host-supplied callback fired when the user releases a pan/zoom past a data edge. */
  #onEdgeReached?: (info: EdgeReachedInfo) => void;
  /** A pan or zoom moved the view since the last {@link endGesture}. */
  #gestureMoved = false;
  /** Per-side custom painter for the edge `loading` spinner. `null` falls back to the built-in dots. */
  #edgeIndicatorFns: Record<EdgeSide, LoadingIndicatorFn | null> = { left: null, right: null };

  /** Nesting depth for batch updates. Suppresses recomputes while > 0. */
  #batchDepth = 0;
  /** True when batched operations include data changes (triggers full onDataChanged on end). */
  #batchDataDirty = false;
  /** True when batched operations include visibility changes or a moved series fit (triggers Y-range + redraw on end). */
  #batchVisualDirty = false;
  /** True when batched operations bumped overlay version (emits a single overlayChange on flush). */
  #batchOverlayDirty = false;

  /**
   * Monotonic counter bumped on any mutation that affects overlay output —
   * data, visibility, series options, theme. Used by snapshot helpers in
   * `@wick-charts/core` as a cache key, so `buildHoverSnapshots` /
   * `buildLastSnapshots` return the same reference between ticks when
   * nothing observable has changed.
   *
   * @internal
   */
  #overlayVersion = 0;
  /** Main frames that moved a series' animated values; see `seriesFrame`. */
  #seriesFrames = 0;
  #seriesAnimating = false;

  /** CSS px of the default Y-axis column. The default collapses to `0` on a spatial-only chart. */
  get yAxisWidth(): number {
    return this.#columnWidthOf({ config: this.#axis.y, slot: this.#defaultSlot });
  }

  /** Side of the plot area the default Y-axis column sits on. */
  get yAxisPosition(): YAxisPosition {
    return this.#axis.y?.position ?? 'right';
  }

  /**
   * Left edge of the plot area in container CSS px — the width of the Y-axis
   * column on the left, `0` without one. Scales map into the plot area, so
   * add this to `timeScale.timeToX()` to get a container coordinate.
   */
  get plotLeft(): number {
    return this.getAxisColumnWidth('left');
  }

  /**
   * CSS px of the Y-axis column on `side` — the default axis's or the named
   * scale's that owns that side — `0` when no column sits there.
   */
  getAxisColumnWidth(side: YAxisPosition): number {
    if (side === this.yAxisPosition && this.yAxisWidth > 0) return this.yAxisWidth;

    for (const slot of this.#scales.values()) {
      if (slot.column === side) return this.#columnWidthOf({ config: slot.config, slot });
    }

    return 0;
  }

  /** The named scale whose axis column sits on `side`, `null` when the default axis's does or none. */
  getAxisColumnScale(side: YAxisPosition): string | null {
    for (const [id, slot] of this.#scales) {
      if (slot.column === side) return id;
    }

    return null;
  }

  /** Both Y-axis columns together — the plot area is the canvas width minus this. */
  #columnsWidth(): number {
    return this.getAxisColumnWidth('left') + this.getAxisColumnWidth('right');
  }

  /** Column width a Y-axis config asks for; `0` when hidden, and by default on a spatial-only chart. */
  #columnWidthOf(params: { config: YAxisConfig | undefined; slot: YScaleSlot }): number {
    const { config, slot } = params;
    if (config?.visible === false) return 0;
    if (typeof config?.width === 'number') return config.width;
    if (this.#isSpatialOnly()) return 0;

    return Number.isNaN(slot.fitWidth) ? DEFAULT_Y_AXIS_WIDTH : slot.fitWidth;
  }

  /**
   * Size each `'auto'` Y-axis column to its tick labels and the badges in it.
   * A column widens at once but narrows only after {@link #allowColumnShrink},
   * on a frame Y rests on: streaming ticks would otherwise make the plot breathe.
   */
  #fitAxisColumns(): void {
    if (this.#isSpatialOnly()) return;

    const prevGutters = this.#readGutters();
    const shrink = this.#columnShrinkPending && !this.#engine.yAnimating;

    this.#fitColumn({ slot: this.#defaultSlot, config: this.#axis.y, side: this.yAxisPosition, shrink });
    for (const [id, slot] of this.#scales) {
      if (slot.column === null) continue;

      this.#fitColumn({ slot, id, config: slot.config, side: slot.column, shrink });
    }

    if (shrink) this.#columnShrinkPending = false;

    this.#syncGutters(prevGutters, { repaint: false });
  }

  #labelsWidth(labels: string[]): number | null {
    // No ticks before the first data: a column sized for nothing would only widen again.
    if (labels.length === 0) return null;

    const theme = this.#theme;
    const font = `${resolveAxisFontSize(theme, 'y')}px ${theme.typography.fontFamily}`;

    return this.#labelMeter.columnWidth({ labels, font });
  }

  #fitColumn(params: {
    slot: YScaleSlot;
    id?: string;
    config: YAxisConfig | undefined;
    side: YAxisPosition;
    shrink: boolean;
  }): void {
    const { slot, id, config, side } = params;
    const auto = (config?.width ?? 'auto') === 'auto';
    if (!auto || config?.visible === false) return;

    const coverWidth = Math.ceil(this.#coverReach[side]);
    if (this.#stepColumnEase({ slot, id, coverWidth })) return;

    const yScale = slot.yScale;
    const labelsWidth = this.#labelsWidth(yScale.niceTickValues().map((value) => yScale.formatTick(value)));
    if (labelsWidth === null) return;

    const needed = Math.max(labelsWidth, coverWidth);
    const unmeasured = Number.isNaN(slot.fitWidth);
    if (unmeasured || params.shrink || needed > slot.fitWidth) slot.fitWidth = needed;
  }

  /** Call after a discrete Y retarget. */
  #easeColumns(): void {
    this.#startColumnEase(this.#defaultSlot);
    for (const [id, slot] of this.#scales) {
      this.#startColumnEase(slot, id);
    }
  }

  #startColumnEase(slot: YScaleSlot, id?: string): void {
    slot.columnEase = null;
    const y = this.#engine.getYMotion(id);
    if (y === null || !y.animating || Number.isNaN(slot.fitWidth)) return;

    slot.columnEase = { width: slot.fitWidth, at: { ...y.current }, to: { ...y.target } };
  }

  /** `false` when the ordinary fit sizes the column on this frame. */
  #stepColumnEase(args: { slot: YScaleSlot; id: string | undefined; coverWidth: number }): boolean {
    const { slot, id, coverWidth } = args;
    const ease = slot.columnEase;
    if (ease === null) return false;

    const y = this.#engine.getYMotion(id);
    const onCourse = y !== null && y.target.min === ease.to.min && y.target.max === ease.to.max;
    // A stream or a gesture moved the target: its labels can need more room at once.
    if (!onCourse) {
      slot.columnEase = null;

      return false;
    }

    const chartHeight = this.#canvasManager.size.media.height - this.xAxisHeight;
    const landing = this.#padYRange({ slot, min: ease.to.min, max: ease.to.max, chartHeight });
    // Measured on each frame: the format, the font or the plot height can change on the way.
    const labelsWidth = this.#labelsWidth(slot.yScale.tickLabelsFor(landing));
    if (labelsWidth === null) {
      slot.columnEase = null;

      return false;
    }

    const toWidth = Math.max(labelsWidth, coverWidth);
    const progress = y.animating ? rangeProgress({ from: ease.at, to: ease.to, current: y.current }) : 1;
    if (progress >= 1) {
      slot.columnEase = null;
      slot.fitWidth = toWidth;
      // The target width was measured without the tick hysteresis, so the ticks land without it too.
      slot.yScale.settle();

      return false;
    }

    const width = Math.max(lerp(ease.width, toWidth, progress), coverWidth);
    slot.columnEase = { width, at: { ...y.current }, to: ease.to };

    const pixelRatio = this.#canvasManager.size.horizontalPixelRatio;
    slot.fitWidth = Math.max(Math.round(width * pixelRatio) / pixelRatio, coverWidth);

    return true;
  }

  /** Let `'auto'` columns narrow on the next frame Y rests on: what their labels show was replaced. */
  #allowColumnShrink(): void {
    this.#columnShrinkPending = true;
    this.#coverSettleUntil = performance.now() + COVER_SETTLE_MS;
    this.#mainScheduler.markDirty();
  }

  /** A web font that loads after the first measure changes every label's width. */
  #onFontsLoaded = (): void => {
    this.#labelMeter.clear();
    this.#allowColumnShrink();
  };

  /**
   * Re-read how far the {@link #columnCovers} reach into the chart. A farther reach widens
   * its column; a shorter one narrows it only within {@link COVER_SETTLE_MS} of a shrink request.
   */
  #measureCoverReach(): void {
    if (this.#container === null) return;

    const reach = measureColumnReach({ host: this.#container, elements: this.#columnCovers });
    const prev = this.#coverReach;
    if (reach.left === prev.left && reach.right === prev.right) return;

    this.#coverReach = reach;
    // The badge can narrow after Y rests, when the shrink request is already spent.
    const narrowed = reach.left < prev.left || reach.right < prev.right;
    const settling = performance.now() < this.#coverSettleUntil;
    if (narrowed && settling) this.#columnShrinkPending = true;

    this.#mainScheduler.markDirty();
  }

  /** CSS px height of the floating Title / InfoBar header, `0` without one. A left
   *  axis shares its column with it, so tick labels fade out underneath. */
  get headerHeight(): number {
    return this.#headerHeight;
  }

  /** CSS px of the time-axis row. The default collapses to `0` on a spatial-only chart. */
  get xAxisHeight(): number {
    const x = this.#axis.x;
    if (x?.visible === false) return 0;
    if (x?.height !== undefined) return x.height;

    return this.#isSpatialOnly() ? 0 : 30;
  }

  /** Resolved animation config derived from `options.animations` at construction. */
  #animationsConfig: AnimationConfig;

  /**
   * Single source of truth for the chart's X / Y viewport animation.
   * Push-model API: chart emits intent signals (`onPointAppended`,
   * `onSeriesVisibilityChanged`, `onPanZoom`, `onProgrammaticZoom`,
   * `onAxisReconfig`, `onDataReplaced`, `snap`); the engine pulls the
   * matching targets back through `computeXTarget` / `computeYTarget`
   * closures supplied at construction.
   */
  readonly #engine: ViewportEngine;
  /** EMA-smoothed real-wall-clock cadence between streaming appends. The
   *  X spring's `setSettleMs` is fed from this so the settle time stays just
   *  longer than the producer's tick interval — the spring never quite
   *  settles between ticks, so velocity carries continuously and the slide
   *  doesn't pulse. */
  readonly #cadence: StreamingCadence;
  /**
   * Mirrors `#dataReplaceSnapPending` for the engine signal that follows
   * inside the same `onDataChanged` call. `#dataReplaceSnapPending` is
   * consumed at the top of `onDataChanged` (so a stray streaming append
   * couldn't re-trigger the snap), but the `computeXTarget` closure runs
   * later and still needs to know whether to refit the X window. This
   * field carries the decision across that gap. The closure also reads
   * `#dataStart` / `#dataEnd` directly for the timestamps.
   */
  #pendingFitToData = false;

  /** Earliest data timestamp registered across all series, `null` before any data has arrived. */
  #dataStart: number | null = null;
  /** Latest data timestamp registered across all series, `null` before any data has arrived. */
  #dataEnd: number | null = null;
  /**
   * Previous {@link #dataEnd} value. Streaming-target math reads it to
   * preserve any pan offset across ticks: a user who panned a few bars
   * left of the tail keeps that offset as new bars arrive, instead of
   * snapping back to the natural-pin position every frame.
   */
  #prevDataEnd: number | null = null;
  /**
   * Warm-up window flag — `setVisibleRange({ from, bars })` arms it and
   * the streaming-target math suppresses pan ticks while the data hasn't
   * reached the right edge yet. Cleared by user interaction or once the
   * data fills the window.
   */
  #holdUntilFilled = false;
  /**
   * Cap for fit-to-data. When the data span exceeds this, the fit anchors
   * the right edge and trims the left. Resolved once at construction from
   * `options.viewport.maxVisibleBars`.
   */
  readonly #maxVisibleBars: number;

  /**
   * Committed logical X range — the "where X should be" target. Engine
   * eases its visual toward this. Pan / zoom / setRange / fitContent /
   * streaming-target writes go here. Initialized to `{0,0}` and treated
   * as "uninitialized" by `#computeXTarget` until first paint.
   */
  #logical: XRange = { from: 0, to: 0 };
  /**
   * Auto-scroll flag — when `true`, streaming ticks slide X to track the
   * data tail. Pan flips this off when the gesture pushes the tail off
   * screen; chart's per-frame autoscroll check re-engages it when a
   * follow-up pan brings the tail back into view.
   */
  #autoScroll = true;
  /** Resolved viewport padding (top/bottom px + left/right pixels-or-intervals). */
  #padding: ResolvedPadding;
  /** `padding` as the app passed it — a side left unset can take a series-specific default. */
  #paddingInput: ChartOptions['padding'];
  /** Cached chart width — passed by interactions on every call; kept for the rare
   *  call that omits it (e.g. programmatic `chart.pan(...)` without explicit width). */
  #lastChartWidth = 0;
  /** X range the last main paint drew. */
  readonly #paintedX = { from: Number.NaN, to: Number.NaN };

  /** Active performance monitor, or `null` when instrumentation is disabled (the default). */
  #perfMonitor: PerfMonitor | null;
  /** When true, `destroy()` tears down the monitor; false for caller-supplied monitors we must not destroy. */
  #ownsPerfMonitor = false;
  /** Visible HUD overlay (mounted by the perf config); non-null only when the caller requested one. */
  #perfHud: PerfHudHandle | null = null;
  /** Y-axis column widths last sent to the HUD, `null` before the first. */
  #perfHudInsets: { left: number; right: number } | null = null;
  #holeKey = '';

  /**
   * @param target The element the chart fills, or a {@link ChartSurface} to
   *   render with no DOM. A chart on a surface has no frame loop and no
   *   pointer input: it paints only on {@link flush}.
   */
  constructor(target: HTMLElement | ChartSurface, options?: ChartOptions) {
    super();
    const surface = isChartSurface(target) ? target : null;
    const container = isChartSurface(target) ? null : target;
    // Support both new `axis` API and legacy flat props
    if (options?.axis) this.#axis = options.axis;
    this.#xType = this.#axis.x?.type ?? 'time';
    this.#theme = options?.theme ? resolveTheme(options.theme) : catppuccin.theme;
    this.#grid = options?.grid?.visible !== false;
    this.#gridLines = resolveGridLines(options?.grid);
    this.#fade = resolveFade(options?.fade);
    this.#animationsConfig = AnimationConfig.resolve(options?.animations);
    this.#maxVisibleBars = resolveMaxVisibleBars(options?.viewport?.maxVisibleBars);
    this.#padding = resolvePadding(options?.padding);
    this.#paddingInput = options?.padding;

    // Viewport state machine — owns X / Y animation. Other animation
    // timelines (per-series alpha, pulse, axis tick fade, per-point entry,
    // last-value smoothing) live on the renderers / series / scale trackers
    // and tick independently.
    this.#cadence = new StreamingCadence();
    const animY = this.#animationsConfig.axis.y;
    const animX = this.#animationsConfig.axis.x;
    this.#engine = createViewportEngine({
      initial: { yRange: { min: 0, max: 0 }, xRange: { from: 0, to: 0 } },
      y: {
        curve: animY.curve,
        settleMs: animY.settleMs,
        stickyMs: animY.stickyMs,
        stickyFloorMs: animY.stickyFloorMs,
        gestureMs: animY.gestureMs,
        toggleMs: this.#animationsConfig.toggleMs,
      },
      x: {
        curve: animX.curve,
        settleMs: animX.settleMs,
        gestureMs: animX.gestureMs,
      },
      computeXTarget: () => this.#computeXTarget(),
      computeYTarget: ({ xTarget, scale }) => this.#computeYTarget(xTarget, scale),
      onWake: () => this.#mainScheduler?.markDirty(),
    });

    if (options?.onEdgeReached && this.checkTimeOnlyFeature('onEdgeReached')) {
      this.#onEdgeReached = options.onEdgeReached;
    }
    this.#initialVisibleRange = validRangeSpec(options?.viewport?.initialRange);

    const resolvedPerf = resolvePerfOptions(options?.perf);
    this.#perfMonitor = resolvedPerf.monitor;
    this.#ownsPerfMonitor = resolvedPerf.ownsMonitor;

    this.#container = container;
    this.#canvasManager = new CanvasManager(target, this.#perfMonitor ?? undefined);
    this.#labelMeter = new AxisLabelMeter(surface?.context);
    if (typeof document !== 'undefined') document.fonts?.addEventListener('loadingdone', this.#onFontsLoaded);
    this.timeScale = new XScale();
    this.timeScale.setType(this.#xType);
    this.timeScale.setBandPadding(this.#axis.x?.padding);
    this.yScale = new YScale();
    this.#defaultSlot = createScaleSlot(this.yScale, this.#axis.y);
    this.yScale.setTransform(this.#axis.y?.scale ?? null);
    warnUnplottableBounds({ y: this.#axis.y, isPlottable: this.#plottableOn(undefined) });
    this.timeScale.setLocale(options?.locale);
    this.timeScale.setTimeZone(options?.timeZone);

    const ticksMs = this.#animationsConfig.axis.ticksMs;
    this.timeScale.tickTracker.setFadeMs(ticksMs);
    this.yScale.tickTracker.setFadeMs(ticksMs);
    this.#installScales(options?.scales ?? {});
    this.#assignColumns();

    // Starts at 0 whatever `grid.visible` says — the first render frame
    // retargets to 1, which snaps at duration 0. The duration is passed per
    // retarget, not baked in here, so an OS reduced-motion flip is honored.
    this.#gridFade = new Animator<number>({
      initial: 0,
      duration: this.#animationsConfig.axis.gridMs,
      lerp: (from, to, t) => from + (to - from) * t,
    });

    const manual = surface !== null;
    this.#paintsOnFlushOnly = manual;
    this.#mainScheduler = new RenderScheduler((t) => this.#renderFrame(t), { manual });
    this.#overlayScheduler = new RenderScheduler(
      (t) => this.#measuredRender('overlay', t, () => this.renderOverlay(t)),
      { manual },
    );
    if (container !== null && this.#perfMonitor && resolvedPerf.hud) {
      this.#perfHud = resolvedPerf.hud(container, this.#perfMonitor, this.#theme);
      this.#syncPerfHudInsets();
    }

    this.#accessibility = this.#mountAccessibility(container, options);

    this.#crosshairMode = options?.crosshair ?? 'always';

    const pointerTarget = this.#canvasManager.canvas;
    const interactive = options?.interactive !== false && pointerTarget !== null;
    this.#interactions = interactive ? new InteractionHandler(pointerTarget, this, this.timeScale, this.yScale) : null;

    this.#canvasManager.on('resize', () => {
      // Render synchronously — canvas.width/height assignment clears the canvas,
      // so we must redraw immediately in the same frame to avoid a black flash.
      this.syncScales();
      // A new plot height re-picks the ticks, so an `'auto'` column may narrow.
      this.#allowColumnShrink();
      this.#inResizeFrame = true;
      try {
        this.#renderFrame();
      } finally {
        this.#inResizeFrame = false;
      }

      // Notify React components — yScale changed due to new canvas dimensions
      // (e.g. Legend appeared and shrank the chart area).
      this.emit('viewportChange');
    });

    // Bootstrap the scales with the size CanvasManager measured synchronously
    // in its constructor. Without this, `yScale.height` stays at its default
    // `1` until the first ResizeObserver delivery (or first `onDataChanged`)
    // — and anything that calls `yScale.valueToY()` before then (YLabel,
    // YAxis labels, series draws on the first paint) computes positions
    // against a 1-pixel coordinate space, producing a visible "rescale"
    // jump once the real height lands. `syncScales` is cheap and safely
    // no-ops when the container hasn't been laid out yet (size still 0).
    this.syncScales();

    this.#interactions?.on('crosshairMove', (pointer) => {
      const pos = pointer === null ? null : this.#toCrosshair(pointer);
      this.#crosshairAnchor = 'pointer';
      this.#crosshairPos = pos;
      this.#overlayScheduler.markDirty();
      this.emit('crosshairMove', pos);

      // Generic spatial-hover dispatch — any renderer that implements hitTest+setHoverIndex opts in.
      this.#updateHover(pos);
    });

    this.#interactions?.on('click', (pointer) => {
      const pos = this.#toCrosshair(pointer);
      this.emit('pointClick', { ...pos, spatialHit: this.#spatialHitAt(pos) });
    });

    this.#interactions?.on('dblclick', (pointer) => {
      const pos = this.#toCrosshair(pointer);
      this.fitContent();
      this.emit('pointDoubleClick', { ...pos, spatialHit: this.#spatialHitAt(pos) });
    });

    // `axis.x.categories` lays out its bands before any data arrives.
    if (this.#xType === 'category') this.#syncCategories();
  }

  #mountAccessibility(container: HTMLElement | null, options: ChartOptions | undefined): ChartAccessibility | null {
    const { mainCanvas, overlayCanvas } = this.#canvasManager;
    if (container === null || mainCanvas === null || overlayCanvas === null) return null;

    const accessibility = new ChartAccessibility({
      container,
      canvases: { main: mainCanvas, overlay: overlayCanvas },
      read: () => this.#describe({ issuesInText: process.env.NODE_ENV !== 'production' }),
    });
    accessibility.configure({ enabled: options?.accessibility, label: options?.ariaLabel });

    const markAccessibleText = () => accessibility.markDirty();
    this.on('overlayChange', markAccessibleText);
    this.on('viewportChange', markAccessibleText);
    this.#canvasManager.on('resize', markAccessibleText);
    accessibility.markDirty();

    return accessibility;
  }

  /**
   * Paint the frame now, synchronously, instead of on the next animation
   * frame. A chart on a {@link ChartSurface} paints only here. A frame
   * mid-animation paints its current step: call again while
   * {@link getAnimationState} reports `animating`.
   */
  flush(): void {
    this.#mainScheduler.consume();
    this.#renderFrame();
  }

  /** A pointer position on a category axis snaps to the nearest band; `x` is the coordinate in the axis domain. */
  #toCrosshair(pointer: PointerPosition): CrosshairPosition {
    const time = this.timeScale.snapToBand(pointer.time);

    return { ...pointer, time, x: this.timeScale.domainValue(time) };
  }

  /**
   * Bump overlay version + emit `overlayChange`. Call from every mutation
   * path whose output overlay components care about: data, series list,
   * per-series/layer visibility, options, theme.
   *
   * Inside `batch(...)` the version still increments per call (so the
   * snapshot cache invalidates at least once per logical change), but the
   * `overlayChange` emission is coalesced to a single event on flush.
   * That lets Legend-style isolate toggles — which batch multiple
   * `setSeriesVisible` / `setLayerVisible` calls — produce one overlay
   * render instead of N.
   */
  #bumpOverlayVersion(): void {
    this.#overlayVersion++;
    if (this.#batchDepth > 0) {
      this.#batchOverlayDirty = true;

      return;
    }

    this.emit('overlayChange');
  }

  /**
   * Monotonic counter incremented on any mutation that affects overlay
   * output. Snapshot helpers (`buildHoverSnapshots`, `buildLastSnapshots`)
   * key their structural-equality cache on this value — same version +
   * same `(time, sort, cacheKey)` returns the same frozen reference.
   *
   * @internal
   */
  getOverlayVersion(): number {
    return this.#overlayVersion;
  }

  /**
   * {@link getOverlayVersion} that also advances on every `seriesFrame`: the
   * snapshot helpers key their cache on it, since a snapshot reads the
   * animated values a frame moves.
   *
   * @internal
   */
  getSnapshotVersion(): number {
    return this.#overlayVersion + this.#seriesFrames;
  }

  /**
   * Return a series ID: use the provided hint if it's non-empty and not already taken,
   * otherwise generate a new auto ID. Auto-generated IDs never collide with each other
   * or with user-provided IDs because they use a monotonically increasing counter.
   */
  #resolveId(hint?: string): string {
    if (hint && !this.#series.some((s) => s.id === hint)) {
      return hint;
    }
    // Keep incrementing until we find a free slot (skip any custom IDs that match)
    let candidate: string;
    do {
      candidate = `series_${++seriesIdCounter}`;
    } while (this.#series.some((s) => s.id === candidate));
    return candidate;
  }

  /**
   * Add a series and return its unique ID. `options` is typed per series via
   * the overloads. `layers` (line/bar) and `id` are consumed here; everything
   * else is forwarded to the renderer.
   *
   * Preferred form: pass a {@link SeriesDefinition}
   * (`chart.addSeries(LineSeriesDef, …)`) — the chart stays renderer-agnostic
   * and bundlers drop the series types a host never imports. The string form
   * resolves through the registry and requires a one-time
   * `registerBuiltinSeries()` call at startup.
   */
  addSeries(
    type: 'candlestick',
    options?: Partial<CandlestickSeriesOptions & { id?: string; label?: string; scale?: string }>,
  ): string;
  addSeries(
    type: 'line',
    options?: Partial<
      LineSeriesOptions & {
        layers?: number;
        id?: string;
        label?: string;
        labels?: (string | undefined)[];
        scale?: string;
      }
    >,
  ): string;
  addSeries(
    type: 'bar',
    options?: Partial<
      BarSeriesOptions & {
        layers?: number;
        id?: string;
        label?: string;
        labels?: (string | undefined)[];
        scale?: string;
      }
    >,
  ): string;
  addSeries(
    type: 'band',
    options?: Partial<
      BandSeriesOptions & {
        layers?: number;
        id?: string;
        label?: string;
        labels?: (string | undefined)[];
        scale?: string;
      }
    >,
  ): string;
  addSeries(type: 'pie', options?: Partial<PieSeriesOptions & { id?: string; label?: string }>): string;
  addSeries(type: 'heatmap', options?: Partial<HeatmapSeriesOptions & { id?: string; label?: string }>): string;
  addSeries(
    type: 'depth',
    options?: Partial<DepthSeriesOptions & { id?: string; labels?: (string | undefined)[] }>,
  ): string;
  addSeries(type: 'sankey', options?: Partial<SankeySeriesOptions & { id?: string; label?: string }>): string;
  addSeries(type: 'gauge', options?: Partial<GaugeSeriesOptions & { id?: string }>): string;
  addSeries(
    type: 'radialProgress',
    options?: Partial<RadialProgressSeriesOptions & { id?: string; label?: string }>,
  ): string;
  addSeries(type: 'radar', options?: Partial<RadarSeriesOptions & { id?: string }>): string;
  addSeries(
    type: 'histogram',
    options?: Partial<
      HistogramSeriesOptions & { layers?: number; id?: string; label?: string; labels?: (string | undefined)[] }
    >,
  ): string;
  addSeries(
    type: 'scatter',
    options?: Partial<ScatterSeriesOptions & { id?: string; label?: string; scale?: string }>,
  ): string;
  addSeries<O>(
    def: SeriesDefinition<O>,
    // A key the series options define (a sankey's `labels`) keeps the series' own type.
    options?: Partial<O> &
      Omit<
        {
          layers?: number;
          id?: string;
          label?: string;
          labels?: (string | undefined)[];
          scale?: string;
        },
        keyof O
      >,
  ): string;
  addSeries(type: SeriesType | SeriesDefinition, options: Record<string, unknown> = {}): string {
    const def = typeof type === 'string' ? resolveSeriesDefinition(type) : type;
    if (!def) {
      throw new Error(
        `[wick-charts] Unknown series type '${String(type)}'. The string form of addSeries resolves ` +
          `through the series registry — call registerBuiltinSeries() once at startup, or pass the ` +
          `definition directly: chart.addSeries(LineSeriesDef, options).`,
      );
    }

    // `label` / `labels` are series-entry metadata, not renderer options — pull
    // them out so they never reach `def.create`. `labels` (per-layer) wins;
    // `label` is the single-name back-compat form (pie, candlestick).
    const {
      layers,
      id,
      label,
      labels: rawLabels,
      scale,
      ...rest
    } = options as {
      layers?: number;
      id?: string;
      label?: string;
      labels?: unknown;
      scale?: string;
      [key: string]: unknown;
    };
    // Layer names are an array; any other `labels` is a series option (a sankey's node labels).
    const labels = Array.isArray(rawLabels) ? (rawLabels as (string | undefined)[]) : undefined;
    if (rawLabels !== undefined && labels === undefined) rest.labels = rawLabels;
    // `label` names the series and also reaches the renderer, where a gauge draws it as its caption.
    if (label !== undefined) rest.label = label;
    const layerCount = layers ?? 1;

    // A named scale's config can land after its series (wrapper effect order), so it warns at render instead.
    if (scale === undefined) {
      assertStackingFitsScale({
        seriesId: id ?? def.type,
        stacking: rest.stacking,
        isPlottable: this.#plottableOn(scale),
      });
    }

    // Merge order matches the old per-type adders: theme defaults (injected by
    // the definition) -> animation defaults -> user options -> forced-off overrides.
    const merged = {
      ...this.#animationsConfig.defaults(def.type),
      ...rest,
      ...this.#animationsConfig.overrides(def.type),
    };
    const paletteIndex = this.#freePaletteRun({ type: def.type, count: layerCount });
    const renderer = def.create({ theme: this.#theme, layerCount, paletteIndex }, merged);
    // Spatial series (pie, heatmap) have no X axis to fit.
    if (isTimeSeriesRenderer(renderer)) {
      assertSeriesFitsXAxis({ seriesType: def.type, axisType: this.#xType, supported: def.xTypes ?? ['time'] });
    }

    const entryLabels = labels ?? (typeof label === 'string' ? [label] : def.layerLabels?.slice());
    const seriesId = this.#resolveId(id);
    renderer.onDataChanged?.(() => this.onDataChanged());
    const prevGutters = this.#readGutters();
    const notes = new Map<string, DataNote>();
    this.#series.push({
      id: seriesId,
      labels: entryLabels,
      renderer,
      visible: true,
      scale,
      xKeys: { x: false, time: false },
      categoryPoints: [],
      palette: { type: def.type, start: paletteIndex, count: layerCount },
      intervals: [],
      notes,
      renderNoteSink: (note) => notes.set(`${RENDER_NOTES}:${note.topic}`, note),
    });
    this.#seriesIdCache = null;
    this.#syncInteractionMode();
    this.#allowColumnShrink();
    this.#syncGutters(prevGutters);
    this.emit('seriesChange');
    this.#bumpOverlayVersion();

    return seriesId;
  }

  /** The lowest run of `count` palette slots that no other series of `type` holds. */
  #freePaletteRun(args: { type: SeriesType; count: number }): number {
    const taken = new Set<number>();
    for (const entry of this.#series) {
      if (entry.palette.type !== args.type) continue;

      for (let i = 0; i < entry.palette.count; i++) {
        taken.add(entry.palette.start + i);
      }
    }

    const overlapsTaken = (from: number) => {
      for (let slot = from; slot < from + args.count; slot++) {
        if (taken.has(slot)) return true;
      }

      return false;
    };

    let start = 0;
    while (overlapsTaken(start)) start++;

    return start;
  }

  /** Remove a series by ID and clean up its resources. */
  removeSeries(id: string): void {
    const idx = this.#series.findIndex((s) => s.id === id);
    if (idx >= 0) {
      const prevGutters = this.#readGutters();
      this.#series[idx].renderer.dispose();
      this.#series.splice(idx, 1);
      this.#seriesIdCache = null;
      if (this.#xType === 'category') this.#syncCategories();
      this.#syncInteractionMode();
      this.#allowColumnShrink();
      this.#syncGutters(prevGutters);
      this.#mainScheduler.markDirty();
      this.emit('seriesChange');
      this.#bumpOverlayVersion();
    }
  }

  // --- Markers (point annotations) -----------------------------------------

  /**
   * Pin a point annotation to `time` (X) and `value` (Y), or to a series via
   * `seriesId` (Y snaps to the nearest data point at `time`). Returns the marker
   * id for later {@link updateMarker} / {@link removeMarker}.
   *
   * Markers render on the overlay layer and stay out of the series model — they
   * are excluded from tooltips, the legend, and the Y-range autoscale, and never
   * appear in series queries.
   */
  addMarker(config: MarkerConfig): string {
    const id = `marker_${++markerIdCounter}`;
    this.#markers.push(this.#normalizeMarker(id, config));
    this.#overlayScheduler.markDirty();

    return id;
  }

  /** Replace a marker's config in place. No-op when the id is unknown. */
  updateMarker(id: string, config: MarkerConfig): void {
    const idx = this.#markers.findIndex((m) => m.id === id);
    if (idx === -1) return;

    this.#markers[idx] = this.#normalizeMarker(id, config);
    this.#overlayScheduler.markDirty();
  }

  /** Remove a marker by id. No-op when the id is unknown. */
  removeMarker(id: string): void {
    const idx = this.#markers.findIndex((m) => m.id === id);
    if (idx === -1) return;

    this.#markers.splice(idx, 1);
    this.#overlayScheduler.markDirty();
  }

  /** Read-only snapshot of the registered markers (normalized). Mutate via add / update / removeMarker. */
  getMarkers(): readonly Readonly<MarkerEntry>[] {
    return this.#markers;
  }

  #normalizeMarker(id: string, config: MarkerConfig): MarkerEntry {
    return {
      id,
      time: normalizeTime(config.time),
      value: config.value,
      seriesId: config.seriesId,
      shape: config.shape ?? 'dot',
      pulse: config.pulse ?? false,
      label: config.label,
      color: config.color,
      scale: config.scale,
    };
  }

  /** The scale a marker's value maps through: its own `scale`, else its series' scale. */
  #markerScale(marker: MarkerEntry): YScale {
    if (marker.scale !== undefined || marker.seriesId === undefined) return this.getYScale(marker.scale);

    return this.getYScale(this.getSeriesScale(marker.seriesId));
  }

  /** Resolve a marker's Y value: explicit `value`, else snapped to its series at `time`. Null when neither resolves. */
  #resolveMarkerValue(marker: MarkerEntry): number | null {
    if (marker.value !== undefined && Number.isFinite(marker.value)) return marker.value;
    if (marker.seriesId === undefined) return null;

    const point = this.getDataAtTime(marker.seriesId, marker.time);
    if (!point) return null;

    return pointValue(point);
  }

  /** Resolve a marker's color: explicit `color`, else the series color, else the theme line color. */
  #resolveMarkerColor(marker: MarkerEntry): string {
    if (marker.color !== undefined) return marker.color;

    if (marker.seriesId !== undefined) {
      const seriesColor = this.getSeriesColor(marker.seriesId);
      if (seriesColor !== null) return seriesColor;
    }

    return this.#theme.line.color;
  }

  #drawMarkers(scope: BitmapCoordinateSpace, plotWidth: number, plotHeight: number): void {
    if (this.#markers.length === 0) return;

    // Share one halo phase across markers, off the same clock and period the line pulse uses.
    const phase = (performance.now() / (DEFAULT_LINE_PULSE * 2 * Math.PI)) % 1;

    // Markers ride the initial-load reveal: each surfaces as the series draw
    // front sweeps past its time, so annotations don't pop in fully-formed
    // over a half-drawn chart. Latched so a later series intro can't re-hide them.
    const front = this.#overlayIntroFront();

    for (const marker of this.#markers) {
      const value = this.#resolveMarkerValue(marker);
      if (value === null) continue;

      const alpha = this.#introAlphaAt(front, marker.time);
      if (alpha <= 0) continue;

      const prevAlpha = scope.context.globalAlpha;
      if (alpha < 1) scope.context.globalAlpha = prevAlpha * alpha;

      renderMarker({
        scope,
        timeScale: this.timeScale,
        yScale: this.#markerScale(marker),
        theme: this.#theme,
        marker: {
          time: marker.time,
          value,
          color: this.#resolveMarkerColor(marker),
          shape: marker.shape,
          pulse: marker.pulse,
          label: marker.label,
        },
        phase,
        plotWidth,
        plotHeight,
      });

      if (alpha < 1) scope.context.globalAlpha = prevAlpha;
    }
  }

  // --- Time regions (shaded bands) -----------------------------------------

  /**
   * Shade the time interval `[from, to]` with a translucent vertical band —
   * an anomaly window, a maintenance window, a highlighted session. Omit `to`
   * (or pass `'now'`) for an open-ended band that extends to the right edge of
   * the plot — the "still firing" case. Returns the region id for later
   * {@link updateRegion} / {@link removeRegion}.
   *
   * Regions render on the main layer *behind* the series and stay out of the
   * series model — they never affect the Y-range autoscale, tooltips, or the
   * legend.
   */
  addRegion(config: TimeRegionConfig): string {
    const id = `region_${++regionIdCounter}`;
    if (!this.checkTimeOnlyFeature('TimeRegion')) return id;

    this.#regions.push(this.#normalizeRegion(id, config));
    this.#mainScheduler.markDirty();

    return id;
  }

  /** Replace a region's config in place. No-op when the id is unknown. */
  updateRegion(id: string, config: TimeRegionConfig): void {
    const idx = this.#regions.findIndex((r) => r.id === id);
    if (idx === -1) return;

    this.#regions[idx] = this.#normalizeRegion(id, config);
    this.#mainScheduler.markDirty();
  }

  /** Remove a region by id. No-op when the id is unknown. */
  removeRegion(id: string): void {
    const idx = this.#regions.findIndex((r) => r.id === id);
    if (idx === -1) return;

    this.#regions.splice(idx, 1);
    this.#mainScheduler.markDirty();
  }

  /** Read-only snapshot of the registered regions (normalized). Mutate via add / update / removeRegion. */
  getRegions(): readonly Readonly<RegionEntry>[] {
    return this.#regions;
  }

  #normalizeRegion(id: string, config: TimeRegionConfig): RegionEntry {
    const { to } = config;
    const resolvedTo = to === undefined || to === 'now' ? null : normalizeTime(to);

    return {
      id,
      from: normalizeTime(config.from),
      to: resolvedTo,
      fill: config.fill,
      color: config.color,
      label: config.label,
    };
  }

  #drawRegions(scope: BitmapCoordinateSpace, plotWidth: number, plotHeight: number): void {
    if (this.#regions.length === 0) return;

    for (const region of this.#regions) {
      const { color, fill } = resolveTimeRegionColors(region, this.#theme);
      renderTimeRegion({
        scope,
        timeScale: this.timeScale,
        theme: this.#theme,
        region: { from: region.from, to: region.to, fill, color, label: region.label },
        plotWidth,
        plotHeight,
        headerHeight: this.#headerHeight,
      });
    }
  }

  // --- Reference lines (thresholds / event boundaries) ---------------------

  /**
   * Draw a reference line across the plot — a horizontal threshold / baseline
   * pinned to a `value`, or a vertical event boundary pinned to a `time`
   * (mutually exclusive). Returns the line id for later {@link updateLine} /
   * {@link removeLine}.
   *
   * Lines render on the overlay layer *above* the series and stay out of the
   * series model — they never affect the Y-range autoscale, tooltips, or the
   * legend.
   */
  addLine(config: ReferenceLineConfig): string {
    const id = `line_${++lineIdCounter}`;
    this.#lines.push(this.#normalizeLine(id, config));
    this.#overlayScheduler.markDirty();

    return id;
  }

  /** Replace a reference line's config in place. No-op when the id is unknown. */
  updateLine(id: string, config: ReferenceLineConfig): void {
    const idx = this.#lines.findIndex((l) => l.id === id);
    if (idx === -1) return;

    this.#lines[idx] = this.#normalizeLine(id, config);
    this.#overlayScheduler.markDirty();
  }

  /** Remove a reference line by id. No-op when the id is unknown. */
  removeLine(id: string): void {
    const idx = this.#lines.findIndex((l) => l.id === id);
    if (idx === -1) return;

    this.#lines.splice(idx, 1);
    this.#overlayScheduler.markDirty();
  }

  /** Read-only snapshot of the registered reference lines (normalized). Mutate via add / update / removeLine. */
  getLines(): readonly Readonly<LineEntry>[] {
    return this.#lines;
  }

  #normalizeLine(id: string, config: ReferenceLineConfig): LineEntry {
    const { time, value } = config;
    const common = {
      id,
      color: config.color,
      label: config.label,
      style: config.style ?? 'dashed',
      width: config.width ?? 1,
      scale: config.scale,
    };

    // A `time` wins over `value` when both are set (vertical); neither resolves
    // to a non-finite coord, which the renderer skips.
    if (time !== undefined) {
      return { ...common, orientation: 'vertical', coord: normalizeTime(time) };
    }

    return { ...common, orientation: 'horizontal', coord: value ?? Number.NaN };
  }

  #drawLines(scope: BitmapCoordinateSpace, plotWidth: number, plotHeight: number): void {
    if (this.#lines.length === 0) return;

    const front = this.#overlayIntroFront();

    for (const line of this.#lines) {
      // A vertical (event-time) line surfaces when the reveal front passes its
      // X, matching the marker choreography; a horizontal threshold spans the
      // whole plot, so it just fades in across the reveal instead.
      const alpha =
        front >= 1 ? 1 : line.orientation === 'vertical' ? this.#introAlphaAt(front, line.coord) : easeOutCubic(front);
      if (alpha <= 0) continue;

      const prevAlpha = scope.context.globalAlpha;
      if (alpha < 1) scope.context.globalAlpha = prevAlpha * alpha;

      renderReferenceLine({
        scope,
        timeScale: this.timeScale,
        yScale: this.getYScale(line.scale),
        theme: this.#theme,
        line: {
          orientation: line.orientation,
          coord: line.coord,
          color: line.color ?? this.#theme.line.color,
          style: line.style,
          width: line.width,
          label: line.label,
        },
        plotWidth,
        plotHeight,
      });

      if (alpha < 1) scope.context.globalAlpha = prevAlpha;
    }
  }

  /**
   * Read-only snapshot of the chart's X / Y viewport animation. The same
   * shape (`xRange`, `yRange`, `animating`) every frame — call this inside
   * the current render pass rather than caching the reference, as the
   * underlying animator mutates between frames.
   */
  getAnimationState(): AnimationState {
    const state = this.#engine.getAnimationState();

    return this.#toValueSpace({ ...state, xRange: this.#viewXRange(state.xRange) });
  }

  /** The engine animates Y in scale space (the scale's forward); readers outside it get values. */
  #toValueSpace(state: AnimationState, yScale: YScale = this.yScale): AnimationState {
    const transform = yScale.getTransform();
    if (transform === null) return state;

    return { ...state, yRange: fromScaleSpace(state.yRange, transform) };
  }

  /** The animation state as a named scale's series see it: its own Y, in values. */
  #scaleAnimationState(state: AnimationState, scaleId: string): AnimationState {
    const yRange = this.#engine.getScaleYRange(scaleId) ?? state.yRange;

    return this.#toValueSpace({ ...state, yRange }, this.getYScale(scaleId));
  }

  /** `isPlottable` of a scale (`undefined` = default), as a predicate for the guard helpers. */
  #plottableOn(scaleId: string | undefined): (value: number) => boolean {
    const yScale = this.getYScale(scaleId);

    return (value) => yScale.isPlottable(value);
  }

  /**
   * Reveal-front position in `[0, 1]` of any in-flight initial-load intro.
   * With a `seriesId`, that series' own front; without, the minimum across
   * every visible time series — overlays wait for the slowest reveal. `1`
   * whenever nothing is introing. Overlay components (the Y-label badge,
   * annotations) read this to reveal their entrance in step with the draw.
   */
  getIntroFront(seriesId?: string): number {
    if (seriesId !== undefined) {
      const entry = this.#series.find((s) => s.id === seriesId);

      return entry?.renderer.getIntroFront?.() ?? 1;
    }

    let front = 1;
    for (const entry of this.#series) {
      if (!entry.visible) continue;

      const f = entry.renderer.getIntroFront?.();
      if (f !== undefined && f < front) front = f;
    }

    return front;
  }

  /**
   * Reveal front for annotations (markers / reference lines). The same as
   * {@link getIntroFront}() during the initial reveal, but latched to `1` once
   * that first reveal has settled — so introducing another series afterward
   * doesn't re-hide overlays that already surfaced. Latches only after an intro
   * has actually been observed in progress, so an annotation drawn on a chart
   * that has no data yet still rides the reveal once data arrives.
   */
  #overlayIntroFront(): number {
    if (this.#overlayIntroSettled) return 1;

    const front = this.getIntroFront();
    if (front < 1) {
      this.#overlayIntroSeen = true;

      return front;
    }

    if (this.#overlayIntroSeen) this.#overlayIntroSettled = true;

    return 1;
  }

  /**
   * Entrance alpha for an overlay pinned at `time`, given the intro reveal
   * `front`. Transparent until the sweep reaches the element's normalized X,
   * then fades in over a short band — so annotations surface in step with the
   * series drawing past them. `1` once the intro has settled.
   */
  #introAlphaAt(front: number, time: number): number {
    if (front >= 1) return 1;

    const { from, to } = this.timeScale.getRange();
    const span = to - from;
    const position = span > 0 ? (time - from) / span : 0;
    const INTRO_FADE_BAND = 0.12;

    return clamp((front - position) / INTRO_FADE_BAND, 0, 1);
  }

  /**
   * Replace all data for a series.
   *
   * - Single-layer series (candlestick, single-layer line/bar, pie): pass `data` directly.
   * - Multi-layer series (line/bar with multiple layers): pass `layerIndex` to target a specific layer.
   *
   * For line/bar accepts `TimePointInput[]` (time may be `Date`); for candlestick accepts `OHLCInput[]`;
   * for pie accepts `PieSliceData[]`. Time fields are normalized internally.
   *
   * On a category axis a replace is how a bar other than the last changes value,
   * so it eases like a stream: points that keep their band ease to their new values.
   */
  setSeriesData(id: string, data: unknown, layerIndex?: number): void {
    this.#withDataNotes({ id, layerIndex, replace: true, run: () => this.#setSeriesData(id, data, layerIndex) });
  }

  #setSeriesData(id: string, data: unknown, layerIndex?: number): void {
    const entry = this.#series.find((s) => s.id === id);
    if (!entry) return;

    const category = this.#xType === 'category' && this.#takesXKeys(entry);
    // An order-book snapshot is a stream tick: the book morphs, so Y eases too.
    const followsFocus = entry.renderer.getXFocus !== undefined;
    // New data re-shapes a series that already holds some (a histogram re-bins): it morphs too.
    const reshapes = reshapesOnData(entry.renderer) && (entry.renderer.getTotalLength?.() ?? 0) > 0;
    // Bulk replace → onDataChanged should snap the Y range so yScale reflects
    // the new domain synchronously (the long-standing public contract pinned
    // by chart-scales-sync.test). Streaming `appendData` ticks don't set
    // this flag, so per-tick Y can ease both directions for a smooth axis.
    this.#dataReplaceSnapPending = !category && !followsFocus && !reshapes;
    this.#dataMorphPending = category;

    // Data of a series' own shape (an order book) isn't a list of X-keyed points.
    const ownShape = data !== null && data !== undefined && !Array.isArray(data);
    if (!this.#takesXKeys(entry) || ownShape) {
      entry.renderer.setData(data, layerIndex);

      return;
    }

    const points = this.#acceptXPoints(entry, (data ?? []) as XKeyedPoint[]);
    if (!category) {
      entry.renderer.setData(points, layerIndex);

      return;
    }

    this.#mutateCategoryLayer({ entry, layerIndex, mutate: () => points });
  }

  /** Append a new data point to the end of a series (real-time tick). */
  appendData(id: string, point: SeriesPointInput, layerIndex?: number): void {
    this.#withDataNotes({ id, layerIndex, replace: false, run: () => this.#appendData(id, point, layerIndex) });
  }

  #appendData(id: string, point: SeriesPointInput, layerIndex?: number): void {
    const entry = this.#series.find((s) => s.id === id);
    if (entry === undefined || entry.renderer.appendPoint === undefined) return;

    // Entrance + live-value chase are renderer-owned: the renderer's
    // `appendPoint` registers an entry animator keyed by `time` and seeds
    // the live-track so the new point fades in and the trailing-Y starts
    // smoothing on the next render frame.
    const append = entry.renderer.appendPoint.bind(entry.renderer);
    this.#ingestXPoints({
      entry,
      layerIndex,
      points: [point],
      apply: ([next]) => append(next, layerIndex),
      mutateCategory: (layer, added) => [...layer, ...added],
    });
  }

  /**
   * Run a store mutation with its points mapped onto the X axis. A time axis
   * passes them through and a numeric axis drops the ones that don't fit. A
   * category axis applies `mutateCategory` to the layer's input-order points
   * instead, then re-sets the store from them.
   */
  #ingestXPoints(args: {
    entry: SeriesEntry;
    layerIndex: number | undefined;
    points: readonly unknown[];
    apply: (points: unknown[]) => void;
    mutateCategory: (layer: readonly XKeyedPoint[], points: XKeyedPoint[]) => XKeyedPoint[];
  }): void {
    const { entry, apply } = args;
    if (!this.#takesXKeys(entry)) {
      apply(args.points.slice());

      return;
    }

    const points = this.#acceptXPoints(entry, args.points as XKeyedPoint[]);
    if (points.length === 0) return;

    if (this.#xType === 'numeric') {
      apply(points);

      return;
    }

    this.#mutateCategoryLayer({
      entry,
      layerIndex: args.layerIndex,
      mutate: (layer) => args.mutateCategory(layer, points),
    });
  }

  /** Replace a category layer's input-order points with `mutate`'s result and sync the categories and stores. */
  #mutateCategoryLayer(args: {
    entry: SeriesEntry;
    layerIndex: number | undefined;
    mutate: (layer: readonly XKeyedPoint[]) => XKeyedPoint[];
  }): void {
    const { entry } = args;
    const layerIndex = args.layerIndex ?? 0;
    entry.categoryPoints[layerIndex] = args.mutate(entry.categoryPoints[layerIndex] ?? []);

    if (this.#batchDepth > 0) {
      this.#pendingCategoryLayers.push({ entry, layerIndex });

      return;
    }

    this.#syncCategories([{ entry, layerIndex }]);
  }

  /** Whether `entry`'s points go through the numeric / category ingest. */
  #takesXKeys(entry: SeriesEntry): boolean {
    return this.#xType !== 'time' && isTimeSeriesRenderer(entry.renderer);
  }

  /**
   * Points that fit the X axis, a numeric one with its `x` copied to `time`.
   * The rest are skipped with a dev warning, as is a series mixing `x` and `time`.
   */
  #acceptXPoints(entry: SeriesEntry, points: readonly XKeyedPoint[]): XKeyedPoint[] {
    const accepted: XKeyedPoint[] = [];
    const misfits: unknown[] = [];
    for (const point of points) {
      const hasX = point.x !== undefined;
      if (hasX) entry.xKeys.x = true;
      if (point.time !== undefined) entry.xKeys.time = true;

      const fits = this.#xType === 'category' ? typeof point.x === 'string' : !hasX || typeof point.x === 'number';
      if (!fits) {
        misfits.push(point.x);
        this.#warnOnce(`x-misfit:${entry.id}`, () =>
          warnXMisfit({ seriesId: entry.id, axisType: this.#xType, x: point.x }),
        );
        continue;
      }

      accepted.push(hasX && this.#xType === 'numeric' ? { ...point, time: point.x } : point);
    }

    if (misfits.length > 0) {
      const expected = this.#xType === 'category' ? 'a string' : 'a number';
      noteData({
        topic: 'x-misfit',
        severity: 'warning',
        message:
          `skipped ${misfits.length} point(s) whose \`x\` is not ${expected}, as the '${this.#xType}' X axis needs ` +
          `(first: x = ${String(misfits[0])}).`,
      });
    }

    if (entry.xKeys.x && entry.xKeys.time) {
      this.#warnOnce(`x-mixed:${entry.id}`, () => warnXTimeMixed({ seriesId: entry.id }));
    }

    return accepted;
  }

  /** Category points with `time` set to their band index in `index`, in band order. */
  #toBands(points: readonly XKeyedPoint[], index: ReadonlyMap<string, number> = this.#categoryIndex): XKeyedPoint[] {
    return points
      .map((point) => ({ ...point, time: index.get(point.x as string) }))
      .sort((a, b) => (a.time as number) - (b.time as number));
  }

  /**
   * Re-derive the categories — `axis.x.categories` first, then first-seen
   * order across the series (mount order, then layers, then points in input
   * order) — and re-set every store whose band indices moved, plus the
   * `changed` layers. A category that left keeps its band while a series still
   * fades its bars out there, so no other bar moves into it meanwhile.
   */
  #syncCategories(changed: readonly CategoryLayer[] = []): void {
    const ordered = this.#orderedCategories();
    const current = this.timeScale.getCategories();
    const previous = this.#categoryIndex;
    const leaving = current.filter((name) => !ordered.includes(name));

    this.batch(() => {
      const held = this.#withLeaving({ ordered, leaving, previous });
      this.#applyCategories({ names: held, previous, known: previous, changed });

      // Only a band a series fades out stays; the rest go now.
      const exiting = leaving.filter((name) => this.#isCategoryExiting(name));
      if (exiting.length < leaving.length) {
        const names = this.#withLeaving({ ordered, leaving: exiting, previous });
        this.#applyCategories({ names, previous: this.#categoryIndex, known: previous, changed: [] });
      }
      this.#leavingCategories = new Set(exiting);

      const next = this.timeScale.getCategories();
      const categoriesMoved = next.length !== current.length || next.some((name, i) => name !== current[i]);
      if (categoriesMoved) this.#startBandSlide({ before: current, after: next });
      // A category dropped off the end moves no point, yet the bands still refit.
      if (categoriesMoved) this.onDataChanged();
    });
  }

  /**
   * Slide every category that changed band from where it draws now to its new
   * index, in step with the X refit: same curve, same settle. A new category
   * has no old band, so it enters in place.
   */
  #startBandSlide(args: { before: readonly string[]; after: readonly string[] }): void {
    const from = new Map<number, number>();
    const entering = new Set<number>();
    for (const [band, name] of args.after.entries()) {
      const oldBand = args.before.indexOf(name);
      if (oldBand < 0) {
        entering.add(band);

        continue;
      }

      const drawnAt = this.timeScale.slidCoord(oldBand);
      if (drawnAt !== band) from.set(band, drawnAt);
    }

    this.#bandSlide = null;
    this.timeScale.setBandSlide(null);
    if (from.size === 0) return;

    const { curve, settleMs } = this.#animationsConfig.axis.x;
    const now = performance.now();
    const transition = curve({ initial: { from: 0, to: 0 } });
    transition.retarget({ from: 1, to: 1 }, { now, expandMs: settleMs });
    // A snapping X curve (animations off) lands at once — nothing to slide.
    if (!transition.animating) return;

    this.#bandSlide = { transition, from, entering };
    this.timeScale.setBandSlide({ from, entering, progress: transition.current.from });
    this.#mainScheduler.markDirty();
  }

  /** Advance the band slide; `true` on every frame it moves, the landing one included. */
  #tickBandSlide(now: number): boolean {
    const slide = this.#bandSlide;
    if (slide === null) return false;

    const moving = slide.transition.tick(now);
    if (!moving) {
      this.#bandSlide = null;
      this.timeScale.setBandSlide(null);

      return true;
    }

    this.timeScale.setBandSlide({
      from: slide.from,
      entering: slide.entering,
      progress: slide.transition.current.from,
    });

    return true;
  }

  /** Sync the category layers a `batch` changed, skipping series removed meanwhile. */
  #flushCategoryLayers(): void {
    if (this.#pendingCategoryLayers.length === 0) return;

    const changed = this.#pendingCategoryLayers.filter((item) => this.#series.includes(item.entry));
    this.#pendingCategoryLayers = [];
    this.#syncCategories(changed);
  }

  /** `axis.x.categories` first, then the names the series hold, in first-seen order. */
  #orderedCategories(): string[] {
    const names = new Set<string>(this.#axis.x?.categories ?? []);
    for (const entry of this.#series) {
      for (const layer of entry.categoryPoints) {
        for (const point of layer ?? []) {
          names.add(point.x as string);
        }
      }
    }

    return [...names];
  }

  /** `ordered` with each `leaving` name back after the name it followed in `previous`. */
  #withLeaving(args: {
    ordered: readonly string[];
    leaving: readonly string[];
    previous: ReadonlyMap<string, number>;
  }): string[] {
    const names = [...args.ordered];
    const before = [...args.previous.keys()];

    for (const [i, name] of before.entries()) {
      if (!args.leaving.includes(name)) continue;

      const anchor = before
        .slice(0, i)
        .reverse()
        .find((other) => names.includes(other));
      names.splice(anchor === undefined ? 0 : names.indexOf(anchor) + 1, 0, name);
    }

    return names;
  }

  /** Lay the bands out as `names` and re-set the stores whose points moved band. */
  #applyCategories(args: {
    names: readonly string[];
    previous: ReadonlyMap<string, number>;
    known: ReadonlyMap<string, number>;
    changed: readonly CategoryLayer[];
  }): void {
    const { previous, known, changed } = args;
    this.#categoryIndex = new Map(args.names.map((name, i) => [name, i]));
    this.timeScale.setCategories(args.names);

    for (const entry of this.#series) {
      this.#resetCategoryStores({ entry, previous, known, changed });
    }
  }

  /** The band now held by the category that sat at `time` in `previous`. */
  #movedBand(args: { time: number; previous: ReadonlyMap<string, number> }): number | undefined {
    for (const [name, band] of args.previous) {
      if (band === args.time) return this.#categoryIndex.get(name);
    }

    return undefined;
  }

  /** Whether a series still fades bars out in the band of `name`. */
  #isCategoryExiting(name: string): boolean {
    const band = this.#categoryIndex.get(name);
    if (band === undefined) return false;

    return this.#series.some((entry) => entry.renderer.isExiting?.(band) === true);
  }

  /** Drop the bands of left categories whose bars finished fading out. */
  #releaseLeavingCategories(): void {
    for (const name of this.#leavingCategories) {
      if (this.#isCategoryExiting(name)) continue;

      this.#syncCategories();

      return;
    }
  }

  /**
   * Re-set `entry`'s layers whose points moved band since `previous`, or that
   * `changed` lists, from their input-order points. A category not in `known`
   * enters with its fade.
   */
  #resetCategoryStores(args: {
    entry: SeriesEntry;
    previous: ReadonlyMap<string, number>;
    known: ReadonlyMap<string, number>;
    changed: readonly CategoryLayer[];
  }): void {
    const { entry, previous, known, changed } = args;
    for (let layer = 0; layer < entry.categoryPoints.length; layer++) {
      const points = entry.categoryPoints[layer] ?? [];
      const isChanged = changed.some((item) => item.entry === entry && item.layerIndex === layer);
      const moved = points.some(
        (point) => previous.get(point.x as string) !== this.#categoryIndex.get(point.x as string),
      );
      // Bars still fading out follow their category's band, whichever way the layer is re-set.
      const remap = (time: number) => this.#movedBand({ time, previous });
      if (!isChanged && !moved) {
        entry.renderer.moveExits?.({ layerIndex: layer, remap });

        continue;
      }

      const mapped = this.#toBands(points);
      const shifted = points.some((point) => {
        const before = previous.get(point.x as string);

        return before !== undefined && before !== this.#categoryIndex.get(point.x as string);
      });

      // Points that keep their band ease to their new values.
      if (isChanged && !shifted && entry.renderer.morphData !== undefined) {
        entry.renderer.moveExits?.({ layerIndex: layer, remap });
        entry.renderer.morphData(mapped, layer);

        continue;
      }

      // A band shift re-seeds. A bar leaving now starts its fade in the old layout first,
      // and every fading bar then moves to its category's new band.
      const { renderer } = entry;
      if (renderer.morphData === undefined) {
        renderer.setData(mapped, layer);

        continue;
      }

      const isKnown = (point: XKeyedPoint) => known.has(point.x as string);
      const wasPlaced = (point: XKeyedPoint) => previous.has(point.x as string);
      if (isChanged) renderer.morphData(this.#toBands(points.filter(wasPlaced), previous), layer);

      renderer.setData(mapped.filter(isKnown), layer);
      renderer.moveExits?.({ layerIndex: layer, remap });

      // A category new to the axis enters on top of the re-seed.
      const entering = mapped.some((point) => !isKnown(point));
      if (entering) renderer.morphData(mapped, layer);
    }
  }

  /**
   * Prepend older points to the front of a series — the "load more history on
   * scroll" path. Unlike {@link setSeriesData}, this deliberately does NOT set
   * `#dataReplaceSnapPending`: the visible window and the data inside it don't
   * change, so the viewport must stay put (X) and the Y axis eases if newly
   * revealed history shifts the range — instead of the full-span re-fit and
   * instant dual-axis snap a bulk `setSeriesData` replace would force. Routes
   * through the streaming `onPointAppended` engine signal via `onDataChanged`.
   *
   * `points` must be sorted ascending and sit strictly before the current
   * first point; the sync reconciler guarantees this before calling here.
   * No-op if the renderer doesn't support prepend.
   */
  prependData(id: string, points: SeriesPointInput[], layerIndex?: number): void {
    this.#withDataNotes({ id, layerIndex, replace: false, run: () => this.#prependData(id, points, layerIndex) });
  }

  #prependData(id: string, points: SeriesPointInput[], layerIndex?: number): void {
    const entry = this.#series.find((s) => s.id === id);
    if (entry === undefined || entry.renderer.prependPoints === undefined) return;

    // Hand the freshest left-edge placeholder snapshot to the renderer so a
    // morph-style history reveal can grow the real candles out of the exact
    // shapes the loading indicator was showing. Once handed off, the reveal
    // owns those pixels: the still-`loading` indicator is hidden and any
    // exit fade is cancelled — a fading skeleton over morphing candles would
    // double-paint. Consumed only by a renderer that actually takes it: a
    // joint history load prepends every series in one batch, and a
    // morph-less series (a line overlay next to the candles) must not
    // starve the morph-capable one that syncs after it. Staleness is
    // handled by the freshness window alone.
    const snapshot = this.#edgePlaceholders.left;
    if (
      snapshot !== null &&
      entry.renderer.setHistoryHandoff !== undefined &&
      performance.now() - snapshot.at < EDGE_HANDOFF_FRESH_MS
    ) {
      entry.renderer.setHistoryHandoff(snapshot.bars);
      this.#edgeHandoff.left = true;
      this.#edgeFadeStarts.left = null;
      this.#edgePlaceholders.left = null;
      this.#overlayScheduler.markDirty();
    }

    const prepend = entry.renderer.prependPoints.bind(entry.renderer);
    this.#ingestXPoints({
      entry,
      layerIndex,
      points,
      apply: (next) => prepend(next, layerIndex),
      mutateCategory: (layer, added) => [...added, ...layer],
    });
  }

  /** Update the last data point of a series in place (e.g. live candle update). */
  updateData(id: string, point: SeriesPointInput, layerIndex?: number): void {
    this.#withDataNotes({ id, layerIndex, replace: false, run: () => this.#updateData(id, point, layerIndex) });
  }

  #updateData(id: string, point: SeriesPointInput, layerIndex?: number): void {
    const entry = this.#series.find((s) => s.id === id);
    if (entry === undefined || entry.renderer.updateLastPoint === undefined) return;

    const update = entry.renderer.updateLastPoint.bind(entry.renderer);
    this.#ingestXPoints({
      entry,
      layerIndex,
      points: [point],
      apply: ([next]) => update(next, layerIndex),
      // Like the store, an empty layer has no last point to update.
      mutateCategory: (layer, added) => (layer.length === 0 ? [] : [...layer.slice(0, -1), ...added]),
    });
  }

  /**
   * Keep only the most recent `count` points of a series — drop the oldest
   * tail when the series exceeds the cap. Smooth Y-range chase (no snap):
   * unlike {@link setSeriesData}, this does NOT set the bulk-replace snap
   * flag, so streaming windows can roll without per-tick Y jitter.
   *
   * Idempotent: a no-op when the series is already at or below `count`.
   * Use after {@link appendData} in a rolling-window stream:
   * ```ts
   * chart.appendData('feed', point);
   * chart.keepLast('feed', 100);
   * ```
   */
  keepLast(id: string, count: number, layerIndex?: number): void {
    const entry = this.#series.find((s) => s.id === id);
    if (entry?.renderer.keepLast === undefined) return;

    if (this.#xType !== 'category') {
      entry.renderer.keepLast(count, layerIndex);

      return;
    }

    this.#mutateCategoryLayer({
      entry,
      layerIndex,
      mutate: (layer) => (count < 0 ? [...layer] : layer.slice(Math.max(0, layer.length - count))),
    });
  }

  /**
   * Update visual options (color, width, etc.) for an existing series. `scale`
   * (time series) moves it onto a named Y scale, `undefined` back to the default.
   */
  updateSeriesOptions(
    id: string,
    options: (
      | Partial<CandlestickSeriesOptions>
      | Partial<LineSeriesOptions>
      | Partial<BarSeriesOptions>
      | Partial<BandSeriesOptions>
      | Partial<PieSeriesOptions>
      | Partial<HeatmapSeriesOptions>
      | Partial<DepthSeriesOptions>
      | Partial<SankeySeriesOptions>
      | Partial<GaugeSeriesOptions>
      | Partial<RadialProgressSeriesOptions>
      | Partial<RadarSeriesOptions>
      | Partial<HistogramSeriesOptions>
      | Partial<ScatterSeriesOptions>
    ) & { scale?: string },
  ): void {
    const entry = this.#series.find((s) => s.id === id);
    if (!entry) return;

    // `scale` is chart bookkeeping, not a renderer option.
    const { scale, ...rendererOptions } = options as { scale?: string };
    const scaleUpdate = 'scale' in options;
    const nextScale = scaleUpdate ? scale : entry.scale;

    if (('stacking' in options || scaleUpdate) && nextScale === undefined) {
      const stacking = 'stacking' in options ? options.stacking : seriesStacking(entry.renderer);
      assertStackingFitsScale({ seriesId: id, stacking, isPlottable: this.#plottableOn(nextScale) });
    }

    // Framework wrappers (notably Vue's deep watch) replay this method on
    // every render with a fresh options object, usually identical. Bumping
    // `overlayVersion` blindly would invalidate the snapshot cache on every
    // tick and defeat the whole point of memoization.
    //
    // Compare the inputs that actually feed overlays — label + layer colors —
    // before and after the update, and only bump when they really changed.
    const prevLabels = entry.labels;
    const prevColors = entry.renderer.getLayerColors().slice();
    // A slice list (pie, radial progress) can change past its first color: a ring color, `max`.
    const sliceKey = () => JSON.stringify(entry.renderer.getSliceInfo?.(this.#theme) ?? null);
    const prevSlices = sliceKey();

    // React / Vue / Svelte wrappers replay the user's options on every
    // render via this path. If the chart-level `animations.series.<type>`
    // category is disabled, the per-series force-off must be re-applied
    // here — otherwise a simple parent re-render silently re-enables
    // animations the chart asked to hold off.
    const forceOff = this.#animationsConfig.overrides(entry.renderer.kind);
    const prevFocusWidth = entry.renderer.getXFocus?.()?.halfWidth;
    const prevRangeKey = valueRangeKey(entry.renderer);
    // An option that re-shapes the data (a histogram's `normalize`) changes its units: Y snaps to them.
    const reshapes = reshapesOnData(entry.renderer);
    if (reshapes) this.#dataReplaceSnapPending = true;
    entry.renderer.updateOptions({ ...rendererOptions, ...forceOff });
    if (reshapes) this.#dataReplaceSnapPending = false;

    // A new default width from the app (a depth `span`) wins over the user's zoom, even on a static book.
    const focus = entry.visible ? (entry.renderer.getXFocus?.() ?? null) : null;
    if (focus !== null && focus.halfWidth !== prevFocusWidth) this.#resetFocusWidth(focus);
    // Keep the stored single-name label in sync with options (pie / candlestick
    // back-compat — line/bar set per-layer names through `setSeriesLabels`).
    if ('label' in options && typeof options.label === 'string') {
      entry.labels = [options.label];
    }
    this.#mainScheduler.markDirty();

    const prevScaleId = this.#scaleIdOf(entry);
    entry.scale = nextScale;
    const scaleMoved = this.#scaleIdOf(entry) !== prevScaleId;
    // An option the Y fit reads (a line's `area.baseline`, `stacking`) moves it without a data change.
    const fitMoved = entry.visible && valueRangeKey(entry.renderer) !== prevRangeKey;
    if (scaleMoved) {
      this.#refitScales();
    } else if (fitMoved) {
      this.#easeYRefit();
    }

    const nextColors = entry.renderer.getLayerColors();
    const colorsChanged = prevColors.length !== nextColors.length || prevColors.some((c, i) => c !== nextColors[i]);
    const labelChanged = !labelsEqual(prevLabels, entry.labels);
    const slicesChanged = sliceKey() !== prevSlices;
    if (colorsChanged || labelChanged || slicesChanged || scaleMoved) {
      this.#bumpOverlayVersion();
    }
  }

  /** Re-fit Y after what a series adds to it changed, eased like a visibility toggle. */
  #easeYRefit(): void {
    if (this.#batchDepth > 0) {
      this.#batchVisualDirty = true;

      return;
    }

    this.#yInited = true;
    const now = performance.now();
    this.#allowColumnShrink();
    this.#engine.onSeriesVisibilityChanged(now);
    this.#easeColumns();
    this.#applyEngineState(now);
  }

  /**
   * Batch multiple updates: suppress recomputes until `fn` returns. Exceptions
   * inside `fn` still flush the batch so counters don't leak across calls.
   * On a category axis the bands and stores follow the data once `fn` returns.
   */
  batch(fn: () => void): void {
    this.#batchDepth++;
    try {
      fn();
    } finally {
      if (--this.#batchDepth <= 0) {
        this.#batchDepth = 0;
        this.#flushCategoryLayers();
        if (this.#batchDataDirty) {
          this.#batchDataDirty = false;
          this.#batchVisualDirty = false;
          this.onDataChanged();
        } else if (this.#batchVisualDirty) {
          // Visibility toggles and moved series fits set this flag, so the Y re-fit eases with their fade.
          this.#batchVisualDirty = false;
          this.#easeYRefit();
          this.#mainScheduler.markDirty();
        }
        if (this.#batchOverlayDirty) {
          this.#batchOverlayDirty = false;
          this.emit('overlayChange');
        }
      }
    }
  }

  /** Show or hide a series. The series cross-fades over
   *  `animations.toggle`; the Y range re-fits on the same schedule
   *  (one-shot duration override) so the fade and the axis adjustment
   *  finish on the same frame. Hidden series are excluded from Y-range
   *  computation immediately so the axis can start moving while the line
   *  fades out in parallel.
   */
  setSeriesVisible(seriesId: string, visible: boolean): void {
    const entry = this.#series.find((s) => s.id === seriesId);
    if (!entry || entry.visible === visible) return;

    entry.visible = visible;
    this.#bumpOverlayVersion();
    this.#syncInteractionMode();

    // Renderer-owned alpha fade — kicks off independently of the engine's
    // Y retarget below so the cross-fade lives next to the geometry that
    // draws it. Pie and other renderers without `setAlpha` ride the binary
    // `entry.visible` flag and skip the fade entirely.
    const toggleMs = this.#animationsConfig.toggleMs;
    entry.renderer.setAlpha?.(visible ? 1 : 0, toggleMs);
    this.#mainScheduler.markDirty();

    // Y reflow still flows through the engine; renderer owns the alpha fade.
    this.#easeYRefit();
  }

  /**
   * Whether streaming ticks slide the visible range to track the data tail.
   * Flipped off by a pan that pushes the tail off screen; re-engaged when
   * a follow-up pan brings the tail back into the destination window or
   * when {@link fitContent} / {@link setVisibleRange} commits a range
   * containing the tail.
   */
  getAutoScroll(): boolean {
    return this.#autoScroll;
  }

  isSeriesVisible(seriesId: string): boolean {
    return this.#series.find((s) => s.id === seriesId)?.visible ?? true;
  }

  /**
   * Show or hide a specific layer within a multi-layer series.
   *
   * Symmetric with {@link setSeriesVisible}: drives both the renderer's
   * per-layer alpha fade and the engine's Y re-fit through `toggleMs` so the
   * line fade and the axis adjustment finish on the same frame. Hidden layers
   * are excluded from Y-range computation immediately (via the renderer's
   * `getValueRange` reading `store.isVisible()`); the alpha fade keeps the
   * layer's geometry on screen until the engine's Y ease settles.
   */
  setLayerVisible(seriesId: string, layerIndex: number, visible: boolean): void {
    const entry = this.#series.find((s) => s.id === seriesId);
    if (!entry) return;

    // Single-layer renderers (candlestick, pie, single-layer line/bar) can't toggle;
    // use setSeriesVisible() instead. Skip to avoid a pointless re-fit/redraw.
    if (entry.renderer.getLayerCount() <= 1) return;
    if (entry.renderer.isLayerVisible(layerIndex) === visible) return;

    entry.renderer.setLayerVisible(layerIndex, visible);
    this.#bumpOverlayVersion();

    // Per-layer alpha fade rides alongside the engine's Y ease. Renderers
    // without per-layer alpha (candlestick, pie) are already excluded above
    // by the layer-count guard, so the optional call is just type-level safety.
    const toggleMs = this.#animationsConfig.toggleMs;
    entry.renderer.setLayerAlpha?.(layerIndex, visible ? 1 : 0, toggleMs);
    this.#mainScheduler.markDirty();

    this.#easeYRefit();
  }

  isLayerVisible(seriesId: string, layerIndex: number): boolean {
    const entry = this.#series.find((s) => s.id === seriesId);
    return entry?.renderer.isLayerVisible(layerIndex) ?? true;
  }

  /** Auto-fit the viewport to show all data across every series, however many bars that is. */
  fitContent(): void {
    const focus = this.#xFocus();
    if (focus !== null) {
      this.#resetFocusWidth(focus);

      return;
    }

    const { first, last } = this.getDataBounds();
    if (first === undefined || last === undefined) return;
    const chartWidth = this.#canvasManager.size.media.width - this.#columnsWidth();
    this.#releaseAutoWindow();
    this.#fitVisibleToData({ firstTime: first, lastTime: last, chartWidth });
    // Y and X both ease through the engine — Y rides the sticky-Y baseline,
    // X rides the spring's settle time, so the axis and viewport converge on
    // the same frame.
    this.#commitProgrammaticZoom({ xEase: true });
  }

  getVisibleRange() {
    // Return the committed logical target rather than the engine's eased
    // visual: external consumers (React `useVisibleRange`, multi-chart sync)
    // read this synchronously right after `setVisibleRange` / `pan` /
    // `zoomAt` and expect to see what they just set, not the mid-tween
    // value the engine is animating toward. Falls back to engine state
    // before any commit (initial `{0,0}` state).
    if (this.#logical.from === 0 && this.#logical.to === 0) {
      return this.#engine.getAnimationState().xRange;
    }

    return this.#logical;
  }

  /**
   * Return the full span of registered data, or `null` before any data has
   * arrived. `{ from: dataStart, to: dataEnd }` mirrors the chart's own
   * tracking and is cheaper than recomputing from series stores.
   */
  getDataRange(): XRange | null {
    if (this.#dataStart === null || this.#dataEnd === null) return null;

    return { from: this.#dataStart, to: this.#dataEnd };
  }

  /**
   * Imperatively set the visible time range. Three forms:
   *
   * - `number N` — show the last N bars from the data tail (anchor right).
   *   Resolved against current data bounds and data interval; keeps
   *   auto-scroll on. No-op if data hasn't loaded yet.
   * - `{ from, to }` — explicit time range. `from`/`to` accept either
   *   epoch milliseconds or `Date`. Cancels any in-flight animation and
   *   applies immediately. Auto-scroll stays on only if the tail is
   *   inside the new range (mirrors pan semantics).
   * - `{ from, bars }` — anchor the visible window at `from` and extend
   *   right by `bars` data intervals. Useful for warm-up windows where
   *   seed points sit on the left and a stream fills the gap on the
   *   right. `from` accepts a `Date` too.
   *
   * Typical use: on mount, zoom to the last N bars while keeping the full
   * buffer available for pan-back history inspection.
   *
   * `opts.gesture` (explicit `{ from, to }` form only) eases X and Y on the
   * same fast, velocity-matched profile a user pan/zoom uses instead of the
   * default programmatic settle (snap X, sticky-Y ease). Use it for
   * multi-chart sync so a synced pane tracks the originating gesture in
   * lockstep rather than lagging behind on the long sticky contract.
   */
  setVisibleRange(spec: VisibleRangeSpec, opts?: { gesture?: boolean }): void {
    const changed = this.#resolveVisibleRange(spec);
    if (changed === null) {
      this.#warnNarrowRange({ spec, source: 'setVisibleRange' });

      return;
    }

    this.#releaseAutoWindow();

    if (opts?.gesture && isTimeWindow(spec)) {
      // Gesture mode (multi-chart sync): ease X and Y on the same fast,
      // velocity-matched profile a hand pan/zoom uses rather than the
      // sticky-Y programmatic settle, so a synced pane tracks the
      // originating gesture in lockstep. Skip the engine retarget on a
      // no-op commit — the source re-emits `viewportChange` every animation
      // frame with an unchanged logical X, and re-arming the Y curve each
      // frame would reset its segment clock and stall the ease.
      if (changed) this.#commitGestureZoom();

      return;
    }

    // Programmatic zoom — X snaps to the new window (matches the legacy
    // `setRange` semantics every consumer reads `chart.getVisibleRange()`
    // synchronously after), Y eases via the sticky-Y baseline so the
    // axis re-fit isn't a jarring jump.
    this.#commitProgrammaticZoom();
  }

  /**
   * Write `spec` into the logical X range, the autoscroll flag and the warm-up
   * hold, without touching the engine. Returns whether the range changed, or
   * `null` when the spec is invalid, a bar count has no data to count back
   * from, or a window spans less than two data steps.
   */
  #resolveVisibleRange(spec: VisibleRangeSpec): boolean | null {
    if (typeof spec === 'number') {
      // Integer check rejects NaN, Infinity, and non-integers in one call;
      // the floor of 2 matches Viewport's applyRange minimum-span contract.
      if (!isBarCount(spec)) return null;

      const { first, last } = this.getDataBounds();
      if (first === undefined || last === undefined) return null;

      const trimmedFirst = Math.max(first, last - (spec - 1) * this.#dataInterval);
      const chartWidth = this.#canvasManager.size.media.width - this.#columnsWidth();

      return this.#fitVisibleToData({ firstTime: trimmedFirst, lastTime: last, chartWidth });
    }

    if ('bars' in spec) {
      const from = normalizeTime(spec.from);
      if (!isBarCount(spec.bars) || !Number.isFinite(from)) return null;

      const to = from + spec.bars * this.#dataInterval;
      this.#autoScroll = this.#dataEnd !== null && this.#dataEnd >= from && this.#dataEnd <= to;
      const changed = this.#commitLogical({ from, to }, { emitChange: true });
      // Hold the viewport until the data fills the gap on the right —
      // standard streaming warm-up window.
      this.#holdUntilFilled = true;

      return changed;
    }

    const from = normalizeTime(spec.from);
    const to = normalizeTime(spec.to);
    if (!isUsableWindow(from, to) || this.#tooNarrow({ from, to })) return null;

    this.#autoScroll = this.#dataEnd !== null && this.#dataEnd >= from && this.#dataEnd <= to;
    this.#holdUntilFilled = false;

    return this.#commitLogical({ from, to }, { emitChange: true });
  }

  /** Spans less than the two data steps a visible range needs. */
  #tooNarrow(range: XRange): boolean {
    const span = range.to - range.from;

    return span > 0 && span / this.#dataInterval < 2;
  }

  /** Warn once that a `{ from, to }` window is narrower than two data steps. */
  #warnNarrowRange(args: { spec: VisibleRangeSpec; source: 'setVisibleRange' | 'initialRange' }): void {
    const { spec, source } = args;
    if (!isTimeWindow(spec)) return;

    const from = normalizeTime(spec.from);
    const to = normalizeTime(spec.to);
    if (!this.#tooNarrow({ from, to })) return;

    const interval = this.#dataInterval;
    this.#warnOnce(`narrow-range:${source}:${from}:${to}`, () => warnRangeTooNarrow({ from, to, interval, source }));
  }

  /** Apply a `{ from, … }` `initialRange`; `false` while it spans less than two steps of the data. */
  #placeInitialRange(spec: Exclude<VisibleRangeSpec, number>): boolean {
    const placed = this.#resolveVisibleRange(spec) !== null;
    this.#initialRangeWaiting = !placed;
    if (!placed) return false;

    this.#autoFitFilling = false;
    this.#rearmDriveIn();

    return true;
  }

  #warnPendingInitialRange(): void {
    const spec = this.#initialVisibleRange;
    if (spec === undefined) return;

    this.#warnNarrowRange({ spec, source: 'initialRange' });
  }

  /** The user or the app took over the view: drop `initialRange` and stop growing the chart's own fit. */
  #releaseAutoWindow(): void {
    this.#initialVisibleRange = undefined;
    this.#initialRangeWaiting = false;
    this.#autoFitFilling = false;
  }

  getYRange() {
    return this.#defaultSlot.range;
  }

  getCrosshairPosition(): CrosshairPosition | null {
    return this.#crosshairPos;
  }

  /**
   * Attach a crosshair component. With the `crosshair: 'component'` option, the
   * chart draws the crosshair lines and the series hover dots only while one
   * is attached. Returns the function that detaches it.
   */
  attachCrosshair(): () => void {
    this.#crosshairAttached++;
    this.#overlayScheduler.markDirty();

    let attached = true;

    return () => {
      if (!attached) return;

      attached = false;
      this.#crosshairAttached--;
      this.#overlayScheduler.markDirty();
    };
  }

  /** Whether the overlay draws the crosshair lines and the series hover dots. */
  #crosshairShown(): boolean {
    return this.#crosshairMode === 'always' || this.#crosshairAttached > 0;
  }

  /**
   * The crosshair's X-axis pill at `pos`, as `<Crosshair>` renders it: it names
   * the point the tooltip snaps to and stays inside the chart at an edge.
   */
  getCrosshairXLabel(pos: CrosshairPosition): CrosshairXLabel {
    return crosshairXLabel(this, pos);
  }

  /**
   * Programmatically set or clear the crosshair. Same effect as the user
   * hovering over `(timeToX(time), valueToY(y))` — emits `crosshairMove`,
   * marks the overlay layer dirty, and lets `<Crosshair>` / `<Tooltip>`
   * react via their normal store subscriptions.
   *
   * Pass `null` to clear (mirrors the pointer-leave path).
   *
   * `y` is optional. Resolution order when omitted:
   *   1. **current crosshair's y** — preserves whatever the chart already
   *      has (real cursor y, or a previously-synthesised value). This is
   *      what makes the cross-chart broadcast pattern work: when an echo
   *      arrives at the chart that originated the hover, the existing y
   *      stays in place and the idempotency check below short-circuits the
   *      loop. Without preservation, the echo would overwrite the source's
   *      real cursor y with the midpoint default and the tooltip would
   *      jitter between cursor and midpoint every mouse-move.
   *   2. **midpoint of the current Y range** — fallback when there is no
   *      current crosshair (first programmatic set on a chart that hasn't
   *      been hovered yet).
   *
   * Idempotent: a call that produces the same `(time, y)` pair as the
   * current crosshair is a no-op (no emit). Combined with the y-preservation
   * above, this lets N charts broadcast their hover to each other without
   * a feedback-loop guard.
   *
   * The echo protection assumes the broadcast is **synchronous** (call
   * `setCrosshair` directly from the `crosshairMove` listener). An echo
   * routed through an async hop — a state store, a React render — can
   * arrive with a stale `time` while the origin chart streams, miss the
   * idempotency check, and flip that chart to time-anchored until the next
   * real pointer move (see {@link #syncCrosshairToViewport}).
   */
  setCrosshair(pos: { time: number; y?: number } | null): void {
    if (pos === null) {
      if (this.#crosshairPos === null) return;
      this.#crosshairPos = null;
      this.#overlayScheduler.markDirty();
      this.emit('crosshairMove', null);
      this.#syncHoverBand();
      return;
    }

    const { time } = pos;
    if (!Number.isFinite(time)) return;

    const current = this.#crosshairPos;
    let y: number;
    if (pos.y !== undefined) {
      y = pos.y;
    } else if (current !== null) {
      y = current.y;
    } else {
      y = this.yScale.yToValue(this.yScale.getMediaHeight() / 2);
    }

    // Reject non-finite y same as time — `valueToY(NaN)` produces NaN
    // pixel coords that break overlays anchoring to the crosshair.
    if (!Number.isFinite(y)) return;

    if (current !== null && current.time === time && current.y === y) return;

    const mediaX = this.plotLeft + this.timeScale.timeToX(time);
    const mediaY = this.yScale.valueToY(y);

    // Anchor flips only past the idempotency check — an echo of the same
    // (time, y) back to the chart that originated the hover returns above
    // and leaves that chart pointer-anchored.
    this.#crosshairAnchor = 'time';
    this.#crosshairPos = { mediaX, mediaY, time, x: this.timeScale.domainValue(time), y };
    this.#overlayScheduler.markDirty();
    this.emit('crosshairMove', this.#crosshairPos);
    this.#syncHoverBand();
  }

  /** Get the last visible value and whether the absolute last point is on screen. */
  getLastValue(seriesId: string): { value: number; isLive: boolean } | null {
    return getLastValue(seriesId, this.#series, this.#viewXRange(this.#engine.getAnimationState().xRange));
  }

  /** Get the second-to-last value, useful for computing change. */
  getPreviousClose(seriesId: string): number | null {
    return getPreviousClose(seriesId, this.#series);
  }

  /**
   * The newest point of a time series. Name the point shape of a series you
   * know to read its fields directly: `getLastData<TimePoint>(id)?.value`.
   * The type argument is not checked at runtime.
   */
  getLastData<P extends OHLCData | TimePoint | BandPoint = OHLCData | TimePoint | BandPoint>(
    seriesId: string,
  ): P | null;
  getLastData(seriesId: string): OHLCData | TimePoint | BandPoint | null {
    const entry = this.#series.find((s) => s.id === seriesId);
    if (!entry || !isTimeSeriesRenderer(entry.renderer)) return null;

    return entry.renderer.getLastDataPoint();
  }

  /**
   * `true` when the series holds data and every value in it is a whole number
   * (volume aside). The default Tooltip / InfoBar format then prints no decimals.
   */
  hasOnlyWholeValues(seriesId: string): boolean {
    const entry = this.#series.find((s) => s.id === seriesId);

    return entry?.renderer.hasOnlyWholeValues?.() ?? false;
  }

  /**
   * How the default Tooltip / InfoBar format writes the series' values: with
   * the most decimals any of them has, and compact from a thousand up when a
   * series on its Y scale reaches ten million, so a scale reads in one style.
   * `null` without data.
   */
  getValueStyle(seriesId: string): ValueStyle | null {
    const entry = this.#series.find((s) => s.id === seriesId);
    const stats = entry?.renderer.getValueStats?.() ?? null;
    if (entry === undefined || stats === null) return null;

    const scaleId = this.#scaleIdOf(entry);
    let maxAbs = 0;
    for (const other of this.#series) {
      if (this.#scaleIdOf(other) !== scaleId) continue;

      maxAbs = Math.max(maxAbs, other.renderer.getValueStats?.()?.maxAbs ?? 0);
    }

    return { decimals: stats.decimals, compact: maxAbs >= COMPACT_VALUES_FROM };
  }

  /**
   * Find the data point nearest the given timestamp: on a time axis anywhere
   * between the series' first and last points (a line spans a gap in the
   * timestamps), and within one data interval past either end.
   *
   * Name the point shape of a series you know to read its fields directly:
   * `getDataAtTime<OHLCData>(id, time)?.close`. The type argument is not
   * checked at runtime.
   */
  getDataAtTime<P extends OHLCData | TimePoint | BandPoint = OHLCData | TimePoint | BandPoint>(
    seriesId: string,
    time: number,
  ): P | null;
  getDataAtTime(seriesId: string, time: number): OHLCData | TimePoint | BandPoint | null {
    const entry = this.#series.find((s) => s.id === seriesId);
    if (!entry) return null;

    return entry.renderer.getDataAtTime?.(time, this.#snapInterval(), this.#hoverLookup()) ?? null;
  }

  /**
   * Whether the series hovers by position (scatter): its tooltip row is the
   * marker under the pointer ({@link getHoveredData}), not the point nearest
   * the hover time.
   */
  hoversByPosition(seriesId: string): boolean {
    const entry = this.#series.find((s) => s.id === seriesId);

    return entry?.renderer.getHoveredData !== undefined;
  }

  /** Whether a visible series that hovers by position has a marker under the pointer. */
  #markerHovered(): boolean {
    for (const entry of this.#series) {
      if (entry.visible && entry.renderer.getHoveredData?.() != null) return true;
    }

    return false;
  }

  /** The marker under the pointer on a series that hovers by position, else `null`. */
  getHoveredData(seriesId: string): TimePoint | null {
    const entry = this.#series.find((s) => s.id === seriesId);

    return entry?.renderer.getHoveredData?.() ?? null;
  }

  /**
   * Get all layers' data at a given time for multi-layer series (Bar/Line
   * with stacking). Each entry carries the owning `layerIndex` and the
   * snapped sample time — callers must not derive layer identity from the
   * array index, because hidden layers are filtered out.
   */
  getLayerSnapshots(seriesId: string, time: number): LayerSnapshot[] | null {
    const entry = this.#series.find((s) => s.id === seriesId);
    if (!entry?.visible) return null;

    return entry.renderer.getLayerSnapshots?.(time, this.#snapInterval(), this.#hoverLookup()) ?? null;
  }

  /** On a time axis a hover bridges a gap in a layer's timestamps; a category's band finds only its own point. */
  #hoverLookup(): HoverLookupOptions {
    return { bridgeGaps: this.#xType === 'time' };
  }

  /**
   * How far from a point the crosshair and hit-tests still find it — one data
   * interval on a time axis; on a category axis half a step, so a band only
   * finds its own point; on a numeric axis the whole data span, so a point
   * past a wide gap is still the nearest.
   */
  #snapInterval(): number {
    if (this.#xType === 'category') return 0.5;
    if (this.#xType === 'time' || this.#dataStart === null || this.#dataEnd === null) return this.#dataInterval;

    return Math.max(this.#dataInterval, this.#dataEnd - this.#dataStart);
  }

  getSeriesIds(): string[] {
    if (!this.#seriesIdCache) {
      this.#seriesIdCache = this.#series.map((s) => s.id);
    }

    return this.#seriesIdCache.slice();
  }

  /**
   * True if any visible series has a time axis (line / bar / candlestick).
   * Used to gate crosshair rendering — a spatial-only chart (pie, heatmap)
   * has no meaningful x/y coordinate system, so the dashed hairlines would
   * just be visual noise.
   */
  #hasTimeSeries(): boolean {
    for (const entry of this.#series) {
      if (!entry.visible) continue;
      if (isTimeSeriesRenderer(entry.renderer)) return true;
    }

    return false;
  }

  /**
   * True when series exist and none has a time axis (pie, heatmap): those
   * renderers lay out against the whole canvas, so there are no axis gutters
   * to reserve and nothing slides under an axis column. Reads registration,
   * not visibility — a legend toggle must not shift the layout.
   */
  #isSpatialOnly(): boolean {
    if (this.#series.length === 0) return false;

    return this.#series.every((entry) => !isTimeSeriesRenderer(entry.renderer));
  }

  #readGutters(): AxisGutters {
    return {
      yAxisWidth: this.yAxisWidth,
      xAxisHeight: this.xAxisHeight,
      yAxisPosition: this.yAxisPosition,
      leftWidth: this.getAxisColumnWidth('left'),
      rightWidth: this.getAxisColumnWidth('right'),
    };
  }

  /** Reassign the Y-axis columns, then resync the scales if the gutters moved
   *  and let DOM axis / label components re-read the layout, as they do after a resize.
   *  `repaint: false` is for the main render, which paints the new layout itself. */
  #syncGutters(prev: AxisGutters, opts?: { repaint?: boolean }): void {
    this.#assignColumns();

    const next = this.#readGutters();
    const moved =
      next.yAxisWidth !== prev.yAxisWidth ||
      next.xAxisHeight !== prev.xAxisHeight ||
      next.yAxisPosition !== prev.yAxisPosition ||
      next.leftWidth !== prev.leftWidth ||
      next.rightWidth !== prev.rightWidth;
    if (!moved) return;

    this.syncScales();
    this.emit('viewportChange');
    if (opts?.repaint !== false) this.#mainScheduler.markDirty();
  }

  /**
   * Whether pan/zoom gestures currently apply — true when any visible series
   * has a time axis and `axis.x.panZoom` allows it. Part of the
   * {@link PanZoomTarget} surface: otherwise the interaction layer stops
   * capturing wheel and touch events, so the page scrolls normally under the cursor.
   */
  canPanZoom(): boolean {
    const allowed = this.#axis.x?.panZoom ?? this.#xType !== 'category';

    return allowed && this.#hasTimeSeries();
  }

  /**
   * Whether a time-only feature (Navigator, EdgeLoader, TimeRegion) can run
   * on this chart's X axis. On a numeric or category axis it warns once per
   * feature in dev and returns `false` — the caller then does nothing.
   *
   * @internal
   */
  checkTimeOnlyFeature(feature: string): boolean {
    if (this.#xType === 'time') return true;

    this.#warnOnce(`time-only:${feature}`, () => warnTimeOnlyFeature({ feature, axisType: this.#xType }));

    return false;
  }

  /**
   * Push the current pan/zoom capability into the interaction layer (canvas
   * `touch-action`). Wheel and mouse gates read {@link canPanZoom} live, but
   * the CSS must be correct *before* a touch gesture starts — call this from
   * every mutation that can flip {@link canPanZoom}: series add/remove and
   * series visibility.
   */
  #syncInteractionMode(): void {
    this.#interactions?.syncPanZoomMode();
  }

  /**
   * Filter `getSeriesIds()` by renderer type. A concrete kind (`'pie'`,
   * `'heatmap'`, a custom kind, …) returns series of that exact kind;
   * `'time'` returns every time-axis series (line/bar/candlestick and any
   * custom time-series kind).
   *
   * - `opts.visibleOnly` — exclude series with `isSeriesVisible=false`; for
   *   multi-layer series also exclude when every layer is hidden.
   * - `opts.singleLayerOnly` — exclude series with more than one layer.
   *   Useful for YLabel fallback priority (stick to a single line first).
   */
  getSeriesIdsByType(type: SeriesKind | 'time', opts?: { visibleOnly?: boolean; singleLayerOnly?: boolean }): string[] {
    const visibleOnly = opts?.visibleOnly === true;
    const singleLayerOnly = opts?.singleLayerOnly === true;
    const result: string[] = [];
    for (const entry of this.#series) {
      const matches = type === 'time' ? isTimeSeriesRenderer(entry.renderer) : entry.renderer.kind === type;
      if (!matches) continue;

      const layerCount = entry.renderer.getLayerCount();
      if (singleLayerOnly && layerCount > 1) continue;

      if (visibleOnly) {
        if (!entry.visible) continue;
        if (layerCount > 1) {
          let anyLayerVisible = false;
          for (let i = 0; i < layerCount; i++) {
            if (entry.renderer.isLayerVisible(i)) {
              anyLayerVisible = true;
              break;
            }
          }
          if (!anyLayerVisible) continue;
        }
      }

      result.push(entry.id);
    }

    return result;
  }

  /**
   * Cumulative top last-value for stacked series — the point a YLabel badge
   * anchors to on the rendered stack head. Falls back to `getLastValue` for
   * series without stacked concepts (Candlestick, single-layer Line/Bar).
   * Returns `null` for unknown ids or empty series.
   */
  getStackedLastValue(seriesId: string): { value: number; isLive: boolean } | null {
    return getStackedLastValue(seriesId, this.#series, this.#viewXRange(this.#engine.getAnimationState().xRange));
  }

  /**
   * Stacked value at an arbitrary `time` — the cumulative stack top at that
   * sample, sharing a basis with {@link getStackedLastValue}. Falls back to the
   * nearest raw sample (close / value) for renderers without a stacked concept
   * (Candlestick, single-layer Line/Bar). Returns `null` for unknown ids or
   * when no sample sits near `time`. Used by the YLabel intro count-up start.
   */
  getStackedValueAtTime(seriesId: string, time: number): number | null {
    const entry = this.#series.find((s) => s.id === seriesId);
    if (!entry) return null;

    const stacked = entry.renderer.getStackedValueAtTime?.(time, this.#snapInterval());
    if (stacked !== null && stacked !== undefined) return stacked;

    // A band has no single value to count a badge up from.
    const point = entry.renderer.getDataAtTime?.(time, this.#snapInterval());
    if (!point || isBandPoint(point)) return null;

    return pointValue(point);
  }

  /**
   * Per-layer last snapshots with each layer's own `time`. Returns `null`
   * for single-layer renderers or when no visible layer has data. Used by
   * overlay components that must display every layer in last-mode even
   * when layers advance at different rates (ragged streams).
   */
  getLayerLastSnapshots(seriesId: string): LayerSnapshot[] | null {
    const entry = this.#series.find((s) => s.id === seriesId);

    return entry?.renderer.getLayerLastSnapshots?.() ?? null;
  }

  /**
   * Shallow view of the internal series entries so unit tests can introspect
   * renderer state without exporting a public `getRenderer(id)` (which would
   * leak an implementation detail). Named to discourage use outside of tests.
   *
   * @internal
   */
  listSeriesForTest(): Array<{ id: string; renderer: SeriesRenderer }> {
    return this.#series.map((s) => ({ id: s.id, renderer: s.renderer }));
  }

  /** Get the primary display color for a series. */
  getSeriesColor(seriesId: string): string | null {
    const entry = this.#series.find((s) => s.id === seriesId);
    if (!entry) return null;
    const colors = entry.renderer.getLayerColors();
    return colors[0] ?? this.#theme.line.color;
  }

  /** The color a point at `value` of the series paints in — a value-fn or threshold color resolved for it. */
  getSeriesColorAt(seriesId: string, value: number): string | null {
    const entry = this.#series.find((s) => s.id === seriesId);
    const pointColor = entry?.renderer.resolvePointColor?.(0, value);

    return pointColor ?? this.getSeriesColor(seriesId);
  }

  /** Whether a candle of the series draws in its rising colours, `colorBy` applied; `null` off a candlestick series. */
  isCandleRising(seriesId: string, candle: OHLCData): boolean | null {
    const entry = this.#series.find((s) => s.id === seriesId);

    return entry?.renderer.isRising?.(candle) ?? null;
  }

  /** The series' primary name (first layer). Used for single-layer overlays. */
  getSeriesLabel(seriesId: string): string | undefined {
    return this.getLayerLabel(seriesId, 0);
  }

  /** The display name of one layer, or `undefined` when that layer is unnamed. A name in the data (radar) comes after a set one. */
  getLayerLabel(seriesId: string, layerIndex: number): string | undefined {
    const entry = this.#series.find((s) => s.id === seriesId);

    return entry?.labels?.[layerIndex] ?? entry?.renderer.getLayerLabel?.(layerIndex);
  }

  /**
   * Set every layer's display name at once (index = layer). Drives the tooltip,
   * legend, and info bar. Called by the framework wrappers as the carried
   * per-layer labels in `data` change. No-ops (and skips the overlay bump) when
   * the labels are unchanged, so it's safe to call on every data tick.
   */
  setSeriesLabels(seriesId: string, labels: (string | undefined)[]): void {
    const entry = this.#series.find((s) => s.id === seriesId);
    if (!entry || labelsEqual(entry.labels, labels)) return;

    entry.labels = labels;
    this.#bumpOverlayVersion();
  }

  /**
   * Set the per-layer color overrides carried in `data` (sparse — `undefined`
   * leaves that layer on the theme base). A {@link ValueColor} per layer: a
   * string (uniform) or a function of value (per bar / per segment). Handed to
   * the renderer, which keeps them separate from the theme base so a theme swap
   * preserves them. Called by the framework wrappers; no-ops when unchanged.
   */
  setLayerColors(seriesId: string, overrides: (ValueColor | undefined)[]): void {
    const entry = this.#series.find((s) => s.id === seriesId);
    if (!entry || colorOverridesEqual(entry.colorOverrides, overrides)) return;

    entry.colorOverrides = overrides;
    entry.renderer.setColorOverrides?.(overrides);
    this.#mainScheduler.markDirty();
    this.#bumpOverlayVersion();
  }

  /** Get per-layer colors for a series. Returns null for single-layer non-bar/line series. */
  getSeriesLayers(seriesId: string): { color: string }[] | null {
    const entry = this.#series.find((s) => s.id === seriesId);
    if (!entry) return null;
    const count = entry.renderer.getLayerCount();
    if (count <= 1) return null;
    const colors = entry.renderer.getLayerColors();
    return Array.from({ length: count }, (_, i) => ({ color: colors[i % colors.length] }));
  }

  /** Get all slices with computed colors and percentages. Returns null for series without slice data (e.g. candlestick, line, bar). */
  getSliceInfo(seriesId: string): SliceInfo[] | null {
    const entry = this.#series.find((s) => s.id === seriesId);
    return entry?.renderer.getSliceInfo?.(this.#theme) ?? null;
  }

  /**
   * The disk and hole that a pie series drew last, or null (not a pie, no data, not rendered yet).
   * An `overlayChange` follows each move: a resize, a padding change, outside labels.
   */
  getPieHole(seriesId: string): PieHole | null {
    const entry = this.#series.find((s) => s.id === seriesId);
    const hole = entry?.renderer.getHole?.() ?? null;
    if (!hole) return null;

    return { ...hole, x: hole.x + this.plotLeft };
  }

  // Overlays read the hole between frames, so a move must reach them as an event.
  #announceHoleChange(): void {
    let key = '';
    for (const entry of this.#series) {
      const hole = entry.renderer.getHole?.();
      if (hole) key += `${entry.id}:${hole.x},${hole.y},${hole.innerRadius},${hole.outerRadius};`;
    }
    if (key === this.#holeKey) return;

    this.#holeKey = key;
    this.#bumpOverlayVersion();
  }

  /** Get hover info (label/value/percent/color) for the currently hovered element, or null. */
  getHoverInfo(seriesId: string): HoverInfo | null {
    const entry = this.#series.find((s) => s.id === seriesId);
    return entry?.renderer.getHoverInfo?.(this.#theme) ?? null;
  }

  /** Apply a new theme (a preset or its `.theme`) and update series colors where appropriate. */
  setTheme(input: ThemeInput): void {
    const theme = resolveTheme(input);
    const prev = this.#theme;
    this.#theme = theme;
    for (const entry of this.#series) {
      // The renderer keeps `data` color overrides separate from the theme base,
      // so applyTheme rewrites only the base and the overrides ride through.
      entry.renderer.applyTheme(theme, prev);
    }
    this.#perfHud?.setTheme?.(theme);
    this.#allowColumnShrink();
    this.#bumpOverlayVersion();
  }

  getTheme(): ChartTheme {
    return this.#theme;
  }

  /** BCP 47 locale applied to the built-in time-axis / tooltip / crosshair formatting. */
  setLocale(locale: string | undefined): void {
    this.timeScale.setLocale(locale);
    this.#bumpOverlayVersion();
  }

  getLocale(): string | undefined {
    return this.timeScale.getLocale();
  }

  /** IANA timezone applied to the same built-in date-time formatting. */
  setTimeZone(timeZone: string | undefined): void {
    this.timeScale.setTimeZone(timeZone);
    this.#bumpOverlayVersion();
  }

  getTimeZone(): string | undefined {
    return this.timeScale.getTimeZone();
  }

  /** Update axis configuration and re-render. */
  setAxis(config: AxisConfig): void {
    const nextScale = config.y?.scale ?? null;
    const plottableOnNext = (value: number) => isPlottableOn(nextScale, value);
    for (const entry of this.#series) {
      if (!isTimeSeriesRenderer(entry.renderer) || entry.scale !== undefined) continue;

      assertStackingFitsScale({ seriesId: entry.id, stacking: entry.renderer.stacking, isPlottable: plottableOnNext });
    }

    const prevGutters = this.#readGutters();
    const scaleChanged = nextScale !== this.yScale.getTransform();

    const nextXType = config.x?.type ?? 'time';
    if (nextXType !== this.#xType) {
      this.#warnOnce('x-type', () => warnXTypeChange({ from: this.#xType, to: nextXType }));
    }

    const prevPadding = this.timeScale.getBandPadding();
    this.timeScale.setBandPadding(config.x?.padding);
    const nextPadding = this.timeScale.getBandPadding();
    const bandsMoved = prevPadding.inner !== nextPadding.inner || prevPadding.outer !== nextPadding.outer;

    const categoriesChanged = !deepEqual(this.#axis.x?.categories, config.x?.categories);
    this.#axis = config;
    this.#defaultSlot.bounds = { min: config.y?.min, max: config.y?.max };
    if (categoriesChanged && this.#xType === 'category') this.#syncCategories();
    warnUnplottableBounds({ y: config.y, isPlottable: plottableOnNext });
    const now = performance.now();

    if (scaleChanged) {
      this.yScale.setTransform(nextScale);
      // Old tick values would fade out at their positions on the new mapping.
      this.yScale.tickTracker.reset();
      // The engine holds Y in the old scale space. With no data to refit to,
      // park it on a range that is neutral in both spaces.
      if (this.#computeYTarget() === null) this.#engine.snap({ y: { min: 0, max: 0 } }, now);
    }

    this.#yInited = true;
    this.#engine.onAxisReconfig(now);
    this.#applyEngineState(now);

    this.#allowColumnShrink();
    this.#syncGutters(prevGutters);
    this.#syncInteractionMode();
    if (bandsMoved && this.#xType === 'category') this.fitContent();
    this.#mainScheduler.markDirty();
  }

  /**
   * Replace the named Y scales (see {@link ChartOptions.scales}). Added,
   * removed and edited scales apply in place: a changed transform resets that
   * scale's ticks, and every scale refits. A deep-equal replay is a no-op.
   */
  setScales(scales: Readonly<Record<string, YAxisConfig>> | undefined): void {
    const next = scales ?? {};
    if (deepEqual(next, this.#scalesConfig)) return;

    const prevGutters = this.#readGutters();
    const transformChanged = this.#installScales(next);
    // Before any scale sync: a column handed from a dropped scale to another keeps the widths equal.
    this.#assignColumns();
    const now = performance.now();

    // The engine holds a re-mapped scale's Y in its old space. With no data
    // to refit to, park it on a range neutral in both spaces.
    const parked: Record<string, YRange> = {};
    for (const id of transformChanged) {
      if (this.#computeYTarget(undefined, id) === null) parked[id] = { min: 0, max: 0 };
    }
    this.#engine.snap({ scales: parked }, now);

    this.#yInited = true;
    this.#engine.onAxisReconfig(now);
    this.#applyEngineState(now);

    this.#allowColumnShrink();
    this.#syncGutters(prevGutters);
    this.emit('viewportChange');
    this.#bumpOverlayVersion();
    this.#mainScheduler.markDirty();
  }

  /**
   * Create, update and drop named-scale slots to match `next`, in its key
   * order. Returns the ids of existing scales whose transform changed.
   */
  #installScales(next: Readonly<Record<string, YAxisConfig>>): string[] {
    const slots = new Map<string, NamedScaleSlot>();
    const transformChanged: string[] = [];

    for (const [id, config] of Object.entries(next)) {
      const transform = config.scale ?? null;
      let slot = this.#scales.get(id);
      if (slot === undefined) {
        const yScale = new YScale();
        yScale.setTransform(transform);
        yScale.tickTracker.setFadeMs(this.#animationsConfig.axis.ticksMs);
        slot = { ...createScaleSlot(yScale, config), config, column: null };
      } else if (transform !== slot.yScale.getTransform()) {
        slot.yScale.setTransform(transform);
        // Old tick values would fade out at their positions on the new mapping.
        slot.yScale.tickTracker.reset();
        transformChanged.push(id);
      }

      slot.config = { ...config };
      slot.bounds = { min: config.min, max: config.max };
      warnUnplottableBounds({
        y: config,
        isPlottable: (value) => isPlottableOn(transform, value),
        path: `scales.${id}`,
      });
      slots.set(id, slot);
    }

    this.#scales = slots;
    this.#scalesConfig = Object.fromEntries([...slots].map(([id, slot]) => [id, slot.config]));
    this.#engine.setYScales([...slots.keys()]);

    return transformChanged;
  }

  /**
   * Hand out the Y-axis columns: the default axis keeps its side, and each
   * visible named scale takes its side unless an earlier one holds it —
   * that one becomes an overlay scale (dev warning).
   */
  #assignColumns(): void {
    const taken = new Set<YAxisPosition>();
    if (this.yAxisWidth > 0) taken.add(this.yAxisPosition);

    const fallbackSide = oppositeSide(this.yAxisPosition);
    for (const [id, slot] of this.#scales) {
      slot.column = null;
      if (this.#columnWidthOf({ config: slot.config, slot }) <= 0) continue;

      const side = slot.config.position ?? fallbackSide;
      if (taken.has(side)) {
        this.#warnOnce(`side:${id}`, () => warnScaleSideTaken({ scaleId: id, side }));
        continue;
      }

      taken.add(side);
      slot.column = side;
    }
  }

  /** Dev warnings for a series' `scale`: an id `scales` doesn't define, a percent stack on a scale without 0. */
  #warnScaleMisuse(entry: SeriesEntry): void {
    const scale = entry.scale;
    if (scale === undefined) return;

    if (!this.#scales.has(scale)) {
      this.#warnOnce(`unknown:${scale}`, () => warnUnknownScale({ seriesId: entry.id, scaleId: scale }));
    }

    const percent = seriesStacking(entry.renderer) === 'percent';
    if (percent && !this.getYScale(this.#scaleIdOf(entry)).isPlottable(0)) {
      this.#warnOnce(`percent:${entry.id}`, () => warnStackingOffScale({ seriesId: entry.id }));
    }
  }

  #warnOnce(key: string, warn: () => void): void {
    if (this.#warned.has(key)) return;

    this.#warned.add(key);
    warn();
  }

  /** Ids of the named Y scales, in declaration order. */
  getYScaleIds(): string[] {
    return [...this.#scales.keys()];
  }

  /** The Y scale named `scaleId`; the default scale for `undefined` or an id `scales` doesn't define. */
  getYScale(scaleId?: string): YScale {
    if (scaleId === undefined) return this.yScale;

    return this.#scales.get(scaleId)?.yScale ?? this.yScale;
  }

  /**
   * The column a scale's axis sits in — always the default axis's for
   * `undefined`; `null` for an overlay scale or an unknown id.
   */
  getYScaleColumn(scaleId?: string): { position: YAxisPosition; width: number } | null {
    if (scaleId === undefined) return { position: this.yAxisPosition, width: this.yAxisWidth };

    const slot = this.#scales.get(scaleId);
    if (slot === undefined || slot.column === null) return null;

    return { position: slot.column, width: this.#columnWidthOf({ config: slot.config, slot }) };
  }

  /** The named scale a series maps through, `undefined` for the default scale. */
  getSeriesScale(seriesId: string): string | undefined {
    const entry = this.#series.find((s) => s.id === seriesId);

    return entry === undefined ? undefined : this.#scaleIdOf(entry);
  }

  /** `scale` if `options.scales` defines it, else `undefined` (the default scale). */
  #knownScale(scale: string | undefined): string | undefined {
    return scale !== undefined && this.#scales.has(scale) ? scale : undefined;
  }

  #scaleIdOf(entry: SeriesEntry): string | undefined {
    return this.#knownScale(entry.scale);
  }

  #slotOf(scaleId: string | undefined): YScaleSlot {
    if (scaleId === undefined) return this.#defaultSlot;

    return this.#scales.get(scaleId) ?? this.#defaultSlot;
  }

  /** The series a scale autoscales from. */
  #seriesOn(scaleId: string | undefined): readonly SeriesEntry[] {
    if (this.#scales.size === 0) return this.#series;

    return this.#series.filter((entry) => this.#scaleIdOf(entry) === scaleId);
  }

  /** Snap every scale to a fresh fit — what each one holds just changed. */
  #refitScales(): void {
    this.#yInited = true;
    const now = performance.now();
    this.#engine.onAxisReconfig(now);
    this.#applyEngineState(now);
    this.emit('viewportChange');
    this.#mainScheduler.markDirty();
  }

  /**
   * Install (or clear, with `null`) the value formatter `<YAxis format>` puts
   * on a scale — its axis labels, crosshair label and `YLabel` read it. `scale`
   * picks a named scale; an id `scales` doesn't define is a no-op.
   */
  setYAxisFormat(params: { format: ValueFormatter | null; scale?: string }): void {
    if (params.scale !== undefined && !this.#scales.has(params.scale)) return;

    this.getYScale(params.scale).setFormat(params.format);
    this.#allowColumnShrink();
    this.#bumpOverlayVersion();
    // Bar value labels follow the format on the main canvas.
    this.#mainScheduler.markDirty();
  }

  /**
   * Apply label-density knobs driven by `<YAxis labelCount=… minLabelSpacing=…>`
   * — kept separate from {@link setAxis} so component props don't force a
   * Y-animation reset. `scale` picks a named scale's axis — an id `scales`
   * doesn't define is a no-op. Triggers a viewportChange + repaint so static
   * charts react without waiting for pan/zoom.
   */
  setYAxisLabelDensity(params: { labelCount?: number | null; minLabelSpacing?: number | null; scale?: string }): void {
    if (params.scale !== undefined && !this.#scales.has(params.scale)) return;

    const yScale = this.getYScale(params.scale);
    let dirty = false;
    if ('labelCount' in params) {
      yScale.setLabelCount(params.labelCount ?? null);
      dirty = true;
    }
    if ('minLabelSpacing' in params) {
      yScale.setMinSpacing(params.minLabelSpacing ?? null);
      dirty = true;
    }
    if (dirty) {
      this.syncScales();
      this.#allowColumnShrink();
      this.emit('viewportChange');
    }
  }

  /**
   * Install (or clear, with `null`) the X label formatter `<XAxis format>`
   * puts on the axis — its tick labels, the crosshair label, the tooltip and
   * info-bar headers read it.
   */
  setXAxisFormat(format: XAxisFormatter | null): void {
    this.timeScale.setFormat(format);
    this.#bumpOverlayVersion();
  }

  /** Label-density knobs for the X axis — mirror of {@link setYAxisLabelDensity}. */
  setTimeAxisLabelDensity(params: { labelCount?: number | null; minLabelSpacing?: number | null }): void {
    let dirty = false;
    if ('labelCount' in params) {
      this.timeScale.setLabelCount(params.labelCount ?? null);
      dirty = true;
    }
    if ('minLabelSpacing' in params) {
      this.timeScale.setMinSpacing(params.minLabelSpacing ?? null);
      dirty = true;
    }
    if (dirty) {
      this.syncScales();
      this.emit('viewportChange');
      this.#mainScheduler.markDirty();
    }
  }

  getMediaSize() {
    return this.#canvasManager.size.media;
  }

  /** Returns layout metrics for the chart area, Y axis, and time axis. */
  getLayout(): ChartLayout {
    const media = this.#canvasManager.size.media;
    const yAxisWidth = this.yAxisWidth;
    const xAxisHeight = this.xAxisHeight;
    const width = media.width - this.#columnsWidth();

    return {
      chartArea: { x: this.plotLeft, y: 0, width, height: media.height - xAxisHeight },
      yAxisWidth,
      yAxisPosition: this.yAxisPosition,
      xAxisHeight,
    };
  }

  getDataInterval(): number {
    return this.#dataInterval;
  }

  /**
   * What the chart shows now, as data and as plain text: size, X and Y ranges,
   * each series, annotations, and likely mistakes such as a container with no
   * height or a series outside the view. Lets a test, an agent or a screen-reader
   * summary check a chart without pixels.
   */
  describe(): ChartDescription {
    return this.#describe({ issuesInText: true });
  }

  /**
   * Turn the screen-reader text on or off, or set your own `aria-label`.
   * See {@link ChartOptions.accessibility}.
   */
  setAccessibility(config: AccessibilityConfig): void {
    this.#accessibility?.configure(config);
  }

  #describe(args: { issuesInText: boolean }): ChartDescription {
    const series = this.#series.map((entry) => ({
      id: entry.id,
      renderer: entry.renderer,
      visible: entry.visible,
      scale: entry.scale,
      notes: [...entry.notes.values()],
    }));

    return describeChart({ chart: this, xType: this.#xType, series, issuesInText: args.issuesInText });
  }

  /**
   * Run a data call with notes from its stores and renderers filed on the series.
   * A replace drops the layer's old notes first: they described data that is gone.
   */
  #withDataNotes(args: { id: string; layerIndex: number | undefined; replace: boolean; run: () => void }): void {
    const { id, layerIndex, replace, run } = args;
    const entry = this.#series.find((s) => s.id === id);
    if (entry === undefined) {
      run();

      return;
    }

    const layer = String(layerIndex ?? 0);
    if (replace) {
      for (const key of entry.notes.keys()) {
        const stale = key.startsWith(`${layer}:`) || key.startsWith(`${RENDER_NOTES}:`);
        if (stale) entry.notes.delete(key);
      }
    }

    const previous = swapDataNoteSink((note) => entry.notes.set(`${layer}:${note.topic}`, note));
    try {
      run();
    } finally {
      swapDataNoteSink(previous);
    }
  }

  /**
   * Update viewport padding at runtime. Refits the visible time range to
   * current data bounds **only when horizontal padding (left/right) changes**
   * — vertical padding only affects the Y-range computation, so touching it
   * shouldn't reset the user's zoom / auto-scroll state. This matters when
   * a wrapper re-applies padding reactively (e.g. in response to a Title /
   * InfoBar ResizeObserver).
   */
  setPadding(padding: ChartOptions['padding']): void {
    const prev = this.#padding;
    this.#padding = resolvePadding(padding);
    this.#paddingInput = padding;
    const next = this.#padding;
    const horizontalChanged =
      !isSameHorizontalPadding(prev.left, next.left) || !isSameHorizontalPadding(prev.right, next.right);
    const verticalChanged = prev.top !== next.top || prev.bottom !== next.bottom;
    if (horizontalChanged) {
      const chartWidth = this.#canvasManager.size.media.width - this.#columnsWidth();
      this.#autoFit(chartWidth);
    }
    if (horizontalChanged || verticalChanged) {
      // Horizontal change shifts logicalRange → Y target moves with the new
      // window; vertical change shifts the pixel-padded yRange → renderers
      // need the next setYRange call to pick up the new top/bottom gutters.
      this.#yInited = true;
      const now = performance.now();
      this.#engine.onAxisReconfig(now);
      this.#applyEngineState(now);
    }
    this.syncScales();
    this.#mainScheduler.markDirty();
    // Vertical changes need their own emit: fitToData's viewport 'change'
    // fired before the Y re-fit, so subscribers that landed on it saw a stale
    // yScale. Re-emit after syncScales pushes the new yRange so React
    // components (YLabel, YAxis) pick up the final scale. Covers both
    // vertical-only (no prior emit) and combined changes (first emit stale).
    if (verticalChanged) {
      this.emit('viewportChange');
    }
  }

  /** Show or hide the background grid or one direction of it. Takes effect on the next render frame. */
  setGrid(grid: GridOptions): void {
    this.#grid = grid.visible !== false;
    this.#gridLines = resolveGridLines(grid);
    this.#mainScheduler.markDirty();
  }

  /**
   * Set or clear the edge fade masks (see {@link ChartOptions.fade}).
   * Content the main layer draws inside a zone dissolves toward that edge.
   * `right` omitted re-arms its default (track the Y-axis width); pass
   * `{ top: 0, right: 0, left: 0 }` to turn every mask off. Takes effect on
   * the next render frame.
   */
  setFade(fade: ChartOptions['fade']): void {
    const next = resolveFade(fade);
    const prev = this.#fade;
    if (next.top === prev.top && next.right === prev.right && next.left === prev.left) return;

    this.#fade = next;
    this.#mainScheduler.markDirty();
  }

  /** Report the floating header's height (see {@link headerHeight}). The
   *  framework wrappers keep it in sync with the measured Title / InfoBar. */
  setHeaderHeight(height: number): void {
    const next = Number.isFinite(height) && height > 0 ? height : 0;
    if (next === this.#headerHeight) return;

    this.#headerHeight = next;
    this.#bumpOverlayVersion();
    // Region label chips on the main layer sit below the header.
    if (this.#regions.length > 0) this.#mainScheduler.markDirty();
  }

  /**
   * Hide the axis tick labels that `element` overlaps while it shows, such as
   * a crosshair pill or a value badge. `<Crosshair>` and `<YLabel>` register
   * their own; a custom overlay calls `update()` after each move.
   */
  coverAxisLabels(element: HTMLElement, options?: AxisLabelCoverOptions): AxisLabelCover {
    this.#labelCovers.add(element);
    if (options?.fitColumn === true) this.#columnCovers.add(element);
    this.#announceLabelCoverChange();
    // A size change needs no `update()`: a rolling badge digit or a new font can resize it between moves.
    const resize =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.#announceLabelCoverChange());
    resize?.observe(element);

    return {
      update: () => this.#announceLabelCoverChange(),
      remove: () => {
        resize?.disconnect();
        if (this.#columnCovers.delete(element)) this.#allowColumnShrink();
        if (this.#labelCovers.delete(element)) this.#announceLabelCoverChange();
      },
    };
  }

  /** Elements registered with {@link coverAxisLabels}. */
  getAxisLabelCovers(): ReadonlySet<HTMLElement> {
    return this.#labelCovers;
  }

  // Deferred to a microtask: every pill of one crosshair move reports in the
  // same commit, and the axes re-check once, still before the paint.
  #announceLabelCoverChange(): void {
    if (this.#labelCoverChangePending) return;

    this.#labelCoverChangePending = true;
    queueMicrotask(() => {
      this.#labelCoverChangePending = false;
      this.#measureCoverReach();
      this.emit('axisLabelCoverChange');
    });
  }

  /**
   * Set the visual state for one side of the chart. Typically called in
   * response to the `onEdgeReached` callback:
   *   - `loading` while a history fetch is in flight,
   *   - `no-data` once the fetch confirmed there's nothing more,
   *   - `idle` when the host no longer wants any edge affordance.
   * The state persists until replaced. `has-more` is accepted for API
   * symmetry and currently renders identically to `idle`.
   */
  setEdgeState(side: EdgeSide, state: EdgeState): void {
    if (this.#edgeStates[side] === state) return;
    if (!this.checkTimeOnlyFeature('EdgeLoader')) return;

    // Dropping `loading` to a no-op state starts an exit fade — the fetched
    // data lands on the same frame, and a one-frame vanish next to freshly
    // revealed points reads as a hard cut. `no-data` swaps to its own marker
    // immediately instead: fading the spinner under it would double-paint.
    // A morph hand-off (see prependData) skips the fade entirely: the
    // reveal already replaced the indicator's pixels in place.
    const wasLoading = this.#edgeStates[side] === 'loading';
    const handedOff = this.#edgeHandoff[side];
    this.#edgeHandoff[side] = false;
    this.#edgeFadeStarts[side] =
      wasLoading && !handedOff && (state === 'idle' || state === 'has-more') ? performance.now() : null;

    this.#edgeStates[side] = state;
    this.#overlayScheduler.markDirty();
  }

  /** Read the current host-declared state for a given edge. */
  getEdgeState(side: EdgeSide): EdgeState {
    return this.#edgeStates[side];
  }

  /**
   * Alpha for a side's `loading` exit fade, or `null` when none is in
   * flight. Self-cleaning: an elapsed fade clears its start stamp.
   */
  #edgeExitFadeAlpha(side: EdgeSide): number | null {
    const start = this.#edgeFadeStarts[side];
    if (start === null) return null;

    const progress = (performance.now() - start) / EDGE_EXIT_FADE_MS;
    if (progress >= 1) {
      this.#edgeFadeStarts[side] = null;

      return null;
    }

    return 1 - easeOutCubic(Math.max(0, progress));
  }

  /**
   * Swap the painter used for a side's `loading` spinner — the same
   * pluggable-function contract as the series intro animations. `null`
   * (default) falls back to the built-in three-dot spinner. Takes effect
   * immediately if that side is currently in the `loading` state.
   */
  setEdgeIndicator(side: EdgeSide, indicator: LoadingIndicatorFn | null): void {
    if (indicator !== null && !this.checkTimeOnlyFeature('EdgeLoader')) return;

    this.#edgeIndicatorFns[side] = indicator;
    if (this.#edgeStates[side] === 'loading') this.#overlayScheduler.markDirty();
  }

  /**
   * Resolve the boundary point's Y position and series kind on the primary
   * visible time series, for a custom edge indicator that wants to start
   * exactly where the real chart leaves off and match its shape (candle vs.
   * plain bar/line). `left` continues from the first visible candle's
   * `open` (the value immediately preceding the boundary); `right` from the
   * last visible candle's `close`.
   */
  #resolveEdgeAnchor(side: EdgeSide, boundaryTime: number): { valueY: number; seriesKind: SeriesKind } | null {
    const singleLayer = this.getSeriesIdsByType('time', { visibleOnly: true, singleLayerOnly: true });
    const seriesId = singleLayer[0] ?? this.getSeriesIdsByType('time', { visibleOnly: true })[0];
    if (!seriesId) return null;

    const point = this.getDataAtTime(seriesId, boundaryTime);
    if (!point) return null;

    const entry = this.#series.find((s) => s.id === seriesId);
    if (!entry) return null;

    return {
      valueY: this.getYScale(this.#scaleIdOf(entry)).valueToY(resolveEdgeAnchorValue(side, point)),
      seriesKind: entry.renderer.kind,
    };
  }

  /**
   * Resolve the media-pixel spacing between adjacent bars at the chart's
   * current zoom level, for a custom edge indicator that wants to size its
   * placeholder shapes to match the real bars that will render once data
   * lands. `null` when the viewport has no meaningful span yet.
   */
  #resolveEdgeBarSpacing(): number | null {
    const spacing = this.timeScale.barWidthMedia(this.#dataInterval);

    return Number.isFinite(spacing) && spacing > 0 ? spacing : null;
  }

  /**
   * Notify chart that a YLabel overlay is mounted / unmounted. Currently a
   * no-op — placeholder for the right-padding reflow that will adjust the
   * chart area to make room for the badge.
   * TODO: implement reflow.
   */
  setYLabel(_has: boolean): void {
    // intentionally empty
  }

  /**
   * Dispatch a crosshair move to every renderer that supports spatial hover
   * (pie, heatmap — anything implementing hitTest/setHoverIndex). Any change
   * in hover index schedules a main-layer redraw. Keep this loop capability-
   * probed, not kind-gated: a kind check here silently kills hover for the
   * next spatial renderer.
   */
  #updateHover(pos: CrosshairPosition | null, opts?: { dataChanged?: boolean }): void {
    const size = this.#canvasManager.size;
    const vpad = this.#padding;
    const padding = {
      top: vpad.top * size.verticalPixelRatio,
      bottom: vpad.bottom * size.verticalPixelRatio,
    };
    let changed = false;
    // A time series' hovered point is a tooltip row (a scatter marker), so the snapshots go stale with it.
    let snapshotsStale = false;
    let hovered: SeriesHoverInfo | null = null;
    for (const entry of this.#series) {
      if (!entry.renderer.hitTest || !entry.renderer.setHoverIndex) continue;
      let index = -1;
      if (pos) {
        const bx = (pos.mediaX - this.plotLeft) * size.horizontalPixelRatio;
        const by = pos.mediaY * size.verticalPixelRatio;
        const { width, height } = size.bitmap;
        index = entry.renderer.hoverTest
          ? entry.renderer.hoverTest(bx, by, width, height, padding)
          : entry.renderer.hitTest(bx, by, width, height, padding);
      }
      if (entry.renderer.setHoverIndex(index)) {
        changed = true;
        if (isTimeSeriesRenderer(entry.renderer)) snapshotsStale = true;
      }
      if (index >= 0 && !hovered) {
        hovered = { seriesId: entry.id, index, info: entry.renderer.getHoverInfo?.(this.#theme) ?? null };
      }
    }
    // New data changes the info of a hovered element even when its index stays.
    const refresh = opts?.dataChanged === true && (hovered !== null || this.#lastSeriesHover !== null);
    if (changed || refresh) {
      this.#mainScheduler.markDirty();
      this.#lastSeriesHover = hovered;
      this.emit('seriesHover', hovered);
    }

    if (snapshotsStale) this.#bumpOverlayVersion();

    this.#syncHoverBand();
  }

  /** Follow the crosshair's band with the hover backdrop. */
  #syncHoverBand(): void {
    const pos = this.#crosshairPos;
    const band = this.#xType === 'category' && pos !== null ? pos.time : null;
    if (band === this.#hoverBand) return;

    this.#hoverBand = band;
    this.#mainScheduler.markDirty();
  }

  /**
   * The ECharts-style "shadow" pointer: a backdrop one category step wide
   * behind the hovered band's bars, the full plot height. Bar series only.
   */
  #drawHoverBand(scope: BitmapCoordinateSpace, paneBitmapHeight: number): void {
    const band = this.#hoverBand;
    if (band === null) return;

    const hasBars = this.#series.some((entry) => entry.renderer.kind === 'bar' && entry.visible);
    if (!hasBars) return;

    const step = this.timeScale.barWidthMedia(1) * scope.horizontalPixelRatio;
    const left = Math.round(this.timeScale.timeToBitmapX(band) - step / 2);
    const theme = this.#theme;

    scope.context.fillStyle = theme.bar?.hoverBackground ?? deriveBarHoverBackground(resolveAxisTextColor(theme));
    scope.context.fillRect(left, 0, Math.round(step), paneBitmapHeight);
  }

  /**
   * Read-only counterpart to {@link #updateHover} for `pointClick` — same
   * capability-probed `hitTest` scan, but doesn't touch `setHoverIndex` (a
   * click shouldn't move the hover state the last pointer move already set).
   * Returns the first spatial series (pie, heatmap, or a custom spatial kind)
   * whose `hitTest` claims the position, or `null` if none does.
   */
  #spatialHitAt(pos: CrosshairPosition): { seriesId: string; index: number } | null {
    const size = this.#canvasManager.size;
    const vpad = this.#padding;
    const padding = {
      top: vpad.top * size.verticalPixelRatio,
      bottom: vpad.bottom * size.verticalPixelRatio,
    };
    const bx = (pos.mediaX - this.plotLeft) * size.horizontalPixelRatio;
    const by = pos.mediaY * size.verticalPixelRatio;

    for (const entry of this.#series) {
      if (!entry.renderer.hitTest) continue;
      const index = entry.renderer.hitTest(bx, by, size.bitmap.width, size.bitmap.height, padding);
      if (index >= 0) return { seriesId: entry.id, index };
    }

    return null;
  }

  /**
   * Re-derive the crosshair after the viewport moved beneath it. A streaming
   * auto-scroll, wheel zoom, or animated Y re-fit shifts the pixel↔data
   * mapping while the cursor stays put — without this, the stored position
   * goes stale: the tooltip freezes on the old time/values while the data
   * (and any snap dots anchored to it) slides away underneath.
   *
   * Which half of the position is truth depends on {@link #crosshairAnchor}:
   * a pointer-anchored crosshair stays under the cursor and re-resolves
   * `time`/`y`; a time-anchored one keeps `time`/`y` and re-projects the
   * pixel position so it tracks its data point across the screen. A
   * time-anchored point whose time scrolls out of the visible range clears
   * the crosshair entirely (mirroring pointer-leave) — otherwise the
   * edge-clamped tooltip would pin to the chart border, live-updating for
   * an invisible point.
   *
   * Called once per painted main frame (after `syncScales`). When the
   * viewport didn't move, the re-derived values are bit-identical and the
   * method exits without emitting.
   */
  #syncCrosshairToViewport(): void {
    // A named scale's axis label reads its value off `mediaY`, which may not have moved.
    const scaleMoved = this.#scaleRangeMoved;
    this.#scaleRangeMoved = false;

    const pos = this.#crosshairPos;
    if (pos === null) return;

    // Y re-targeting on a streaming append can land the settled range one
    // float ULP away from the previous frame — a strict equality would turn
    // that invisible jitter into a crosshairMove per tick. Treat changes
    // below a relative epsilon (1e-9 of the visible span, sub-micropixel)
    // as "didn't move".
    const { from, to } = this.timeScale.getRange();
    const yRange = this.yScale.getRange();
    const timeTolerance = Math.abs(to - from) * 1e-9;
    const yTolerance = Math.abs(yRange.max - yRange.min) * 1e-9;
    const pixelTolerance = 1e-6;

    let next: CrosshairPosition;
    if (this.#crosshairAnchor === 'pointer') {
      const time = this.timeScale.snapToBand(this.timeScale.xToTime(pos.mediaX - this.plotLeft));
      const y = this.yScale.yToValue(pos.mediaY);

      // A degenerate scale (zero-width range, zero-size canvas) can derive
      // non-finite values — keep the last good position rather than emit NaN.
      if (!Number.isFinite(time) || !Number.isFinite(y)) return;
      const still = Math.abs(time - pos.time) <= timeTolerance && Math.abs(y - pos.y) <= yTolerance;
      // A reorder renames a category under a still pointer.
      if (still && !scaleMoved && pos.x === this.timeScale.domainValue(pos.time)) return;

      next = { mediaX: pos.mediaX, mediaY: pos.mediaY, time, x: this.timeScale.domainValue(time), y };
    } else {
      // The anchored point scrolled out of the visible range — clear the
      // crosshair (mirrors pointer-leave) instead of letting the clamped
      // tooltip pin to the chart edge for an invisible point. Linked charts
      // re-broadcast on every hover frame, so it comes back on its own.
      if (pos.time < from || pos.time > to) {
        this.#crosshairPos = null;
        this.#overlayScheduler.markDirty();
        this.emit('crosshairMove', null);
        this.#updateHover(null);

        return;
      }

      const mediaX = this.plotLeft + this.timeScale.timeToX(pos.time);
      const mediaY = this.yScale.valueToY(pos.y);

      if (!Number.isFinite(mediaX) || !Number.isFinite(mediaY)) return;

      const still = Math.abs(mediaX - pos.mediaX) <= pixelTolerance && Math.abs(mediaY - pos.mediaY) <= pixelTolerance;
      if (still && !scaleMoved && pos.x === this.timeScale.domainValue(pos.time)) return;

      next = { mediaX, mediaY, time: pos.time, x: this.timeScale.domainValue(pos.time), y: pos.y };
    }

    this.#crosshairPos = next;
    this.#overlayScheduler.markDirty();
    this.emit('crosshairMove', next);
    this.#updateHover(next);
  }

  /** Tear down the chart: cancel animations, remove listeners, and detach the canvas. */
  destroy(): void {
    for (const entry of this.#series) entry.renderer.dispose();
    this.#series = [];
    this.#markers = [];
    this.#regions = [];
    this.#lines = [];
    this.#seriesIdCache = null;
    this.#mainScheduler.destroy();
    this.#overlayScheduler.destroy();
    this.#interactions?.destroy();
    this.#accessibility?.destroy();
    if (typeof document !== 'undefined') document.fonts?.removeEventListener('loadingdone', this.#onFontsLoaded);
    this.#canvasManager.destroy();
    this.#perfHud?.destroy();
    this.#perfHud = null;
    // Only tear down the monitor if we created it. Caller-supplied monitors
    // may be shared across multiple charts or consumed by host telemetry.
    if (this.#ownsPerfMonitor) this.#perfMonitor?.destroy();
    this.#perfMonitor = null;
    this.#ownsPerfMonitor = false;
    this.removeAllListeners();
  }

  /** The attached performance monitor, or `null` when instrumentation is disabled. */
  getPerfMonitor(): PerfMonitor | null {
    return this.#perfMonitor;
  }

  /** Compute the earliest and latest timestamps across all series. */
  private getDataBounds(): { first: number | undefined; last: number | undefined } {
    let first: number | undefined;
    let last: number | undefined;
    for (const entry of this.#series) {
      if (!entry.visible) continue;
      if (!isTimeSeriesRenderer(entry.renderer)) continue;

      // `getTimeBounds` aggregates across ALL layers, so a ragged multi-layer
      // series reports its true span (not just layer 0's).
      const bounds = entry.renderer.getTimeBounds();
      if (bounds === null) continue;

      if (first === undefined || bounds.first < first) first = bounds.first;
      if (last === undefined || bounds.last > last) last = bounds.last;
    }

    return { first, last };
  }

  /** Set by `setSeriesData`/bulk-replace paths so the next `onDataChanged`
   * snaps the Y range (instead of easing) and `yScale.getRange()` reflects
   * the new domain synchronously. Cleared by `onDataChanged` after each run. */
  #dataReplaceSnapPending = false;
  /** Set by a category replace: the bars morph in place, so Y contracts fast too. */
  #dataMorphPending = false;

  private onDataChanged(): void {
    if (this.#batchDepth > 0) {
      this.#batchDataDirty = true;
      return;
    }

    this.updateDataInterval({ full: this.#dataReplaceSnapPending || !this.#yInited });

    const { first, last } = this.getDataBounds();
    if (first !== undefined) this.#dataStart = first;
    if (last !== undefined) {
      this.#prevDataEnd = this.#dataEnd;
      this.#dataEnd = last;
    }

    // Snap Y/X only on a true bulk replace (`chart.setSeriesData` flipped
    // `#dataReplaceSnapPending`) or on the first paint with data. Streaming
    // appends and React-batched bursts all flow through the streaming retarget
    // so the engine's X spring rides its baseline settle into the new tail —
    // snapping here would produce a jump-per-commit pattern visible as
    // "X teleports between batches".
    const replaceSnap = this.#dataReplaceSnapPending;
    this.#dataReplaceSnapPending = false;
    // A series that re-shapes on any data change (a histogram) re-fits X and eases Y as for a morph.
    const reshaped = !replaceSnap && this.#series.some((entry) => entry.visible && reshapesOnData(entry.renderer));
    const morph = this.#dataMorphPending || reshaped;
    this.#dataMorphPending = false;

    // Capture "was this the first onDataChanged call that actually had
    // data" *before* the engine signal flips `#yInited`. Initial mounts
    // where data flows in asynchronously (e.g. `useOHLCStream` first emits
    // `[]` then later `setData(history)`) hit this path on the second call;
    // the first (empty) call returns early from `#computeYTarget` without
    // setting `#yInited`.
    const isFirstDataPaint = !this.#yInited && first !== undefined;

    // A bulk replace swaps in an entirely new tick set. If the tick trackers
    // stay armed with the previous dataset they'd fade the old labels out and
    // the new ones in over the next 250 ms, briefly showing "ghost" grid
    // lines from the prior range. Reset so the dataset swap snaps the same
    // way the Y emit below is about to snap the Y bound.
    if (replaceSnap) {
      this.yScale.tickTracker.reset();
      this.timeScale.tickTracker.reset();
      for (const slot of this.#scales.values()) {
        slot.yScale.tickTracker.reset();
      }
    }

    // Engine pulls the X target by calling `#computeXTarget`
    // through the `computeXTarget` closure — the closure runs viewport
    // fit / streaming-target math on demand and reads `#dataStart` /
    // `#dataEnd` (for the timestamps) plus `#pendingFitToData` (mirrors
    // `replaceSnap`) to pick the right path. Y is pulled separately via the
    // `computeYTarget` closure against the new X window.
    // `#yInited` flips optimistically — `#computeYTarget` self-clears
    // it when no series has data in the window, so the next paint with
    // values lands as a first-paint snap.
    this.#pendingFitToData = replaceSnap || reshaped;
    const now = performance.now();
    if (replaceSnap || isFirstDataPaint) {
      // Seed the cadence baseline at paint/replace time so the first streaming
      // append measures a real wall-clock gap and rides the cadence-tuned
      // settle. Without this the first append eases on the bare floor and
      // settles before the next tick (a bell curve that stops) while every
      // later tick slides continuously — the visible first-point stutter.
      this.#cadence.seed(now);
      this.#allowColumnShrink();
      this.#engine.onDataReplaced(now);
    } else if (morph) {
      this.#allowColumnShrink();
      this.#engine.onDataMorphed(now);
      this.#easeColumns();
    } else {
      this.#engine.onPointAppended(now);
    }

    if (this.#engine.lastXTarget !== null) {
      this.#xInited = true;
    }
    if (first !== undefined) {
      this.#yInited = true;
    }

    this.#applyEngineState(now);
    // Re-sync scales so React components read correct yScale values.
    this.syncScales();

    // On the very first paint with data, render synchronously so the
    // canvas comes up alongside the DOM (YLabel, axis labels) in the
    // same browser paint. Subsequent updates go through `markDirty` so
    // streaming ticks coalesce per RAF and Y-range easing gets at least
    // one frame to advance before painting.
    if (isFirstDataPaint && !this.#paintsOnFlushOnly) {
      this.#renderFrame();
    } else {
      this.#mainScheduler.markDirty();
    }

    // New data can move a spatial series' shapes under a resting pointer.
    if (this.#crosshairPos !== null) this.#updateHover(this.#crosshairPos, { dataChanged: true });

    this.emit('dataUpdate');
    this.#bumpOverlayVersion();
  }

  /** `full`: the data was replaced, so a long series is read whole instead of from its tail. */
  private updateDataInterval(opts: { full: boolean }): void {
    // One step per category, whichever categories a series happens to hold.
    if (this.#xType === 'category') {
      this.#dataInterval = 1;

      return;
    }

    // The finest series sets the limits, so a monthly series next to a daily one still zooms to days.
    let finest: number | null = null;
    for (const entry of this.#series) {
      if (!isTimeSeriesRenderer(entry.renderer)) continue;

      this.#updateLayerIntervals({ entry, renderer: entry.renderer, full: opts.full });
      const interval = entry.renderer.getXStep?.() ?? seriesInterval(entry);
      if (interval !== null && (finest === null || interval < finest)) finest = interval;
    }

    if (finest !== null) this.#dataInterval = finest;
  }

  #updateLayerIntervals(args: { entry: SeriesEntry; renderer: TimeSeriesRenderer; full: boolean }): void {
    const { entry, renderer, full } = args;
    const layerCount = Math.max(1, renderer.getLayerCount());
    entry.intervals.length = layerCount;

    for (let layer = 0; layer < layerCount; layer++) {
      // `>= 2` guard preserved: `detectInterval` on a lone timestamp lies.
      const head = renderer.sampleTimes(FULL_INTERVAL_SCAN_POINTS + 1, 'start', layer);
      if (head.length < 2) {
        entry.intervals[layer] = undefined;
        continue;
      }

      entry.intervals[layer] = layerInterval({ renderer, layer, head, full, previous: entry.intervals[layer] });
    }
  }

  /** Whether the Y range has been initialized (first snap vs smooth lerp).
   *  Pre-init Y emits are forced to `instant` so the first paint snaps to
   *  data regardless of the caller's requested kind. Also reset by paths
   *  that intentionally invalidate the current Y baseline (axis bound
   *  change, empty viewport). */
  #yInited = false;
  /** Whether the engine's X slot has received its first emit. Pre-init X
   *  emits are forced to `instant` so first paint snaps to the fitted
   *  range — without this guard the engine would ease from `{0,0}` into
   *  the new target and the very first frame would render with a
   *  zero-width X domain. */
  #xInited = false;

  /**
   * {@link ChartOptions.viewport.initialRange}: the chart's own window until the
   * user or the app moves the view, so more series or a re-seed keep it. A
   * `{ from, to }` or `{ from, bars }` window also ends once streaming moves it.
   */
  #initialVisibleRange: VisibleRangeSpec | undefined;
  /** The chart's own fit holds fewer bars than it asks for, so appends widen it until it is full. */
  #autoFitFilling = false;
  /** A `{ from, … }` `initialRange` spans less than two steps of the data so far and waits for a finer one. */
  #initialRangeWaiting = false;
  /** The data step the chart's own fit was sized with. A lone seed point only guesses it. */
  #autoFitInterval: number | null = null;
  /** Half-width the user zoomed an X focus to; `null` keeps the series' default. */
  #focusHalfWidth: number | null = null;

  /** Dev warning for values the Y scale can't place — fires once per chart. */
  #warnedUnplottable = false;

  /** The resize handler paints synchronously and emits `viewportChange` itself after the frame. */
  #inResizeFrame = false;

  /**
   * Sample the visible data window and return the resolved Y bounds of one
   * scale (`undefined` = default) in its scale space (see {@link resolveYTarget}),
   * or `null` when none of that scale's series has data inside the X destination range.
   * Sampling runs against `logicalRange` (the X target, not the animating
   * current), so Y stays on a stable target while X eases — both dimensions
   * converge together. Clears {@link #yInited} on empty so the next emit
   * with valid data lands as an instant snap.
   */
  #computeYTarget(xTarget?: XRange, scaleId?: string): { min: number; max: number } | null {
    const targetVisible = xTarget ?? this.#logical;
    const { yScale, bounds } = this.#slotOf(scaleId);

    // Only collect individual values when bounds use a function/percentage (rare).
    const needsAllValues =
      (bounds.min !== undefined && bounds.min !== 'auto' && typeof bounds.min !== 'number') ||
      (bounds.max !== undefined && bounds.max !== 'auto' && typeof bounds.max !== 'number');
    const allValues: number[] | null = needsAllValues ? [] : null;

    const series = this.#seriesOn(scaleId);
    const transform = yScale.getTransform();
    const plottable = transform === null ? undefined : (value: number) => yScale.isPlottable(value);
    if (plottable) this.#checkUnplottableInView({ window: targetVisible, series, yScale });

    const raw = computeTargetYRange({ targetVisible, series, allValues, plottable });
    if (raw === null) {
      if (scaleId === undefined) this.#yInited = false;
      return null;
    }

    // The engine asks the default scale first, so data on a named scale keeps
    // Y initialized on a chart whose default scale holds no series.
    if (scaleId !== undefined) this.#yInited = true;

    return resolveYTarget({ raw: widenFlatRange(raw), bounds, allValues: allValues ?? [], transform });
  }

  /** Dev-only sweep behind {@link warnUnplottableValues}; stops once it has warned. */
  #checkUnplottableInView(args: { window: XRange; series: readonly SeriesEntry[]; yScale: YScale }): void {
    if (this.#warnedUnplottable || process.env.NODE_ENV === 'production') return;

    const { window, series, yScale } = args;
    for (const entry of series) {
      if (!entry.visible || !isTimeSeriesRenderer(entry.renderer)) continue;

      const range = entry.renderer.getValueRange(window.from, window.to);
      if (range === null) continue;

      // A stack's range always reaches its zero baseline, and a zero layer
      // adds nothing either way — only a total below zero drops values.
      const stacked = entry.renderer.stacking === 'normal' || entry.renderer.stacking === 'percent';
      const lowDrops = stacked ? range.min < 0 && !yScale.isPlottable(range.min) : !yScale.isPlottable(range.min);
      const unplottable = lowDrops ? range.min : yScale.isPlottable(range.max) ? null : range.max;
      if (unplottable === null) continue;

      this.#warnedUnplottable = true;
      warnUnplottableValues({ seriesId: entry.id, value: unplottable });

      return;
    }
  }

  /**
   * Engine pull-on-demand X target. Called by the engine's `computeXTarget`
   * closure during `engine.onPointAppended` / `engine.onDataReplaced`.
   * Reads `#dataStart` / `#dataEnd` (refreshed by `onDataChanged` just
   * before the engine signal) plus `#pendingFitToData` flag, then dispatches:
   *
   * - **uninit (viewport never committed)** → fit to data, apply any
   *   one-shot `initialVisibleRange`, return the new logical range.
   *   First-paint fit.
   * - **bulk replace + autoscroll** (`#pendingFitToData`) → fit to data,
   *   return logical. `chart.setSeriesData(...)` lands here.
   * - **streaming append + autoscroll** → `computeStreamingTarget` (preserves
   *   any pan offset across ticks via `#prevDataEnd`). The engine's X spring
   *   absorbs the new target — velocity carries across retargets so a burst
   *   of ticks doesn't restart easing on each one.
   * - **autoscroll off** → `null` (no X retarget; user has panned away
   *   from the tail).
   */
  #computeXTarget(): XRange | null {
    const chartWidth = this.#canvasManager.size.media.width - this.#columnsWidth();

    // Every data change refits a category axis: a new or vanished category moves the
    // bands. Listed categories have bands before any data does.
    if (this.#xType === 'category' && this.timeScale.bandRange() !== null) {
      this.#fitVisibleToData({ firstTime: 0, lastTime: 0, chartWidth });

      return this.#logical;
    }

    if (this.#dataStart === null || this.#dataEnd === null) return null;

    const { from, to } = this.#logical;
    const uninitialized = from === 0 && to === 0;

    const focus = this.#xFocus();
    if (focus !== null) return this.#followFocus({ focus, uninitialized });

    // Applied inside the closure so the Y target the engine pulls next
    // reflects the chart's own window rather than the full dataset.
    if (uninitialized) {
      this.#autoFit(chartWidth);

      return this.#logical;
    }

    if (!this.#autoScroll) return null;

    if (this.#pendingFitToData) {
      this.#autoFit(chartWidth);

      return this.#logical;
    }

    // The step a lone seed point guessed can be far coarser than the stream's.
    const waitingRange = this.#initialRangeWaiting ? this.#initialVisibleRange : undefined;
    if (typeof waitingRange === 'object' && this.#placeInitialRange(waitingRange)) return this.#logical;

    if (this.#autoFitFilling) {
      const auto = this.#autoWindow(chartWidth);
      if (auto !== null) return this.#growAutoFit(auto);
    }

    const result = computeStreamingTarget({
      currentLogical: this.#logical,
      lastTime: this.#dataEnd,
      prevDataEnd: this.#prevDataEnd,
      dataInterval: this.#dataInterval,
      paddingRight: this.#padding.right,
      chartWidth,
      holdUntilFilled: this.#holdUntilFilled,
    });

    if (result.releaseHold) this.#holdUntilFilled = false;
    if (result.reengageAutoScroll) this.#autoScroll = true;
    if (result.newLogical === null) return null;

    // Streaming moved an explicit window, so re-applying it would jump back in time.
    if (typeof this.#initialVisibleRange === 'object') {
      this.#initialVisibleRange = undefined;
      this.#initialRangeWaiting = false;
    }

    return this.#commitStreamingTarget(result.newLogical);
  }

  /**
   * The X focus of the first visible series that reports one (a depth chart's
   * mid), or `null`. See `BaseSeriesRenderer.getXFocus`.
   */
  #xFocus(): XFocus | null {
    for (const entry of this.#series) {
      if (!entry.visible) continue;

      const focus = entry.renderer.getXFocus?.() ?? null;
      if (focus !== null) return focus;
    }

    return null;
  }

  /** Drop the user's zoom and ease the view to the series' default width around its focus. */
  #resetFocusWidth(focus: XFocus): void {
    this.#focusHalfWidth = null;
    this.#commitLogical(this.#focusRange(focus), { emitChange: true, skipValidation: true });
    this.#commitProgrammaticZoom({ xEase: true });
  }

  /** The window around the focus: the user's zoomed half-width, else the series' default. */
  #focusRange(focus: XFocus): XRange {
    const halfWidth = this.#focusHalfWidth ?? focus.halfWidth;

    return { from: focus.center - halfWidth, to: focus.center + halfWidth };
  }

  /**
   * The engine's X range re-centered on the focus as drawn this frame, so the
   * view, the walls and the mid line move as one; the engine still eases the width.
   */
  #viewXRange(range: XRange): XRange {
    const focus = this.#xFocus();
    if (focus === null) return range;

    const halfWidth = (range.to - range.from) / 2;

    return { from: focus.drawnCenter - halfWidth, to: focus.drawnCenter + halfWidth };
  }

  /** Center the view on the focus — snapped on the first data, eased like a stream tick after. */
  #followFocus(args: { focus: XFocus; uninitialized: boolean }): XRange | null {
    const range = this.#focusRange(args.focus);
    if (args.uninitialized) {
      const placed = this.#commitLogical(range, { emitChange: true, skipValidation: true });

      return placed ? this.#logical : null;
    }

    const unchanged = range.from === this.#logical.from && range.to === this.#logical.to;
    if (unchanged) return null;

    const target = this.#commitStreamingTarget(range);

    // The view centers on the drawn focus and takes only the width from the engine,
    // so easing a pure re-center would keep the frame loop running for nothing.
    const current = this.#engine.getAnimationState().xRange;
    const width = range.to - range.from;
    const recenterOnly = Math.abs(current.to - current.from - width) <= width * 1e-9;
    if (recenterOnly) this.#engine.setXSettleMs(0);

    return target;
  }

  /** Commit an X target that follows the data tail; the engine eases there. */
  #commitStreamingTarget(range: XRange): XRange {
    // Observe cadence only when X actually advances. Sub-tick / intra-bar
    // emissions that don't move `lastTime` would otherwise poison the EMA
    // with their wall-clock spacing. The spring's baseline settle time is
    // then nudged so it stays slightly longer than the measured tick — the
    // spring keeps velocity instead of decaying to rest between ticks.
    this.#cadence.observe(performance.now());
    this.#engine.setXSettleMs(this.#cadence.pickSettleMs(this.#animationsConfig.axis.x.settleMs));

    this.#commitLogical(range, { emitChange: false, skipValidation: true });
    this.#prevDataEnd = this.#dataEnd;

    return range;
  }

  /**
   * Fit X to the window the chart picks for itself: `initialRange` while it
   * holds, else every bar up to `maxVisibleBars`. Runs on the first data, on a
   * bulk replace and on a horizontal padding change.
   */
  /** Whether a visible series re-shapes on any data change (a histogram). */
  #reshapingInView(): boolean {
    return this.#series.some((entry) => entry.visible && reshapesOnData(entry.renderer));
  }

  /**
   * Side padding of a fit to the data. A histogram has no streaming edge to leave room
   * at, so a side the app left unset gets half a bin of air past the outer bin edge.
   */
  #fitPadding(): { left: HorizontalPadding; right: HorizontalPadding } {
    if (!this.#reshapingInView()) return { left: this.#padding.left, right: this.#padding.right };

    return {
      left: this.#paddingInput?.left ?? WHOLE_DATA_PADDING,
      right: this.#paddingInput?.right ?? WHOLE_DATA_PADDING,
    };
  }

  /** The bin edges of the first visible series that has them, for the X ticks; `null` off a numeric axis. */
  #xTickGrid(): XTickGrid | null {
    if (this.#xType !== 'numeric') return null;

    for (const entry of this.#series) {
      if (!entry.visible) continue;

      const grid = isTimeSeriesRenderer(entry.renderer) ? (entry.renderer.getXTickGrid?.() ?? null) : null;
      if (grid !== null) return grid;
    }

    return null;
  }

  #autoFit(chartWidth: number): void {
    const spec = this.#initialVisibleRange;
    if (typeof spec === 'object') {
      if (this.#placeInitialRange(spec)) return;

      // Narrower than two steps of the data so far: the default fit shows until a finer series lands.
      // Series a framework mounts together set their data in one task, so judge it after that.
      queueMicrotask(() => this.#warnPendingInitialRange());
    }

    const auto = this.#autoWindow(chartWidth);
    if (auto === null) return;

    this.#holdUntilFilled = false;
    this.#autoScroll = true;
    this.#autoFitFilling = auto.filling;
    this.#autoFitInterval = this.#dataInterval;
    this.#commitLogical(auto.range, { emitChange: true });
  }

  /**
   * The chart's own window over the current data: the last `initialRange`
   * bars, else every bar up to `maxVisibleBars` — also while a `{ from, … }`
   * window waits for data it fits. `filling` while the data holds fewer bars
   * than that. `null` before data.
   */
  #autoWindow(chartWidth: number): { range: XRange; filling: boolean } | null {
    const spec = this.#initialVisibleRange;
    const first = this.#dataStart;
    const last = this.#dataEnd;
    if (first === null || last === null) return null;

    const barCount = typeof spec === 'number' ? spec : null;
    const bars = barCount ?? this.#maxVisibleBars;
    const firstTime = Math.max(first, last - (bars - 1) * this.#dataInterval);
    // A histogram is read whole, so its default fit is not capped either.
    const whole = barCount !== null || this.#reshapingInView();
    const range = computeFitToData({
      firstTime: barCount === null ? first : firstTime,
      lastTime: last,
      dataInterval: this.#dataInterval,
      // An explicit bar count is shown whole; only the default fit is capped.
      maxVisibleBars: whole ? Number.POSITIVE_INFINITY : this.#maxVisibleBars,
      chartWidth,
      padding: this.#fitPadding(),
    });

    return { range, filling: firstTime === first };
  }

  /**
   * Widen the chart's own fit to the data tail. A trimmed head never narrows it
   * (`keepLast`), but a new data step does: the step a lone seed point guessed
   * can be far coarser than the stream's.
   */
  #growAutoFit(auto: { range: XRange; filling: boolean }): XRange | null {
    this.#autoFitFilling = auto.filling;

    const stepChanged = this.#autoFitInterval !== this.#dataInterval;
    this.#autoFitInterval = this.#dataInterval;

    const current = this.#logical;
    const currentWidth = current.to - current.from;
    const fitWidth = auto.range.to - auto.range.from;
    const covered = auto.range.to === current.to && fitWidth <= currentWidth;
    if (covered && !stepChanged) return null;

    const width = stepChanged ? fitWidth : Math.max(fitWidth, currentWidth);

    return this.#commitStreamingTarget({ from: auto.range.to - width, to: auto.range.to });
  }

  /**
   * `setVisibleRange` reads a window that ends before the data tail as
   * "panned into history" and drops tail-follow. That is wrong for a streaming
   * lead-in that parks the seed just past the right edge so the first tick
   * scrolls it into view (the Sparkline `flow.align: 'offscreen'` drive-in) —
   * without follow-live the stream accumulates off-canvas forever. Re-arm when
   * the tail sits within ~one interval past the window.
   */
  #rearmDriveIn(): void {
    if (this.#autoScroll || this.#dataEnd === null) return;

    const { to } = this.#logical;
    if (this.#dataEnd >= to && this.#dataEnd - to <= this.#dataInterval * 1.5) {
      this.#autoScroll = true;
    }
  }

  /**
   * Fit the viewport's logical X range around a data span, padding included.
   * Clears the warm-up hold, forces autoscroll on (the data tail is in the new
   * window by construction) and emits `viewportChange`. Returns whether the range changed.
   */
  #fitVisibleToData(args: { firstTime: number; lastTime: number; chartWidth: number }): boolean {
    const { firstTime, lastTime, chartWidth } = args;
    this.#holdUntilFilled = false;
    this.#autoScroll = true;

    const bands = this.timeScale.bandRange();
    if (this.#xType === 'category' && bands !== null) {
      // A single band spans less than the two intervals user ranges need.
      return this.#commitLogical(bands, { emitChange: true, skipValidation: true });
    }

    const range = computeFitToData({
      firstTime,
      lastTime,
      dataInterval: this.#dataInterval,
      maxVisibleBars: Number.POSITIVE_INFINITY,
      chartWidth,
      padding: this.#fitPadding(),
    });

    return this.#commitLogical(range, { emitChange: true });
  }

  /**
   * Commit a programmatic zoom — `fitContent` or `setVisibleRange`. Reads
   * the viewport's just-committed logical range as the X target; pulls
   * the matching Y target via the engine's `computeYTarget` callback so
   * the axis re-fits to the new window without the chart having to wire
   * Y separately.
   *
   * - First paint (`#xInited` or `#yInited` not yet set) → both axes snap
   *   so consumers reading `chart.getYRange()` / `chart.getVisibleRange()`
   *   synchronously after mount see the final values.
   * - Otherwise X snaps and Y eases on the sticky baseline. `fitContent`
   *   passes `xEase: true` so X eases instead — viewport and axis converge
   *   on the same frame.
   */
  #commitProgrammaticZoom(opts?: { xEase?: boolean }): void {
    const target = this.#logical;
    if (target.to <= target.from) return;

    const now = performance.now();
    if (!this.#xInited || !this.#yInited) {
      this.#snapToLogical(now);

      return;
    }

    this.#engine.onProgrammaticZoom({ xTarget: target, xEase: opts?.xEase }, now);
    this.#applyEngineState(now);
  }

  /**
   * Commit the current logical X to the engine on the *gesture* profile:
   * X and Y both ease over `animations.axis.{x,y}.gesture` via `onPanZoom`,
   * exactly the path a user pan/zoom takes. Contrast {@link
   * #commitProgrammaticZoom}, which snaps X and eases Y on the slower
   * sticky-Y baseline.
   *
   * Used by `setVisibleRange(..., { gesture: true })` for multi-chart sync,
   * so a synced pane re-fits its Y in lockstep with the originating gesture
   * instead of lagging on the long sticky contract. First paint still snaps
   * (same as the programmatic path) so synchronous readers see final values.
   */
  #commitGestureZoom(): void {
    const target = this.#logical;
    if (target.to <= target.from) return;

    const now = performance.now();
    if (!this.#xInited || !this.#yInited) {
      this.#snapToLogical(now);

      return;
    }

    this.#engine.onPanZoom({ xTarget: target, yAuto: true }, now);
    this.#applyEngineState(now);
  }

  /**
   * First-paint snap: land both axes on the current logical X immediately
   * (Y via {@link #computeYTarget}) and flip the init flags so later commits
   * ease instead of snapping. Shared by the programmatic and gesture zoom
   * commits — both must snap before the chart has painted once so a
   * synchronous `getYRange()` / `getVisibleRange()` read sees final values.
   */
  #snapToLogical(now: number): void {
    const target = this.#logical;
    const yTarget = this.#computeYTarget(target);
    const scales: Record<string, YRange> = {};
    for (const id of this.#scales.keys()) {
      const scaleTarget = this.#computeYTarget(target, id);
      if (scaleTarget !== null) scales[id] = scaleTarget;
    }

    this.#xInited = true;
    if (yTarget !== null) this.#yInited = true;
    this.#engine.snap({ x: target, y: yTarget ?? undefined, scales }, now);
    this.#applyEngineState(now);
  }

  /**
   * Validate and commit a new logical X range. Mirrors the old
   * `Viewport.applyLogical` contract: silently no-ops on invalid input
   * (`to <= from`, fewer than 2 bars), then writes `#logical` and (if
   * `opts.emitChange` is true) wakes the render loop + emits
   * `viewportChange` for DOM subscribers.
   *
   * Streaming-target writes pass `emitChange: false` because the engine
   * drives the animation: `engine.onWake` already markedDirty, and the
   * follow-up `renderMain` syncs scales — a redundant `viewportChange`
   * emit here would just trigger a wasted React re-render per stream tick.
   *
   * Returns `true` when the range actually changed (passed validation and
   * differed from the current logical), `false` on a no-op. Callers that
   * drive the engine afterwards can skip a redundant retarget on `false` —
   * see `setVisibleRange`'s gesture path, where a per-frame echo would
   * otherwise re-arm and stall the in-flight Y ease.
   */
  #commitLogical(range: XRange, opts: { emitChange: boolean; skipValidation?: boolean }): boolean {
    const { from, to } = range;
    if (!Number.isFinite(from) || !Number.isFinite(to)) return false;
    if (to <= from) return false;
    // Streaming-target paths preserve the current visible range width verbatim;
    // skip the 2-bar minimum guard (it's user-input validation, not an
    // internal invariant). User-driven setRange / setVisibleRange leave it on.
    if (!opts.skipValidation && (to - from) / this.#dataInterval < 2) return false;

    if (this.#logical.from === from && this.#logical.to === to) return false;

    this.#logical = { from, to };
    if (opts.emitChange) {
      this.syncScales();
      this.#mainScheduler?.markDirty();
      this.emit('viewportChange');
    }

    return true;
  }

  /**
   * Apply pixel-padding to the engine's Y (scale space) and return it as
   * values for `#yRange`. Mirrors the old `Viewport.setYRange` contract:
   * symmetric pad top / bottom from `#padding`, suppressed on the side
   * that has an explicit (fixed) axis bound. Padding in scale space keeps
   * the pixel gutters even on a log axis.
   */
  #padYRange(args: { slot: YScaleSlot; min: number; max: number; chartHeight: number }): YRange {
    const { slot, min, max, chartHeight } = args;
    const { yScale } = slot;
    const { min: fixedMin, max: fixedMax } = this.#fixedYBounds(slot);
    const dataRange = max - min;
    const padTop = chartHeight > 0 ? (this.#padding.top / chartHeight) * dataRange : 0;
    const padBottom = chartHeight > 0 ? (this.#padding.bottom / chartHeight) * dataRange : 0;

    const padded = {
      min: fixedMin ? min : min - padBottom,
      max: fixedMax ? max : max + padTop,
    };

    const transform = yScale.getTransform();
    if (transform === null) return padded;

    // Padding can run past what the scale covers (below 0 on a sqrt axis),
    // where `inverse` has no meaning — that edge stays unpadded instead.
    const bottom = transform.inverse(padded.min);
    const top = transform.inverse(padded.max);
    const bottomHolds = yScale.isPlottable(bottom) && bottom <= transform.inverse(min);
    const topHolds = yScale.isPlottable(top) && top >= transform.inverse(max);

    return {
      min: bottomHolds ? bottom : transform.inverse(min),
      max: topHolds ? top : transform.inverse(max),
    };
  }

  /** Which Y edges of a scale the user pinned — a pinned edge takes no padding. */
  #fixedYBounds(slot: YScaleSlot): { min: boolean; max: boolean } {
    return {
      min: isPinnedBound(slot.bounds.min, slot.yScale),
      max: isPinnedBound(slot.bounds.max, slot.yScale),
    };
  }

  /**
   * Shift the visible time range by `timeDelta` ms. Clamped so data keeps
   * covering half the view (all of it when shorter) — no rubber-band, no overshoot.
   * A pan that moves the viewport off the live-tail position flips
   * autoscroll off. Forwards the committed target to the engine
   * as a gesture for visual easing. Public so consumers can drive pan
   * programmatically; {@link endGesture} then reports a data edge the
   * view was left past. A no-op while {@link canDragPan} is `false`.
   */
  pan(timeDelta: number, chartWidth = this.#lastChartWidth): void {
    if (!this.canDragPan()) return;

    if (chartWidth > 0) this.#lastChartWidth = chartWidth;
    this.#holdUntilFilled = false;
    this.#releaseAutoWindow();

    const result = computePan({
      currentLogical: this.#logical,
      timeDelta,
      chartWidth,
      dataInterval: this.#dataInterval,
      padding: this.#fitPadding(),
      dataStart: this.#dataStart,
      dataEnd: this.#dataEnd,
    });
    if (result.newLogical === null) return;

    // A histogram has no live tail to follow: a pan holds the view until a zoom-out or a double-click fits it again.
    this.#autoScroll = !result.autoScrollOff && !this.#reshapingInView();
    if (this.#commitLogical(result.newLogical, { emitChange: true })) this.#gestureMoved = true;

    this.#cadence.pause();
    this.#emitGestureToEngine();
  }

  /**
   * End a pan / zoom gesture: the user released a drag or a pinch, or stopped
   * the wheel. When the gesture left the view more than 10% of its range past
   * a data edge, fires {@link ChartOptions.onEdgeReached} once. Call it after
   * driving {@link pan} / {@link zoomAt} yourself to get the same callback.
   */
  endGesture(): void {
    if (!this.#gestureMoved) return;

    this.#gestureMoved = false;

    const edge = computeEdgeOvershoot({
      logical: this.#logical,
      chartWidth: this.#lastChartWidth,
      dataInterval: this.#dataInterval,
      padding: { left: this.#padding.left, right: this.#padding.right },
      dataStart: this.#dataStart,
      dataEnd: this.#dataEnd,
    });
    if (edge === null) return;

    this.#edgeBoundaries[edge.side] = edge.boundaryTime;
    this.#onEdgeReached?.(edge);
  }

  /**
   * Zoom around a time anchor. `factor < 1` zooms in, `> 1` zooms out.
   * In historical mode the window anchors to `centerTime` (cursor-driven).
   * Zoom-out is hard-capped at the padded data span. Forwards the committed
   * target to the engine as a gesture for visual easing. Public so consumers
   * can drive zoom programmatically.
   *
   * Sticky-follow: while `#autoScroll` is on, the new window is repositioned
   * so its right edge sits at `dataEnd + paddingRight` (follow position).
   * Span (zoom level) from `computeZoom` is preserved; only the position
   * is locked to the tail. This avoids the next-tick `computeStreamingTarget`
   * offset clamp (which would otherwise slide X left to the follow position
   * and produce a visible jump). Cursor-anchored zoom is intentionally
   * sacrificed in follow-live mode — pan first to inspect history — unless
   * the followed window would hold no value: then it zooms at the cursor and
   * leaves follow-live.
   *
   * While a series keeps the view on its X focus (a depth chart's mid), the
   * zoom scales the half-width around that focus instead.
   */
  zoomAt(centerTime: number, factor: number, chartWidth = this.#lastChartWidth): void {
    if (chartWidth > 0) this.#lastChartWidth = chartWidth;
    this.#holdUntilFilled = false;
    this.#releaseAutoWindow();

    const focus = this.#xFocus();
    if (focus !== null) {
      this.#zoomAroundFocus({ focus, factor });

      return;
    }

    const result = computeZoom({
      currentLogical: this.#logical,
      centerTime,
      factor,
      chartWidth,
      dataInterval: this.#dataInterval,
      padding: this.#fitPadding(),
      dataStart: this.#dataStart,
      dataEnd: this.#dataEnd,
    });
    if (result.newLogical === null) return;

    let newLogical = result.newLogical;

    if (this.#reshapingInView()) {
      // A histogram has no live tail: the zoom stays at the cursor, and new samples re-fit only the whole view.
      this.#autoScroll = this.#coversWholeFit({ range: newLogical, chartWidth });
    } else if (this.#autoScroll && this.#dataEnd !== null) {
      const span = newLogical.to - newLogical.from;
      const prTime = resolvePaddingTime(this.#padding.right, span, this.#dataInterval, chartWidth);
      const desiredTo = this.#dataEnd + prTime;
      const followed = { from: desiredTo - span, to: desiredTo };

      // Rows with no value yet at the tail (a forecast) would fill the followed window: zoom at the cursor instead.
      const emptyTail = !this.#windowHasValues(followed) && this.#windowHasValues(newLogical);
      if (emptyTail) {
        this.#autoScroll = false;
      } else {
        newLogical = followed;
        this.#prevDataEnd = this.#dataEnd;
      }
    }

    if (this.#commitLogical(newLogical, { emitChange: true })) this.#gestureMoved = true;
    this.#cadence.pause();
    this.#emitGestureToEngine();
  }

  /** Whether `range` is zoomed out to the width of the chart's own fit, so new data may re-fit it. */
  #coversWholeFit(args: { range: XRange; chartWidth: number }): boolean {
    const fit = this.#autoWindow(args.chartWidth);
    if (fit === null) return true;

    const tolerance = this.#dataInterval * 0.01;
    const fitWidth = fit.range.to - fit.range.from;

    return args.range.to - args.range.from >= fitWidth - tolerance;
  }

  /** Whether a visible time series has a value inside `window`. */
  #windowHasValues(window: XRange): boolean {
    for (const entry of this.#series) {
      const renderer = entry.renderer;
      if (!entry.visible || !isTimeSeriesRenderer(renderer)) continue;

      const holds =
        renderer.hasValueIn?.(window.from, window.to) ?? renderer.getValueRange(window.from, window.to) !== null;
      if (holds) return true;
    }

    return false;
  }

  /**
   * Whether a drag pans the view — not while a series keeps it centered on
   * its focus (a depth chart's mid), which a pan would fight.
   */
  canDragPan(): boolean {
    return this.#xFocus() === null;
  }

  /** Scale the half-width around the focus' center, out to at most the whole book. */
  #zoomAroundFocus(args: { focus: XFocus; factor: number }): void {
    const { focus, factor } = args;
    const current = (this.#logical.to - this.#logical.from) / 2;
    // A hair above 0 rather than a price step: a sparse or irregular book still zooms in.
    const minHalfWidth = Math.abs(focus.center) * 1e-6;
    const bookReach = Math.max(
      focus.center - (this.#dataStart ?? focus.center),
      (this.#dataEnd ?? focus.center) - focus.center,
    );
    const maxHalfWidth = Math.max(minHalfWidth, bookReach, focus.halfWidth);

    this.#focusHalfWidth = clamp(current * factor, minHalfWidth, maxHalfWidth);
    if (this.#commitLogical(this.#focusRange(focus), { emitChange: true, skipValidation: true })) {
      this.#gestureMoved = true;
    }
    this.#cadence.pause();
    this.#emitGestureToEngine();
  }

  /**
   * Common tail for `pan` / `zoomAt`: routes the just-committed `#logical`
   * to the engine as a gesture so the X spring retargets and the Y spring
   * eases over `animations.axis.y.gesture`.
   */
  #emitGestureToEngine(): void {
    const target = this.#logical;
    if (target.to <= target.from) return;

    this.#xInited = true;
    this.#yInited = true;
    const now = performance.now();
    this.#engine.onPanZoom({ xTarget: target, yAuto: true }, now);
    this.#applyEngineState(now);
  }

  /**
   * Tick the engine at the given wall clock and push the resolved X / Y
   * ranges into the viewport + scales. Called from every emit path so that
   * synchronous readers (`chart.getYRange()`, `chart.getVisibleRange()`
   * immediately after `setSeriesData` / `setSeriesVisible`) see the new
   * values without waiting for the next RAF — matches the legacy contract
   * pinned by `data-update-sync`, `visibility-batch`, and the `y-label`
   * repositioning tests.
   *
   * The caller passes the same wall it used as the event's `startWall` so
   * `effectiveNow === startWall` and the prune step keeps zero-duration
   * events long enough for the slot processor to snap them.
   */
  #applyEngineState(now: number): void {
    const state = this.#engine.tick(now);
    const size = this.#canvasManager.size;
    if (size.media.width === 0 || size.media.height === 0) return;

    const chartHeight = size.media.height - this.xAxisHeight;
    for (const { slot, range } of this.#engineYRanges(state)) {
      this.#landYRange({ slot, range, chartHeight });
    }
    this.syncScales();
  }

  /** Record the X and Y ranges this paint draws; `true` when any moved since the last paint. */
  #takeViewMove(xRange: XRange): boolean {
    let moved = xRange.from !== this.#paintedX.from || xRange.to !== this.#paintedX.to;
    this.#paintedX.from = xRange.from;
    this.#paintedX.to = xRange.to;

    if (takePaintedRange(this.#defaultSlot)) moved = true;
    for (const slot of this.#scales.values()) {
      if (takePaintedRange(slot)) moved = true;
    }

    return moved;
  }

  /** Each scale's slot with the engine's current Y (scale space) for it. */
  #engineYRanges(state: AnimationState): { slot: YScaleSlot; range: YRange }[] {
    const result = [{ slot: this.#defaultSlot, range: state.yRange }];
    for (const [id, slot] of this.#scales) {
      const range = this.#engine.getScaleYRange(id);
      if (range !== null) result.push({ slot, range });
    }

    return result;
  }

  /** Pad an engine Y (scale space) into the slot's value range and remember it. */
  #landYRange(args: { slot: YScaleSlot; range: YRange; chartHeight: number }): void {
    const { slot, range, chartHeight } = args;
    const prev = slot.range;
    slot.range = this.#padYRange({ slot, min: range.min, max: range.max, chartHeight });
    slot.prevMin = range.min;
    slot.prevMax = range.max;
    slot.paddedHeight = chartHeight;

    const moved = prev.min !== slot.range.min || prev.max !== slot.range.max;
    if (moved && slot !== this.#defaultSlot) this.#scaleRangeMoved = true;
  }

  /**
   * Lightweight scale sync: updates timeScale/yScale from current viewport state
   * without advancing the Y smoothing animation. Called from the viewport 'change'
   * handler, so DOM axis components always read fresh coordinates on re-render.
   */
  private syncScales(): void {
    const size = this.#canvasManager.size;
    if (size.media.width === 0 || size.media.height === 0) return;

    const chartWidth = size.media.width - this.#columnsWidth();
    const chartHeight = size.media.height - this.xAxisHeight;

    this.timeScale.setTickGrid(this.#xTickGrid());
    this.timeScale.update(
      this.#viewXRange(this.#engine.getAnimationState().xRange),
      chartWidth,
      size.horizontalPixelRatio,
      this.#dataInterval,
    );
    this.yScale.update(this.#defaultSlot.range, chartHeight, size.verticalPixelRatio);
    for (const slot of this.#scales.values()) {
      slot.yScale.update(slot.range, chartHeight, size.verticalPixelRatio);
    }
  }

  /** Expensive: background, grid, all series. Only on data/viewport/resize change. */
  private renderMain(timestamp?: number): void {
    const size = this.#canvasManager.size;
    if (size.media.width === 0 || size.media.height === 0) return;

    // Engine owns both X and Y animation. Prefer the RAF-provided timestamp
    // so deterministic test harnesses (installRaf) drive the engine's dt
    // from synthetic frame time instead of the real wall clock.
    const now = typeof timestamp === 'number' ? timestamp : performance.now();

    if (this.#leavingCategories.size > 0) this.#releaseLeavingCategories();
    const bandsSliding = this.#tickBandSlide(now);
    if (bandsSliding) this.#mainScheduler.markDirty();

    const animationState = this.#engine.tick(now);
    if (animationState.animating) {
      this.#mainScheduler.markDirty();
    }

    // Engine state is the source of truth for X visual (read directly via
    // engine.getAnimationState().xRange in syncScales / getVisibleRange).
    // Y needs pixel padding applied before scales / renderers read it;
    // detect movement frame-to-frame so `viewportChange` only emits when
    // the axis shifted — DOM axis labels subscribe to that event and
    // re-renders aren't free.
    const chartHeight = size.media.height - this.xAxisHeight;
    let yChanged = false;
    for (const { slot, range } of this.#engineYRanges(animationState)) {
      // The pixel padding is a share of the plot height: a new X axis or legend row changes it too.
      const landed = range.min === slot.prevMin && range.max === slot.prevMax && chartHeight === slot.paddedHeight;
      if (landed) continue;

      this.#landYRange({ slot, range, chartHeight });
      yChanged = true;
    }

    this.syncScales();
    this.#fitAxisColumns();

    // Scales are fresh — reconcile the crosshair with the (possibly moved)
    // viewport so hover state never paints stale.
    this.#syncCrosshairToViewport();

    // Re-engage tail-following only when the user lands the viewport *at*
    // the live-tail position (newTo ≈ dataEnd + paddingRight). Just having
    // dataEnd inside the window is no longer enough — the previous rule
    // let any clamp-to-edge pan flip autoScroll back on and streaming
    // would visibly drag the viewport back to the tail.
    // A histogram follows no tail: only a zoom-out or a fit brings its re-fit back.
    if (this.#dataEnd !== null && !this.#autoScroll && !this.#reshapingInView()) {
      const logical = this.#engine.lastXTarget ?? this.#logical;
      const range = logical.to - logical.from;
      if (range > 0) {
        const chartWidth = this.#canvasManager.size.media.width - this.#columnsWidth();
        const rightPadTime = resolvePaddingTime(this.#padding.right, range, this.#dataInterval, chartWidth);
        const tolerance = this.#dataInterval * 0.5;
        if (Math.abs(logical.to - (this.#dataEnd + rightPadTime)) < tolerance) {
          this.#autoScroll = true;
        }
      }
    }

    // A commit can land the view between frames (a snapped gesture, `animations: false`):
    // nothing animates afterwards, so no other signal tells the DOM it moved.
    const viewMoved = this.#takeViewMove(this.timeScale.getRange());
    const notify = yChanged || (viewMoved && !animationState.animating);
    if (notify && !this.#inResizeFrame) {
      this.emit('viewportChange');
    }

    // Tick-tracker animation state — set inside the useMainLayer callback,
    // read by the settled-check below. Declared here so both blocks share
    // the same lexical scope.
    let yTickAnimating = false;
    let timeTickAnimating = false;
    let scaleTickAnimating = false;
    let gridFadeAnimating = false;

    this.#canvasManager.useMainLayer((scope) => {
      const { context, bitmapSize } = scope;
      const chartBitmapWidth = (size.media.width - this.#columnsWidth()) * size.horizontalPixelRatio;
      const chartBitmapHeight = (size.media.height - this.xAxisHeight) * size.verticalPixelRatio;
      const paneLeft = this.#paneBitmapLeft(scope);

      // Clear canvas (background gradient is applied via CSS on the container)
      context.clearRect(0, 0, bitmapSize.width, bitmapSize.height);

      // Everything up to the restore below draws in pane-local coordinates —
      // scales and renderers never see the left-axis offset.
      context.save();
      context.translate(paneLeft, 0);
      context.beginPath();
      // The clip widens by the axis-side fade intrusion so panning content
      // can slide under a right Y-axis column before the mask dissolves it.
      const paneClipWidth = this.#paneClipWidth(scope, chartBitmapWidth);
      context.rect(0, 0, paneClipWidth, chartBitmapHeight);
      context.clip();
      // Series read their data out to the clip edge, not just one point past the pane.
      const intrusion = (paneClipWidth - chartBitmapWidth) / size.horizontalPixelRatio;
      this.timeScale.setOverscan({ left: 0, right: intrusion });

      // Diff current tick sets against the previous frame's and route the
      // entering / exiting tick values through the engine. The engine's
      // tickFade slot owns the 0→1 / 1→0 opacity ease; the tracker is now
      // a passive holder of the current set (plus the previous, for the
      // diff). Each surface that reads ticks (canvas grid, DOM axis
      // labels) sources opacity from `state.tickOpacity` via the same
      // snapshot helper so they animate in lockstep frame-for-frame.
      // Tick trackers diff internally against the next tick set and start the
      // appropriate fade animators; `renderMain` advances them once per frame
      // via the `.tick(now)` calls below so they tween in lockstep with the rest
      // of the chart's animation.
      this.yScale.tickTracker.setCurrentTicks(this.yScale.niceTickValues());
      this.timeScale.tickTracker.setCurrentTicks(this.timeScale.niceTickValues(this.#dataInterval).ticks);
      this.yScale.tickTracker.tick(now);
      this.timeScale.tickTracker.tick(now);
      // Named scales draw no grid, but their DOM axis labels fade off these trackers.
      for (const slot of this.#scales.values()) {
        const tracker = slot.yScale.tickTracker;
        tracker.setCurrentTicks(slot.yScale.niceTickValues());
        if (tracker.tick(now)) scaleTickAnimating = true;
      }
      const yTickSnap = this.yScale.tickTracker.snapshot();
      const timeTickSnap = this.timeScale.tickTracker.snapshot();
      yTickAnimating = yTickSnap.isAnimating;
      timeTickAnimating = timeTickSnap.isAnimating;
      // DOM axis components (TimeAxis, YAxis) re-render off `tickFrame`.
      // Emit on every animating frame — both tick-tracker fades and the
      // engine's X / Y slides count. Without the engine clause, an X-only
      // streaming slide between tick boundaries would emit nothing and
      // labels would hold the slide-start `timeToX(time)` value while the
      // canvas glides past them, then snap forward on the next event.
      const tickFadeRunning = yTickSnap.isAnimating || timeTickSnap.isAnimating || scaleTickAnimating;
      const tickFadeSettled = this.#tickFadeRunning && !tickFadeRunning;
      this.#tickFadeRunning = tickFadeRunning;
      if (tickFadeRunning || tickFadeSettled || animationState.animating || bandsSliding) {
        this.emit('tickFrame');
      }

      // Wait for ticks to exist: a dataset landing after mount would otherwise
      // burn the ramp on empty frames and arrive already opaque. Hiding needs
      // no gate. Retarget before the tick so a same-frame `setGrid` lands now.
      const gridTarget = this.#grid ? 1 : 0;
      const gridArmed = gridTarget === 0 || yTickSnap.entries.length > 0 || timeTickSnap.entries.length > 0;
      // Only on a real retarget — `prefersReducedMotion` builds a MediaQueryList,
      // too much to spend on every frame just to re-confirm the target.
      if (gridArmed && gridTarget !== this.#gridFade.target) {
        const gridMs = prefersReducedMotion() ? 0 : this.#animationsConfig.axis.gridMs;
        this.#gridFade.setTarget(gridTarget, { now, duration: gridMs });
      }
      gridFadeAnimating = this.#gridFade.tick(now);
      const gridAlpha = this.#gridFade.current;
      // Category ticks sit on band centres, where a vertical gridline would cut through the bars.
      const showVertical = this.#gridLines.vertical && this.#xType !== 'category';
      const gridTimeTicks = showVertical ? timeTickSnap : NO_TICKS;

      const grid: RenderGridArgs = {
        scope,
        timeScale: this.timeScale,
        yScale: this.yScale,
        theme: this.#theme,
        yTicks: this.#gridLines.horizontal ? yTickSnap : NO_TICKS,
        timeTicks: gridTimeTicks,
        alpha: gridAlpha,
      };
      const gridOverhang = this.#gridOverhang(scope, chartBitmapWidth);
      if (gridOverhang === 0) renderGrid(grid);

      // Time-region bands sit between the grid and the series so the data reads
      // on top of the shading.
      this.#drawRegions(scope, chartBitmapWidth, chartBitmapHeight);
      this.#drawHoverBand(scope, chartBitmapHeight);

      const vpad = this.#padding;
      const padding = { top: vpad.top, bottom: vpad.bottom };
      const seriesState = this.#toValueSpace(animationState);
      const perfMon = this.#perfMonitor;
      for (const entry of this.#series) {
        this.#warnScaleMisuse(entry);

        // Renderer-owned per-series alpha drives the show/hide fade. A
        // hidden series with alpha at 0 is fully gone — skip. A hidden
        // series mid-fade still renders at its fading alpha; the
        // `entry.visible` flag exists only to gate Y-range inclusion, not
        // rendering. Renderers without `getAlpha` (pie) fall back to the
        // binary visible flag.
        const alpha = entry.renderer.getAlpha?.() ?? (entry.visible ? 1 : 0);
        if (alpha <= 0) continue;

        const scaleId = this.#scaleIdOf(entry);
        const yScale = this.getYScale(scaleId);
        const renderArgs = {
          scope,
          timeScale: this.timeScale,
          yScale,
          theme: this.#theme,
          // Its own step, so monthly bars keep their width next to a daily line.
          dataInterval: seriesInterval(entry) ?? this.#dataInterval,
          padding,
          headerHeight: this.#headerHeight,
          state: scaleId === undefined ? seriesState : this.#scaleAnimationState(animationState, scaleId),
          seriesId: entry.id,
        };

        const prevAlpha = context.globalAlpha;
        if (alpha < 1) context.globalAlpha = prevAlpha * alpha;

        const previousSink = swapDataNoteSink(entry.renderNoteSink);
        try {
          if (perfMon) {
            const s0 = performance.now();
            entry.renderer.render(renderArgs);
            // Stamp per-series samples with the current frame timestamp so the
            // monitor's time-window trim picks them up in step with the main
            // frame sample recorded at the bottom of this callback.
            perfMon.recordSeries(entry.id, performance.now() - s0, now);
          } else {
            entry.renderer.render(renderArgs);
          }
        } finally {
          swapDataNoteSink(previousSink);
        }

        if (alpha < 1) context.globalAlpha = prevAlpha;
      }

      context.restore();

      // Last passes on the main layer: dissolve everything drawn above into
      // the fade zones. Run outside the pane clip on purpose — the top mask
      // spans the full bitmap width and the axis-side mask reaches into the
      // axis column the clip extension opened up.
      const pane = { left: paneLeft, width: chartBitmapWidth, height: chartBitmapHeight };
      if (gridOverhang === 0) {
        // Before the axis fade, so a tail stub near the right edge melts
        // under the Y-axis column in step with its line above.
        this.#drawGridTails({ scope, pane, timeTicks: gridTimeTicks, alpha: gridAlpha });
        this.#applyAxisFade(scope, chartBitmapWidth, 'left');
        this.#applyAxisFade(scope, chartBitmapWidth, 'right');
      } else {
        // The right ramp runs last so the grid drawn behind melts under a right column too.
        this.#applyAxisFade(scope, chartBitmapWidth, 'left');
        this.#drawGridBehind({ grid, pane, overhang: gridOverhang });
        this.#applyAxisFade(scope, chartBitmapWidth, 'right');
      }
      this.#applyEdgeFade(scope, chartBitmapWidth);
      this.#applyTopFade(scope, chartBitmapHeight);
    });

    // Advance the overlay-intro latch every main frame, not just when an
    // annotation happens to draw — a chart whose first reveal plays with no
    // markers/lines yet must still observe it, or a series added much later
    // (which re-arms the global intro front) would blink the by-then-settled
    // annotations out and sweep them back in.
    this.#overlayIntroFront();
    this.#announceHoleChange();

    // Generic animation poll — any renderer that still needs a frame keeps us going.
    let seriesNeedsAnim = false;
    for (const entry of this.#series) {
      // A hidden, faded-out series isn't rendered, so its tweens never settle.
      const alpha = entry.renderer.getAlpha?.() ?? (entry.visible ? 1 : 0);
      if (alpha <= 0) continue;

      if (entry.renderer.needsAnimation) {
        seriesNeedsAnim = true;
        this.#mainScheduler.markDirty();
        break;
      }
    }

    // This frame moved the animated values snapshots report, or settled them.
    const seriesFrame = seriesNeedsAnim || this.#seriesAnimating;
    this.#seriesAnimating = seriesNeedsAnim;
    if (seriesFrame) {
      this.#seriesFrames++;
      this.emit('seriesFrame');
    }

    // Arm the tick fade trackers only once the entire chart has reached a
    // settled state — viewport animation done, no series entrance animation,
    // and no tracker fades in flight. Until then, tick churn from the initial
    // mount (fitToData, `setVisibleRange` deep-link, streaming pre-roll) all
    // snaps so the user doesn't see a long opening fade.
    // Arm the tick fade trackers the first time the entire chart reaches a
    // settled state — viewport animation done, no series entrance, no
    // tracker fades in flight. Initial mount snaps every transient tick
    // set; from the first quiescent frame on, set changes fade in/out.
    // We never disarm: `niceTickValues` typically returns the same set
    // across consecutive frames once the tick interval is resolved, so
    // streaming + zoom don't churn the tracker — only real set changes do.
    const trackersStillFading = yTickAnimating || timeTickAnimating || scaleTickAnimating;

    // The engine stops calling markDirty on the frame it settles, so a fade
    // outliving it would freeze mid-way. A held category band waits for a frame to go.
    if (trackersStillFading || gridFadeAnimating || this.#leavingCategories.size > 0) {
      this.#mainScheduler.markDirty();
    }

    // Engine `animating` covers both X (engine X slot) and Y (transition);
    // viewport no longer has its own X animator since Phase 2 step 2.
    if (!animationState.animating && !seriesNeedsAnim && !trackersStillFading) {
      // The hysteresis only steadies ticks while the range moves; a new step fades in on the next frame.
      let stepChanged = this.yScale.settle();
      for (const slot of this.#scales.values()) {
        if (slot.yScale.settle()) stepChanged = true;
      }
      if (stepChanged) this.#mainScheduler.markDirty();

      this.yScale.tickTracker.markArmed();
      this.timeScale.tickTracker.markArmed();
      for (const slot of this.#scales.values()) {
        slot.yScale.tickTracker.markArmed();
      }
    }
  }

  /**
   * Erase the main layer's alpha across the top fade zone so content
   * dissolves as it approaches the top edge. `destination-out` multiplies
   * the already-painted pixels by the mask's inverse alpha — an *erase*, not
   * a paint-over — so the container background behind the canvas (solid or
   * CSS gradient) shows through untouched.
   */
  #applyTopFade(scope: BitmapCoordinateSpace, paneBitmapHeight: number): void {
    if (this.#fade.top <= 0) return;

    // Clamp to the pane so an oversized zone (an auto header-sized fade on a
    // short sparkline) can't erase the whole chart.
    const height = Math.min(Math.round(this.#fade.top * scope.verticalPixelRatio), Math.round(paneBitmapHeight));
    if (height < 1) return;

    const { context } = scope;
    context.save();
    context.globalCompositeOperation = 'destination-out';
    context.fillStyle = this.#topFadeGradient(context, height);
    context.fillRect(0, 0, scope.bitmapSize.width, height);
    context.restore();
  }

  /**
   * Run the vertical gridlines a short stub past the pane floor, dissolving
   * to transparent on the way to the time-axis labels — the bottom-edge
   * mirror of the horizontal gridlines melting under the Y-axis column.
   * Drawn outside the pane clip (the stubs live below the pane, where
   * nothing else paints) and faded with the same destination-out ramp the
   * edge masks use, so the taper stays correct over any background.
   */
  #drawGridTails(args: {
    scope: BitmapCoordinateSpace;
    /** Pane rect in canvas bitmap px — `left` is the Y-axis column when it sits on the left. */
    pane: { left: number; width: number; height: number };
    timeTicks: TickTrackerSnapshot;
    /** Layer fade from `#gridFade` — the stubs ride their line's opacity. */
    alpha: number;
  }): void {
    const { scope, pane, timeTicks, alpha } = args;
    // Gate on the flag, not the fade: the taper below owns the whole overrun
    // strip, not just the stubs.
    if ((!this.#grid && alpha <= 0.01) || this.xAxisHeight === 0) return;
    const { context, horizontalPixelRatio, verticalPixelRatio } = scope;
    const start = Math.round(pane.height);
    const height = Math.round(GRID_TAIL_PX * verticalPixelRatio);
    if (height < 1) return;

    const grid = this.#theme.grid;
    context.save();

    context.strokeStyle = grid.color;
    if (grid.style === 'dashed') {
      context.setLineDash([4 * horizontalPixelRatio, 4 * horizontalPixelRatio]);
    } else if (grid.style === 'dotted') {
      context.setLineDash([1 * horizontalPixelRatio, 3 * horizontalPixelRatio]);
    }
    // Continue the dash phase of the full-height line above instead of
    // restarting the pattern at the pane edge.
    context.lineDashOffset = start;

    context.lineWidth = crispLineWidth(horizontalPixelRatio);
    const half = crispCenterOffset(horizontalPixelRatio);

    const paneWidth = Math.round(pane.width);
    for (const { value, opacity } of timeTicks.entries) {
      const faded = opacity * alpha;
      if (faded <= 0.01) continue;

      const localX = Math.round(this.timeScale.timeToBitmapX(value)) + half;
      if (localX < 0 || localX > paneWidth) continue;

      const x = pane.left + localX;
      context.globalAlpha = faded;
      context.beginPath();
      context.moveTo(x, start);
      context.lineTo(x, start + height);
      context.stroke();
    }

    context.restore();

    // Taper the stubs: nothing erased at the pane floor, total at the tip.
    this.#applyTailFade(scope, pane.height);
  }

  /**
   * Erase ramp over the below-pane overrun strip — the gridline tail stubs
   * on the main layer, the crosshair's overrun on the overlay. Nothing
   * erased at the pane floor, total at the strip's bottom edge, so whatever
   * crosses the floor tapers out short of the time-axis labels.
   */
  #applyTailFade(scope: BitmapCoordinateSpace, paneBitmapHeight: number): void {
    if (this.xAxisHeight === 0) return;

    const start = Math.round(paneBitmapHeight);
    const height = Math.round(GRID_TAIL_PX * scope.verticalPixelRatio);
    if (height < 1) return;

    const { context } = scope;
    context.save();
    context.globalCompositeOperation = 'destination-out';
    context.fillStyle = this.#tailFadeGradient({ context, start, height });
    context.fillRect(0, start, scope.bitmapSize.width, height);
    context.restore();
  }

  /**
   * Crosshair hairlines with the same edge melt the main layer runs: the
   * pane clip widens by the axis-side fade intrusion and by a gridline-tail's
   * overrun below the floor, then the shared erase ramps dissolve the
   * overhangs — the vertical line tapers toward the time-axis labels in
   * step with the gridline stubs and the horizontal line rides under the
   * Y-axis column toward its label instead of stopping dead at the pane
   * edge. Erases alpha (destination-out), so it must run while the
   * crosshair is the only content on the layer.
   */
  #drawCrosshair(args: { scope: BitmapCoordinateSpace; chartBitmapWidth: number; chartBitmapHeight: number }): void {
    const pos = this.#crosshairPos;
    if (pos === null) return;

    const { scope, chartBitmapWidth, chartBitmapHeight } = args;
    const { context } = scope;
    const paneLeft = this.#paneBitmapLeft(scope);
    const clipWidth = this.#paneClipWidth(scope, chartBitmapWidth);
    const overhang = this.#gridOverhang(scope, chartBitmapWidth);
    const tail = this.xAxisHeight > 0 ? Math.round(GRID_TAIL_PX * scope.verticalPixelRatio) : 0;

    context.save();
    context.translate(paneLeft, 0);
    context.beginPath();
    context.rect(-overhang, 0, clipWidth + overhang, chartBitmapHeight + tail);
    context.clip();
    renderCrosshair({
      scope,
      bitmapX: crosshairLineX(this, pos) * scope.horizontalPixelRatio - paneLeft,
      bitmapY: pos.mediaY * scope.verticalPixelRatio,
      theme: this.#theme,
      pane: { width: chartBitmapWidth, height: chartBitmapHeight },
      leftOverhang: overhang,
      // A category band highlight already marks the hover; a value line across it is noise.
      horizontal: this.#xType !== 'category',
    });
    context.restore();

    // Under a left column the hairline tapers like a gridline, not like data.
    this.#applyTailFade(scope, chartBitmapHeight);
    if (overhang === 0) {
      this.#applyAxisFade(scope, chartBitmapWidth, 'left');
    } else {
      this.#applyOverhangFade(scope, overhang);
    }
    this.#applyAxisFade(scope, chartBitmapWidth, 'right');
    this.#applyEdgeFade(scope, chartBitmapWidth);
    this.#applyTopFade(scope, chartBitmapHeight);
  }

  /**
   * Horizontal companion to {@link #applyTopFade}: dissolve content that
   * rides under the Y-axis column (the pane clip is widened by the same
   * zone). Same destination-out erase — background-safe over gradients.
   * Runs the full bitmap height so the below-pane gridline tail stubs melt
   * at the edges in step with their lines above.
   */
  #applyAxisFade(scope: BitmapCoordinateSpace, paneBitmapWidth: number, side: EdgeSide): void {
    const zone = this.#axisFadeZone(scope, paneBitmapWidth, side);
    if (zone === null) return;

    const { context } = scope;
    const x = Math.min(zone.inner, zone.outer);
    const width = Math.abs(zone.outer - zone.inner);

    context.save();
    context.globalCompositeOperation = 'destination-out';
    context.fillStyle = this.#axisFadeGradient({ context, side, zone });
    context.fillRect(x, 0, width, scope.bitmapSize.height);
    context.restore();
  }

  /** Dissolve content leaving through a plain canvas edge — the side opposite
   *  the Y axis, or either side on a spatial-only chart — when configured. */
  #applyEdgeFade(scope: BitmapCoordinateSpace, paneBitmapWidth: number): void {
    const { context } = scope;

    for (const side of this.#plainEdgeSides()) {
      const zone = this.#edgeFadeZone({ scope, paneBitmapWidth, side });
      if (zone === null) continue;

      const x = Math.min(zone.edge, zone.inner);
      const width = Math.abs(zone.inner - zone.edge);

      context.save();
      context.globalCompositeOperation = 'destination-out';
      context.fillStyle = this.#edgeFadeGradient({ context, side, zone });
      context.fillRect(x, 0, width, scope.bitmapSize.height);
      context.restore();
    }
  }

  /** Sides whose fade is a plain edge zone rather than the axis-column ramp —
   *  neither the default axis's side nor one a named scale's column holds. */
  #plainEdgeSides(): readonly EdgeSide[] {
    if (this.#isSpatialOnly()) return BOTH_EDGE_SIDES;

    const otherSide = oppositeSide(this.yAxisPosition);
    if (this.getAxisColumnWidth(otherSide) > 0) return NO_EDGE_SIDES;

    return otherSide === 'left' ? LEFT_EDGE_SIDE : RIGHT_EDGE_SIDE;
  }

  /** Bitmap px the gridlines and crosshair run under a left Y-axis column, where
   *  data can't follow (see {@link #axisFadeZone}). `0` without one or with its fade off. */
  #gridOverhang(scope: BitmapCoordinateSpace, paneBitmapWidth: number): number {
    if (this.#axisFadeZone(scope, paneBitmapWidth, 'left') === null) return 0;

    return Math.min(Math.round(AXIS_FADE_END_GAP_PX * scope.horizontalPixelRatio), this.#paneBitmapLeft(scope));
  }

  /** Left-axis grid pass, run after the axis fade: `destination-over` keeps the
   *  gridlines out of the data ramp, then they taper out under the column. */
  #drawGridBehind(args: {
    grid: RenderGridArgs;
    /** Pane rect in canvas bitmap px. */
    pane: { left: number; width: number; height: number };
    overhang: number;
  }): void {
    const { grid, pane, overhang } = args;
    const { scope } = grid;
    const { context } = scope;

    context.save();
    context.globalCompositeOperation = 'destination-over';

    const rightIntrusion = this.#axisFadeZone(scope, pane.width, 'right')?.intrusion ?? 0;
    context.save();
    context.translate(pane.left, 0);
    context.beginPath();
    context.rect(-overhang, 0, pane.width + overhang + rightIntrusion, pane.height);
    context.clip();
    renderGrid({ ...grid, leftOverhang: overhang });
    context.restore();

    this.#drawGridTails({ scope, pane, timeTicks: grid.timeTicks, alpha: grid.alpha ?? 1 });
    context.restore();

    this.#applyOverhangFade(scope, overhang);
  }

  /** Erase the {@link #gridOverhang} strip: none at the pane edge, total at its outer end. */
  #applyOverhangFade(scope: BitmapCoordinateSpace, overhang: number): void {
    const end = this.#paneBitmapLeft(scope);
    const start = end - overhang;
    const { context } = scope;

    context.save();
    context.globalCompositeOperation = 'destination-out';
    context.fillStyle = this.#overhangFadeGradient({ context, start, end });
    context.fillRect(start, 0, overhang, scope.bitmapSize.height);
    context.restore();
  }

  /** Canvas bitmap x of the pane's left edge — whole device pixels, so the
   *  translated pane keeps crisp strokes. */
  #paneBitmapLeft(scope: BitmapCoordinateSpace): number {
    return Math.round(this.plotLeft * scope.horizontalPixelRatio);
  }

  /** Pane-local width of the pane clip: the pane plus the right fade
   *  intrusion, so content can slide under a right Y-axis column before the
   *  mask dissolves it. */
  #paneClipWidth(scope: BitmapCoordinateSpace, paneBitmapWidth: number): number {
    const intrusion = this.#axisFadeZone(scope, paneBitmapWidth, 'right')?.intrusion ?? 0;

    return paneBitmapWidth + intrusion;
  }

  /**
   * Bitmap geometry of the fade zone under the Y-axis column on `side`. On the right the
   * ramp finishes just inside the column — {@link AXIS_FADE_END_GAP_PX} past
   * the pane edge, still short of where the label glyphs start — so content
   * is fully erased before it can cross any axis text; everything wider
   * spills back into the pane as the soft lead-in. On the left it finishes
   * at the pane edge. Erasing starts at `inner` and is total at `outer`;
   * `intrusion` is what the pane clip extends by (content past the ramp is
   * total-erased anyway). `null` when no column sits on `side`, its fade
   * is `0`, or the chart is spatial-only.
   */
  #axisFadeZone(
    scope: BitmapCoordinateSpace,
    paneBitmapWidth: number,
    side: EdgeSide,
  ): { inner: number; outer: number; intrusion: number } | null {
    // Even under an explicitly sized column: both sides are plain edge zones there.
    if (this.#isSpatialOnly()) return null;

    const onLeft = side === 'left';
    const bitmapWidth = scope.bitmapSize.width;
    const paneLeft = this.#paneBitmapLeft(scope);
    const column = onLeft ? paneLeft : Math.max(0, Math.round(bitmapWidth - paneLeft - paneBitmapWidth));
    if (column === 0) return null;

    const hpr = scope.horizontalPixelRatio;
    const endGap = Math.round(AXIS_FADE_END_GAP_PX * hpr);
    const leadIn = Math.round(AXIS_FADE_LEAD_IN_PX * hpr);
    // Data scrolls out through the left edge and renderers draw only one point
    // past it, so nothing can slide under a left column: no intrusion there.
    const intrusion = onLeft ? 0 : Math.min(endGap, column);
    const autoWidth = onLeft ? endGap + leadIn : intrusion + leadIn;
    const configured = onLeft ? this.#fade.left : this.#fade.right;
    // The auto ramp melts data scrolling out under the column; category bands and a view held on a focus cannot scroll.
    const cannotScroll = this.#xType === 'category' || this.#xFocus() !== null;
    if (configured === null && cannotScroll) return null;

    const total = configured === null ? autoWidth : Math.round(configured * hpr);
    if (total < 1) return null;

    if (onLeft) {
      const outer = column;
      const width = Math.min(total, bitmapWidth - outer);

      return { inner: outer + width, outer, intrusion };
    }

    const outer = paneLeft + paneBitmapWidth + intrusion;
    const width = Math.min(total, outer);

    return { inner: outer - width, outer, intrusion };
  }

  /** Bitmap geometry of a plain fade at the `side` canvas edge — total erase
   *  at `edge`, none at `inner`. Off unless that side's fade is configured. */
  #edgeFadeZone(args: {
    scope: BitmapCoordinateSpace;
    paneBitmapWidth: number;
    side: EdgeSide;
  }): { edge: number; inner: number } | null {
    const { scope, paneBitmapWidth, side } = args;
    const configured = this.#fade[side];
    if (configured === null) return null;

    const width = Math.min(Math.round(configured * scope.horizontalPixelRatio), Math.round(paneBitmapWidth));
    if (width < 1) return null;

    if (side === 'right') {
      const edge = scope.bitmapSize.width;

      return { edge, inner: edge - width };
    }

    return { edge: 0, inner: width };
  }

  /** Memoized mask gradient — rebuilt only when the bitmap zone height
   *  changes (resize, DPR change, `setFade`). Ease-out ramp (`1 - t²`):
   *  near-total erasure across the upper half keeps a floating header
   *  legible, then a soft tail into full opacity at the zone's bottom. */
  #topFadeGradient(context: CanvasRenderingContext2D, height: number): CanvasGradient {
    const cached = this.#fadeGradientCache.top;
    if (cached !== null && cached.height === height) return cached.gradient;

    const gradient = context.createLinearGradient(0, 0, 0, height);
    for (let i = 0; i <= 4; i++) {
      const t = i / 4;
      gradient.addColorStop(t, `rgba(0, 0, 0, ${1 - t * t})`);
    }
    this.#fadeGradientCache.top = { height, gradient };

    return gradient;
  }

  /** Axis-column mask — erase grows from 0 at the ramp's inner start to
   *  total at its outer end on an ease-in (`s³`): zero slope *and* zero
   *  curvature at the entry, so the in-pane lead-in barely dims the newest
   *  candles at rest and the aggressive erasing all happens deep under the
   *  axis column. Nine stops keep the piecewise interpolation smooth across
   *  the zone. */
  #axisFadeGradient(args: {
    context: CanvasRenderingContext2D;
    side: EdgeSide;
    zone: { inner: number; outer: number };
  }): CanvasGradient {
    const { context, side, zone } = args;
    const cached = this.#fadeGradientCache.axis[side];
    if (cached !== null && cached.inner === zone.inner && cached.outer === zone.outer) return cached.gradient;

    const gradient = context.createLinearGradient(zone.inner, 0, zone.outer, 0);
    for (let i = 0; i <= 8; i++) {
      const s = i / 8;
      gradient.addColorStop(s, `rgba(0, 0, 0, ${s * s * s})`);
    }
    this.#fadeGradientCache.axis[side] = { inner: zone.inner, outer: zone.outer, gradient };

    return gradient;
  }

  /** Erase ramp for the gridline tail stubs — nothing erased at the pane
   *  floor, total at the stub tip, ease-in (`t²`) so a stub holds strength
   *  briefly before melting away short of the label glyphs. */
  #tailFadeGradient(zone: { context: CanvasRenderingContext2D; start: number; height: number }): CanvasGradient {
    const cached = this.#fadeGradientCache.tail;
    if (cached !== null && cached.start === zone.start && cached.height === zone.height) return cached.gradient;

    const gradient = zone.context.createLinearGradient(0, zone.start, 0, zone.start + zone.height);
    for (let i = 0; i <= 4; i++) {
      const t = i / 4;
      gradient.addColorStop(t, `rgba(0, 0, 0, ${t * t})`);
    }
    this.#fadeGradientCache.tail = { start: zone.start, height: zone.height, gradient };

    return gradient;
  }

  /** Gridline overhang ramp — ease-in (`t²`) like the tail stubs. */
  #overhangFadeGradient(zone: { context: CanvasRenderingContext2D; start: number; end: number }): CanvasGradient {
    const cached = this.#fadeGradientCache.overhang;
    if (cached !== null && cached.start === zone.start && cached.end === zone.end) return cached.gradient;

    const gradient = zone.context.createLinearGradient(zone.end, 0, zone.start, 0);
    for (let i = 0; i <= 4; i++) {
      const t = i / 4;
      gradient.addColorStop(t, `rgba(0, 0, 0, ${t * t})`);
    }
    this.#fadeGradientCache.overhang = { start: zone.start, end: zone.end, gradient };

    return gradient;
  }

  /** Opposite-edge mask — mirror of the top ramp: total erase at the
   *  canvas edge, fully opaque at the zone's inner boundary. */
  #edgeFadeGradient(args: {
    context: CanvasRenderingContext2D;
    side: EdgeSide;
    zone: { edge: number; inner: number };
  }): CanvasGradient {
    const { context, side, zone } = args;
    const cached = this.#fadeGradientCache.edge[side];
    if (cached !== null && cached.edge === zone.edge && cached.inner === zone.inner) return cached.gradient;

    const gradient = context.createLinearGradient(zone.edge, 0, zone.inner, 0);
    for (let i = 0; i <= 4; i++) {
      const t = i / 4;
      gradient.addColorStop(t, `rgba(0, 0, 0, ${1 - t * t})`);
    }
    this.#fadeGradientCache.edge[side] = { edge: zone.edge, inner: zone.inner, gradient };

    return gradient;
  }

  /**
   * Paint a full frame: the main layer, then the overlay synchronously on
   * top so both land in the same browser paint. The overlay scheduler's
   * queued frame (a crosshair move, the pulse re-arm from the previous
   * frame) is consumed first — the synchronous paint below replaces it, so
   * the overlay is no longer cleared + repainted twice in the same frame.
   * `markDirty` calls made *during* `renderOverlay` (pulse, edge spinner)
   * land after the consume and re-arm cleanly for the next frame.
   */
  #renderFrame(timestamp?: number): void {
    this.#syncPerfHudInsets();
    this.#measuredRender('main', timestamp, () => this.renderMain(timestamp));

    this.#overlayScheduler.consume();
    this.#measuredRender('overlay', timestamp, () => this.renderOverlay(timestamp));
  }

  // Every layout change repaints, so the frame is where the HUD learns of a new column width.
  #syncPerfHudInsets(): void {
    const hud = this.#perfHud;
    if (hud?.setPlotInsets === undefined) return;

    const insets = { left: this.getAxisColumnWidth('left'), right: this.getAxisColumnWidth('right') };
    const sent = this.#perfHudInsets;
    const unchanged = sent !== null && insets.left === sent.left && insets.right === sent.right;
    if (unchanged) return;

    this.#perfHudInsets = insets;
    hud.setPlotInsets(insets);
  }

  /** Run a layer's paint, booking duration + draw calls to the perf monitor
   *  when one is attached — keeps overlay time out of the `main` samples. */
  #measuredRender(layer: 'main' | 'overlay', timestamp: number | undefined, render: () => void): void {
    const monitor = this.#perfMonitor;
    if (!monitor) {
      render();

      return;
    }

    monitor.resetDrawCalls(layer, timestamp);
    const t0 = performance.now();
    render();
    monitor.recordFrame(layer, performance.now() - t0, timestamp ?? t0);
  }

  /** Cheap overlay: crosshair, nearest-point dots, pulse animation, edge indicator. */
  private renderOverlay(_timestamp?: number): void {
    const size = this.#canvasManager.size;
    if (size.media.width === 0 || size.media.height === 0) return;

    // Determine whether any renderer wants a persistent overlay tick (e.g. line pulse).
    let overlayAnimates = false;
    for (const entry of this.#series) {
      if (entry.visible && entry.renderer.overlayNeedsAnimation) {
        overlayAnimates = true;
        break;
      }
    }

    // A pulsing marker keeps the overlay ticking just like a line pulse.
    if (this.#markers.some((m) => m.pulse)) overlayAnimates = true;

    // The loading-state edge indicator animates a spinner; an exit fade keeps
    // painting the last `loading` frame at decreasing alpha. Both need the
    // overlay ticking. A side whose placeholder snapshot was handed to a
    // morph reveal reads as `idle` even while the host still says `loading`
    // — the reveal owns those pixels until the host catches up.
    const effectiveEdgeStates: Record<EdgeSide, EdgeState> = {
      left: this.#edgeHandoff.left && this.#edgeStates.left === 'loading' ? 'idle' : this.#edgeStates.left,
      right: this.#edgeHandoff.right && this.#edgeStates.right === 'loading' ? 'idle' : this.#edgeStates.right,
    };
    const edgeExitFades: Record<EdgeSide, number | null> = {
      left: this.#edgeExitFadeAlpha('left'),
      right: this.#edgeExitFadeAlpha('right'),
    };
    const edgeFading = edgeExitFades.left !== null || edgeExitFades.right !== null;
    const edgeAnimates =
      effectiveEdgeStates.left === 'loading' || effectiveEdgeStates.right === 'loading' || edgeFading;
    // Any non-idle edge needs a single redraw; only `loading` needs continuous frames.
    const edgeVisible = effectiveEdgeStates.left !== 'idle' || effectiveEdgeStates.right !== 'idle' || edgeFading;

    // Skip the full-bitmap clear when the overlay is empty AND was already
    // empty last pass — only the painted→empty transition (e.g. mouseleave
    // erasing a stale crosshair) needs one erasing clear.
    // The pass right after the crosshair leaves still reaches the series overlays, with
    // `crosshair: null`, so a hover ease (the depth glow) can start fading out.
    const crosshairJustLeft = this.#crosshairPos === null && this.#overlayHadCrosshair;
    this.#overlayHadCrosshair = this.#crosshairPos !== null;

    const persistentContent = edgeVisible || this.#markers.length > 0 || this.#lines.length > 0;
    const hasContent = Boolean(this.#crosshairPos) || crosshairJustLeft || overlayAnimates || persistentContent;
    if (!hasContent && !this.#overlayHasContent) return;

    this.#overlayHasContent = hasContent;

    this.#canvasManager.useOverlayLayer((scope) => {
      // useOverlayLayer already cleared the bitmap — an empty overlay stops
      // here with the stale content erased.
      if (!hasContent) return;

      const chartBitmapWidth = (size.media.width - this.#columnsWidth()) * size.horizontalPixelRatio;
      const chartBitmapHeight = (size.media.height - this.xAxisHeight) * size.verticalPixelRatio;

      // Base crosshair lines under every other overlay element. Skip when the
      // only visible series is pie — crosshair hairlines read as time/price
      // coordinates, which have no meaning on a pie and would just obscure
      // the disk. Must paint while the layer is otherwise empty: the melt
      // masks inside erase every pixel already on the layer.
      const crosshairShown = this.#crosshairShown();
      if (this.#crosshairPos && crosshairShown && this.#hasTimeSeries()) {
        this.#drawCrosshair({ scope, chartBitmapWidth, chartBitmapHeight });
      }

      // Series overlays ride their series under a right Y-axis column, so they share its clip.
      const paneClipWidth = this.#paneClipWidth(scope, chartBitmapWidth);
      const edgeStrip = paneClipWidth > chartBitmapWidth ? { start: chartBitmapWidth, end: paneClipWidth } : null;
      scope.context.save();
      scope.context.translate(this.#paneBitmapLeft(scope), 0);
      scope.context.beginPath();
      scope.context.rect(0, 0, paneClipWidth, chartBitmapHeight);
      scope.context.clip();

      // Dispatch to each renderer's overlay hook — crosshair dots, pulses, etc.
      const ovpad = this.#padding;
      const overlayPadding = { top: ovpad.top, bottom: ovpad.bottom };
      const overlayState = this.getAnimationState();
      // A hovered marker has its own halo: the dots of other series next to it are noise.
      const markerHovered = this.#markerHovered();
      for (const entry of this.#series) {
        if (!entry.visible) continue;

        const scaleId = this.#scaleIdOf(entry);
        const dotsHidden = markerHovered && entry.renderer.getHoveredData === undefined;
        entry.renderer.drawOverlay?.({
          scope,
          timeScale: this.timeScale,
          yScale: this.getYScale(scaleId),
          theme: this.#theme,
          // Overlays only snap the crosshair dots with it.
          dataInterval: this.#snapInterval(),
          padding: overlayPadding,
          crosshair: this.#crosshairPos,
          crosshairDots: crosshairShown && !dotsHidden,
          edgeStrip,
          state: scaleId === undefined ? overlayState : this.#scaleAnimationState(overlayState, scaleId),
          seriesId: entry.id,
        });
        // A hover ease starts inside `drawOverlay`, after the check above.
        if (entry.renderer.overlayNeedsAnimation) overlayAnimates = true;
      }

      scope.context.restore();

      // Lines, markers and edge indicators stay inside the pane.
      scope.context.save();
      scope.context.translate(this.#paneBitmapLeft(scope), 0);
      scope.context.beginPath();
      scope.context.rect(0, 0, chartBitmapWidth, chartBitmapHeight);
      scope.context.clip();

      // Reference lines (thresholds / event boundaries): above series overlays,
      // below point markers so an event dot reads on top of its own line.
      this.#drawLines(scope, chartBitmapWidth, chartBitmapHeight);

      // Point annotations (event markers): above series overlays, below edge indicators.
      this.#drawMarkers(scope, chartBitmapWidth, chartBitmapHeight);

      // Edge indicators last — they paint over any series overlay that happened
      // to land in the overshoot area.
      if (edgeVisible) {
        drawEdgeIndicators({
          scope,
          chartMediaWidth: size.media.width - this.#columnsWidth(),
          chartMediaHeight: size.media.height - this.xAxisHeight,
          timeScale: this.timeScale,
          theme: this.#theme,
          edgeStates: effectiveEdgeStates,
          edgeExitFades,
          edgeIndicatorFns: this.#edgeIndicatorFns,
          resolveBoundary: (side) => resolveEdgeBoundary(side, this.#edgeBoundaries[side], this.getDataBounds()),
          resolveEdgeAnchor: (side, boundaryTime) => this.#resolveEdgeAnchor(side, boundaryTime),
          resolveEdgeBarSpacing: () => this.#resolveEdgeBarSpacing(),
          reportPlaceholders: (side, bars) => {
            this.#edgePlaceholders[side] = { bars, at: performance.now() };
          },
        });
      }

      scope.context.restore();
    });

    // The leave pass paints only what animates; with nothing animating the layer is already blank.
    if (crosshairJustLeft && !overlayAnimates && !persistentContent) this.#overlayHasContent = false;

    // Keep overlay animating while any renderer still requests it and its animated
    // content is within the visible time range. Renderers that don't expose
    // hasOverlayContentInRange fall back to "assume visible".
    if (overlayAnimates) {
      const { from, to } = this.timeScale.getRange();
      let visibleLast = false;
      for (const entry of this.#series) {
        if (!entry.visible || !entry.renderer.overlayNeedsAnimation) continue;
        if (entry.renderer.hasOverlayContentInRange?.(from, to) ?? true) {
          visibleLast = true;
          break;
        }
      }

      // A pulsing marker within the visible window keeps the tick alive too.
      if (!visibleLast) {
        for (const marker of this.#markers) {
          if (marker.pulse && marker.time >= from && marker.time <= to) {
            visibleLast = true;
            break;
          }
        }
      }

      if (visibleLast) this.#overlayScheduler.markDirty();
    }

    // Spinner needs a frame cadence of its own, independent of series overlays.
    if (edgeAnimates) this.#overlayScheduler.markDirty();
  }
}
