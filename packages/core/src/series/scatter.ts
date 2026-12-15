import { Animator } from '../animation/animator';
import { easeOutBack, easeOutCubic } from '../animation/easing';
import { IntroWave } from '../animation/intro-wave';
import { prefersReducedMotion } from '../animation/reduced-motion';
import { ScalarSpring } from '../animation/scalar-spring';
import { ScatterStore } from '../data/scatter-store';
import type { ValueStats } from '../data/store';
import type { XScale } from '../scales/x-scale';
import type { YScale } from '../scales/y-scale';
import type { ChartTheme } from '../theme/types';
import type {
  ScatterCluster,
  ScatterPoint,
  ScatterPointInput,
  ScatterSeriesOptions,
  ScatterShape,
  TimePoint,
  ValueColor,
  YScaleTransform,
} from '../types';
import { resolveColor } from '../utils/color';
import { lerp } from '../utils/math';
import { normalizeTime, sliceSample } from '../utils/time';
import type { SeriesDefinition } from './definition';
import { type ClusterInput, type ClusterResult, ClusterScratch, clusterMarkers } from './scatter-cluster';
import {
  type CacheTransform,
  type CacheView,
  PATH_CACHE_CHUNKS,
  PATH_CACHE_MARGIN,
  PATH_CACHE_MIN_MARKERS,
  type PathBatch,
  PathBatches,
  type PathCache,
  anchorsOf,
  batchKey,
  cacheTransform,
  chunksOf,
  mergeChunks,
  pathCacheSupported,
  rankBatches,
  sameRanks,
  sortByRank,
} from './scatter-paths';
import type {
  HoverInfo,
  HoverLookupOptions,
  SeriesRenderContext,
  TimeSeriesRenderer,
  ValueRangeOptions,
} from './types';

interface ResolvedScatterOptions {
  /** The theme's default color; `color` and a `data` color override it. */
  themeColor: string;
  color: string | undefined;
  radius: number | { min: number; max: number };
  maxSize: number | undefined;
  shape: ScatterShape;
  fillOpacity: number;
  strokeWidth: number;
  strokeColor: string | undefined;
  entryMs: number;
  introMs: number;
  smoothMs: number;
  clusterMs: number;
  cluster: boolean;
  clusterKey: ((point: ScatterPoint) => string) | undefined;
}

/** Caller-facing option input — the public surface plus the theme color the definition injects. */
type ScatterOptionsInput = Partial<ScatterSeriesOptions> & { themeColor?: string };

const DEFAULT_OPTIONS: ResolvedScatterOptions = {
  themeColor: '#888',
  color: undefined,
  radius: { min: 3, max: 16 },
  maxSize: undefined,
  shape: 'circle',
  fillOpacity: 0.3,
  strokeWidth: 1,
  strokeColor: undefined,
  entryMs: 300,
  introMs: 500,
  smoothMs: 250,
  clusterMs: 300,
  cluster: true,
  clusterKey: undefined,
};

/** A small marker is still easy to hover: the hit area is at least this radius, in CSS px. */
const MIN_HIT_RADIUS = 5;

/** The hovered marker's halo, in CSS px past its radius. */
const HOVER_HALO = 4;

/** The hovered marker keeps the hover this far past its hit area, in CSS px: in a dense cloud, each px of movement would hit a new one. */
const HOVER_STICK = 4;
/** At least the peak of `easeOutBack` (about 1.062): an entering marker draws this much past its radius. */
const ENTRY_OVERSHOOT = 1.07;

/** A cached intro rounds the radius to this many steps: fewer show as bands on small dots, where a step is a large share of the area. */
const MIN_INTRO_LEVELS = 16;
/** Large bubbles take more steps, one per bitmap px, up to this many. */
const MAX_INTRO_LEVELS = 32;
/** The cached intro draws a marker at most this far, in bitmap px, from its outline in the direct draw. */
const MAX_INTRO_ERROR = 1;
/** Intro paths split each cache chunk into this many strips: a band fills its strips whole, so a narrow strip costs less. */
const INTRO_STRIPS_PER_CHUNK = 4;
const INTRO_STRIPS = PATH_CACHE_CHUNKS * INTRO_STRIPS_PER_CHUNK;

/** A cluster smaller than this radius, in CSS px, has no count inside. */
const MIN_COUNT_RADIUS = 8;
const MIN_COUNT_FONT = 9;
const MAX_COUNT_FONT = 12;

const TAU = Math.PI * 2;

// Equal-area factors: each shape covers the area of a circle of radius r.
const SQUARE_HALF = Math.sqrt(Math.PI) / 2;
const DIAMOND_HALF = Math.sqrt(Math.PI / 2);
const TRIANGLE_SIDE = Math.sqrt((4 * Math.PI) / Math.sqrt(3));
const TRIANGLE_HEIGHT = (TRIANGLE_SIDE * Math.sqrt(3)) / 2;
/** How far a marker of any shape draws left or right of its center, as a share of `r`: the triangle corner. */
const MAX_HALF_WIDTH = Math.max(1, SQUARE_HALF, DIAMOND_HALF, TRIANGLE_SIDE / 2);

/** One draw batch: every marker of one color and shape, as flat `x, y, r` triples in bitmap px. */
interface Batch {
  color: string;
  shape: ScatterShape;
  coords: number[];
}

/** A marker drawn on its own because its entrance alpha differs from the batch. */
interface FadingMarker {
  color: string;
  shape: ScatterShape;
  x: number;
  y: number;
  r: number;
  alpha: number;
}

/** The live ease of the last point after an `updateLastPoint`. */
interface LastChase {
  point: ScatterPoint;
  value: ScalarSpring;
  size: ScalarSpring;
}

/** The markers in view at one view, with their clusters. Item arrays are parallel; `r` is unanimated. */
interface Layout {
  key: string;
  dataVersion: number;
  optionsVersion: number;
  pixelRatio: number;
  length: number;
  /** Store index of each item. */
  index: Int32Array;
  x: Float64Array;
  y: Float64Array;
  r: Float64Array;
  color: string[];
  shape: ScatterShape[];
  /** `null` with clustering off: each item is its own marker. */
  clusters: ClusterResult | null;
  /** The data-space position of each cluster root. */
  rootTime: Float64Array;
  rootValue: Float64Array;
}

/** One marker on screen: a lone point or a cluster. `seed` is the item index of its largest point. */
interface LayoutMarker {
  seed: number;
  x: number;
  y: number;
  r: number;
}

interface CountLabel {
  x: number;
  y: number;
  r: number;
  /** The count shown: between two integers while it counts. */
  count: number;
  color: string;
  alpha: number;
}

interface HoverTarget {
  /** The point the pointer hit: the cluster's largest point. */
  seed: ScatterPoint;
  members: readonly ScatterPoint[];
  data: ScatterPoint | ScatterCluster;
  /** The layout the members come from: an unchanged layout keeps them. */
  layout: Layout | null;
}

/** The best hit, and the hovered marker's index while the pointer stays near it; `-1` for none. */
interface HitResult {
  best: number;
  sticky: number;
}

/** The scales a layout is built against, with the pixel ratios of the series pane. */
interface View {
  timeScale: XScale;
  yScale: YScale;
  pixelRatio: number;
  yPixelRatio: number;
}

/** A marker in data space, with its radius in CSS px. */
interface ShownMarker {
  time: number;
  value: number;
  r: number;
}

/** A marker flying from where its points drew before a re-cluster. */
interface ClusterMove extends ShownMarker {
  start: number;
}

/** A cluster count that counts from the count shown before a re-cluster. */
interface CountMove {
  from: number;
  start: number;
}

/** An old marker that folded into a cluster: it flies there and fades. */
interface FoldGhost {
  from: ShownMarker;
  /** The count it showed, `1` for a lone marker. */
  count: number;
  to: { time: number; value: number };
  color: string;
  shape: ScatterShape;
  start: number;
}

/** Zoom levels are this factor apart in px per unit. */
const LOG_LEVEL_STEP = Math.log(Math.SQRT2);

/** The level moves once the scale is this many steps away from it: a scale near a step edge does not flap. */
const LEVEL_HYSTERESIS = 0.75;

/** A rolled count moves this share of its font size as it leaves or enters. */
const COUNT_ROLL = 0.7;

function pxPerTime(timeScale: XScale): number {
  const { from, to } = timeScale.getRange();
  if (!(to > from)) return 0;

  return (timeScale.timeToBitmapXExact(to) - timeScale.timeToBitmapXExact(from)) / (to - from);
}

/** Bitmap px per unit of the Y scale space: per value on a linear scale, per decade-like unit on a log one. */
function pxPerScaledValue(yScale: YScale): number {
  const { min, max } = yScale.getRange();
  const forward = yScale.getTransform()?.forward ?? ((value: number) => value);
  const span = forward(max) - forward(min);
  if (!(span > 0)) return 0;

  return Math.abs(yScale.valueToBitmapYExact(min) - yScale.valueToBitmapYExact(max)) / span;
}

/** A fold ghost ends at this much less of its radius. */
const GHOST_SHRINK = 0.5;

/** A flight shorter than this share of the marker's radius, with the radius about the same, is not worth showing. */
const MIN_FLIGHT = 0.5;

function barelyMoved(args: { from: ShownMarker; to: { x: number; y: number; r: number }; view: View }): boolean {
  const { from, to, view } = args;
  const dx = view.timeScale.timeToBitmapXExact(from.time) - to.x;
  const dy = view.yScale.valueToBitmapYExact(from.value) - to.y;
  const radiusChange = Math.abs(from.r * view.pixelRatio - to.r);

  return Math.hypot(dx, dy) < to.r * MIN_FLIGHT && radiusChange < to.r * MIN_FLIGHT;
}

/** How the markers of two layouts relate, by the points they share. Indices are cluster roots. */
interface ClusterLinks {
  /** For each new marker, one old marker its points came from, or `-1` for none. */
  sourceOf: Int32Array;
  /** `1` when a new marker's points came from more than one old marker: a fold. */
  mixed: Uint8Array;
  /** For each new marker, the old marker of its largest point, else any old one. */
  primaryOf: Int32Array;
  /** For each old marker, one new marker its points went to, or `-1`. */
  targetOf: Int32Array;
  /** `1` when an old marker's points went to more than one new marker: an unfold. */
  split: Uint8Array;
}

/** Walk the two layouts in store order, both sorted by it, and link their markers through the shared points. */
function linkClusters(args: { previous: Layout; next: Layout }): ClusterLinks {
  const { previous, next } = args;
  const before = previous.clusters;
  const after = next.clusters;
  const nextCount = after?.roots.length ?? 0;
  const previousCount = before?.roots.length ?? 0;
  const links: ClusterLinks = {
    sourceOf: new Int32Array(nextCount).fill(-1),
    mixed: new Uint8Array(nextCount),
    primaryOf: new Int32Array(nextCount).fill(-1),
    targetOf: new Int32Array(previousCount).fill(-1),
    split: new Uint8Array(previousCount),
  };
  if (before === null || after === null) return links;

  let at = 0;
  for (let item = 0; item < next.length; item++) {
    const storeIndex = next.index[item];
    while (at < previous.length && previous.index[at] < storeIndex) {
      at++;
    }

    if (at >= previous.length || previous.index[at] !== storeIndex) continue;

    const p = before.rootOf[at];
    const n = after.rootOf[item];
    if (links.sourceOf[n] < 0) {
      links.sourceOf[n] = p;
    } else if (links.sourceOf[n] !== p) {
      links.mixed[n] = 1;
    }

    if (links.targetOf[p] < 0) {
      links.targetOf[p] = n;
    } else if (links.targetOf[p] !== n) {
      links.split[p] = 1;
    }

    if (after.roots[n].seed === item) links.primaryOf[n] = p;
  }

  for (let n = 0; n < nextCount; n++) {
    if (links.primaryOf[n] < 0) links.primaryOf[n] = links.sourceOf[n];
  }

  return links;
}

