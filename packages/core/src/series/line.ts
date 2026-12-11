import {
  DEFAULT_HISTORY_REVEAL,
  DEFAULT_LINE_ENTRY,
  DEFAULT_LINE_INTRO,
  DEFAULT_LINE_PULSE,
  DEFAULT_LINE_SMOOTH,
} from '../animation/config';
import { easeOutCubic } from '../animation/easing';
import { decimateLineData } from '../data/decimation';
import type { YScale } from '../scales/y-scale';
import type { ChartTheme } from '../theme/types';
import type { LineSeriesOptions, TimePoint, ValueColor } from '../types';
import { hexToRgba } from '../utils/color';
import { binarySearch, clamp, lerp } from '../utils/math';
import { BaseMultiLayerSeries } from './base-multi-layer';
import type { SeriesDefinition } from './definition';
import { type EdgeStrip, edgeStripAlpha } from './edge-strip';
import {
  type LineIntroDirectives,
  type LineIntroFn,
  type LineIntroFrame,
  backfillSweepIntro,
  scaleMean,
  unfoldIntro,
} from './line-intro';
import type { CurveKind } from './painters/canvas-path';
import { buildCurveSegments, replaySegmentsForward, replaySegmentsReversed } from './painters/canvas-path';
import { resolveLinePainter, resolvePointPainter } from './painters/resolve';
import type { LinePoint, PaintEnv, PointPaintArgs, PointPainter } from './painters/types';
import { ScaleStack } from './scale-stack';
import type { OverlayRenderContext, SeriesRenderContext, ValueRangeOptions } from './types';

/** Internal resolved shape: `entryMs` / `smoothMs` / `pulseMs` are concrete
 *  numbers (`false` from the public surface gets normalized to `0` at the
 *  merge boundary, so downstream reads never see the disable sentinel). `colors`
 *  is renderer-internal (one resolver per layer, sourced from the theme palette
 *  and per-layer `data` overrides) — it is no longer a public option. */
type ResolvedLineOptions = Omit<
  LineSeriesOptions,
  'area' | 'entryMs' | 'smoothMs' | 'pulseMs' | 'introMs' | 'historyRevealMs'
> & {
  area: LineSeriesOptions['area'] & { visible: boolean };
  colors: ValueColor[];
  entryMs: number;
  smoothMs: number;
  pulseMs: number;
  introMs: number;
  historyRevealMs: number;
};

/** Caller-facing option input — the public surface plus the internal `colors`. */
type LineOptionsInput = Partial<LineSeriesOptions> & { colors?: ValueColor[] };

const DEFAULT_OPTIONS: ResolvedLineOptions = {
  colors: ['#2962FF'],
  strokeWidth: 1,
  area: { visible: true },
  pulse: true,
  stacking: 'off',
  curve: 'straight',
  entryMs: DEFAULT_LINE_ENTRY,
  smoothMs: DEFAULT_LINE_SMOOTH,
  pulseMs: DEFAULT_LINE_PULSE,
  introMs: DEFAULT_LINE_INTRO,
  historyRevealMs: DEFAULT_HISTORY_REVEAL,
};

/**
 * Normalize caller-supplied line options. Folds the legacy flat `areaFill`
 * boolean (still used by `<Sparkline>` and React's `<LineSeries>` for
 * back-compat) into the structured `area` shape so the rest of the renderer
 * only reads the canonical field, and converts the `false` disable sentinel
 * on duration fields into `0`.
 */
function normalize(input: LineSeriesOptions & { colors: ValueColor[] }): ResolvedLineOptions {
  const legacyAreaFill = (input as { areaFill?: boolean }).areaFill;
  const area = legacyAreaFill !== undefined && input.area === undefined ? { visible: !!legacyAreaFill } : input.area;

  return {
    ...input,
    // `visible` defaults on, so `{ baseline: 0 }` alone keeps the fill.
    area: { ...area, visible: area.visible ?? true },
    entryMs: input.entryMs === false ? 0 : (input.entryMs ?? DEFAULT_LINE_ENTRY),
    smoothMs: input.smoothMs === false ? 0 : (input.smoothMs ?? DEFAULT_LINE_SMOOTH),
    pulseMs: input.pulseMs === false ? 0 : (input.pulseMs ?? DEFAULT_LINE_PULSE),
    introMs: input.introMs === false ? 0 : (input.introMs ?? DEFAULT_LINE_INTRO),
    historyRevealMs: input.historyRevealMs === false ? 0 : (input.historyRevealMs ?? DEFAULT_HISTORY_REVEAL),
  };
}

/** Convert the stacked renderer's `[x, y]` tuples to {@link LinePoint}s. */
function toPoints(xy: readonly [number, number][]): LinePoint[] {
  return xy.map(([x, y]) => ({ x, y }));
}

/** Times of the lowest and highest point in view, for a point painter's `isMin` / `isMax`. */
interface PointExtent {
  minTime: number;
  maxTime: number;
}

// The data slice runs past each pane edge, and an extreme out there has no marker to show.
function extentInView(samples: readonly (TimePoint | null)[], view: { from: number; to: number }): PointExtent | null {
  let min: TimePoint | null = null;
  let max: TimePoint | null = null;

  for (const sample of samples) {
    if (!sample || sample.time < view.from || sample.time > view.to) continue;

    if (min === null || sample.value < min.value) min = sample;
    if (max === null || sample.value > max.value) max = sample;
  }

  return min && max ? { minTime: min.time, maxTime: max.time } : null;
}

/** The layer's own sample at each drawn column. Null on a column it only holds a value through. */
function stackColumnSamples(params: {
  layer: readonly TimePoint[];
  times: readonly number[];
  gapColumns: readonly boolean[];
  plottable: (value: number) => boolean;
}): (TimePoint | null)[] {
  const { layer, times, gapColumns, plottable } = params;
  const byTime = new Map<number, TimePoint>();
  for (const sample of layer) {
    byTime.set(sample.time, sample);
  }

  const samples: (TimePoint | null)[] = [];
  for (let ti = 0; ti < times.length; ti++) {
    if (gapColumns[ti]) continue;

    const sample = byTime.get(times[ti]);
    samples.push(sample && plottable(sample.value) ? sample : null);
  }

  return samples;
}

/** Fraction of the intro window the head glow fades in/out over; the settled
 *  pulse dot cross-fades in over the same tail window so the handoff is
 *  seamless. */
const INTRO_HEAD_FADE = 0.15;

/** Alpha of a baseline fill at the plot edges — the floor fill's top stop, and louder under a threshold. */
const BASELINE_PEAK_ALPHA = 0.12;
const BASELINE_THRESHOLD_PEAK_ALPHA = 0.26;
/** Alpha a baseline fill fades to at its baseline row — the floor fill's bottom stop. */
const BASELINE_EDGE_ALPHA = 0.01;

/** Fallback history reveal — the line back-fills itself from the data
 *  boundary behind a moving clip front. Stateless, safe to share. */
const DEFAULT_HISTORY_REVEAL_FN = backfillSweepIntro();

/**
 * Series value at `time`, interpolated between its bracketing samples
 * (binary search — `data` is time-sorted). Values are read through
 * `read.resolve`, so callers can substitute renderer-smoothed values while the
 * raw sample still gates finiteness, and blended by `read.lerp` (a plain lerp
 * by default). A sample at `time` is read on its own; between samples, `null`
 * when the bracket contains a non-finite gap. Edges clamp to the boundary sample.
 */
function valueAtTime(
  data: readonly TimePoint[],
  time: number,
  read: { resolve: (point: TimePoint) => number; lerp?: (from: number, to: number, t: number) => number },
): number | null {
  const { resolve, lerp: blend = lerp } = read;
  if (data.length === 0) return null;
  if (time <= data[0].time) return Number.isFinite(data[0].value) ? resolve(data[0]) : null;

  const last = data[data.length - 1];
  if (time >= last.time) return Number.isFinite(last.value) ? resolve(last) : null;

  let lo = 0;
  let hi = data.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (data[mid].time <= time) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const a = data[lo];
  if (a.time === time) return Number.isFinite(a.value) ? resolve(a) : null;

  const b = data[hi];
  if (!Number.isFinite(a.value) || !Number.isFinite(b.value)) return null;

  const span = b.time - a.time;
  if (span <= 0) return resolve(a);

  return blend(resolve(a), resolve(b), (time - a.time) / span);
}

/** Index of `time` in an ascending column array, or `-1`. */
function indexOfTime(times: readonly number[], time: number): number {
  let lo = 0;
  let hi = times.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] === time) return mid;

    if (times[mid] < time) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return -1;
}

export class LineRenderer extends BaseMultiLayerSeries<TimePoint> {
  readonly kind = 'line' as const;
  protected declare options: ResolvedLineOptions;
  private areaGradientCache = new Map<string, { gradient: CanvasGradient; bottomY: number; color: string }>();

  /** First palette slot of the theme default colours — see `SeriesCreateEnv.paletteIndex`. */
  readonly #paletteIndex: number;

  constructor(layerCount: number, options?: LineOptionsInput, paletteIndex = 0) {
    super(layerCount);
    this.options = normalize({ ...DEFAULT_OPTIONS, ...options });
    this.#paletteIndex = paletteIndex;
  }

  updateOptions(options: LineOptionsInput): void {
    this.options = normalize({ ...this.options, ...options });
  }

  getStacking(): string {
    return this.options.stacking;
  }

  getValueRange(from: number, to: number, opts?: ValueRangeOptions): { min: number; max: number } | null {
    const range = super.getValueRange(from, to, opts);
    const baseline = this.areaBaseline();
    if (range === null || baseline === null) return range;

    // The fill reads against its baseline, so the row stays in view where the scale can place it.
    const placeable = opts?.plottable?.(baseline) ?? true;
    if (!placeable) return range;

    return { min: Math.min(baseline, range.min), max: Math.max(baseline, range.max) };
  }

  override get valueRangeKey(): string {
    return `${this.options.stacking}|${this.areaBaseline() ?? ''}`;
  }

  /** `area.baseline` where it applies: a finite value on a visible, unstacked area. */
  private areaBaseline(): number | null {
    const { area, stacking } = this.options;
    const baseline = area.baseline;
    if (baseline === undefined || !Number.isFinite(baseline)) return null;

    // A stack closes to its own zero, and a hidden area has no edge to keep in view.
    const applies = area.visible && stacking === 'off';

    return applies ? baseline : null;
  }