function forEachMarker(layout: Layout, visit: (marker: LayoutMarker) => void): void {
  const clusters = layout.clusters;
  if (clusters !== null) {
    for (const root of clusters.roots) {
      visit(root);
    }

    return;
  }

  for (let i = 0; i < layout.length; i++) {
    visit({ seed: i, x: layout.x[i], y: layout.y[i], r: layout.r[i] });
  }
}

function itemOf(layout: Layout, point: ScatterPoint, points: readonly ScatterPoint[]): number {
  for (let i = 0; i < layout.length; i++) {
    if (points[layout.index[i]] === point) return i;
  }

  return -1;
}

/** The points drawn as one marker with `point`, in time order. */
function membersOf(layout: Layout, point: ScatterPoint, points: readonly ScatterPoint[]): ScatterPoint[] {
  const item = itemOf(layout, point, points);
  const clusters = layout.clusters;
  if (item < 0 || clusters === null) return [point];

  const root = clusters.rootOf[item];
  const members: ScatterPoint[] = [];
  for (let i = 0; i < layout.length; i++) {
    if (clusters.rootOf[i] === root) members.push(points[layout.index[i]]);
  }

  return members;
}

function sameMembers(a: readonly ScatterPoint[], b: readonly ScatterPoint[]): boolean {
  if (a.length !== b.length) return false;

  return a.every((point, i) => point === b[i]);
}

/** A point with no value has nothing to read. */
function finiteOrNull(point: ScatterPoint | undefined): ScatterPoint | null {
  if (point === undefined || !Number.isFinite(point.value)) return null;

  return point;
}

/** Where the marker holding `point` draws, or `null` when it is out of view. */
function findMarker(
  layout: Layout,
  point: ScatterPoint,
  points: readonly ScatterPoint[],
): (LayoutMarker & { color: string; shape: ScatterShape; count: number }) | null {
  const item = itemOf(layout, point, points);
  if (item < 0) return null;

  const clusters = layout.clusters;
  const root = clusters === null ? null : clusters.roots[clusters.rootOf[item]];
  if (root === null || root === undefined) {
    const { x, y, r, color, shape } = layout;

    return { seed: item, x: x[item], y: y[item], r: r[item], color: color[item], shape: shape[item], count: 1 };
  }

  return { ...root, color: layout.color[root.seed], shape: layout.shape[root.seed] };
}

interface CountText {
  value: string;
  /** Font size in bitmap px. */
  fontPx: number;
}

/** A count's text box in bitmap px: center and half extents. */
interface CountBox {
  x: number;
  y: number;
  halfWidth: number;
  halfHeight: number;
}

/** Digits are about this wide for their font size, in the UI fonts a theme uses. */
const DIGIT_WIDTH = 0.62;

/** The count text of a cluster, or `null` when the cluster is too small to hold it. */
function countText(args: { label: CountLabel; pixelRatio: number }): CountText | null {
  const { label, pixelRatio } = args;
  const cssRadius = label.r / pixelRatio;
  if (cssRadius < MIN_COUNT_RADIUS) return null;

  const fontSize = Math.min(MAX_COUNT_FONT, Math.max(MIN_COUNT_FONT, cssRadius * 0.75));

  return { value: formatCount(Math.round(label.count)), fontPx: fontSize * pixelRatio };
}

function countBox(args: { label: CountLabel; text: CountText }): CountBox {
  const { label, text } = args;

  return {
    x: label.x,
    y: label.y,
    halfWidth: (text.value.length * text.fontPx * DIGIT_WIDTH) / 2,
    halfHeight: text.fontPx / 2,
  };
}

function boxesOverlap(a: CountBox, b: CountBox): boolean {
  const apartX = Math.abs(a.x - b.x) >= a.halfWidth + b.halfWidth;
  const apartY = Math.abs(a.y - b.y) >= a.halfHeight + b.halfHeight;

  return !apartX && !apartY;
}

/** Cell side of {@link BoxGrid}, in bitmap px: a count label spans one to four cells. */
const BOX_CELL = 64;

/** Accepted count boxes by screen cell, so a new box is tested only against its neighbors. */
class BoxGrid {
  readonly #cells = new Map<number, CountBox[]>();

  overlapsAny(box: CountBox): boolean {
    let hit = false;
    this.#forCells(box, (cell) => {
      const boxes = this.#cells.get(cell);
      if (boxes?.some((other) => boxesOverlap(box, other))) hit = true;
    });

    return hit;
  }

  add(box: CountBox): void {
    this.#forCells(box, (cell) => {
      const boxes = this.#cells.get(cell);
      if (boxes === undefined) {
        this.#cells.set(cell, [box]);

        return;
      }

      boxes.push(box);
    });
  }

  #forCells(box: CountBox, visit: (cell: number) => void): void {
    const fromX = Math.floor((box.x - box.halfWidth) / BOX_CELL);
    const toX = Math.floor((box.x + box.halfWidth) / BOX_CELL);
    const fromY = Math.floor((box.y - box.halfHeight) / BOX_CELL);
    const toY = Math.floor((box.y + box.halfHeight) / BOX_CELL);
    for (let cy = fromY; cy <= toY; cy++) {
      for (let cx = fromX; cx <= toX; cx++) {
        // A unique number per cell; labels near the view keep the cells well inside ±2^15.
        visit((cx + 32_768) * 65_536 + (cy + 32_768));
      }
    }
  }
}

/** `999`, then `1.2K`, `15K`. */
function formatCount(count: number): string {
  if (count < 1000) return String(count);

  const thousands = count / 1000;

  return `${thousands < 10 ? thousands.toFixed(1) : Math.round(thousands)}K`;
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;

  return value;
}

function toTime(value: number | false | undefined, fallback: number): number {
  if (value === false) return 0;
  if (value === undefined) return fallback;

  return Math.max(0, value);
}

function mergeOptions(base: ResolvedScatterOptions, input: ScatterOptionsInput): ResolvedScatterOptions {
  const next: ResolvedScatterOptions = { ...base };

  if (input.themeColor !== undefined) next.themeColor = input.themeColor;
  if ('color' in input) next.color = input.color;
  if ('maxSize' in input) next.maxSize = input.maxSize;
  if (input.shape !== undefined) next.shape = input.shape;
  if (input.fillOpacity !== undefined) next.fillOpacity = clamp01(input.fillOpacity);

  const radius = input.radius;
  if (typeof radius === 'number') {
    next.radius = Math.max(0, radius);
  } else if (radius !== undefined) {
    const previous = typeof base.radius === 'number' ? { min: base.radius, max: base.radius } : base.radius;
    const min = Math.max(0, radius.min ?? previous.min);
    next.radius = { min, max: Math.max(min, radius.max ?? previous.max) };
  }

  const stroke = input.stroke;
  if (stroke !== undefined) {
    if (stroke.width !== undefined) next.strokeWidth = Math.max(0, stroke.width);
    if ('color' in stroke) next.strokeColor = stroke.color;
  }

  if ('entryMs' in input) next.entryMs = toTime(input.entryMs, DEFAULT_OPTIONS.entryMs);
  if ('introMs' in input) next.introMs = toTime(input.introMs, DEFAULT_OPTIONS.introMs);
  if ('smoothMs' in input) next.smoothMs = toTime(input.smoothMs, DEFAULT_OPTIONS.smoothMs);
  if ('clusterMs' in input) next.clusterMs = toTime(input.clusterMs, DEFAULT_OPTIONS.clusterMs);

  const cluster = input.cluster;
  if (cluster !== undefined) {
    next.cluster = cluster !== false;
    next.clusterKey = typeof cluster === 'object' ? cluster.key : undefined;
  }

  return next;
}

/** A stored point with only the fields the input sets; a `null` value becomes `NaN`, a point with no value. */
function toScatterPoint(input: ScatterPointInput): ScatterPoint {
  const point: ScatterPoint = { time: normalizeTime(input.time), value: input.value ?? Number.NaN };
  if (input.size !== undefined) point.size = input.size;
  if (input.color !== undefined) point.color = input.color;
  if (input.shape !== undefined) point.shape = input.shape;
  if (input.label !== undefined) point.label = input.label;

  return point;
}

/** The radius steps of the cached intro for a largest radius in bitmap px. */
function introLevels(radiusPx: number): number {
  return Math.max(MIN_INTRO_LEVELS, Math.min(MAX_INTRO_LEVELS, Math.ceil(radiusPx)));
}

/** The time span of one intro strip: a cache chunk splits into equal strips. */
function stripRange(args: { cache: PathCache; strip: number }): { from: number; to: number } {
  const { cache, strip } = args;
  const { bounds } = cache;
  const width = (bounds[bounds.length - 1] - bounds[0]) / INTRO_STRIPS;

  return { from: bounds[0] + strip * width, to: bounds[0] + (strip + 1) * width };
}

/** Trace one marker outline into the current path; the caller fills the whole batch once. */
function traceMarker(args: { context: CanvasPath; shape: ScatterShape; x: number; y: number; r: number }): void {
  const { context, shape, x, y, r } = args;

  if (shape === 'square') {
    const half = r * SQUARE_HALF;
    context.rect(x - half, y - half, half * 2, half * 2);

    return;
  }

  if (shape === 'diamond') {
    const half = r * DIAMOND_HALF;
    context.moveTo(x, y - half);
    context.lineTo(x + half, y);
    context.lineTo(x, y + half);
    context.lineTo(x - half, y);
    context.closePath();

    return;
  }

  if (shape === 'triangle') {
    // Centered on the centroid, so the marker sits on its value.
    const height = r * TRIANGLE_HEIGHT;
    const half = (r * TRIANGLE_SIDE) / 2;
    context.moveTo(x, y - (height * 2) / 3);
    context.lineTo(x + half, y + height / 3);
    context.lineTo(x - half, y + height / 3);
    context.closePath();

    return;
  }

  context.moveTo(x + r, y);
  context.arc(x, y, r, 0, TAU);
}

/**
 * Scatter (bubble) series on the time axis: one marker per point at
 * `(time, value)`, with a per-point size, color and shape. Several points
 * can share one time. Markers that overlap on screen merge into a cluster
 * with the count inside, per color and shape; a zoom in splits them. Markers
 * draw in batches of one color and shape, so a large set costs one path per
 * batch.
 *
 * Hover works on the marker itself: {@link hitTest} picks the nearest marker
 * under the pointer, and {@link getHoveredData} gives that marker to the
 * tooltip, so it lists the point under the pointer and not the nearest in time.
 */
export class ScatterRenderer implements TimeSeriesRenderer {
  readonly kind = 'scatter' as const;

  #options: ResolvedScatterOptions;
  readonly #store = new ScatterStore();
  /** The color carried in `data` (a `{ color, data }` layer); kept apart so a theme swap leaves it alone. */
  #colorOverride: ValueColor | undefined;

  readonly #alpha = new Animator<number>({ initial: 1, duration: 0, lerp });
  readonly #introWave = new IntroWave();
  /** Entrance start wall-time per appended point. Keyed by the point, as points can share a time. */
  readonly #entries = new Map<ScatterPoint, number>();
  #chase: LastChase | null = null;

  #hovered: HoverTarget | null = null;
  /** The markers and clusters of the last view, shared by render and hit testing. */
  #layout: Layout | null = null;
  /** Buffers of the layout and the clustering, reused across views: only the latest layout is ever read. */
  readonly #scratches = [new ClusterScratch(), new ClusterScratch()] as const;
  #scratchTurn: 0 | 1 = 0;
  /** Markers on their way after a fold or unfold, keyed by the marker's largest point. */
  readonly #moves = new Map<ScatterPoint, ClusterMove>();
  readonly #countMoves = new Map<ScatterPoint, CountMove>();
  #ghosts: FoldGhost[] = [];
  /** The zoom level clusters are built at, per axis: `log√2` of bitmap px per unit. */
  readonly #levels: { x: number | null; y: number | null } = { x: null, y: null };
  #dataVersion = 0;
  #optionsVersion = 0;
  /** Changes with the Y mapping: a linear and a log scale can put both range ends at the same px. */
  #scaleVersion = 0;
  #yTransform: YScaleTransform | null = null;
  /** The scales of the last render, so {@link hitTest} reads the geometry on screen. */
  #geometry: View | null = null;
  /** The `theme.seriesColors` slot of the default color, kept across a theme swap. */
  readonly #paletteIndex: number;

  /** Draw batches, reused across frames so a pan allocates no new arrays. */
  readonly #batches = new Map<string, Batch>();
  readonly #fading: FadingMarker[] = [];
  readonly #ghostMarkers: FadingMarker[] = [];
  readonly #counts: CountLabel[] = [];
  #pathCache: PathCache | null = null;
  /** The bitmap x left of which the cached intro draws its markers; `null` when it does not draw. Picking shares it. */
  #introEdge: number | null = null;
  /** Reused by the lone hit test, so a pointer move allocates no object per point. */
  readonly #hitPlace = { x: 0, y: 0, r: 0 };
  /** Changes with any data change the cached paths cannot follow chunk by chunk. */
  #dataEpoch = 0;
  /** Cached chunks that appends, settled entrances or trims touched: traced again on the next frame. At most one entry per chunk. */
  readonly #dirtyChunks = new Set<number>();

  constructor(options?: ScatterOptionsInput, paletteIndex = 0) {
    this.#options = mergeOptions(DEFAULT_OPTIONS, options ?? {});
    this.#paletteIndex = paletteIndex;
  }

  updateOptions(options: ScatterOptionsInput): void {
    this.#options = mergeOptions(this.#options, options);
    this.#optionsVersion++;
  }

  applyTheme(theme: ChartTheme): void {
    this.updateOptions({ themeColor: themeColor(theme, this.#paletteIndex) });
  }

  // --- Data ingest ----------------------------------------------------------

  setData(data: unknown): void {
    const hadData = this.#store.length > 0;
    const points = ((data ?? []) as ScatterPointInput[]).map(toScatterPoint);

    // First seed only: a bulk re-seed of a live series never replays the intro.
    if (!hadData && points.length > 0) this.#introWave.arm(this.#options.introMs);

    this.#entries.clear();
    this.#chase = null;
    this.#hovered = null;
    this.#dataVersion++;
    this.#dataEpoch++;
    this.#store.setData(points);
  }

  appendPoint(point: unknown): void {
    const next = toScatterPoint(point as ScatterPointInput);
    // An entering point joins the cached paths when it settles.
    if (this.#options.entryMs > 0) {
      this.#entries.set(next, performance.now());
    } else {
      this.#markDirty(next.time, next.time);
    }

    this.#dataVersion++;
    this.#store.insert(next);
  }

  prependPoints(points: unknown[]): void {
    if (points.length === 0) return;

    this.#dataVersion++;
    this.#dataEpoch++;
    this.#store.prepend((points as ScatterPointInput[]).map(toScatterPoint));
  }

  updateLastPoint(point: unknown): void {
    const previous = this.#store.last();
    if (previous === undefined) return;

    const next = toScatterPoint(point as ScatterPointInput);
    const smoothMs = this.#options.smoothMs;
    const eases = smoothMs > 0 && Number.isFinite(previous.value) && Number.isFinite(next.value);
    if (eases) {
      const shown = this.#chase?.point === previous ? this.#chase : null;
      const value = shown?.value ?? new ScalarSpring(previous.value);
      const size = shown?.size ?? new ScalarSpring(previous.size ?? 0);
      value.retarget(next.value, { settleMs: smoothMs });
      size.retarget(next.size ?? 0, { settleMs: smoothMs });
      this.#chase = { point: next, value, size };
    } else {
      this.#chase = null;
    }

    // An entrance still in flight carries over to the replacement.
    const entry = this.#entries.get(previous);
    if (entry !== undefined) {
      this.#entries.delete(previous);
      this.#entries.set(next, entry);
    }

    if (this.#hovered?.seed === previous) this.#hovered = null;
    this.#dataVersion++;
    this.#dataEpoch++;
    this.#store.updateLast(next);
  }

  keepLast(count: number): void {
    const drop = this.#store.length - count;
    if (count < 0 || drop <= 0) return;

    const dropped = this.#store.getAll().slice(0, drop);
    for (const point of dropped) {
      this.#entries.delete(point);
      if (this.#hovered?.seed === point) this.#hovered = null;
    }

    this.#markDirty(dropped[0].time, dropped[drop - 1].time);
    this.#dataVersion++;
    this.#store.trimStart(drop);
  }

  // --- Layer model ----------------------------------------------------------

  getLayerCount(): number {
    return 1;
  }

  setLayerVisible(_index: number, visible: boolean): void {
    this.#store.setVisible(visible);
  }

  isLayerVisible(): boolean {
    return this.#store.isVisible();
  }

  setColorOverrides(overrides: (ValueColor | undefined)[]): void {
    this.#colorOverride = overrides[0];
    this.#optionsVersion++;
  }

  getLayerColors(): string[] {
    const last = this.#store.last();
    const value = last !== undefined && Number.isFinite(last.value) ? last.value : 0;

    return [this.resolvePointColor(0, value)];
  }

  /** The series color at `value`: a `data` color, else `options.color`, else the theme's. */
  resolvePointColor(_layerIndex: number, value: number): string {
    const base = this.#colorOverride ?? this.#options.color ?? this.#options.themeColor;

    return resolveColor(base, value);
  }

  #colorOf(point: ScatterPoint, value: number): string {
    return point.color ?? this.resolvePointColor(0, value);
  }

  // --- Geometry -------------------------------------------------------------

  /** Marker radius in CSS px. `size` maps to an area-proportional radius between `min` and `max`. */
  #radiusOf(size: number | undefined): number {
    const radius = this.#options.radius;
    if (typeof radius === 'number') return radius;
    if (size === undefined || !Number.isFinite(size)) return radius.min;

    const maxSize = this.#options.maxSize ?? this.#store.maxSize;
    if (maxSize <= 0) return radius.min;

    const share = Math.min(1, Math.abs(size) / maxSize);

    return Math.max(radius.min, radius.max * Math.sqrt(share));
  }

  #maxRadius(): number {
    const radius = this.#options.radius;

    return typeof radius === 'number' ? radius : radius.max;
  }

  /** How far past its radius a marker can draw: the overshoot of an entrance. Cull and hit search share it. */
  #overshoot(): number {
    return this.#options.entryMs > 0 ? ENTRY_OVERSHOOT : 1;
  }

  // --- Animation ------------------------------------------------------------

  #tick(now: number): void {
    this.#introWave.tick(now);
    this.#alpha.tick(now);

    const chase = this.#chase;
    if (chase !== null) {
      const valueMoving = chase.value.tick(now);
      const sizeMoving = chase.size.tick(now);
      if (!valueMoving && !sizeMoving) {
        this.#chase = null;
        // The last layout holds the previous frame of the ease, not its end.
        this.#layout = null;
      }
    }

    const entryMs = this.#options.entryMs;
    for (const [point, start] of this.#entries) {
      if (entryMs > 0 && now - start < entryMs) continue;

      this.#entries.delete(point);
      this.#markDirty(point.time, point.time);
    }

    const clusterMs = this.#options.clusterMs;
    for (const [point, move] of this.#moves) {
      if (now - move.start >= clusterMs) this.#moves.delete(point);
    }

    for (const [point, move] of this.#countMoves) {
      if (now - move.start >= clusterMs) this.#countMoves.delete(point);
    }

    if (this.#ghosts.length > 0) this.#ghosts = this.#ghosts.filter((ghost) => now - ghost.start < clusterMs);
  }

  get needsAnimation(): boolean {
    const clusterMoving = this.#moves.size > 0 || this.#countMoves.size > 0 || this.#ghosts.length > 0;

    return (
      this.#introWave.active || this.#alpha.animating || this.#chase !== null || this.#entries.size > 0 || clusterMoving
    );
  }

  getIntroFront(): number {
    return this.#introWave.sweep();
  }

  cancelEntranceAnimations(): void {
    this.#introWave.finish();
    for (const point of this.#entries.keys()) {
      this.#markDirty(point.time, point.time);
    }

    this.#entries.clear();
    this.#moves.clear();
    this.#countMoves.clear();
    this.#ghosts = [];
  }

  setAlpha(target: number, durationMs: number): void {
    this.#alpha.setTarget(target, { duration: durationMs });
  }

  getAlpha(): number {
    return this.#alpha.current;
  }

  // --- Rendering ------------------------------------------------------------

  render(ctx: SeriesRenderContext): void {
    const now = performance.now();
    this.#tick(now);

    const { scope, timeScale, yScale, theme } = ctx;
    const pixelRatio = scope.horizontalPixelRatio;
    const view: View = { timeScale, yScale, pixelRatio, yPixelRatio: scope.verticalPixelRatio };
    this.#geometry = view;

    const transform = yScale.getTransform();
    if (transform !== this.#yTransform) {
      this.#yTransform = transform;
      this.#scaleVersion++;
    }

    if (this.#store.length === 0) return;

    const { context } = scope;
    const baseAlpha = context.globalAlpha;
    const bitmapHeight = scope.bitmapSize.height;
    const frame = { now, bitmapWidth: scope.bitmapSize.width };
    const font = theme.typography.fontFamily;
    context.save();

    if (this.#drawCached({ context, view, frame: { ...frame, bitmapHeight, baseAlpha } })) {
      // Lone markers only: the halo needs no layout.
      this.#drawHovered({
        context,
        layout: null,
        view,
        frame: { ...frame, font, background: theme.background, baseAlpha },
      });

      context.restore();

      return;
    }

    const layout = this.#layoutFor({ view, bitmapHeight, now });
    this.#collect({ layout, view, frame });

    // Fold ghosts go under the markers, entering markers over them.
    this.#drawFading({ context, markers: this.#ghostMarkers, baseAlpha, pixelRatio });
    for (const batch of this.#batches.values()) {
      if (batch.coords.length === 0) continue;

      this.#drawBatch({ context, batch, baseAlpha, pixelRatio });
    }

    this.#drawFading({ context, markers: this.#fading, baseAlpha, pixelRatio });
    this.#drawCounts({ context, font, baseAlpha, pixelRatio });
    this.#drawHovered({ context, layout, view, frame: { ...frame, font, background: theme.background, baseAlpha } });
    context.restore();
  }