  applyTheme(theme: ChartTheme, prev: ChartTheme): void {
    // Reset the theme base only; per-layer `data` color overrides are held
    // separately (setColorOverrides) and ride through a theme swap untouched, so
    // there is no user color to preserve here.
    const colors = defaultLineColors({ theme, layerCount: this.stores.length, paletteIndex: this.#paletteIndex });
    this.updateOptions({ colors });

    // Stroke width follows theme unless the user pinned it with an explicit option.
    if (this.options.strokeWidth === prev.line.width) {
      this.updateOptions({ strokeWidth: theme.line.width });
    }
  }

  protected isEntryEnabled(): boolean {
    return (this.options.entryAnimation ?? 'grow') !== 'none';
  }

  get hasPulse(): boolean {
    return this.options.pulse && this.options.pulseMs > 0 && this.stores.some((s) => s.isVisible() && s.length > 0);
  }

  get overlayNeedsAnimation(): boolean {
    // `hasPulse` already factors in `pulseMs > 0`, so a disabled pulse
    // halts the overlay RAF loop immediately — no 60 Hz tick for nothing.
    return this.hasPulse;
  }

  hasOverlayContentInRange(from: number, _to: number): boolean {
    // Only gate on the left bound. A zoom-in can briefly narrow `to` past
    // `last.time`; if we stopped the overlay loop there, the pulse would
    // vanish for a frame and flicker back once auto-scroll caught up. The
    // pulse is canvas-clipped (chart.ts restricts the overlay layer to the
    // chart rect), so drawing at an off-canvas X is harmless.
    for (let li = 0; li < this.stores.length; li++) {
      if (this.getLayerAlpha(li) <= 0) continue;

      const last = this.stores[li].last();
      if (last && last.time >= from) return true;
    }

    return false;
  }

  render(ctx: SeriesRenderContext): void {
    this.tickAnimations(performance.now());
    this.lastYScale = ctx.yScale;
    this.lastTimeScale = ctx.timeScale;

    const { context } = ctx.scope;

    // History-prepend reveal — independent of the initial-load intro. The
    // fn gets a localized frame (`range` = the prepended span, `width` = its
    // bitmap width); its clip is interpreted in reveal space anchored at the
    // data boundary.
    this.historyDirectives = null;
    const historyRange = this.historyRange;
    if (this.historyWave.active && historyRange !== null) {
      const reveal = this.options.historyReveal ?? DEFAULT_HISTORY_REVEAL_FN;
      if (reveal !== 'none') {
        this.historyDirectives = reveal(this.buildHistoryFrame(ctx, historyRange));
      }
    }
    const history = this.historyDirectives;

    // History ghost pre-pass (trace-style backfill) under everything —
    // shows through only where the history clip hides the main pass.
    const historyGhost = history?.ghostAlpha ?? 0;
    if (historyGhost > 0) {
      context.save();
      context.globalAlpha *= historyGhost;
      this.introGhostPass = true;
      this.renderBody(ctx);
      this.introGhostPass = false;
      context.restore();
    }

    const historyClipApplied = this.applyHistoryClip(ctx, history, historyRange);

    if (!this.introWave.active) {
      this.introDirectives = null;
      this.renderBody(ctx);
    } else {
      this.renderWithIntro(ctx);
    }

    if (historyClipApplied) context.restore();

    if (history?.heads !== undefined && history.heads.length > 0) {
      this.drawIntroHeads(ctx, history.heads, this.historyWave.linear());
    }
  }

  /**
   * Initial-load intro pass: the resolved LineIntroFn describes this frame
   * declaratively (clip window / ghost pass / heads / value transform); the
   * renderer executes the directives around the untouched body pass.
   */
  private renderWithIntro(ctx: SeriesRenderContext): void {
    const directives = this.resolveIntro()(this.buildIntroFrame(ctx));
    this.introDirectives = directives;

    const { context } = ctx.scope;
    const { width, height } = ctx.scope.bitmapSize;

    // Ghost pre-pass: a faint stroke-only skeleton under the main pass, so
    // the chart never reads as empty while a clip reveal runs. Area fill is
    // left to the main pass — a translucent full-width fill would pre-spoil
    // it.
    const ghostAlpha = directives.ghostAlpha ?? 0;
    if (ghostAlpha > 0) {
      context.save();
      context.globalAlpha *= ghostAlpha;
      this.introGhostPass = true;
      this.renderBody(ctx);
      this.introGhostPass = false;
      context.restore();
    }

    const clip = directives.clip;
    const hasClip = clip !== undefined && (clip.fromX !== undefined || clip.toX !== undefined);
    if (hasClip) {
      const fromX = clip.fromX ?? 0;
      const toX = clip.toX ?? width;
      context.save();
      context.beginPath();
      context.rect(fromX, 0, Math.max(0, toX - fromX), height);
      context.clip();
    }

    this.renderBody(ctx);

    if (hasClip) context.restore();

    if (directives.heads !== undefined && directives.heads.length > 0) {
      this.drawIntroHeads(ctx, directives.heads, this.introWave.linear());
    }
  }

  /**
   * Apply the history reveal's clip directive, mapped from reveal space
   * (`x = 0` at the data boundary, increasing into the prepended history)
   * to bitmap space. Everything at or after the boundary always draws; a
   * small pad keeps the stroke cap at the reveal front from being shaved.
   */
  private applyHistoryClip(
    ctx: SeriesRenderContext,
    directives: LineIntroDirectives | null,
    range: { from: number; to: number } | null,
  ): boolean {
    const clip = directives?.clip;
    if (clip === undefined || range === null) return false;
    if (clip.fromX === undefined && clip.toX === undefined) return false;

    const { context } = ctx.scope;
    const { width, height } = ctx.scope.bitmapSize;
    const boundaryX = ctx.timeScale.timeToBitmapXExact(range.to);
    const spanWidth = Math.abs(boundaryX - ctx.timeScale.timeToBitmapXExact(range.from));
    const pad = Math.max(2, (this.options.strokeWidth ?? 1) * ctx.scope.horizontalPixelRatio);
    const fromLocal = clip.fromX ?? 0;
    const toLocal = clip.toX ?? spanWidth;

    context.save();
    context.beginPath();
    context.rect(boundaryX - toLocal - pad, 0, Math.max(0, toLocal - fromLocal + pad), height);
    context.rect(boundaryX, 0, Math.max(0, width - boundaryX), height);
    context.clip();

    return true;
  }

  private renderBody(ctx: SeriesRenderContext): void {
    if (this.options.stacking === 'off') {
      this.stackedEdges = null;
      this.renderOff(ctx);
    } else {
      this.renderStacked(ctx, this.options.stacking === 'percent');
    }
  }

  /**
   * What the stacked pass drew this frame, in data space — shared columns,
   * their eased cumulative per layer, and the per-column grow chain. Lets the
   * overlay's dots reproduce the painted geometry against its own scales
   * instead of re-deriving the entrance from a different chain.
   * `null` when the stacked path didn't run.
   */
  /** Per layer, from the last main pass: the overlay's hovered marker has no slice of its own to scan. */
  private pointExtents: (PointExtent | null)[] = [];

  private stackedEdges: {
    times: readonly number[];
    cumulative: readonly number[][];
    growChain: readonly number[];
    /** Per-layer collapse-toward-baseline factor; `1` for every settled layer. */
    collapse: readonly number[];
  } | null = null;

  /** True while a ghost pre-pass is drawing — skips the area fill so the
   *  translucent pass shows only the stroke skeleton. */
  private introGhostPass = false;

  /**
   * Directives produced for the current intro frame. Kept between passes so
   * the overlay (pulse dot) applies the same value transform the main pass
   * drew with; `null` once the wave settles.
   */
  private introDirectives: LineIntroDirectives | null = null;

  /** Per-frame history-reveal directives; `null` when no reveal is in flight. */
  private historyDirectives: LineIntroDirectives | null = null;

  /** Y scale of the last render — value queries run without a render context. */
  private lastYScale: YScale | null = null;
  /** Time scale of the last render — places a share query's column in the intro wave. */
  private lastTimeScale: SeriesRenderContext['timeScale'] | null = null;

  /** Default intro, built lazily — one instance per renderer. */
  private defaultIntro: LineIntroFn | null = null;

  private resolveIntro(): LineIntroFn {
    const custom = this.options.introAnimation;
    if (custom !== undefined) return custom;

    if (this.defaultIntro === null) this.defaultIntro = unfoldIntro();

    return this.defaultIntro;
  }

  /**
   * Frame context handed to the intro fn — progress plus memoized data
   * accessors, so a directive-producing fn stays pure and cheap.
   */
  private buildIntroFrame(ctx: SeriesRenderContext): LineIntroFrame {
    return this.buildFrame(ctx, {
      progress: this.introWave.linear(),
      range: ctx.timeScale.getRange(),
      // Plot-area extent, not the canvas bitmap — the canvas also carries the
      // axis strips, so `bitmapSize` would make `width / 2` land right of the
      // data center and any width-based x→time mapping sample the wrong time.
      width: ctx.timeScale.getMediaWidth() * ctx.scope.horizontalPixelRatio,
    });
  }

  /**
   * Localized frame for the history reveal fn: `range` is the prepended
   * span (boundary at `range.to`), `width` its bitmap width, and the data
   * accessors are scoped to that span — `layerMean` anchors an unfold to
   * the new history, not the whole window.
   */
  private buildHistoryFrame(ctx: SeriesRenderContext, historyRange: { from: number; to: number }): LineIntroFrame {
    return this.buildFrame(ctx, {
      progress: this.historyWave.linear(),
      range: historyRange,
      width: Math.abs(
        ctx.timeScale.timeToBitmapXExact(historyRange.to) - ctx.timeScale.timeToBitmapXExact(historyRange.from),
      ),
    });
  }

  private buildFrame(
    ctx: SeriesRenderContext,
    opts: { progress: number; range: { from: number; to: number }; width: number },
  ): LineIntroFrame {
    const { timeScale, yScale, scope } = ctx;
    const { progress, range, width } = opts;
    const percent = this.options.stacking === 'percent';

    const dataCache: Array<readonly TimePoint[] | undefined> = new Array(this.stores.length);
    const meanCache: Array<number | null | undefined> = new Array(this.stores.length);
    let shareMeans: Array<number | null> | undefined;
    let pathCache: Array<{ x: number; y: number; time: number }> | null | undefined;

    const layerData = (layerIndex: number): readonly TimePoint[] => {
      let data = dataCache[layerIndex];
      if (data === undefined) {
        data = this.stores[layerIndex]?.getVisibleData(range.from, range.to) ?? [];
        dataCache[layerIndex] = data;
      }

      return data;
    };

    return {
      progress,
      range,
      width,
      height: yScale.getMediaHeight() * scope.verticalPixelRatio,
      stacking: this.options.stacking,
      timeToX: (time) => timeScale.timeToBitmapXExact(time),
      xToTime: (x) => timeScale.xToTime(x / scope.horizontalPixelRatio),
      valueToY: (value) => yScale.valueToBitmapYExact(value),
      lerpValue: (from, to, t) => yScale.lerpValue(from, to, t),
      layerCount: this.stores.length,
      layerData,
      layerMean: (layerIndex) => {
        let mean = meanCache[layerIndex];
        if (mean === undefined) {
          if (percent) {
            shareMeans ??= this.meanShares(layerData, yScale);
            mean = shareMeans[layerIndex];
          } else {
            mean = scaleMean(layerData(layerIndex), yScale);
          }
          meanCache[layerIndex] = mean;
        }

        return mean;
      },
      primaryPath: () => {
        if (pathCache === undefined) {
          pathCache = null;
          for (let li = 0; li < this.stores.length; li++) {
            if (this.getLayerAlpha(li) <= 0 || !this.stores[li].isVisible()) continue;

            const finite = layerData(li).filter((d) => yScale.isPlottable(d.value));
            if (finite.length < 2) continue;

            pathCache = finite.map((d) => ({
              x: timeScale.timeToBitmapXExact(d.time),
              y: yScale.valueToBitmapYExact(d.value),
              time: d.time,
            }));
            break;
          }
        }

        return pathCache;
      },
    };
  }

  /**
   * A custom/built-in intro's value transform rides this hook: every
   * rendered value (stroke, area, stacked cumulative, trailing endpoint,
   * overlay pulse) already flows through `effectiveValue`, so one override
   * animates the whole geometry.
   */
  protected effectiveValue(
    ctx: SeriesRenderContext | OverlayRenderContext,
    layerIndex: number,
    time: number,
    rawValue: number,
  ): number {
    const value = super.effectiveValue(ctx, layerIndex, time, rawValue);

    // A percent stack moves each layer's share instead (`introShare`): raw values
    // decades apart overshoot below zero and blow up the column total.
    if (this.options.stacking === 'percent') return value;

    return this.introValue(ctx, { layerIndex, time, value });
  }

  /**
   * The line stack's reading of a percent column (see `renderStacked`): each
   * layer's current value at `time` times its alpha, 0 for a layer yet to
   * start, over one signed total, then through the intro's share transform and
   * the 100% cap; a total at or below 0 is a gap.
   */
  protected percentShares(time: number): Map<number, number> | null {
    const values = new Map<number, number>();
    let total = 0;
    for (let li = 0; li < this.stores.length; li++) {
      const alpha = this.getLayerAlpha(li);
      if (alpha <= 0) continue;

      const data = this.stores[li].getAll();
      const pending = data.length > 0 && time < data[0].time;
      const resolve = (point: TimePoint) => this.snapshotValue(li, point.time, point.value);
      const value = pending ? 0 : valueAtTime(data, time, { resolve });
      if (value === null) continue;

      values.set(li, value * alpha);
      total += value * alpha;
    }
    if (total <= 0) return null;

    // Layer order, as `renderStacked` caps the running edge at 100.
    const timeScale = this.lastTimeScale;
    const shares = new Map<number, number>();
    let running = 0;
    for (const [li, value] of values) {
      const column = { layerIndex: li, time, value, total };
      const share = timeScale === null ? Math.max(0, (value / total) * 100) : this.introShare({ timeScale }, column);
      const top = Math.min(100, running + share);
      shares.set(li, top - running);
      running = top;
    }

    return shares;
  }

  /** Layer's share of its column in percent, passed through the intro value transform. */
  private introShare(
    ctx: Pick<SeriesRenderContext, 'timeScale'>,
    column: { layerIndex: number; time: number; value: number; total: number },
  ): number {
    const { layerIndex, time, value, total } = column;
    if (total <= 0) return value;

    const share = (value / total) * 100;

    // An overshoot below 0 would cross the edge beneath.
    return Math.max(0, this.introValue(ctx, { layerIndex, time, value: share }));
  }

  /**
   * What `layerMean` reports on a percent stack: each layer's mean share over
   * the shared columns, alpha-weighted like the stacked pass, or `null` when it has none.
   * A layer counts 0 where it has no sample yet, so the means sum to 100.
   */
  private meanShares(layerData: (layerIndex: number) => readonly TimePoint[], yScale: YScale): Array<number | null> {
    const layerCount = this.stores.length;

    const times = new Set<number>();
    for (let li = 0; li < layerCount; li++) {
      for (const d of layerData(li)) {
        times.add(d.time);
      }
    }

    const sums = new Array<number>(layerCount).fill(0);
    const present = new Array<boolean>(layerCount).fill(false);
    const values = new Array<number | null>(layerCount);
    let columns = 0;
    for (const t of times) {
      let total = 0;
      for (let li = 0; li < layerCount; li++) {
        values[li] = null;

        const alpha = this.getLayerAlpha(li);
        const data = layerData(li);
        if (alpha <= 0 || data.length === 0 || t < data[0].time) continue;

        const v = valueAtTime(data, t, { resolve: (p) => p.value });
        if (v === null || !yScale.isPlottable(v)) continue;

        values[li] = v * alpha;
        total += v * alpha;
      }
      if (total <= 0) continue;

      columns++;
      for (let li = 0; li < layerCount; li++) {
        const v = values[li];
        if (v === null) continue;

        sums[li] += (v / total) * 100;
        present[li] = true;
      }
    }

    return sums.map((sum, li) => (present[li] ? sum / columns : null));
  }

  /** The active history-reveal or intro value transform applied to one value. */
  private introValue(
    ctx: Pick<SeriesRenderContext, 'timeScale'>,
    args: { layerIndex: number; time: number; value: number },
  ): number {
    const { layerIndex, time, value } = args;

    // History reveal owns the prepended points — position anchored at the
    // data boundary (`0` there, `1` at the deepest new point).
    const historyTransform = this.historyWave.active ? this.historyDirectives?.value : undefined;
    const historyRange = this.historyRange;
    if (historyTransform !== undefined && historyRange !== null && time < historyRange.to) {
      const span = historyRange.to - historyRange.from;
      const position = span > 0 ? Math.min(1, Math.max(0, (historyRange.to - time) / span)) : 0;

      return historyTransform({ layerIndex, time, value, position });
    }

    const transform = this.introWave.active ? this.introDirectives?.value : undefined;
    if (transform === undefined) return value;

    const range = ctx.timeScale.getRange();
    const span = range.to - range.from;
    const position = span > 0 ? Math.min(1, Math.max(0, (time - range.from) / span)) : 0;

    return transform({ layerIndex, time, value, position });
  }

  /**
   * Extends the base last-value query with the 'grow' entrance's value-space
   * equivalent of {@link chainedTailPositions}'s eased position lerp — the
   * value lerps along the Y axis by the same eased progress, so mapping it
   * through `yScale` lands on the identical pixel the renderer paints. Without
   * this, a tooltip/YLabel query would report a freshly-appended point's raw
   * value the instant it lands, `entryMs` before the marker visually arrives there.
   */
  protected snapshotValue(layerIndex: number, time: number, rawValue: number): number {
    const base = super.snapshotValue(layerIndex, time, rawValue);
    if ((this.options.entryAnimation ?? 'grow') !== 'grow') return base;

    return this.chainedTailValues(layerIndex)?.get(time) ?? base;
  }

  /**
   * Value-space counterpart of {@link chainedTailPositions} — see {@link snapshotValue}.
   * `resolve` lets the stacked renderer feed its ctx-aware `effectiveValue`
   * in; query paths, which have no render context, keep the `liveValue` default.
   */
  private chainedTailValues(
    layerIndex: number,
    resolve: (time: number, value: number) => number = (t, v) => this.liveValue(layerIndex, t, v),
  ): Map<number, number> | null {
    const chain = this.unsettledTail(layerIndex);
    if (chain.length === 0) return null;

    const all = this.stores[layerIndex].getAll();
    const anchorIdx = all.length - 1 - chain.length;
    if (anchorIdx < 0) return null;

    const anchor = all[anchorIdx];
    if (!Number.isFinite(anchor.value)) return null;

    let prevValue = resolve(anchor.time, anchor.value);
    const values = new Map<number, number>();
    for (let k = 0; k < chain.length; k++) {
      const point = all[anchorIdx + 1 + k];
      if (!Number.isFinite(point.value)) return null;

      const eased = easeOutCubic(chain[k].progress);
      const targetValue = resolve(point.time, point.value);
      const value = this.axisLerp(prevValue, targetValue, eased);
      values.set(point.time, value);
      prevValue = value;
    }

    return values;
  }

  /** `lerp` along the last rendered Y axis — plain before the first render. */
  private axisLerp(from: number, to: number, t: number): number {
    const yScale = this.lastYScale;
    if (yScale === null) return lerp(from, to, t);

    return yScale.lerpValue(from, to, t);
  }

  /**
   * Glowing pulse dots riding the intro's head anchors — the line reads as
   * being plotted live, and hands off to the regular pulse dot the frame
   * the reveal lands. Off-mode only: recomputing the stacked cumulative at
   * an arbitrary head time isn't worth it for a one-second decoration.
   */
  private drawIntroHeads(
    ctx: SeriesRenderContext,
    heads: ReadonlyArray<{ x: number; time: number }>,
    linear: number,
  ): void {
    if (this.options.stacking !== 'off') return;

    // Bell alpha: in over the first ~15% of the intro window, out over the
    // last ~15% — the settled pulse dot cross-fades in over that same tail
    // window (see drawOverlay), so the handoff never pops.
    const fadeIn = Math.min(1, linear / INTRO_HEAD_FADE);
    const fadeOut = Math.min(1, (1 - linear) / INTRO_HEAD_FADE);
    const alpha = Math.max(0, Math.min(fadeIn, fadeOut));
    if (alpha <= 0) return;

    const { scope } = ctx;

    for (const head of heads) {
      for (let li = 0; li < this.stores.length; li++) {
        const layerAlpha = this.getLayerAlpha(li);
        if (layerAlpha <= 0 || !this.stores[li].isVisible()) continue;

        const anchor = this.introHeadAnchor(ctx, li, head);
        if (anchor === null) continue;

        // Two pulse cycles over the whole intro — the head breathes while
        // it travels, then the settled pulse dot takes over.
        this.drawPulse({
          ctx: scope.context,
          x: anchor.x,
          y: anchor.y,
          color: this.thresholdColor(anchor.value) ?? this.resolveLayerColor(li, anchor.value),
          pixelRatio: scope.horizontalPixelRatio,
          phase: linear * 2,
          alpha: alpha * layerAlpha,
        });
      }
    }
  }

  /**
   * Where a head dot sits for one layer: pinned to the polyline as it is
   * actually drawn this frame. Interior anchors interpolate through
   * {@link effectiveValue}, so live smoothing and the intro's own value
   * transform are honored while data streams during the reveal. Past the
   * last point the head parks on the trailing endpoint — the exact spot the
   * settled pulse dot takes over — and before the first point it parks on
   * the line's start. Without the clamps the head slides into the
   * right-padding region beyond the line's end (the sweep front travels the
   * visible range, not the data span) and jumps back on settle.
   */
  private introHeadAnchor(
    ctx: SeriesRenderContext,
    layerIndex: number,
    head: { x: number; time: number },
  ): { x: number; y: number; value: number } | null {
    const { timeScale, yScale } = ctx;
    const range = timeScale.getRange();
    const data = this.stores[layerIndex].getVisibleData(range.from, range.to);
    if (data.length === 0) return null;

    const last = this.stores[layerIndex].last();
    if (last !== undefined && head.time >= last.time) {
      if (!yScale.isPlottable(last.value)) return null;

      const endpoint = this.trailingEndpoint(ctx, layerIndex);
      if (endpoint === null) return null;

      return { x: endpoint.x, y: endpoint.y, value: last.value };
    }

    const first = data[0];
    if (head.time <= first.time) {
      if (!yScale.isPlottable(first.value)) return null;

      const startValue = this.effectiveValue(ctx, layerIndex, first.time, first.value);

      return {
        x: timeScale.timeToBitmapXExact(first.time),
        y: yScale.valueToBitmapYExact(startValue),
        value: first.value,
      };
    }

    const value = valueAtTime(data, head.time, {
      resolve: (p) => this.effectiveValue(ctx, layerIndex, p.time, p.value),
      // Along the axis, so the dot stays on the straight segment the stroke draws.
      lerp: (from, to, t) => {
        if (!yScale.isPlottable(from) || !yScale.isPlottable(to)) return Number.NaN;

        return yScale.lerpValue(from, to, t);
      },
    });
    if (value === null || !yScale.isPlottable(value)) return null;

    return { x: head.x, y: yScale.valueToBitmapYExact(value), value };
  }

  /**
   * Rendered positions of the layer's still-unsettled trailing points, keyed
   * by time. Each chain link lerps from the *previous link's rendered
   * position* toward its own target — so when appends arrive faster than
   * `entryMs` and several entrances overlap, the older heads keep unfurling
   * instead of snapping to their raw spots the frame a new point lands.
   *
   * Targets read {@link BaseMultiLayerSeries.effectiveValue}, so the pinned
   * live chase and the entrance compose. Returns `null` when nothing is
   * unsettled or any value in the chain (anchor included) is non-finite —
   * callers fall back to raw geometry, mirroring the old NaN guard.
   */
  /**
   * Stacked cumulative value for `layerIndex` at `queryT`, alpha-weighted
   * and reduced through {@link effectiveValue} — the single source of truth
   * shared by {@link renderStacked}'s geometry and the overlay's crosshair /
   * pulse dots, so they can never disagree. Any OTHER layer without a
   * sample exactly at `queryT` holds its nearest earlier value forward
   * instead of contributing 0: ragged streams tick independently, so a
   * lagging sibling shouldn't zero out the moment another layer ticks past
   * it (see `renderStacked`'s `valueMaps` comment for the full rationale).
   */
  private stackedValueAt(ctx: SeriesRenderContext | OverlayRenderContext, layerIndex: number, queryT: number): number {
    const percent = this.options.stacking === 'percent';
    const grow = (this.options.entryAnimation ?? 'grow') === 'grow';

    // Each map costs a walk of the layer's unsettled tail, and percent mode
    // asks for the same layer twice — build one per layer, on first use.
    const enteringCache = new Array<Map<number, number> | null | undefined>(this.stores.length);
    const enteringFor = (lj: number): Map<number, number> | null => {
      if (!grow) return null;

      const cached = enteringCache[lj];
      if (cached !== undefined) return cached;

      const built = this.chainedTailValues(lj, (t, v) => this.effectiveValue(ctx, lj, t, v));
      enteringCache[lj] = built;

      return built;
    };

    const settledAt = (lj: number): number | null => {
      const data = this.stores[lj].getAll();
      if (data.length === 0 || queryT < data[0].time) return null;

      // Same eased-value substitution `renderStacked` builds its cumulative
      // from, so a dot reports the height the slice is currently drawn at.
      const entering = enteringFor(lj);

      return valueAtTime(data, queryT, {
        resolve: (p) => entering?.get(p.time) ?? this.effectiveValue(ctx, lj, p.time, p.value),
      });
    };

    const { yScale } = ctx;
    if (yScale.getTransform() !== null && !percent) {
      const stack = new ScaleStack(yScale);
      for (let lj = 0; lj <= layerIndex; lj++) {
        const alpha = this.getLayerAlpha(lj);
        const v = alpha > 0 ? settledAt(lj) : null;
        if (v !== null && yScale.isPlottable(v)) stack.push(v, alpha);
      }

      return stack.edge;
    }

    const valueAt = (lj: number): number | null => {
      const alpha = this.getLayerAlpha(lj);
      if (alpha <= 0) return null;

      // A layer yet to start still unfolds from its anchor; skipping it breaks the anchors' sum of 100.
      const data = this.stores[lj].getAll();
      if (percent && data.length > 0 && queryT < data[0].time) return 0;

      const v = settledAt(lj);

      return v === null ? null : v * alpha;
    };

    let total = 0;
    if (percent) {
      for (let lj = 0; lj < this.stores.length; lj++) {
        total += valueAt(lj) ?? 0;
      }

      // The column is a gap in the stack (see `renderStacked`).
      if (total <= 0) return Number.NaN;
    }

    let running = 0;
    for (let lj = 0; lj <= layerIndex; lj++) {
      const v = valueAt(lj);
      if (v === null) continue;

      if (percent) {
        const share = this.introShare(ctx, { layerIndex: lj, time: queryT, value: v, total });
        running = Math.min(100, running + share);
      } else {
        running += v;
      }
    }

    return running;
  }

  /**
   * Bitmap position for layer `li`'s stacked boundary at time `t`.
   *
   * Reads back the vertex {@link renderStacked} actually painted this frame
   * whenever `t` is one of its columns. The stacked entrance is driven by a
   * *shared* per-column chain (columns are common to every layer), which this
   * layer's own entrance state cannot reconstruct — deriving it here is what
   * left the pulse dots hanging a column ahead of the stroke on a ragged
   * feed. Falls back to the raw settled position off-column (decimated
   * history, or before the first stacked frame).
   */
  private stackedPositionAt(
    ctx: SeriesRenderContext | OverlayRenderContext,
    li: number,
    t: number,
  ): { x: number; y: number } {
    const painted = this.paintedStackVertex(ctx, li, t);
    if (painted !== null) return painted;

    // No stacked frame to read back — the overlay ran before the first render,
    // or `t` was decimated out of the shared columns. Approximate the column
    // chain with this layer's own unsettled tail.
    const { timeScale, yScale } = ctx;
    const y = yScale.valueToBitmapYExact(this.stackedValueAt(ctx, li, t));
    const rawX = timeScale.timeToBitmapXExact(t);

    const chain = this.unsettledTail(li);
    const all = this.stores[li].getAll();
    const anchorIdx = all.length - 1 - chain.length;
    const grow = (this.options.entryAnimation ?? 'grow') === 'grow';
    if (!grow || t !== all[all.length - 1]?.time || chain.length === 0 || anchorIdx < 0) return { x: rawX, y };

    let x = timeScale.timeToBitmapXExact(all[anchorIdx].time);
    for (let k = 0; k < chain.length; k++) {
      x = lerp(x, timeScale.timeToBitmapXExact(all[anchorIdx + 1 + k].time), easeOutCubic(chain[k].progress));
    }

    return { x, y };
  }

  /** Upper-edge vertex of layer `li` at column `t`, replayed from the last
   *  stacked frame's data-space record against `ctx`'s scales. */
  private paintedStackVertex(
    ctx: SeriesRenderContext | OverlayRenderContext,
    li: number,
    t: number,
  ): { x: number; y: number } | null {
    const painted = this.stackedEdges;
    const values = painted?.cumulative[li];
    if (painted === null || values === undefined) return null;

    const { times, growChain, collapse } = painted;
    const idx = indexOfTime(times, t);
    if (idx < 0) return null;

    const { timeScale, yScale } = ctx;
    // A fading bottom slice is drawn collapsed toward the baseline, so the raw
    // cumulative is not where its edge is — apply the same lerp.
    const floorY = stackFloorY(ctx);
    const alpha = collapse[li] ?? 1;
    const rawY = yScale.valueToBitmapYExact(values[idx]);
    const y = alpha >= 1 ? rawY : floorY + (rawY - floorY) * alpha;

    // Columns behind the grow chain sit at their raw X; inside it, replay the
    // same chained lerp `applyGrowChain` painted with.
    const chainStart = times.length - growChain.length;
    if (idx < chainStart) return { x: timeScale.timeToBitmapXExact(t), y };

    let x = timeScale.timeToBitmapXExact(times[chainStart - 1]);
    for (let j = 0; j <= idx - chainStart; j++) {
      x = lerp(x, timeScale.timeToBitmapXExact(times[chainStart + j]), growChain[j]);
    }

    return { x, y };
  }

  private chainedTailPositions(
    ctx: SeriesRenderContext | OverlayRenderContext,
    layerIndex: number,
  ): Map<number, { x: number; y: number }> | null {
    const chain = this.unsettledTail(layerIndex);
    if (chain.length === 0) return null;

    const all = this.stores[layerIndex].getAll();
    const anchorIdx = all.length - 1 - chain.length;
    if (anchorIdx < 0) return null;

    const { timeScale, yScale } = ctx;
    const anchor = all[anchorIdx];
    if (!yScale.isPlottable(anchor.value)) return null;

    let prevX = timeScale.timeToBitmapXExact(anchor.time);
    let prevY = yScale.valueToBitmapYExact(this.effectiveValue(ctx, layerIndex, anchor.time, anchor.value));

    const positions = new Map<number, { x: number; y: number }>();
    for (let k = 0; k < chain.length; k++) {
      const point = all[anchorIdx + 1 + k];
      if (!yScale.isPlottable(point.value)) return null;

      // Ease the unfurl so each head decelerates into its resting spot
      // instead of hard-stopping at settle. Linear `progress` still drives
      // the fade-alpha path elsewhere — only the geometry is eased.
      const eased = easeOutCubic(chain[k].progress);
      const targetX = timeScale.timeToBitmapXExact(point.time);
      const targetY = yScale.valueToBitmapYExact(this.effectiveValue(ctx, layerIndex, point.time, point.value));
      const x = lerp(prevX, targetX, eased);
      const y = lerp(prevY, targetY, eased);
      positions.set(point.time, { x, y });
      prevX = x;
      prevY = y;
    }

    return positions;
  }

  /**
   * Bitmap coordinates for the trailing endpoint of a layer — i.e. where the
   * last visible point should be drawn *right now*. Accounts for live-tracking
   * smoothing on Y (via {@link BaseMultiLayerSeries.effectiveValue}) and the
   * `'grow'` entrance animation via the chained tail lerp.
   *
   * Shared between `renderOff` (last `lineTo` of the polyline) and `drawOverlay`
   * (pulse dot) so the pulse glides in sync with the trailing segment instead
   * of teleporting to the raw last.time while the line still unfurls.
   */
  private trailingEndpoint(
    ctx: SeriesRenderContext | OverlayRenderContext,
    layerIndex: number,
  ): { x: number; y: number } | null {
    const store = this.stores[layerIndex];
    const last = store.last();
    if (!last) return null;

    const { timeScale, yScale } = ctx;
    const lastRawX = timeScale.timeToBitmapXExact(last.time);
    const lastRawY = yScale.valueToBitmapYExact(this.effectiveValue(ctx, layerIndex, last.time, last.value));

    const style = this.options.entryAnimation ?? 'grow';
    if (style !== 'grow') {
      return { x: lastRawX, y: lastRawY };
    }

    const chained = this.chainedTailPositions(ctx, layerIndex);

    return chained?.get(last.time) ?? { x: lastRawX, y: lastRawY };
  }

  /** `above` / `below` for a value across a painted threshold, else `null`. */
  private thresholdColor(value: number): string | null {
    const threshold = this.options.threshold;
    const thresholdPainted = threshold !== undefined && this.options.stacking === 'off';
    if (!thresholdPainted) return null;
    if (value > threshold.value) return threshold.above;

    return threshold.below ?? null;
  }

  /** The color the stroke paints a point in: `above` / `below` across a threshold, else the line's own color. */
  override resolvePointColor(layerIndex: number, value: number): string {
    const thresholdColor = this.thresholdColor(value);
    if (thresholdColor !== null) return thresholdColor;

    // A value-fn color resolves once per line, at its last value, so the hovered value must not pick it.
    const lastValue = this.lastFinitePoint(layerIndex)?.value ?? value;

    return this.resolveLayerColor(layerIndex, lastValue);
  }

  /**
   * Vertical stroke + area gradients for `options.threshold`, pinned to the
   * threshold value's pixel row so the series reads calm below the level and hot
   * above it. Returns `null` when no threshold is configured.
   *
   * Recomputed per frame: `createLinearGradient` is cheap, and the row drifts as
   * the Y-axis autoscales (and during the spike's entrance), so a cache keyed on
   * the row would miss almost every frame anyway.
   */
  private buildThresholdPaint(
    ctx: SeriesRenderContext,
    seriesColor: string,
  ): { stroke: CanvasGradient; area: CanvasGradient } | null {
    const threshold = this.options.threshold;
    if (!threshold) return null;

    const { context } = ctx.scope;
    const height = ctx.scope.bitmapSize.height;
    const above = threshold.above;
    const below = threshold.below ?? seriesColor;
    const { top, bottom } = thresholdBand(ctx, threshold.value);

    const stroke = context.createLinearGradient(0, 0, 0, height);
    stroke.addColorStop(0, above);
    stroke.addColorStop(top, above);
    stroke.addColorStop(bottom, below);
    stroke.addColorStop(1, below);

    const area = context.createLinearGradient(0, 0, 0, height);
    area.addColorStop(0, hexToRgba(above, 0.26));
    area.addColorStop(top, hexToRgba(above, 0.14));
    area.addColorStop(bottom, hexToRgba(below, 0.1));
    area.addColorStop(1, hexToRgba(below, 0.01));

    return { stroke, area };
  }

  /**
   * Bitmap row an unstacked area closes to for `area.baseline`, clamped to the
   * plot; `null` closes to the floor. Read every frame, so the edge tracks Y
   * autoscale and Y animations.
   */
  private areaBaselineY(ctx: SeriesRenderContext): number | null {
    const baseline = this.areaBaseline();
    if (baseline === null) return null;

    const row = ctx.yScale.valueToBitmapYExact(baseline);

    return Math.min(ctx.scope.bitmapSize.height, Math.max(0, row));
  }

  /** Fill style of one unstacked layer's area. */
  private areaFillStyle(args: {
    ctx: SeriesRenderContext;
    layerIndex: number;
    color: string;
    thresholdPaint: { area: CanvasGradient } | null;
    baselineY: number | null;
  }): CanvasGradient {
    const { ctx, layerIndex, color, thresholdPaint, baselineY } = args;
    if (baselineY !== null) return this.buildBaselineArea(ctx, { color, baselineY });
    if (thresholdPaint) return thresholdPaint.area;

    const bottomY = ctx.scope.bitmapSize.height;
    const cacheKey = String(layerIndex);
    const cached = this.areaGradientCache.get(cacheKey);
    if (cached && cached.bottomY === bottomY && cached.color === color) return cached.gradient;

    const gradient = ctx.scope.context.createLinearGradient(0, 0, 0, bottomY);
    gradient.addColorStop(0, hexToRgba(color, 0.12));
    gradient.addColorStop(1, hexToRgba(color, 0.01));
    this.areaGradientCache.set(cacheKey, { gradient, bottomY, color });

    return gradient;
  }

  /**
   * Area gradient for a fill closing to `baselineY`: strongest at the plot
   * edges, fading toward the row from both sides. A threshold splits it into
   * its `above` / `below` colors across the same blend band as the stroke.
   * Built per frame, like the threshold paint — the row moves with the Y axis.
   */
  private buildBaselineArea(ctx: SeriesRenderContext, args: { color: string; baselineY: number }): CanvasGradient {
    const { color, baselineY } = args;
    const height = ctx.scope.bitmapSize.height;
    const row = height > 0 ? baselineY / height : 1;

    const threshold = this.options.threshold;
    const split = threshold ? thresholdBand(ctx, threshold.value) : null;
    const above = threshold?.above ?? color;
    const below = threshold?.below ?? color;
    const peak = threshold ? BASELINE_THRESHOLD_PEAK_ALPHA : BASELINE_PEAK_ALPHA;

    // The row's own stop would sit mid-blend inside the split, where the band edges already fade it.
    const offsets = new Set([0, 1]);
    if (split !== null) {
      offsets.add(split.top);
      offsets.add(split.bottom);
    }
    const rowInsideSplit = split !== null && row > split.top && row < split.bottom;
    if (!rowInsideSplit) offsets.add(row);

    const gradient = ctx.scope.context.createLinearGradient(0, 0, 0, height);
    for (const offset of [...offsets].sort((a, b) => a - b)) {
      const stopColor = split === null || offset <= split.top ? above : below;
      gradient.addColorStop(offset, hexToRgba(stopColor, baselineFadeAlpha({ offset, row, peak })));
    }

    return gradient;
  }

  /**
   * Dot markers at each data point (`options.points`). Callers pass the same
   * animated vertices the stroke was built from, so the dots glide with the
   * entrance unfurl and live-value smoothing instead of snapping to raw
   * geometry. Skipped for the frame when the average horizontal spacing falls
   * under `minSpacing` (~1.5 dot diameters by default) — dots that dense melt
   * into a fat line and hide the stroke. `samples` aligns with `points`; a `null`
   * entry is a column where the layer has no reading for a painter to describe.
   */
  private drawPointMarkers(params: {
    env: PaintEnv;
    layerIndex: number;
    points: readonly LinePoint[];
    samples: readonly (TimePoint | null)[];
    color: string;
    view: { from: number; to: number };
  }): void {
    const config = this.options.points;
    if (!config?.visible) return;

    const { env, layerIndex, points, samples, color, view } = params;
    const context = env.ctx;
    const pixelRatio = env.horizontalPixelRatio;
    const painter = config.pointPainter;
    if (painter) this.pointExtents[layerIndex] = extentInView(samples, view);

    if (points.length === 0) return;

    const radius = Math.max(1, (config.radius ?? 3) * pixelRatio);
    let minSpacing = radius * 3;
    if (config.minSpacing !== undefined) {
      minSpacing = config.minSpacing === false ? 0 : config.minSpacing * pixelRatio;
    }

    if (points.length > 1 && !painter?.selective) {
      const spacing = (points[points.length - 1].x - points[0].x) / (points.length - 1);
      if (spacing < minSpacing) return;
    }

    if (painter) {
      this.paintMarkers({ env, layerIndex, points, samples, painter });

      return;
    }

    context.beginPath();
    for (const point of points) {
      context.moveTo(point.x + radius, point.y);
      context.arc(point.x, point.y, radius, 0, Math.PI * 2);
    }
    context.fillStyle = config.color ?? color;
    context.fill();
  }

  private paintMarkers(params: {
    env: PaintEnv;
    layerIndex: number;
    points: readonly LinePoint[];
    samples: readonly (TimePoint | null)[];
    painter: PointPainter;
  }): void {
    const { env, layerIndex, points, samples } = params;
    const paint = resolvePointPainter(params.painter);

    for (let i = 0; i < points.length; i++) {
      const sample = samples[i];
      if (!sample) continue;

      paint(env, this.pointPaintArgs({ env, layerIndex, at: points[i], sample, hovered: false }));
    }
  }

  private pointPaintArgs(params: {
    env: PaintEnv;
    layerIndex: number;
    at: LinePoint;
    sample: TimePoint;
    hovered: boolean;
  }): PointPaintArgs {
    const { env, layerIndex, at, sample, hovered } = params;
    const { time, value } = sample;
    const config = this.options.points;
    const extent = this.pointExtents[layerIndex];

    const all = this.stores[layerIndex].getAll();
    const found = binarySearch(all, time, (d) => d.time);

    return {
      x: at.x,
      y: at.y,
      value,
      time,
      index: all[found]?.time === time ? found : -1,
      color: config?.color ?? this.resolvePointColor(layerIndex, value),
      radius: Math.max(1, (config?.radius ?? 3) * env.horizontalPixelRatio),
      hovered,
      isLast: this.lastFinitePoint(layerIndex)?.time === time,
      isMin: extent?.minTime === time,
      isMax: extent?.maxTime === time,
    };
  }

  /** Each layer drawn independently */
  private renderOff(ctx: SeriesRenderContext): void {
    const { scope, timeScale, yScale } = ctx;
    const { context } = scope;
    const range = timeScale.getDrawRange();
    const { verticalPixelRatio } = scope;
    const hasStroke = this.options.strokeWidth > 0;
    const lineWidth = Math.max(1, Math.round(this.options.strokeWidth * verticalPixelRatio));
    const style = this.options.entryAnimation ?? 'grow';
    // Resolve the path builder once. A custom `linePainter` overrides `curve`;
    // both fall back to the straight polyline (zero visual change by default).
    const builder = resolveLinePainter(this.options.linePainter ?? this.options.curve ?? 'straight');
    const paintEnv: PaintEnv = {
      ctx: context,
      theme: ctx.theme,
      horizontalPixelRatio: scope.horizontalPixelRatio,
      verticalPixelRatio,
    };

    for (let li = 0; li < this.stores.length; li++) {
      const layerAlpha = this.getLayerAlpha(li);
      if (layerAlpha <= 0) continue;

      let data = this.stores[li].getVisibleData(range.from, range.to);
      const pixelWidth = scope.mediaSize.width;
      if (data.length > pixelWidth * 2) {
        data = decimateLineData(data, Math.round(pixelWidth * 1.5));
      }
      // A lone point still draws, as an orphan dot.
      if (data.length === 0) continue;

      // A value-fn color is resolved once per line, at the layer's last value —
      // the whole stroke / area takes that one color (per-segment coloring is a
      // bar-only feature). A plain string resolves to itself.
      const layerLastValue = this.lastFinitePoint(li)?.value ?? data[data.length - 1].value;
      const color = this.resolveLayerColor(li, layerLastValue);

      // Positional threshold gradient (calm below the level, hot above it). Null
      // unless `options.threshold` is set, in which case it drives both the
      // stroke and the area fill in place of the flat series color.
      const thresholdPaint = this.buildThresholdPaint(ctx, color);

      // Trailing-segment entrance: the new segment appears to unfurl from the
      // penultimate point to the new one. 'grow' interpolates both axes (via
      // {@link trailingEndpoint}), 'fade' keeps geometry fixed and ramps stroke
      // alpha. Sharing `trailingEndpoint` with the overlay pulse keeps the dot
      // in sync with the line head instead of teleporting during entrance.
      //
      // All of it applies only when the visible slice actually ends at the
      // store's live last point. Panned into history, `data`'s last is an
      // interior sample — substituting the store-last endpoint there would
      // draw a bogus segment shooting off toward the live edge.
      const last = data[data.length - 1];
      const storeLast = this.stores[li].last();
      const lastIsLive = storeLast !== undefined && last.time === storeLast.time;
      const progress = lastIsLive ? this.entranceProgress(li, last.time) : 1;
      const trailingFade = lastIsLive && style === 'fade' && progress < 1;
      const endpoint = (lastIsLive ? this.trailingEndpoint(ctx, li) : null) ?? {
        x: timeScale.timeToBitmapXExact(last.time),
        y: yScale.valueToBitmapYExact(this.effectiveValue(ctx, li, last.time, last.value)),
      };
      const trailingX = endpoint.x;
      const trailingY = endpoint.y;
      // Chained positions for tail points whose entrance is still unsettled —
      // when appends outpace entryMs, the older heads keep unfurling instead
      // of snapping to their raw spots the frame a new point lands.
      const chained = lastIsLive && style === 'grow' ? this.chainedTailPositions(ctx, li) : null;

      // Single save/restore composes per-layer alpha (setLayerVisible fade)
      // with the per-point entrance alpha (trailing fade). Chart already set
      // globalAlpha = seriesAlpha around this render call; we multiply on top.
      const layerFaded = layerAlpha < 1;
      if (layerFaded || trailingFade) {
        context.save();
        if (layerFaded) context.globalAlpha *= layerAlpha;
        if (trailingFade) context.globalAlpha *= progress;
      }

      // Line — break the path at any non-finite value (null / NaN / Infinity /
      // undefined), and at values ≤ 0 on a log scale. A naive single-path draw would either stroke through NaN
      // coordinates or leak the area-fill polygon across gaps, so we collect
      // finite *runs* and render each independently: stroke = one subpath per
      // run, fill = one closed polygon per run anchored to the chart bottom.

      const bodyEnd = data.length - 1;
      const runs: { x: number; y: number }[][] = [];
      // Aligned with the flattened runs, for a point painter.
      const runSamples: TimePoint[] = [];
      let current: { x: number; y: number }[] | null = null;
      for (let i = 0; i < bodyEnd; i++) {
        const v = data[i].value;
        if (!yScale.isPlottable(v)) {
          current = null;
          continue;
        }
        if (!current) {
          current = [];
          runs.push(current);
        }
        runSamples.push(data[i]);
        // Chained tail positions win (overlapping entrances mid-unfurl);
        // otherwise effectiveValue picks up the pinned chase on the
        // penultimate point — the vertex keeps gliding to its final stored
        // value after an append instead of snapping there in one frame.
        const override = chained?.get(data[i].time);
        if (override) {
          current.push({ x: override.x, y: override.y });
        } else {
          const y = yScale.valueToBitmapYExact(this.effectiveValue(ctx, li, data[i].time, v));
          current.push({ x: timeScale.timeToBitmapXExact(data[i].time), y });
        }
      }
      // Attach the trailing endpoint only if it's finite AND the last data
      // point is finite. A poisoned last value would produce a NaN trailing
      // endpoint; skip it instead of contaminating the polygon.
      const lastValue = data[bodyEnd]?.value;
      const trailingFinite = Number.isFinite(trailingX) && Number.isFinite(trailingY) && yScale.isPlottable(lastValue);
      // The trailing endpoint moves every frame only during a 'grow' entrance;
      // a smooth builder keeps that run's last segment straight (grew=true) so
      // the head can't wobble. Other runs / styles are fully settled.
      const growing = style === 'grow' && progress < 1;
      let growingRun: { x: number; y: number }[] | null = null;
      if (trailingFinite) {
        runSamples.push(data[bodyEnd]);
        if (current) {
          current.push({ x: trailingX, y: trailingY });
          growingRun = current;
        } else {
          runs.push([{ x: trailingX, y: trailingY }]);
        }
      }

      // Stroke — one beginPath covering all multi-point runs. Breaks render
      // as gaps. Single-finite-point runs (a finite value sandwiched
      // between two non-finite neighbors, or the trailing endpoint alone
      // after a poisoned penultimate) are handled separately below — they
      // can't be stroked as a segment but must not vanish.
      if (hasStroke && runs.some((run) => run.length >= 2)) {
        context.beginPath();
        for (const run of runs) {
          if (run.length < 2) continue;
          builder(paintEnv, { points: run, color, lineWidth, closing: false, grew: growing && run === growingRun });
        }
        context.strokeStyle = thresholdPaint ? thresholdPaint.stroke : color;
        context.lineWidth = lineWidth;
        context.lineJoin = 'round';
        context.lineCap = 'round';
        context.stroke();
      }

      // Orphaned single-finite-point runs → visible dots. Without this, a
      // finite point sandwiched between two NaN neighbors would silently
      // disappear, which is worse than the original "crash on NaN" bug.
      if (hasStroke) {
        const orphanRadius = Math.max(1, lineWidth / 2);
        let dotPathOpen = false;
        for (const run of runs) {
          if (run.length !== 1) continue;
          if (!dotPathOpen) {
            context.beginPath();
            dotPathOpen = true;
          }
          context.moveTo(run[0].x + orphanRadius, run[0].y);
          context.arc(run[0].x, run[0].y, orphanRadius, 0, Math.PI * 2);
        }
        if (dotPathOpen) {
          context.fillStyle = color;
          context.fill();
        }
      }

      // Area fill — one closed polygon per run, each dropped to the floor or the
      // `area.baseline` row. Without per-run polygons, a single shared path would
      // bleed fill across the gaps. The 'trace' ghost pass draws stroke-only.
      if (this.options.area.visible && !this.introGhostPass) {
        const baselineY = this.areaBaselineY(ctx);
        const bottomY = baselineY ?? scope.bitmapSize.height;
        context.fillStyle = this.areaFillStyle({ ctx, layerIndex: li, color, thresholdPaint, baselineY });
        // One fill for every run: abutting subpaths of one fill share their edge
        // coverage, where separate translucent fills would leave a seam.
        context.beginPath();
        // A gap the stroke's round caps already close reads as no gap, so the fill bridges it too.
        const maxBridgedGap = lineWidth + scope.horizontalPixelRatio;
        let previous: { x: number; y: number } | null = null;
        for (const run of runs) {
          if (run.length < 2) continue;

          const first = run[0];
          const last = run[run.length - 1];
          if (previous !== null && first.x - previous.x <= maxBridgedGap) {
            context.moveTo(previous.x, previous.y);
            context.lineTo(first.x, first.y);
            context.lineTo(first.x, bottomY);
            context.lineTo(previous.x, bottomY);
            context.closePath();
          }

          // Same builder as the stroke → the area's curved top edge is identical
          // to the stroked line above it.
          builder(paintEnv, { points: run, color, lineWidth, closing: true, grew: growing && run === growingRun });
          // Close the polygon: drop from the last point to the baseline, run
          // back to the first point's x on the baseline, and closePath snaps
          // the final edge back up to (first.x, first.y).
          context.lineTo(last.x, bottomY);
          context.lineTo(first.x, bottomY);
          context.closePath();
          previous = last;
        }
        context.fill();
      }

      // Per-point dot markers on top of the stroke and fill. `runs` already
      // carries the chained-tail / smoothed vertices and excludes non-finite
      // points, so the dots animate with the line and never land on NaN.
      if (this.options.points?.visible) {
        const flat: LinePoint[] = [];
        for (const run of runs) {
          for (const point of run) flat.push(point);
        }
        this.drawPointMarkers({
          env: paintEnv,
          layerIndex: li,
          points: flat,
          samples: runSamples,
          color,
          view: timeScale.getRange(),
        });
      }

      if (trailingFade || layerFaded) context.restore();
    }
  }

  /** Stacked area rendering */
  private renderStacked(ctx: SeriesRenderContext, percent: boolean): void {
    const { scope, timeScale, yScale } = ctx;
    const { context } = scope;
    const range = timeScale.getDrawRange();
    const { verticalPixelRatio } = scope;
    const hasStroke = this.options.strokeWidth > 0;
    const lineWidth = Math.max(1, Math.round(this.options.strokeWidth * verticalPixelRatio));
    // Stacked tiling needs segment-level access (to replay a shared boundary
    // forward then reversed), so it uses the built-in `curve` kind directly; a
    // custom `linePainter` isn't applied here and falls back to 'straight'.
    const curveKind: CurveKind = this.options.curve ?? 'straight';

    // Collect per-layer data, gating on alpha so a layer mid-fade still
    // contributes shrinking geometry to the stack instead of disappearing the
    // moment `setLayerVisible(false)` flips the store. Alpha=0 is filtered out.
    const pixelWidth = scope.mediaSize.width;
    const layers = this.stores.map((s, li) => {
      if (this.getLayerAlpha(li) <= 0) return [];

      let data = s.getVisibleData(range.from, range.to);
      if (data.length > pixelWidth * 2) {
        data = decimateLineData(data, Math.round(pixelWidth * 1.5));
      }

      return data;
    });
    // Get all unique times, sorted
    const timeSet = new Set<number>();
    for (const layer of layers) {
      for (const d of layer) timeSet.add(d.time);
    }
    const times = Array.from(timeSet).sort((a, b) => a - b);
    if (times.length < 2) {
      this.stackedEdges = null;

      return;
    }

    const style = this.options.entryAnimation ?? 'grow';

    // Value per layer, evaluated at every shared time column — not
    // just the columns the layer itself has a sample at. Layers stream
    // independently (a "ragged" feed: each series ticks on its own cadence),
    // so a layer that hasn't reached the newest column yet must hold its
    // last known value there instead of contributing 0 — zero-filling would
    // momentarily collapse the whole stack toward whichever single layer
    // just ticked, then snap back out once the others catch up. Times before
    // a layer's own first point still contribute 0 — that layer genuinely
    // hasn't started. effectiveValue keeps updateLastPoint smoothing for the
    // trailing edge even inside the stack; layers mid-fade shrink their
    // contribution smoothly over `toggleMs` via alpha.
    //
    // A layer's own still-entering samples ease up from the sample before
    // them (`chainedTailValues`), which carries the whole vertical half of
    // the 'grow' entrance: a straggler reaching a column the rest of the
    // stack already settled slides its contribution in instead of snapping
    // the fill the frame it ticks.
    const valueMaps: Map<number, number>[] = layers.map((layer, li) => {
      const m = new Map<number, number>();
      if (layer.length === 0) return m;

      const firstTime = layer[0].time;
      const entering =
        style === 'grow' ? this.chainedTailValues(li, (t, v) => this.effectiveValue(ctx, li, t, v)) : null;
      const resolve = (p: TimePoint): number => entering?.get(p.time) ?? this.effectiveValue(ctx, li, p.time, p.value);

      for (const t of times) {
        if (t < firstTime) continue;

        const v = valueAtTime(layer, t, { resolve });
        if (v !== null) m.set(t, v);
      }

      return m;
    });

    // Stacked Y values per time. Each layer counts by its alpha (0 for fully
    // faded, 1 for fully visible), so the cumulative collapses to "without
    // this layer" exactly when alpha reaches 0. A non-linear axis stacks the
    // alpha through `ScaleStack`, so a fading slice moves evenly there too.
    const alphas = this.stores.map((_, li) => this.getLayerAlpha(li));
    const weightedAt = (li: number, t: number): number | undefined => {
      const v = valueMaps[li].get(t);

      return v === undefined ? undefined : v * alphas[li];
    };
    const scaleStacked = yScale.getTransform() !== null && !percent;

    const cumulative: number[][] = Array.from({ length: this.stores.length }, () => new Array(times.length).fill(0));
    const gapColumns: boolean[] = new Array(times.length).fill(false);
    for (let ti = 0; ti < times.length; ti++) {
      const t = times[ti];

      if (scaleStacked) {
        const stack = new ScaleStack(yScale);
        for (let li = 0; li < this.stores.length; li++) {
          const v = valueMaps[li].get(t);
          if (v !== undefined && yScale.isPlottable(v)) stack.push(v, alphas[li]);

          cumulative[li][ti] = stack.edge;
        }
        continue;
      }

      let total = 0;
      if (percent) {
        for (let li = 0; li < this.stores.length; li++) {
          const v = weightedAt(li, t);
          if (v !== undefined && yScale.isPlottable(v)) total += v;
        }
      }

      // A zero total has no shares to split: the stack breaks at this column.
      if (percent && total <= 0) {
        gapColumns[ti] = true;
        for (let li = 0; li < this.stores.length; li++) {
          cumulative[li][ti] = Number.NaN;
        }

        continue;
      }

      let running = 0;
      for (let li = 0; li < this.stores.length; li++) {
        // ≤ 0 adds nothing on a log scale, the same as a gap.
        const v = weightedAt(li, t);
        let value = v !== undefined && yScale.isPlottable(v) ? v : null;

        // A layer yet to start still unfolds from its anchor; skipping it breaks the anchors' sum of 100.
        const layer = layers[li];
        const pending = percent && layer.length > 0 && t < layer[0].time;
        if (pending) value = 0;

        if (value !== null) {
          if (percent) {
            const share = this.introShare(ctx, { layerIndex: li, time: t, value, total });
            running = Math.min(100, running + share);
          } else {
            running += value;
          }
        }
        cumulative[li][ti] = running;
      }
    }

    // Per-layer chained entrance progress — drives the 'fade' alpha ramp
    // only, so gating it off each layer's own unsettled tail is fine (fade
    // never repositions geometry, so there's no shared edge to tear).
    //
    // Animation only fires when the layer's still-unsettled tail points (see
    // {@link BaseMultiLayerSeries.unsettledTail}) occupy the trailing slots of
    // the visible `times` window, with the chain's anchor immediately before
    // them. Anywhere else, lerping the tail would distort an already-superseded
    // segment or pull an off-screen point into the on-screen tail.
    const timeIdx = new Map<number, number>();
    for (let i = 0; i < times.length; i++) timeIdx.set(times[i], i);
    // Raw progress of each layer's newest unsettled link — drives the
    // 'fade' alpha ramp.
    const layerHeadProgress: number[] = new Array(this.stores.length).fill(1);
    for (let li = 0; li < this.stores.length; li++) {
      if (this.getLayerAlpha(li) <= 0) continue;

      const chain = this.unsettledTail(li);
      const len = chain.length;
      if (len === 0) continue;

      let gated = true;
      for (let j = 0; j < len; j++) {
        if (timeIdx.get(chain[j].time) !== times.length - len + j) {
          gated = false;
          break;
        }
      }
      if (!gated) continue;

      layerHeadProgress[li] = chain[len - 1].progress;
    }

    // Shared per-column 'grow' progress, oldest first — a time column belongs
    // to every layer at once (it is drawn as one slice's lower edge and the
    // next one's upper edge), so it has to widen as a unit or the shared
    // boundary tears.
    //
    // Progress is the column's AGE, i.e. the maximum over the layers that own
    // a sample there — `entranceProgress` reports 1 for a settled or pruned
    // entry, so the first arrival governs. Ragged layers reach a column
    // seconds apart; taking the minimum instead restarted the column at 0 on
    // every straggler, so the trailing columns never settled and the whole
    // stack rendered a permanent vertical cliff a column short of the live
    // edge.
    const growChain: number[] = [];
    if (style === 'grow') {
      // One descending cursor per layer: the walk only ever moves left, so
      // membership stays O(chain length) rather than a search per column.
      const cursor = layers.map((layer) => layer.length - 1);

      for (let ti = times.length - 1; ti >= 1; ti--) {
        const t = times[ti];
        let progress = 1;
        let owned = false;

        for (let li = 0; li < layers.length; li++) {
          if (this.getLayerAlpha(li) <= 0) continue;

          const layer = layers[li];
          while (cursor[li] >= 0 && layer[cursor[li]].time > t) cursor[li]--;
          if (cursor[li] < 0 || layer[cursor[li]].time !== t) continue;

          const own = this.entranceProgress(li, t);
          if (!owned || own > progress) progress = own;
          owned = true;
        }

        if (!owned || progress >= 1) break;

        growChain.unshift(easeOutCubic(progress));
      }
    }

    // Chain-lerp the trailing columns of an XY array: each link lerps from the
    // previous (already-lerped) vertex toward its own target — mirrors
    // renderOff's chained tail, so when appends outpace entryMs the older
    // heads keep unfurling instead of snapping the frame a new point lands.
    //
    // X only. The vertical half of the entrance rides `valueMaps`, where each
    // layer eases its own fresh sample up from the one before it; lerping Y
    // here as well would ease the same motion twice, and would drag a
    // settled layer's boundary along with a sibling's fresh column.
    const applyGrowChain = (xy: [number, number][], easedChain: readonly number[]): void => {
      const len = easedChain.length;
      if (len === 0 || xy.length < len + 1) return;

      for (let j = 0; j < len; j++) {
        const idx = xy.length - len + j;
        xy[idx][0] = lerp(xy[idx - 1][0], xy[idx][0], easedChain[j]);
      }
    };

    // Find the lowest visible layer — that slice anchors its lower edge to
    // the stack's floor ({@link stackFloorY}). The NEXT visible slice above
    // it (which may be several layers up when intermediate layers are hidden)
    // also has to lerp its lower toward the floor as the current bottom fades —
    // otherwise the moment we hit alpha=0 and the bottom is dropped, the
    // new bottom would jump down by `padding.bottom` pixels.
    const floorY = stackFloorY(ctx);
    let bottomVisibleLi = -1;
    let secondBottomVisibleLi = -1;
    for (let li = 0; li < this.stores.length; li++) {
      if (this.getLayerAlpha(li) <= 0) continue;

      if (bottomVisibleLi < 0) {
        bottomVisibleLi = li;
      } else {
        secondBottomVisibleLi = li;
        break;
      }
    }
    const bottomAlpha = bottomVisibleLi >= 0 ? this.getLayerAlpha(bottomVisibleLi) : 1;

    // Only the bottom-most visible slice collapses toward the baseline as it
    // fades; `paintedStackVertex` replays this so the pulse dot follows it down.
    const collapse = layers.map((_, li) => (li === bottomVisibleLi ? Math.min(1, this.getLayerAlpha(li)) : 1));

    // Runs of columns between gap columns — a single run of every column when there is none.
    const spans = stackSpans(gapColumns);

    // Draw from top layer to bottom so lower layers fill correctly. Use
    // alpha as the "is this layer contributing geometry" gate — store flag
    // alone would skip a fading-out layer mid-transition.
    for (let li = this.stores.length - 1; li >= 0; li--) {
      const layerAlpha = this.getLayerAlpha(li);
      if (layerAlpha <= 0) continue;

      const lastValue = this.lastFinitePoint(li)?.value ?? 0;
      const color = this.resolveLayerColor(li, lastValue);

      const isBottomVisible = li === bottomVisibleLi;
      // The next visible slice above the bottom-most smoothly hands off
      // baseline anchoring as that bottom fades: lerp its lower from the
      // natural cumulative position toward the floor by `1 - bottomAlpha`.
      // Uses `secondBottomVisibleLi` instead of `bottomVisibleLi + 1` so
      // hidden intermediate layers (alpha=0) don't break the handoff —
      // otherwise toggling between, say, layer 0 and layer 2 (with layer 1
      // hidden) would leave layer 2 unwrapped and visibly jump at alpha=0.
      const isHandoffSlice = secondBottomVisibleLi >= 0 && li === secondBottomVisibleLi && bottomAlpha < 1;

      // Lower edge. Bottom-most visible anchors to the floor. Handoff slice
      // lerps. Other slices use the natural alpha-weighted cumulative for
      // their predecessor.
      const lowerXY: [number, number][] = [];
      for (let ti = 0; ti < times.length; ti++) {
        const naturalLowerY = li > 0 ? yScale.valueToBitmapYExact(cumulative[li - 1][ti]) : floorY;
        let lowerY = naturalLowerY;
        if (isBottomVisible) {
          lowerY = floorY;
        } else if (isHandoffSlice) {
          lowerY = naturalLowerY + (floorY - naturalLowerY) * (1 - bottomAlpha);
        }
        lowerXY.push([timeScale.timeToBitmapXExact(times[ti]), lowerY]);
      }
      // Every edge, baseline included: the fill closes upper→lower at the same
      // column, so a lower edge left at its raw X while the upper one is still
      // growing flares the slice into a wedge off the live edge.
      if (style === 'grow') applyGrowChain(lowerXY, growChain);

      // Upper edge = alpha-weighted cumulative. For the bottom-most slice
      // during a fade we additionally lerp it down to the floor so the
      // slice collapses through the padding region — otherwise it leaves a
      // residual padding-tall strip until alpha hits exactly 0.
      const upperXY: [number, number][] = [];
      for (let ti = 0; ti < times.length; ti++) {
        let upperY = yScale.valueToBitmapYExact(cumulative[li][ti]);
        if (isBottomVisible && layerAlpha < 1) {
          upperY = floorY + (upperY - floorY) * layerAlpha;
        }
        upperXY.push([timeScale.timeToBitmapXExact(times[ti]), upperY]);
      }
      if (style === 'grow') applyGrowChain(upperXY, growChain);

      const useFade = style === 'fade' && layerHeadProgress[li] < 1;
      if (useFade) {
        context.save();
        // Multiply, don't assign — an outer pass (ghost pre-pass, series
        // alpha) may already hold a reduced globalAlpha this fade composes
        // with.
        context.globalAlpha *= layerHeadProgress[li];
      }

      for (const span of spans) {
        // Only the run that reaches the live edge holds the growing columns.
        const growing = style === 'grow' && growChain.length > 0 && span.to === times.length;
        this.drawStackSlice({
          ctx,
          lowerXY: lowerXY.slice(span.from, span.to),
          upperXY: upperXY.slice(span.from, span.to),
          layer: { color, alpha: layerAlpha, isBottomVisible },
          curve: { kind: curveKind, growing, hasStroke, lineWidth },
        });
      }

      // Per-point dot markers on the slices' upper edges — the layer's own
      // visual boundary in a stack. One pass over every run, so the density
      // check spans the whole layer, as on an unstacked line. Fades with
      // layerAlpha in lockstep with the stroke.
      if (this.options.points?.visible) {
        const markers = toPoints(upperXY).filter((_, ti) => !gapColumns[ti]);
        const samples = this.options.points.pointPainter
          ? stackColumnSamples({ layer: layers[li], times, gapColumns, plottable: (v) => yScale.isPlottable(v) })
          : [];
        const dotsFaded = layerAlpha < 1;
        if (dotsFaded) {
          context.save();
          context.globalAlpha *= layerAlpha;
        }
        const env: PaintEnv = {
          ctx: context,
          theme: ctx.theme,
          horizontalPixelRatio: scope.horizontalPixelRatio,
          verticalPixelRatio,
        };
        this.drawPointMarkers({ env, layerIndex: li, points: markers, samples, color, view: timeScale.getRange() });
        if (dotsFaded) context.restore();
      }

      if (useFade) context.restore();
    }

    this.stackedEdges = { times, cumulative, growChain, collapse };
  }

  /** Fill and stroke of one layer's slice over one run of stacked columns. */
  private drawStackSlice(args: {
    ctx: SeriesRenderContext;
    lowerXY: [number, number][];
    upperXY: [number, number][];
    layer: { color: string; alpha: number; isBottomVisible: boolean };
    curve: { kind: CurveKind; growing: boolean; hasStroke: boolean; lineWidth: number };
  }): void {
    const { lowerXY, upperXY } = args;
    const { context } = args.ctx.scope;
    const { color, alpha: layerAlpha, isBottomVisible } = args.layer;
    const { kind: curveKind, growing, hasStroke, lineWidth } = args.curve;

    // A column between two gaps has no edge to fill or stroke: a dot keeps it on screen, as on an unstacked line.
    const upperPoints = toPoints(upperXY);
    if (upperPoints.length === 1) {
      if (hasStroke) this.drawStackDot({ context, point: upperPoints[0], color, lineWidth, alpha: layerAlpha });

      return;
    }

    // Upper-edge curve segments, shared by the area fill and the stroke so the
    // stroked line sits exactly on the filled slice's top edge.
    const upperSegs = buildCurveSegments(upperPoints, curveKind, growing);

    // Fill area between upper and lower with a per-slice vertical gradient
    // — solid at the slice's top edge, fades toward its lower edge. Mirrors
    // the visual language of renderOff (canvas-wide gradient from line to
    // baseline) but scoped to each slice so colors stay distinguishable and
    // every layer reads as its own "filled curve". Bounds are recomputed
    // per frame; CanvasGradient creation is cheap and slice bounds drift
    // every streaming tick so a cache wouldn't hit. The intro ghost pass
    // draws stroke-only, same as renderOff.
    if (this.options.area.visible && !this.introGhostPass) {
      let upperMinY = upperXY[0][1];
      let lowerMaxY = lowerXY[0][1];
      for (let i = 1; i < upperXY.length; i++) {
        if (upperXY[i][1] < upperMinY) upperMinY = upperXY[i][1];
      }
      for (let i = 1; i < lowerXY.length; i++) {
        if (lowerXY[i][1] > lowerMaxY) lowerMaxY = lowerXY[i][1];
      }

      let upperMaxY = upperXY[0][1];
      for (let i = 1; i < upperXY.length; i++) {
        if (upperXY[i][1] > upperMaxY) upperMaxY = upperXY[i][1];
      }
      // A bottom slice closing at the zero row fills down to its dips as well.
      const dipsBelowFloor = isBottomVisible && upperMaxY > lowerMaxY + 0.5;

      // Degenerate slice (single pixel tall after alpha shrink) — skip the
      // gradient stop math and paint solid; createLinearGradient with
      // collapsed endpoints renders unpredictably across browsers.
      let fillStyle: string | CanvasGradient = hexToRgba(color, 0.25);
      if (dipsBelowFloor) {
        // Faint at the zero row, strong away from it on both sides.
        const top = Math.min(upperMinY, lowerMaxY);
        const row = (lowerMaxY - top) / (upperMaxY - top);
        const grad = context.createLinearGradient(0, top, 0, upperMaxY);
        if (row > 0) grad.addColorStop(0, hexToRgba(color, 0.25));
        grad.addColorStop(row, hexToRgba(color, 0.05));
        grad.addColorStop(1, hexToRgba(color, 0.25));
        fillStyle = grad;
      } else if (lowerMaxY > upperMinY + 0.5) {
        const grad = context.createLinearGradient(0, upperMinY, 0, lowerMaxY);
        grad.addColorStop(0, hexToRgba(color, 0.25));
        grad.addColorStop(1, hexToRgba(color, 0.05));
        fillStyle = grad;
      }
      context.beginPath();
      context.moveTo(upperPoints[0].x, upperPoints[0].y);
      replaySegmentsForward(context, upperSegs);
      if (isBottomVisible) {
        // True canvas baseline — a straight drop and run-back, not a shared
        // data boundary, so nothing to curve or tile.
        for (let i = lowerXY.length - 1; i >= 0; i--) {
          context.lineTo(lowerXY[i][0], lowerXY[i][1]);
        }
      } else {
        // Interior boundary: trace the lower edge as the reversed curve so it
        // shares the exact path with the slice below's upper edge (no sliver
        // gap between adjacent fills).
        const lowerPoints = toPoints(lowerXY);
        const lowerSegs = buildCurveSegments(lowerPoints, curveKind, growing);
        const lowerLast = lowerPoints[lowerPoints.length - 1];
        context.lineTo(lowerLast.x, lowerLast.y);
        replaySegmentsReversed(context, lowerPoints, lowerSegs);
      }
      context.closePath();
      context.fillStyle = fillStyle;
      context.fill();
    }

    // Stroke the upper edge. As the layer fades, the slice's height
    // collapses (alpha-weighted cumulative) and the gradient fill thins,
    // but a 2 px stroke at full color still reads as a hard line that
    // pops out the moment we cut the layer at alpha=0. Composing
    // layerAlpha into globalAlpha just on the stroke fades it in lockstep
    // with the geometry collapse — fill stays at its gradient intensity
    // so the slice shape remains visible while shrinking.
    const strokeFaded = hasStroke && layerAlpha < 1;
    if (strokeFaded) {
      context.save();
      context.globalAlpha *= layerAlpha;
    }
    if (hasStroke) {
      context.beginPath();
      context.moveTo(upperPoints[0].x, upperPoints[0].y);
      replaySegmentsForward(context, upperSegs);
      context.strokeStyle = color;
      context.lineWidth = lineWidth;
      context.lineJoin = 'round';
      context.lineCap = 'round';
      context.stroke();
    }
    if (strokeFaded) context.restore();
  }

  /** A stroke-wide dot for a lone stacked column, faded with its layer like the stroke. */
  private drawStackDot(args: {
    context: CanvasRenderingContext2D;
    point: LinePoint;
    color: string;
    lineWidth: number;
    alpha: number;
  }): void {
    const { context, point, color, lineWidth, alpha } = args;
    const radius = Math.max(1, lineWidth / 2);

    context.save();
    context.globalAlpha *= alpha;
    context.beginPath();
    context.moveTo(point.x + radius, point.y);
    context.arc(point.x, point.y, radius, 0, Math.PI * 2);
    context.fillStyle = color;
    context.fill();
    context.restore();
  }

  /** The point painter's take on the hovered point. `false` leaves it to the default crosshair dot. */
  private paintHoveredMarker(
    ctx: OverlayRenderContext,
    params: { layerIndex: number; at: LinePoint; sample: TimePoint },
  ): boolean {
    const config = this.options.points;
    if (!config?.visible || !config.pointPainter) return false;
    if (!Number.isFinite(params.sample.value)) return false;

    const { scope, theme } = ctx;
    const env: PaintEnv = {
      ctx: scope.context,
      theme,
      horizontalPixelRatio: scope.horizontalPixelRatio,
      verticalPixelRatio: scope.verticalPixelRatio,
    };
    const paint = resolvePointPainter(config.pointPainter);

    return paint(env, this.pointPaintArgs({ env, ...params, hovered: true })) !== false;
  }

  /**
   * Overlay hook: draws crosshair nearest-point dots and last-point pulse dots.
   * Chart invokes this during the overlay pass for any renderer that implements it.
   */
  drawOverlay(ctx: OverlayRenderContext): void {
    this.tickAnimations(performance.now());

    const { scope, timeScale, yScale, crosshair, dataInterval } = ctx;
    const size = scope;
    const pulseMs = this.options.pulseMs;
    // Closed-form pulse phase ∈ [0, 1). One full cycle per `pulseMs * 2π`
    // wall-clock window — kept inline here (rather than routed through the
    // viewport engine) so the renderer carries no cross-module state for a
    // value derivable from `performance.now()`.
    const pulsePhase = pulseMs > 0 ? (performance.now() / (pulseMs * 2 * Math.PI)) % 1 : 0;

    // Crosshair nearest-point dots
    if (crosshair && ctx.crosshairDots !== false) {
      const stacking = this.options.stacking;
      const r = 4 * size.horizontalPixelRatio;
      // The same lookup as the tooltip row, so the dot sits on the point the row names.
      const lookup = { maxDist: dataInterval, bridgeGaps: timeScale.getType() === 'time' };

      for (let li = 0; li < this.stores.length; li++) {
        const layerAlpha = this.getLayerAlpha(li);
        if (layerAlpha <= 0) continue;

        const closest = this.stores[li].findHovered(crosshair.time, lookup);
        if (!closest) continue;
        if (stacking === 'off' && !yScale.isPlottable(closest.value)) continue;

        // The color the stroke paints this point in, so the dot matches the line under it.
        const color = this.resolvePointColor(li, closest.value);

        // Routes through `effectiveValue` / the entrance chain (via
        // `stackedPositionAt`) so the dot lands exactly where the
        // stroke/fill is actually drawn this frame — not the raw target,
        // `entryMs` before the geometry visually catches up to it.
        const { x: px, y: py } =
          stacking === 'off'
            ? {
                x: timeScale.timeToBitmapXExact(closest.time),
                y: yScale.valueToBitmapYExact(this.effectiveValue(ctx, li, closest.time, closest.value)),
              }
            : this.stackedPositionAt(ctx, li, closest.time);
        if (!Number.isFinite(py)) continue;

        const haloRadius = r + 3 * size.horizontalPixelRatio;
        const dotAlpha = layerAlpha * edgeStripAlpha({ strip: ctx.edgeStrip ?? null, x: px, radius: haloRadius });
        if (dotAlpha <= 0) continue;

        const dotFaded = dotAlpha < 1;
        if (dotFaded) {
          scope.context.save();
          scope.context.globalAlpha *= dotAlpha;
        }

        const painted = this.paintHoveredMarker(ctx, { layerIndex: li, at: { x: px, y: py }, sample: closest });
        if (!painted) {
          // Halo: the series color at reduced alpha via globalAlpha rather than
          // splicing an alpha into the color string — the old regex/concat path
          // produced an invalid fillStyle for shorthand hex, 8-digit hex, hsl()
          // and named colors (it only handled #rrggbb / rgb()).
          scope.context.save();
          scope.context.globalAlpha *= 0.25;
          scope.context.beginPath();
          scope.context.arc(px, py, haloRadius, 0, Math.PI * 2);
          scope.context.fillStyle = color;
          scope.context.fill();
          scope.context.restore();

          scope.context.beginPath();
          scope.context.arc(px, py, r, 0, Math.PI * 2);
          scope.context.fillStyle = color;
          scope.context.fill();
        }

        if (dotFaded) scope.context.restore();
      }
    }

    // Pulse dots for line series (runs on overlay, not main layer).
    // Keep live-tracking in sync with the overlay pass — otherwise the pulse dot
    // would lag the smoothed line head by a frame.
    // `pulseMs <= 0` at the chart level (`animations.series.line.pulse: false`
    // or `animations: false`) disables the halo entirely; per-series `pulse`
    // still controls whether the dot is ever drawn.
    // Suppressed while a clip-front intro is in flight — the head glow owns
    // the dot until the reveal reaches the line's end, then the pulse
    // cross-fades in over the same tail window the head bell-fades out
    // (both anchored to the trailing endpoint by then, so the handoff is
    // seamless instead of a pop the frame the wave settles).
    // Value-transform-only intros (unfold) keep the pulse: the whole line
    // is visible and the dot rides the transformed endpoint via the
    // effectiveValue hook.
    const clipIntro = this.introWave.active && this.introDirectives?.clip !== undefined;
    let introHandoff = 1;
    if (clipIntro) {
      introHandoff = Math.max(0, (this.introWave.linear() - (1 - INTRO_HEAD_FADE)) / INTRO_HEAD_FADE);
    }
    if (this.hasPulse && pulseMs > 0 && introHandoff > 0) {
      const stacking = this.options.stacking;
      for (let li = 0; li < this.stores.length; li++) {
        const layerAlpha = this.getLayerAlpha(li);
        if (layerAlpha <= 0) continue;

        // A trailing gap leaves the dot on the last drawn point, not at 0.
        const last = this.lastFinitePoint(li);
        if (!last) continue;

        // The color the stroke paints the last point in, threshold included.
        const color = this.resolvePointColor(li, last.value);

        if (stacking === 'off') {
          if (!yScale.isPlottable(last.value)) continue;

          // `trailingEndpoint` returns the interpolated (x, y) during a 'grow'
          // entrance so the dot glides from penultimate toward the new point in
          // lockstep with the line's trailing segment.
          const endpoint =
            last === this.stores[li].last()
              ? this.trailingEndpoint(ctx, li)
              : {
                  x: timeScale.timeToBitmapXExact(last.time),
                  y: yScale.valueToBitmapYExact(this.effectiveValue(ctx, li, last.time, last.value)),
                };
          if (!endpoint) continue;

          this.drawPulse({
            ctx: scope.context,
            x: endpoint.x,
            y: endpoint.y,
            color,
            pixelRatio: size.horizontalPixelRatio,
            phase: pulsePhase,
            alpha: layerAlpha * introHandoff,
            strip: ctx.edgeStrip ?? null,
          });
          continue;
        }

        // Stacked: pulse position must match renderStacked's cumulative at
        // this layer's last time, chain-lerped in lockstep with the
        // rendered trailing segment during a 'grow' entrance.
        const { x: pulseX, y: pulseY } = this.stackedPositionAt(ctx, li, last.time);
        if (!Number.isFinite(pulseY)) continue;

        this.drawPulse({
          ctx: scope.context,
          x: pulseX,
          y: pulseY,
          color,
          pixelRatio: size.horizontalPixelRatio,
          phase: pulsePhase,
          alpha: layerAlpha * introHandoff,
          strip: ctx.edgeStrip ?? null,
        });
      }
    }
  }

  private drawPulse({
    ctx,
    x,
    y,
    color,
    pixelRatio,
    phase,
    alpha = 1,
    strip = null,
  }: {
    ctx: CanvasRenderingContext2D;
    x: number;
    y: number;
    color: string;
    pixelRatio: number;
    /** Engine-driven pulse phase ∈ [0, 1). `Math.abs(Math.sin(phase·2π))` ramps the halo at one full visible cycle per period. */
    phase: number;
    /** Per-layer alpha applied via save/restore. Defaults to 1 (no fade). */
    alpha?: number;
    /** See {@link OverlayRenderContext.edgeStrip}. */
    strip?: EdgeStrip | null;
  }): void {
    const dotRadius = 3 * pixelRatio;
    const glowReach = 4 * pixelRatio;
    const pulse = 0.4 + 0.6 * Math.abs(Math.sin(phase * 2 * Math.PI));
    const glowRadius = dotRadius + glowReach * pulse;

    // The widest halo, so the fade holds still while the halo breathes.
    const stripAlpha = edgeStripAlpha({ strip, x, radius: dotRadius + glowReach });
    const dotAlpha = alpha * stripAlpha;
    if (dotAlpha <= 0) return;

    const faded = dotAlpha < 1;
    if (faded) {
      ctx.save();
      ctx.globalAlpha *= dotAlpha;
    }

    ctx.beginPath();
    ctx.arc(x, y, glowRadius, 0, Math.PI * 2);
    ctx.fillStyle = hexToRgba(color, pulse * 0.3);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();

    if (faded) ctx.restore();
  }
}

/** Series definition for `chart.addSeries` — keeps the chart renderer-agnostic
 *  so hosts that never render lines don't bundle this module. */
export const LineSeriesDef: SeriesDefinition<LineSeriesOptions> = {
  type: 'line',
  xTypes: ['time', 'numeric', 'category'],
  create: ({ theme, layerCount, paletteIndex = 0 }, options) =>
    new LineRenderer(
      layerCount,
      {
        colors: defaultLineColors({ theme, layerCount, paletteIndex }),
        strokeWidth: theme.line.width,
        ...options,
      },
      paletteIndex,
    ),
};

/**
 * A threshold's color switch as 0..1 offsets of the plot height: the value's
 * pixel row widened into a small blend band, so the switch reads as a
 * transition rather than an aliased edge.
 */
function thresholdBand(ctx: SeriesRenderContext, value: number): { top: number; bottom: number } {
  const { scope, yScale } = ctx;
  const height = scope.bitmapSize.height;
  const row = Math.min(1, Math.max(0, yScale.valueToBitmapYExact(value) / height));
  const band = Math.min(6 * scope.verticalPixelRatio, height * 0.02) / height;

  return { top: Math.max(0, row - band), bottom: Math.min(1, row + band) };
}

/** Baseline-fill alpha at a 0..1 gradient `offset`: `peak` at either plot edge, falling linearly to the `row`. */
function baselineFadeAlpha(args: { offset: number; row: number; peak: number }): number {
  const { offset, row, peak } = args;
  const reach = offset < row ? row : 1 - row;
  const distance = reach > 0 ? Math.abs(offset - row) / reach : 0;

  return BASELINE_EDGE_ALPHA + (peak - BASELINE_EDGE_ALPHA) * distance;
}

/**
 * Bitmap row the bottom stacked slice closes to: the zero row, or the canvas
 * bottom (through the padding to the X axis) while zero sits on the data floor.
 * Eases between the two as the zero row crosses the bottom padding, so the
 * fill never jumps when values or the Y range move zero.
 */
function stackFloorY(ctx: Pick<SeriesRenderContext, 'scope' | 'yScale' | 'padding'>): number {
  const { scope, yScale, padding } = ctx;
  const bottom = scope.bitmapSize.height;
  const pad = padding.bottom * scope.verticalPixelRatio;
  const zeroRow = clamp(yScale.valueToBitmapYExact(yScale.baselineValue()), 0, bottom);
  if (pad <= 0) return zeroRow;

  // 0 with zero a full padding above the data floor, 1 with zero on it or below.
  const onFloor = clamp((zeroRow - (bottom - 2 * pad)) / pad, 0, 1);

  return lerp(zeroRow, bottom, onFloor);
}

/** Index runs `[from, to)` of the columns between gap columns. */
function stackSpans(gapColumns: readonly boolean[]): Array<{ from: number; to: number }> {
  const spans: Array<{ from: number; to: number }> = [];
  let from = 0;
  for (let i = 0; i <= gapColumns.length; i++) {
    const breaks = i === gapColumns.length || gapColumns[i];
    if (!breaks) continue;

    if (i > from) spans.push({ from, to: i });
    from = i + 1;
  }

  return spans;
}

/** A lone first line takes the theme's line colour; any other line takes palette slots from `paletteIndex`, wrapping. */
function defaultLineColors(args: { theme: ChartTheme; layerCount: number; paletteIndex: number }): string[] {
  const { theme, layerCount, paletteIndex } = args;
  const palette = theme.seriesColors;
  const loneFirstLine = layerCount === 1 && paletteIndex === 0;
  if (loneFirstLine || palette.length === 0) return [theme.line.color];

  return Array.from({ length: layerCount }, (_, i) => palette[(paletteIndex + i) % palette.length]);
}