  // --- Path cache -----------------------------------------------------------

  /**
   * Draw a large unclustered cloud from paths traced at an earlier view. A
   * pan, a small zoom or a stream tick then costs one fill per batch, and not
   * one trace per marker. Returns `false` when the cloud draws directly.
   */
  #drawCached(args: {
    context: CanvasRenderingContext2D;
    view: View;
    frame: { now: number; bitmapWidth: number; bitmapHeight: number; baseAlpha: number };
  }): boolean {
    const { context, view, frame } = args;
    this.#introEdge = null;
    const directIntro = this.#introWave.active && !this.#introFits({ bitmapWidth: frame.bitmapWidth, view });
    const usable = pathCacheSupported() && !this.#options.cluster && this.#chase === null && !directIntro;
    if (!usable) {
      this.#pathCache = null;
      this.#dirtyChunks.clear();

      return false;
    }

    const range = view.timeScale.getDrawRange();
    const inView = this.#store.indexRange(range.from, range.to);
    if (inView.end - inView.start < PATH_CACHE_MIN_MARKERS) {
      this.#pathCache = null;
      this.#dirtyChunks.clear();

      return false;
    }

    const cacheView: CacheView = { timeScale: view.timeScale, yScale: view.yScale, bitmapHeight: frame.bitmapHeight };
    // The inferred size domain sets every radius; a fixed radius or an explicit `maxSize` does not read it.
    const inferred = typeof this.#options.radius !== 'number' && this.#options.maxSize === undefined;
    const sizeDomain = inferred ? this.#store.maxSize : 0;
    const key = [this.#optionsVersion, this.#scaleVersion, this.#dataEpoch, sizeDomain, view.pixelRatio].join('|');
    const previous = this.#pathCache;
    let transform = previous === null ? null : cacheTransform({ cache: previous, view: cacheView, key });
    if (previous !== null && transform !== null) {
      this.#retraceDirty({ cache: previous, view: cacheView, transform, pixelRatio: view.pixelRatio });
    } else {
      this.#pathCache = this.#tracePaths({ view: cacheView, key, pixelRatio: view.pixelRatio });
      transform = [1, 1, 0, 0];
    }

    this.#dirtyChunks.clear();
    const cache = this.#pathCache;
    if (cache === null) return false;

    if (!this.#introWave.active) {
      cache.levels.clear();
      cache.ranks = null;
    }

    const merged = cache.merged ?? this.#mergeCache(cache);
    const fill = { baseAlpha: frame.baseAlpha, pixelRatio: view.pixelRatio };
    if (this.#introWave.active) {
      this.#fillIntro({
        context,
        cache,
        view: cacheView,
        transform,
        frame: { ...fill, bitmapWidth: frame.bitmapWidth },
      });
    } else {
      this.#fillPaths({ context, batches: merged, transform, frame: fill });
    }

    this.#collectEntering({ view, frame });
    this.#drawFading({ context, markers: this.#fading, baseAlpha: frame.baseAlpha, pixelRatio: view.pixelRatio });

    return true;
  }

  /** Join the chunks again, and keep the intro paths in the order of the new batches. */
  #mergeCache(cache: PathCache): PathBatch[] {
    const merged = mergeChunks(cache.chunks);
    cache.merged = merged;
    const previous = cache.ranks;
    cache.ranks = null;
    if (cache.levels.size === 0) return merged;

    const ranks = rankBatches(merged);
    cache.ranks = ranks;
    // A front trim can change the order: the intro paths follow it.
    if (previous !== null && sameRanks(previous, ranks)) return merged;

    for (const batches of cache.levels.values()) {
      sortByRank({ batches, ranks });
    }

    return merged;
  }

  #markDirty(from: number, to: number): void {
    // With no cache, the next one traces everything: there is nothing to keep.
    const cache = this.#pathCache;
    if (cache === null) return;

    const span = chunksOf({ cache, from, to });
    if (span === null) return;

    for (let index = span[0]; index <= span[1]; index++) {
      this.#dirtyChunks.add(index);
    }
  }

  /** Trace every settled marker of the view and its margins, chunk by chunk. */
  #tracePaths(args: { view: CacheView; key: string; pixelRatio: number }): PathCache | null {
    const { view, key, pixelRatio } = args;
    const anchors = anchorsOf(view);
    if (anchors === null) return null;

    const { bitmapHeight } = view;
    const margin = (anchors.t1 - anchors.t0) * PATH_CACHE_MARGIN;
    const from = anchors.t0 - margin;
    const to = anchors.t1 + margin;

    // A marker centered past the covered area still reaches into it.
    const reachTime = this.#reachTime({ view, pixelRatio });
    const bounds = new Float64Array(PATH_CACHE_CHUNKS + 1);
    const width = (to - from + 2 * reachTime) / PATH_CACHE_CHUNKS;
    for (let i = 0; i <= PATH_CACHE_CHUNKS; i++) {
      bounds[i] = from - reachTime + i * width;
    }

    const cache: PathCache = {
      key,
      anchors,
      from,
      to,
      top: -bitmapHeight * PATH_CACHE_MARGIN,
      bottom: bitmapHeight * (1 + PATH_CACHE_MARGIN),
      bounds,
      chunks: [],
      merged: null,
      ranks: null,
      levels: new Map(),
    };
    for (let index = 0; index < PATH_CACHE_CHUNKS; index++) {
      this.#traceChunk({ cache, index, view, transform: [1, 1, 0, 0], pixelRatio });
    }

    return cache;
  }

  /** Trace again the chunks that data changes touched since the last frame. */
  #retraceDirty(args: { cache: PathCache; view: CacheView; transform: CacheTransform; pixelRatio: number }): void {
    const { cache, view, transform, pixelRatio } = args;
    for (const index of this.#dirtyChunks) {
      this.#traceChunk({ cache, index, view, transform, pixelRatio });
    }

    if (this.#dirtyChunks.size === 0) return;

    cache.merged = null;
    if (cache.levels.size === 0) return;

    // An intro strip also holds the markers that reach into it.
    const reachTime = this.#reachTime({ view, pixelRatio });
    const { bounds } = cache;
    for (const key of cache.levels.keys()) {
      const strip = stripRange({ cache, strip: key % INTRO_STRIPS });
      for (const dirty of this.#dirtyChunks) {
        const overlaps = strip.from - reachTime < bounds[dirty + 1] && strip.to + reachTime > bounds[dirty];
        if (!overlaps) continue;

        cache.levels.delete(key);
        break;
      }
    }
  }

  /** How far a marker draws left or right of its center, as a time span. Half a bitmap px more covers the whole-px strip edges. */
  #reachTime(args: { view: CacheView; pixelRatio: number }): number {
    const { view, pixelRatio } = args;
    const reach = this.#maxRadius() * MAX_HALF_WIDTH + this.#options.strokeWidth + 0.5 / pixelRatio;

    return view.timeScale.pixelDeltaToTimeDelta(reach);
  }

  /**
   * Whether the cached intro stays close to the direct draw. It scales a
   * marker per px column and not at its center, and the wave scale changes
   * by up to 3 per view width.
   */
  #introFits(args: { bitmapWidth: number; view: View }): boolean {
    const { bitmapWidth, view } = args;
    const radius = this.#maxRadius() * view.pixelRatio;
    // A level is off by half a step, and level 1 by up to a step.
    const error = radius * ((3 * radius) / bitmapWidth + 1 / introLevels(radius));

    return error <= MAX_INTRO_ERROR;
  }

  /**
   * Trace the settled markers of one chunk into new paths. Positions map back
   * into the traced space through `transform`, the map from that space to the view.
   */
  #traceChunk(args: {
    cache: PathCache;
    index: number;
    view: CacheView;
    transform: CacheTransform;
    pixelRatio: number;
  }): void {
    const { cache, index, view, transform, pixelRatio } = args;
    const { bounds } = cache;
    const last = index === bounds.length - 2;
    const start = this.#store.indexRange(bounds[index], bounds[index]).start;
    const endRange = this.#store.indexRange(bounds[index + 1], bounds[index + 1]);
    // Half-open chunks, so a point on a bound is traced once; the last chunk keeps its end.
    const end = last ? endRange.end : endRange.start;

    cache.chunks[index] = this.#traceMarkers({ cache, span: { start, end, scale: 1 }, view, transform, pixelRatio });
  }

  /**
   * Trace the settled markers of a store index span, at `scale` of their radius,
   * into the traced space of `cache`.
   */
  #traceMarkers(args: {
    cache: PathCache;
    span: { start: number; end: number; scale: number };
    view: CacheView;
    transform: CacheTransform;
    pixelRatio: number;
  }): PathBatch[] {
    const { cache, span, view, transform, pixelRatio } = args;
    const { start, end, scale } = span;
    const { timeScale, yScale } = view;
    const [sx, sy, tx, ty] = transform;

    const reachPx = (this.#maxRadius() + this.#options.strokeWidth) * pixelRatio;
    const top = cache.top - reachPx;
    const bottom = cache.bottom + reachPx;
    const points = this.#store.getAll();
    const entryFrom = this.#entryFrom();
    const defaultShape = this.#options.shape;
    const optionRadius = this.#options.radius;
    const fixedRadius = typeof optionRadius === 'number' ? optionRadius * pixelRatio : null;
    const seriesColor = this.#colorOverride ?? this.#options.color ?? this.#options.themeColor;
    const flatColor = typeof seriesColor === 'function' ? null : seriesColor;
    const paths = new PathBatches();

    for (let i = start; i < end; i++) {
      const point = points[i];
      // An entering marker draws on its own until it settles.
      if (point.time >= entryFrom && this.#entries.has(point)) continue;

      const value = point.value;
      if (!Number.isFinite(value) || !yScale.isPlottable(value)) continue;

      const r = ((fixedRadius ?? this.#radiusOf(point.size) * pixelRatio) * scale) / sx;
      if (r <= 0) continue;

      const y = (yScale.valueToBitmapYExact(value) - ty) / sy;
      if (y < top || y > bottom) continue;

      const color = point.color ?? flatColor ?? resolveColor(seriesColor, value);
      const shape = point.shape ?? defaultShape;
      const x = (timeScale.timeToBitmapXExact(point.time) - tx) / sx;
      traceMarker({ context: paths.pathFor(color, shape), shape, x, y, r });
    }

    return paths.batches;
  }

  /**
   * Draw the intro wave from cached paths. The radius rounds to one of a few
   * levels, and each level fills its own band of the view, clipped per strip:
   * a fill costs the whole path, so each marker fills about once. Ahead of the
   * wave nothing draws.
   */
  #fillIntro(args: {
    context: CanvasRenderingContext2D;
    cache: PathCache;
    view: CacheView;
    transform: CacheTransform;
    frame: { baseAlpha: number; pixelRatio: number; bitmapWidth: number };
  }): void {
    const { context, cache, view, transform, frame } = args;
    const levels = introLevels(this.#maxRadius() * frame.pixelRatio);
    const width = frame.bitmapWidth;
    // A marker ahead of the front is in the level 1 paths too: its outline must stay out of the clip.
    const outline = (this.#maxRadius() * (MAX_HALF_WIDTH / levels) + this.#options.strokeWidth) * frame.pixelRatio;
    const firstEdge = Math.floor(this.#introWave.positionAt(0) * width - outline);
    this.#introEdge = firstEdge;
    // Markers left of `edgeAt(level)` draw at `level` or above. A whole-px clip edge adds no seam.
    const edgeAt = (level: number): number => {
      if (level === 1) return firstEdge;

      const position = this.#introWave.positionAt((level - 0.5) / levels);

      return Math.min(Math.round(position * width), firstEdge);
    };

    const fill = { transform, frame };
    // Strips tile the view: inside one, a single fill per batch keeps overlaps from adding alpha.
    const edges = this.#stripEdges({ cache, view });
    for (let level = levels; level >= 1; level--) {
      const from = level === levels ? Number.NEGATIVE_INFINITY : edgeAt(level + 1);
      const to = edgeAt(level);
      if (!(to > from)) continue;

      for (let strip = 0; strip < INTRO_STRIPS; strip++) {
        const clip = { from: Math.max(from, edges[strip]), to: Math.min(to, edges[strip + 1]) };
        if (!(clip.to > clip.from)) continue;

        const band = { strip, level, levels };
        const batches = this.#introPaths({ cache, band, view, space: { transform, pixelRatio: frame.pixelRatio } });
        this.#fillClipped({ context, batches, clip, fill });
      }
    }
  }

  /** The view x of each strip bound, on a whole px; the outer two are open. */
  #stripEdges(args: { cache: PathCache; view: CacheView }): Float64Array {
    const { cache, view } = args;
    const edges = new Float64Array(INTRO_STRIPS + 1);
    for (let strip = 1; strip < INTRO_STRIPS; strip++) {
      edges[strip] = Math.round(view.timeScale.timeToBitmapXExact(stripRange({ cache, strip }).from));
    }

    edges[0] = Number.NEGATIVE_INFINITY;
    edges[INTRO_STRIPS] = Number.POSITIVE_INFINITY;

    return edges;
  }

  /** The markers of a strip and those that reach into it, at `level / levels` of their radius. Traced once. */
  #introPaths(args: {
    cache: PathCache;
    band: { strip: number; level: number; levels: number };
    view: CacheView;
    /** The map from the traced space to the view, and the bitmap px per CSS px. */
    space: { transform: CacheTransform; pixelRatio: number };
  }): PathBatch[] {
    const { cache, band, view, space } = args;
    const { transform, pixelRatio } = space;
    const { strip, level, levels } = band;
    const key = level * INTRO_STRIPS + strip;
    const cached = cache.levels.get(key);
    if (cached !== undefined) return cached;

    const range = stripRange({ cache, strip });
    const reachTime = this.#reachTime({ view, pixelRatio });
    const { start, end } = this.#store.indexRange(range.from - reachTime, range.to + reachTime);
    const span = { start, end, scale: level / levels };
    const traced = this.#traceMarkers({ cache, span, view, transform, pixelRatio });

    // The settled cloud's batch order, so colors stack the same in every band.
    cache.ranks ??= rankBatches(cache.merged ?? []);
    sortByRank({ batches: traced, ranks: cache.ranks });
    cache.levels.set(key, traced);

    return traced;
  }

  #fillClipped(args: {
    context: CanvasRenderingContext2D;
    batches: readonly PathBatch[];
    clip: { from: number; to: number };
    fill: { transform: CacheTransform; frame: { baseAlpha: number; pixelRatio: number; bitmapWidth: number } };
  }): void {
    const { context, batches, clip, fill } = args;
    // A band past the view still has to clip at a finite rect.
    const width = fill.frame.bitmapWidth;
    const from = Math.max(clip.from, -width);
    const to = Math.min(clip.to, 2 * width);
    if (!(to > from) || batches.length === 0) return;

    context.save();
    context.beginPath();
    context.rect(from, -1e6, to - from, 2e6);
    context.clip();
    this.#fillPaths({ context, batches, transform: fill.transform, frame: fill.frame });
    context.restore();
  }

  #fillPaths(args: {
    context: CanvasRenderingContext2D;
    batches: readonly PathBatch[];
    transform: CacheTransform;
    frame: { baseAlpha: number; pixelRatio: number };
  }): void {
    const { context, batches, transform, frame } = args;
    const [sx, sy, tx, ty] = transform;
    const { fillOpacity, strokeWidth, strokeColor } = this.#options;

    context.save();
    context.transform(sx, 0, 0, sy, tx, ty);
    for (const batch of batches) {
      context.globalAlpha = frame.baseAlpha * fillOpacity;
      context.fillStyle = batch.color;
      context.fill(batch.path);
      if (strokeWidth <= 0) continue;

      context.globalAlpha = frame.baseAlpha;
      context.strokeStyle = strokeColor ?? batch.color;
      context.lineWidth = strokeWidth * frame.pixelRatio;
      context.stroke(batch.path);
    }

    context.restore();
  }

  /** The markers still entering, which the cached paths leave out. */
  #collectEntering(args: { view: View; frame: { now: number; bitmapWidth: number } }): void {
    const { view, frame } = args;
    const { timeScale, yScale, pixelRatio } = view;
    const entryMs = this.#options.entryMs;
    this.#fading.length = 0;
    if (entryMs <= 0) return;

    for (const point of this.#entries.keys()) {
      const value = point.value;
      if (!Number.isFinite(value) || !yScale.isPlottable(value)) continue;

      const entrance = this.#entrance({ point, now: frame.now });
      if (entrance === null) continue;

      const x = timeScale.timeToBitmapXExact(point.time);
      const scale = this.#drawnScale({ point, x, frame, lone: true, entrance });
      const r = this.#radiusOf(point.size) * pixelRatio * scale;
      if (r <= 0) continue;

      this.#fading.push({
        color: point.color ?? this.resolvePointColor(0, value),
        shape: point.shape ?? this.#options.shape,
        x,
        y: yScale.valueToBitmapYExact(value),
        r,
        alpha: entrance.alpha,
      });
    }
  }

  /** The scale and alpha of a point that enters, or `null` when it does not enter. */
  #entrance(args: { point: ScatterPoint; now: number }): { scale: number; alpha: number } | null {
    const { point, now } = args;
    const entryMs = this.#options.entryMs;
    const start = this.#entries.size > 0 ? this.#entries.get(point) : undefined;
    if (start === undefined || entryMs <= 0) return null;

    const progress = clamp01((now - start) / entryMs);

    return { scale: easeOutBack(progress), alpha: easeOutCubic(progress) };
  }

  /** The earliest time of a point still entering. Entering points are the recent appends. */
  #entryFrom(): number {
    let from = Number.POSITIVE_INFINITY;
    for (const point of this.#entries.keys()) {
      from = Math.min(from, point.time);
    }

    return from;
  }

  /**
   * The markers in view and their clusters for the current scales. Cached: an
   * entrance frame or a second `hitTest` at the same view reuses it.
   */
  #layoutFor(args: { view: View; bitmapHeight: number; now: number }): Layout {
    const { view, bitmapHeight, now } = args;
    const { timeScale, yScale, pixelRatio } = view;
    const range = timeScale.getDrawRange();
    const yRange = yScale.getRange();
    // The bitmap position of one fixed point changes with a resize or a scale mapping.
    const key = [
      range.from,
      range.to,
      timeScale.timeToBitmapXExact(range.to),
      yRange.min,
      yRange.max,
      yScale.valueToBitmapYExact(yRange.min),
      pixelRatio,
      bitmapHeight,
      this.#dataVersion,
      this.#optionsVersion,
      this.#scaleVersion,
    ].join('|');

    // The eased last point moves each frame, so its layout is never reused.
    const previous = this.#layout;
    if (previous !== null && previous.key === key && this.#chase === null) return previous;

    const layout = this.#buildLayout({ view, bitmapHeight, key });
    this.#layout = layout;

    // Only a change of view folds or unfolds: new data or options re-cluster at once.
    const sameContent =
      previous !== null &&
      previous.dataVersion === layout.dataVersion &&
      previous.optionsVersion === layout.optionsVersion;
    const animate = this.#options.clusterMs > 0 && !prefersReducedMotion();
    if (sameContent && animate) this.#startTransitions({ previous, next: layout, view, now });

    return layout;
  }

  #buildLayout(args: { view: View; bitmapHeight: number; key: string }): Layout {
    const { view, bitmapHeight, key } = args;
    const { timeScale, yScale, pixelRatio, yPixelRatio } = view;
    const points = this.#store.getAll();

    // A marker centered just past the edge still reaches into the view.
    const range = timeScale.getDrawRange();
    const overshoot = this.#overshoot();
    const strokePx = this.#options.strokeWidth * pixelRatio;
    const reachCss = this.#maxRadius() * MAX_HALF_WIDTH * overshoot + this.#options.strokeWidth;
    const reach = timeScale.pixelDeltaToTimeDelta(reachCss);
    const { start, end } = this.#store.indexRange(range.from - reach, range.to + reach);

    // Two buffer sets take turns, so the previous layout stays readable for the transitions.
    const scratch = this.#scratches[this.#scratchTurn];
    this.#scratchTurn = this.#scratchTurn === 0 ? 1 : 0;

    const capacity = Math.max(0, end - start);
    const index = scratch.i32('layout.index', capacity);
    const x = scratch.f64('layout.x', capacity);
    const y = scratch.f64('layout.y', capacity);
    const r = scratch.f64('layout.r', capacity);
    const weight = scratch.f64('layout.weight', capacity);
    const color: string[] = [];
    const shape: ScatterShape[] = [];
    const clusterKey = scratch.i32('layout.key', capacity);
    // Key strings become small ints, so the clustering compares numbers.
    const keyIds = new Map<string, number>();
    const keyOf = this.#options.clusterKey;
    const clustered = this.#options.cluster;

    // Hoisted out of the loop: it runs for every point in view on each frame of a pan or a stream.
    const chase = this.#chase;
    const defaultShape = this.#options.shape;
    const optionRadius = this.#options.radius;
    const fixedRadius = typeof optionRadius === 'number' ? optionRadius * pixelRatio : null;
    const seriesColor = this.#colorOverride ?? this.#options.color ?? this.#options.themeColor;
    const flatColor = typeof seriesColor === 'function' ? null : seriesColor;
    let lastColor = '';
    let lastShape: ScatterShape | null = null;
    let lastKeyId = -1;

    let length = 0;
    for (let i = start; i < end; i++) {
      const point = points[i];
      // The last point eases after an `updateLastPoint`.
      const chased = chase !== null && chase.point === point;
      const value = chased ? chase.value.current : point.value;
      const size = chased && point.size !== undefined ? chase.size.current : point.size;
      if (!Number.isFinite(value) || !yScale.isPlottable(value)) continue;

      const radius = fixedRadius ?? this.#radiusOf(size) * pixelRatio;
      if (radius <= 0) continue;

      const py = yScale.valueToBitmapYExact(value);
      const extent = radius * overshoot + strokePx;
      if (py + extent < 0 || py - extent > bitmapHeight) continue;

      const markerColor = point.color ?? flatColor ?? resolveColor(seriesColor, value);
      const markerShape = point.shape ?? defaultShape;

      index[length] = i;
      x[length] = timeScale.timeToBitmapXExact(point.time);
      y[length] = py;
      r[length] = radius;
      weight[length] = size !== undefined && Number.isFinite(size) ? Math.abs(size) : 0;
      color.push(markerColor);
      shape.push(markerShape);
      length++;

      if (!clustered) continue;

      const sameKey = keyOf === undefined && markerColor === lastColor && markerShape === lastShape;
      if (!sameKey) {
        const keyText = keyOf === undefined ? `${markerShape}|${markerColor}` : keyOf(point);
        let keyId = keyIds.get(keyText);
        if (keyId === undefined) {
          keyId = keyIds.size;
          keyIds.set(keyText, keyId);
        }

        lastColor = markerColor;
        lastShape = markerShape;
        lastKeyId = keyId;
      }

      clusterKey[length - 1] = lastKeyId;
    }

    const clusters = this.#options.cluster
      ? this.#cluster({ view, input: { x, y, r, weight, key: clusterKey, length }, scratch })
      : null;

    // Where each marker sits in data space: a transition started at this view still lands right after a pan.
    const rootCount = clusters?.roots.length ?? 0;
    const rootTime = scratch.f64('layout.rootTime', rootCount);
    const rootValue = scratch.f64('layout.rootValue', rootCount);
    for (let k = 0; k < rootCount; k++) {
      const root = clusters?.roots[k];
      if (root === undefined) continue;

      rootTime[k] = timeScale.xToTime(root.x / pixelRatio);
      rootValue[k] = yScale.yToValue(root.y / yPixelRatio);
    }

    return {
      key,
      dataVersion: this.#dataVersion,
      optionsVersion: this.#optionsVersion,
      pixelRatio,
      length,
      index,
      x,
      y,
      r,
      color,
      shape,
      clusters,
      rootTime,
      rootValue,
    };
  }

  /**
   * Cluster at the zoom level, not at the exact scale: the positions scale to
   * the nearest √2 step of px per unit, per axis. A pan or a zoom inside one
   * step then keeps every cluster as it is, and the markers only move.
   */
  #cluster(args: { view: View; input: ClusterInput; scratch: ClusterScratch }): ClusterResult {
    const { view, input, scratch } = args;
    const { length } = input;
    const scaleX = this.#levelScale({ axis: 'x', pxPerUnit: pxPerTime(view.timeScale) });
    const scaleY = this.#levelScale({ axis: 'y', pxPerUnit: pxPerScaledValue(view.yScale) });

    const x = scratch.f64('layout.levelX', length);
    const y = scratch.f64('layout.levelY', length);
    for (let i = 0; i < length; i++) {
      x[i] = input.x[i] * scaleX;
      y[i] = input.y[i] * scaleY;
    }

    const pixelRatio = view.pixelRatio;
    const result = clusterMarkers({
      input: { ...input, x, y },
      mergedRadius: ({ count, weight }) => this.#clusterRadius({ count, weight }) * pixelRatio,
      scratch,
    });

    for (const root of result.roots) {
      root.x /= scaleX;
      root.y /= scaleY;
    }

    return result;
  }

  /** The factor from px to the zoom level's px on one axis; the level moves only past ¾ of a step. */
  #levelScale(args: { axis: 'x' | 'y'; pxPerUnit: number }): number {
    const { axis, pxPerUnit } = args;
    if (!(pxPerUnit > 0) || !Number.isFinite(pxPerUnit)) return 1;

    const exact = Math.log(pxPerUnit) / LOG_LEVEL_STEP;
    const level = this.#levels[axis];
    const next = level === null || Math.abs(exact - level) > LEVEL_HYSTERESIS ? Math.round(exact) : level;
    this.#levels[axis] = next;

    return Math.exp(next * LOG_LEVEL_STEP) / pxPerUnit;
  }

  /** A cluster's radius in CSS px: from the sum of its sizes, or from its count when no point has a size. */
  #clusterRadius(args: { count: number; weight: number }): number {
    const radius = this.#options.radius;
    if (typeof radius === 'number') return radius;
    if (args.weight > 0) return this.#radiusOf(args.weight);

    return Math.min(radius.max, radius.min * Math.sqrt(args.count));
  }

  // --- Cluster transitions --------------------------------------------------

  /**
   * Compare which cluster each point sat in before and after a re-cluster.
   * A marker whose points came from several old markers folded: it flies
   * from the old marker of its largest point, and the other old markers fly
   * into it as fading ghosts. A marker whose old marker broke up unfolded:
   * it flies out of that marker, growing.
   */
  #startTransitions(args: { previous: Layout; next: Layout; view: View; now: number }): void {
    const { previous, next, view, now } = args;
    const before = previous.clusters;
    const after = next.clusters;
    if (before === null || after === null) return;

    const sources = linkClusters({ previous, next });
    const points = this.#store.getAll();

    for (let n = 0; n < after.roots.length; n++) {
      const source = sources.sourceOf[n];
      if (source < 0) continue;

      const root = after.roots[n];
      const seed = points[next.index[root.seed]];
      const folded = sources.mixed[n] === 1;
      if (!folded && sources.split[source] === 0) continue;

      const origin = folded ? sources.primaryOf[n] : source;
      const fromCount = this.#shownCount({ layout: previous, root: origin, now });
      if (fromCount !== root.count) this.#countMoves.set(seed, { from: fromCount, start: now });

      const from = this.#shownAt({ layout: previous, root: origin, now });
      // A marker that only gained or lost a point stays put: only its count changes.
      if (barelyMoved({ from, to: root, view })) continue;

      this.#moves.set(seed, { ...from, start: now });
    }

    for (let p = 0; p < before.roots.length; p++) {
      const n = sources.targetOf[p];
      if (n < 0 || sources.split[p] === 1 || sources.mixed[n] === 0 || sources.primaryOf[n] === p) continue;

      const from = this.#shownAt({ layout: previous, root: p, now });
      const seed = before.roots[p].seed;
      this.#ghosts.push({
        from,
        count: this.#shownCount({ layout: previous, root: p, now }),
        to: { time: next.rootTime[n], value: next.rootValue[n] },
        color: previous.color[seed],
        shape: previous.shape[seed],
        start: now,
      });
    }
  }

  /** Where a marker of `layout` draws at `now`, in data space and CSS px: mid-flight when it still moves. */
  #shownAt(args: { layout: Layout; root: number; now: number }): ShownMarker {
    const { layout, root, now } = args;
    const clusters = layout.clusters;
    const marker = clusters?.roots[root];
    if (clusters === null || marker === undefined) return { time: 0, value: 0, r: 0 };

    const time = layout.rootTime[root];
    const value = layout.rootValue[root];
    const r = marker.r / layout.pixelRatio;
    const move = this.#moves.get(this.#store.getAll()[layout.index[marker.seed]]);
    if (move === undefined) return { time, value, r };

    const t = this.#clusterProgress({ start: move.start, now });

    return { time: lerp(move.time, time, t), value: lerp(move.value, value, t), r: lerp(move.r, r, t) };
  }

  /** The count a marker of `layout` shows at `now`: on its way from the old count, while it counts. */
  #shownCount(args: { layout: Layout; root: number; now: number }): number {
    const { layout, root, now } = args;
    const marker = layout.clusters?.roots[root];
    if (marker === undefined) return 1;

    const seed = this.#store.getAll()[layout.index[marker.seed]];
    const move = this.#countMoves.size === 0 ? undefined : this.#countMoves.get(seed);
    if (move === undefined) return marker.count;

    return lerp(move.from, marker.count, this.#clusterProgress({ start: move.start, now }));
  }

  /** Eased progress of a fold or unfold that started at `start`. */
  #clusterProgress(args: { start: number; now: number }): number {
    const clusterMs = this.#options.clusterMs;
    if (clusterMs <= 0) return 1;

    return easeOutCubic(clamp01((args.now - args.start) / clusterMs));
  }

  /** A marker's drawn position and radius in bitmap px: on its way from where it started, while it moves. */
  #moved(args: { seed: ScatterPoint; at: { x: number; y: number; r: number }; view: View; now: number }): {
    x: number;
    y: number;
    r: number;
  } {
    const { seed, at, view, now } = args;
    const move = this.#moves.size === 0 ? undefined : this.#moves.get(seed);
    if (move === undefined) return at;

    const t = this.#clusterProgress({ start: move.start, now });
    const fromX = view.timeScale.timeToBitmapXExact(move.time);
    const fromY = view.yScale.valueToBitmapYExact(move.value);

    return { x: lerp(fromX, at.x, t), y: lerp(fromY, at.y, t), r: lerp(move.r * view.pixelRatio, at.r, t) };
  }

  // --- Collect --------------------------------------------------------------

  /** Sort the markers into the draw batches; lone markers still entering go to the fading list. */
  #collect(args: { layout: Layout; view: View; frame: { now: number; bitmapWidth: number } }): void {
    const { layout, view, frame } = args;

    // A batch the last frame left empty goes: a feed with a new color per point would grow the map.
    for (const [key, batch] of this.#batches) {
      if (batch.coords.length === 0) {
        this.#batches.delete(key);
        continue;
      }

      batch.coords.length = 0;
    }

    this.#fading.length = 0;
    this.#ghostMarkers.length = 0;
    this.#counts.length = 0;
    this.#collectGhosts({ view, now: frame.now });

    const clusters = layout.clusters;
    if (clusters === null) {
      this.#collectAllLone({ layout, frame });

      return;
    }

    const points = this.#store.getAll();
    for (let index = 0; index < clusters.roots.length; index++) {
      const root = clusters.roots[index];
      const seed = points[layout.index[root.seed]];
      const shown = this.#moved({ seed, at: root, view, now: frame.now });

      if (root.count === 1) {
        this.#collectLone({ layout, item: root.seed, frame, shown });
        continue;
      }

      const r = shown.r * this.#drawnScale({ point: seed, x: shown.x, frame, lone: false });
      if (r <= 0) continue;

      const color = layout.color[root.seed];
      const count = this.#shownCount({ layout, root: index, now: frame.now });
      this.#batchOf(color, layout.shape[root.seed]).coords.push(shown.x, shown.y, r);
      this.#counts.push({ x: shown.x, y: shown.y, r, count, color, alpha: 1 });
    }
  }

  /** Markers folded away: each flies into its cluster, shrinking and fading. */
  #collectGhosts(args: { view: View; now: number }): void {
    const { view, now } = args;
    const { timeScale, yScale, pixelRatio } = view;

    for (const ghost of this.#ghosts) {
      const t = this.#clusterProgress({ start: ghost.start, now });
      const x = lerp(timeScale.timeToBitmapXExact(ghost.from.time), timeScale.timeToBitmapXExact(ghost.to.time), t);
      const y = lerp(yScale.valueToBitmapYExact(ghost.from.value), yScale.valueToBitmapYExact(ghost.to.value), t);
      const r = ghost.from.r * pixelRatio * (1 - GHOST_SHRINK * t);
      const alpha = 1 - t;
      if (alpha <= 0 || r <= 0) continue;

      this.#ghostMarkers.push({ color: ghost.color, shape: ghost.shape, x, y, r, alpha });
      if (ghost.count >= 2) this.#counts.push({ x, y, r, count: ghost.count, color: ghost.color, alpha });
    }
  }

  /** Every item as a lone marker, with clustering off. The hot path of a large cloud: no allocation per marker. */
  #collectAllLone(args: { layout: Layout; frame: { now: number; bitmapWidth: number } }): void {
    const { layout, frame } = args;
    const points = this.#store.getAll();
    const intro = this.#introWave.active;

    // An older point skips the map lookup.
    const entryFrom = this.#entryFrom();

    let batch: Batch | null = null;
    for (let i = 0; i < layout.length; i++) {
      const entering = points[layout.index[i]].time >= entryFrom;
      if (entering) {
        this.#collectLone({ layout, item: i, frame });
        continue;
      }

      const x = layout.x[i];
      const r = intro ? layout.r[i] * this.#introScaleAt(x / frame.bitmapWidth) : layout.r[i];
      if (r <= 0) continue;

      const color = layout.color[i];
      const shape = layout.shape[i];
      if (batch === null || batch.color !== color || batch.shape !== shape) batch = this.#batchOf(color, shape);

      batch.coords.push(x, layout.y[i], r);
    }
  }

  #collectLone(args: {
    layout: Layout;
    item: number;
    frame: { now: number; bitmapWidth: number };
    shown?: { x: number; y: number; r: number };
  }): void {
    const { layout, item, frame } = args;
    const shown = args.shown ?? { x: layout.x[item], y: layout.y[item], r: layout.r[item] };
    const point = this.#store.getAll()[layout.index[item]];
    const entrance = this.#entrance({ point, now: frame.now });
    const alpha = entrance?.alpha ?? 1;
    const r = shown.r * this.#drawnScale({ point, x: shown.x, frame, lone: true, entrance });
    if (r <= 0) return;

    const color = layout.color[item];
    const shape = layout.shape[item];

    if (alpha < 1) {
      this.#fading.push({ color, shape, x: shown.x, y: shown.y, r, alpha });

      return;
    }

    this.#batchOf(color, shape).coords.push(shown.x, shown.y, r);
  }

  /** The intro scale of a marker at `position` across the view, `0` to `1`. */
  #introScaleAt(position: number): number {
    if (!this.#introWave.active) return 1;

    return this.#introWave.progressAt(Number.isFinite(position) ? position : 0);
  }

  #drawFading(args: {
    context: CanvasRenderingContext2D;
    markers: readonly FadingMarker[];
    baseAlpha: number;
    pixelRatio: number;
  }): void {
    const { context, markers, baseAlpha, pixelRatio } = args;

    for (const marker of markers) {
      const batch = { color: marker.color, shape: marker.shape, coords: [marker.x, marker.y, marker.r] };
      this.#drawBatch({ context, batch, baseAlpha: baseAlpha * marker.alpha, pixelRatio });
    }
  }

  #batchOf(color: string, shape: ScatterShape): Batch {
    const key = batchKey(color, shape);
    let batch = this.#batches.get(key);
    if (batch === undefined) {
      batch = { color, shape, coords: [] };
      this.#batches.set(key, batch);
    }

    return batch;
  }

  #drawBatch(args: { context: CanvasRenderingContext2D; batch: Batch; baseAlpha: number; pixelRatio: number }): void {
    const { context, batch, baseAlpha, pixelRatio } = args;
    const { coords, shape } = batch;

    context.beginPath();
    for (let k = 0; k < coords.length; k += 3) {
      traceMarker({ context, shape, x: coords[k], y: coords[k + 1], r: coords[k + 2] });
    }

    context.globalAlpha = baseAlpha * this.#options.fillOpacity;
    context.fillStyle = batch.color;
    context.fill();

    const strokeWidth = this.#options.strokeWidth;
    if (strokeWidth <= 0) return;

    context.globalAlpha = baseAlpha;
    context.strokeStyle = this.#options.strokeColor ?? batch.color;
    context.lineWidth = strokeWidth * pixelRatio;
    context.stroke();
  }

  /**
   * The point count inside each cluster large enough to hold it. Larger
   * clusters go first, and a count that would overlap one already drawn is
   * skipped: buy and sell clusters can overlap each other.
   */
  #drawCounts(args: { context: CanvasRenderingContext2D; font: string; baseAlpha: number; pixelRatio: number }): void {
    const { context, font, baseAlpha, pixelRatio } = args;
    if (this.#counts.length === 0) return;

    this.#counts.sort((a, b) => b.r - a.r);
    context.globalAlpha = baseAlpha;
    context.textAlign = 'center';
    context.textBaseline = 'middle';

    const drawn = new BoxGrid();
    for (const label of this.#counts) {
      const text = label.alpha > 0 ? countText({ label, pixelRatio }) : null;
      if (text === null) continue;

      const box = countBox({ label, text });
      if (drawn.overlapsAny(box)) continue;

      drawn.add(box);
      this.#drawRolled({ context, label, text, font, alpha: baseAlpha * label.alpha });
    }
  }

  /**
   * A count between two integers rolls like an odometer: the lower one moves
   * up and fades, the higher one comes in from below.
   */
  #drawRolled(args: {
    context: CanvasRenderingContext2D;
    label: CountLabel;
    text: CountText;
    font: string;
    alpha: number;
  }): void {
    const { context, label, text, font, alpha } = args;
    const low = Math.floor(label.count);
    const share = label.count - low;
    const lowText = formatCount(low);
    const highText = formatCount(low + 1);
    const color = label.color;

    if (share === 0 || lowText === highText) {
      if (low < 2) return;

      context.globalAlpha = alpha;
      this.#drawCount({ context, label, text, font, color });

      return;
    }

    const shift = text.fontPx * COUNT_ROLL;
    if (low >= 2) {
      context.globalAlpha = alpha * (1 - share);
      const lowLabel = { ...label, y: label.y - share * shift };
      this.#drawCount({ context, label: lowLabel, text: { ...text, value: lowText }, font, color });
    }

    context.globalAlpha = alpha * share;
    const highLabel = { ...label, y: label.y + (1 - share) * shift };
    this.#drawCount({ context, label: highLabel, text: { ...text, value: highText }, font, color });
  }

  #drawCount(args: {
    context: CanvasRenderingContext2D;
    label: CountLabel;
    text: CountText;
    font: string;
    color: string;
  }): void {
    const { context, label, text, font, color } = args;

    context.font = `600 ${text.fontPx}px ${font}`;
    context.fillStyle = color;
    context.fillText(text.value, label.x, label.y);
  }

  /** The hovered marker or cluster on top of the rest: opaque, with a soft halo. */
  #drawHovered(args: {
    context: CanvasRenderingContext2D;
    /** `null` with clustering off: the hovered point is its own marker. */
    layout: Layout | null;
    view: View;
    frame: { now: number; bitmapWidth: number; font: string; background: string; baseAlpha: number };
  }): void {
    const { context, layout, view, frame } = args;
    const { font, background, baseAlpha } = frame;
    const pixelRatio = view.pixelRatio;
    const hovered = this.#hovered;
    if (hovered === null) return;

    const points = this.#store.getAll();
    const clustered = this.#options.cluster && layout !== null;
    const found = clustered
      ? findMarker(layout, hovered.seed, points)
      : this.#loneMarker({ point: hovered.seed, view });
    if (found === null) return;

    // The halo follows a marker in flight.
    const seed = clustered ? points[layout.index[found.seed]] : hovered.seed;
    const { color, shape, count } = found;
    const moved = this.#moved({ seed, at: found, view, now: frame.now });
    const { x, y } = moved;
    const r = moved.r * this.#drawnScale({ point: seed, x, frame, lone: count === 1 });
    if (r <= 0) return;

    context.beginPath();
    traceMarker({ context, shape, x, y, r: r + HOVER_HALO * pixelRatio });
    context.globalAlpha = baseAlpha * 0.25;
    context.fillStyle = color;
    context.fill();

    context.beginPath();
    traceMarker({ context, shape, x, y, r });
    context.globalAlpha = baseAlpha;
    context.fill();

    const strokeWidth = this.#options.strokeWidth;
    if (strokeWidth > 0) {
      context.strokeStyle = this.#options.strokeColor ?? color;
      context.lineWidth = strokeWidth * pixelRatio;
      context.stroke();
    }

    if (count < 2) return;

    const label = { x, y, r, count, color, alpha: 1 };
    const text = countText({ label, pixelRatio });
    if (text === null) return;

    // The fill is opaque now: the count takes the background color to stay readable.
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    this.#drawCount({ context, label, text, font, color: background });
  }

  // --- Hover ----------------------------------------------------------------

  /** Data index of the marker or cluster nearest to the pointer whose hit area holds it, or `-1`. A click reads this. */
  hitTest(bx: number, by: number, bitmapWidth?: number, bitmapHeight?: number): number {
    return this.#hit({ pointer: { x: bx, y: by }, bitmap: { width: bitmapWidth, height: bitmapHeight } }).best;
  }

  /** {@link hitTest} for hover: the hovered marker keeps the hover while the pointer stays near it. */
  hoverTest(bx: number, by: number, bitmapWidth?: number, bitmapHeight?: number): number {
    const hit = this.#hit({ pointer: { x: bx, y: by }, bitmap: { width: bitmapWidth, height: bitmapHeight } });

    return hit.sticky >= 0 ? hit.sticky : hit.best;
  }

  #hit(args: { pointer: { x: number; y: number }; bitmap: { width?: number; height?: number } }): HitResult {
    const { pointer, bitmap } = args;
    const view = this.#geometry;
    if (view === null || !this.#store.isVisible() || this.#alpha.target <= 0) return { best: -1, sticky: -1 };

    const frame = { now: performance.now(), bitmapWidth: bitmap.width ?? 0 };
    if (this.#options.cluster) {
      return this.#hitClustered({
        view,
        pointer,
        frame: { ...frame, bitmapHeight: bitmap.height ?? Number.POSITIVE_INFINITY },
      });
    }

    return this.#hitLone({ view, pointer, frame });
  }

  /** Clustered: the roots of the layout, where and as large as they draw this frame. */
  #hitClustered(args: {
    view: View;
    pointer: { x: number; y: number };
    frame: { now: number; bitmapWidth: number; bitmapHeight: number };
  }): HitResult {
    const { view, pointer, frame } = args;
    const layout = this.#layoutFor({ view, bitmapHeight: frame.bitmapHeight, now: frame.now });
    const clusters = layout.clusters;
    const minHit = MIN_HIT_RADIUS * view.pixelRatio;
    const stick = HOVER_STICK * view.pixelRatio;
    const hovered = this.#hovered?.seed ?? null;
    const points = this.#store.getAll();
    const result: HitResult = { best: -1, sticky: -1 };

    let bestDistance = Number.POSITIVE_INFINITY;
    forEachMarker(layout, (marker) => {
      const seed = points[layout.index[marker.seed]];
      // A marker in flight is hit where it draws.
      const shown = this.#moved({ seed, at: marker, view, now: frame.now });
      const lone = clusters === null || clusters.roots[clusters.rootOf[marker.seed]].count === 1;
      const r = shown.r * this.#drawnScale({ point: seed, x: shown.x, frame, lone });
      if (r <= 0) return;

      const distance = Math.hypot(shown.x - pointer.x, shown.y - pointer.y);
      const reach = Math.max(r, minHit);
      if (seed === hovered && distance <= reach + stick) result.sticky = layout.index[marker.seed];
      // A tie goes to the later point, which a feed added last.
      if (distance > reach || distance > bestDistance) return;

      result.best = layout.index[marker.seed];
      bestDistance = distance;
    });

    return result;
  }

  /** Clustering off: only the points within reach in time, with no layout and no object per point. */
  #hitLone(args: {
    view: View;
    pointer: { x: number; y: number };
    frame: { now: number; bitmapWidth: number };
  }): HitResult {
    const { view, pointer, frame } = args;
    const { timeScale, pixelRatio } = view;
    const minHit = MIN_HIT_RADIUS * pixelRatio;
    const stick = HOVER_STICK * pixelRatio;
    const reachCss = Math.max(this.#maxRadius() * this.#overshoot(), MIN_HIT_RADIUS) + HOVER_STICK;
    const time = timeScale.xToTime(pointer.x / pixelRatio);
    const span = timeScale.pixelDeltaToTimeDelta(reachCss);
    const { start, end } = this.#store.indexRange(time - span, time + span);
    const points = this.#store.getAll();
    const hovered = this.#hovered?.seed ?? null;
    const place = this.#hitPlace;
    const result: HitResult = { best: -1, sticky: -1 };

    let bestDistance = Number.POSITIVE_INFINITY;
    for (let i = start; i < end; i++) {
      const point = points[i];
      if (!this.#placeLone({ point, view, out: place })) continue;

      // The cached intro does not draw a settled marker past its edge.
      const cut = this.#introEdge !== null && place.x >= this.#introEdge && !this.#entries.has(point);
      if (cut) continue;

      const r = place.r * this.#drawnScale({ point, x: place.x, frame, lone: true });
      if (r <= 0) continue;

      const distance = Math.hypot(place.x - pointer.x, place.y - pointer.y);
      const reach = Math.max(r, minHit);
      if (point === hovered && distance <= reach + stick) result.sticky = i;
      // A tie goes to the later point, which a feed added last.
      if (distance > reach || distance > bestDistance) continue;

      result.best = i;
      bestDistance = distance;
    }

    return result;
  }

  /** The scale a marker draws at this frame: the intro wave, and the entrance of a lone marker. `0` is not drawn. */
  #drawnScale(args: {
    point: ScatterPoint;
    x: number;
    frame: { now: number; bitmapWidth: number };
    lone: boolean;
    /** The entrance when the caller has it already. */
    entrance?: { scale: number } | null;
  }): number {
    const { point, x, frame, lone } = args;
    const scale = this.#introScaleAt(x / frame.bitmapWidth);
    if (!lone) return scale;

    const entrance = args.entrance === undefined ? this.#entrance({ point, now: frame.now }) : args.entrance;

    return scale * (entrance?.scale ?? 1);
  }

  /** Write where a point draws as its own marker into `out`; `false` when it has no position or no size. */
  #placeLone(args: { point: ScatterPoint; view: View; out: { x: number; y: number; r: number } }): boolean {
    const { point, view, out } = args;
    const chase = this.#chase;
    const chased = chase !== null && chase.point === point;
    const value = chased ? chase.value.current : point.value;
    if (!Number.isFinite(value) || !view.yScale.isPlottable(value)) return false;

    const size = chased && point.size !== undefined ? chase.size.current : point.size;
    const r = this.#radiusOf(size) * view.pixelRatio;
    if (!(r > 0)) return false;

    out.x = view.timeScale.timeToBitmapXExact(point.time);
    out.y = view.yScale.valueToBitmapYExact(value);
    out.r = r;

    return true;
  }

  /** Where a point draws as its own marker, or `null` when it has no position or no size. */
  #loneMarker(args: {
    point: ScatterPoint;
    view: View;
  }): (LayoutMarker & { color: string; shape: ScatterShape; count: number }) | null {
    const { point, view } = args;
    const place = { x: 0, y: 0, r: 0 };
    if (!this.#placeLone({ point, view, out: place })) return null;

    const chase = this.#chase;
    const value = chase !== null && chase.point === point ? chase.value.current : point.value;

    return {
      seed: -1,
      ...place,
      color: point.color ?? this.resolvePointColor(0, value),
      shape: point.shape ?? this.#options.shape,
      count: 1,
    };
  }

  setHoverIndex(index: number): boolean {
    const points = this.#store.getAll();
    const seed = points[index];
    const clustered = this.#options.cluster;
    const layout = clustered ? this.#layout : null;
    if (seed === undefined || (clustered && layout === null)) {
      const changed = this.#hovered !== null;
      this.#hovered = null;

      return changed;
    }

    // The same marker on the same layout: no scan of the members on each pointer move.
    const previous = this.#hovered;
    if (previous !== null && previous.seed === seed && previous.layout === layout) return false;

    const members = layout === null ? [seed] : membersOf(layout, seed, points);
    if (previous !== null && previous.seed === seed && sameMembers(previous.members, members)) {
      previous.layout = layout;

      return false;
    }

    this.#hovered = { seed, members, data: this.#hoverData({ seed, members }), layout };

    return true;
  }

  /** What the tooltip reads: the point itself, or a {@link ScatterCluster} of several. */
  #hoverData(args: { seed: ScatterPoint; members: readonly ScatterPoint[] }): ScatterPoint | ScatterCluster {
    const { seed, members } = args;
    if (members.length === 1) return seed;

    let weight = 0;
    let weightedTime = 0;
    let weightedValue = 0;
    let time = 0;
    let value = 0;
    let minValue = Number.POSITIVE_INFINITY;
    let maxValue = Number.NEGATIVE_INFINITY;
    let sized = false;
    for (const point of members) {
      const size = point.size;
      if (size !== undefined && Number.isFinite(size)) {
        sized = true;
        weight += Math.abs(size);
        weightedTime += point.time * Math.abs(size);
        weightedValue += point.value * Math.abs(size);
      }

      time += point.time;
      value += point.value;
      minValue = Math.min(minValue, point.value);
      maxValue = Math.max(maxValue, point.value);
    }

    const byWeight = weight > 0;
    const first = members[0];
    const label = members.every((point) => point.label === first.label) ? first.label : undefined;
    const cluster: ScatterCluster = {
      time: Math.round(byWeight ? weightedTime / weight : time / members.length),
      value: byWeight ? weightedValue / weight : value / members.length,
      color: this.#colorOf(seed, seed.value),
      shape: seed.shape ?? this.#options.shape,
      count: members.length,
      minValue,
      maxValue,
      // Copies: a tooltip that edits a point must not reorder the store.
      points: Object.freeze(members.map((point) => Object.freeze({ ...point }))),
    };
    if (sized) cluster.size = weight;
    if (label !== undefined) cluster.label = label;

    return cluster;
  }

  getHoverInfo(): HoverInfo | null {
    const data = this.#hovered?.data;
    if (data === undefined) return null;

    return { label: data.label ?? '', value: data.value, percent: 0, color: this.#colorOf(data, data.value) };
  }

  // --- Data queries ---------------------------------------------------------

  getLastValue(): number | null {
    return this.#store.last()?.value ?? null;
  }

  /** The marker under the pointer: a scatter tooltip names the point hovered, not the nearest in time. */
  getHoveredData(): TimePoint | null {
    return this.#hovered?.data ?? null;
  }

  /**
   * The point nearest `time` within `interval`, as an annotation reads it. Of
   * points at one time, the last added. With `bridgeGaps`, any distance
   * between the first and the last point.
   */
  getDataAtTime(time: number, interval: number, opts?: HoverLookupOptions): TimePoint | null {
    const points = this.#store.getAll();
    const { start, end } = this.#store.indexRange(time, time);
    if (end > start) return finiteOrNull(points[end - 1]);

    const before = points[start - 1];
    const after = points[start];
    const beforeGap = before === undefined ? Number.POSITIVE_INFINITY : time - before.time;
    const afterGap = after === undefined ? Number.POSITIVE_INFINITY : after.time - time;
    const nearest = afterGap <= beforeGap ? after : before;
    const gap = Math.min(beforeGap, afterGap);
    const inSpan = before !== undefined && after !== undefined;
    const bridged = opts?.bridgeGaps === true && inSpan;
    if (nearest === undefined || (gap > interval && !bridged)) return null;

    return finiteOrNull(nearest);
  }

  getTotalLength(): number {
    return this.#store.length;
  }

  hasOnlyWholeValues(): boolean {
    return this.#store.hasOnlyWholeValues();
  }

  getValueStats(): ValueStats | null {
    return this.#store.valueStats();
  }

  getTimeBounds(): { first: number; last: number } | null {
    const first = this.#store.first();
    const last = this.#store.last();
    if (first === undefined || last === undefined) return null;

    return { first: first.time, last: last.time };
  }

  getLastDataPoint(): ScatterPoint | null {
    return this.#store.last() ?? null;
  }

  getSecondLastDataPoint(): ScatterPoint | null {
    const all = this.#store.getAll();

    return all.length < 2 ? null : all[all.length - 2];
  }

  sampleTimes(maxCount: number, from: 'start' | 'end' = 'start', layer?: number): number[] {
    if (layer !== undefined && layer !== 0) return [];

    return sliceSample(this.#store.getAll(), { maxCount, from }).map((point) => point.time);
  }

  getVisibleDataPoints(from: number, to: number): readonly ScatterPoint[] {
    return this.#store.getVisibleData(from, to);
  }

  getValueRange(from: number, to: number, opts?: ValueRangeOptions): { min: number; max: number } | null {
    if (!this.#store.isVisible()) return null;

    const plottable = opts?.plottable;
    const points = this.#store.getAll();
    const { start, end } = this.#store.indexRange(from, to);
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (let i = start; i < end; i++) {
      const value = points[i].value;
      if (!Number.isFinite(value)) continue;
      if (plottable !== undefined && !plottable(value)) continue;

      if (value < min) min = value;
      if (value > max) max = value;
    }

    return min <= max ? { min, max } : null;
  }

  // --- Lifecycle ------------------------------------------------------------

  onDataChanged(listener: () => void): () => void {
    this.#store.on('update', listener);

    return () => this.#store.off('update', listener);
  }

  dispose(): void {
    this.#store.removeAllListeners();
    this.#batches.clear();
    this.#entries.clear();
    this.#moves.clear();
    this.#countMoves.clear();
    this.#ghosts = [];
    this.#layout = null;
  }
}

/** The theme's default color for the series in palette slot `paletteIndex`. */
function themeColor(theme: ChartTheme, paletteIndex: number): string {
  const palette = theme.seriesColors;

  return palette[paletteIndex % palette.length] ?? theme.line.color;
}

/** Series definition for `chart.addSeries` — keeps the chart renderer-agnostic. */
export const ScatterSeriesDef: SeriesDefinition<ScatterSeriesOptions> = {
  type: 'scatter',
  create: ({ theme, paletteIndex = 0 }, options) =>
    new ScatterRenderer({ themeColor: themeColor(theme, paletteIndex), ...options }, paletteIndex),
};
