import { DEFAULT_PIE_ENTRY, DEFAULT_PIE_UPDATE } from '../animation/config';
import { IntroWave } from '../animation/intro-wave';
import { prefersReducedMotion } from '../animation/reduced-motion';
import { ScalarSpring } from '../animation/scalar-spring';
import type { ChartTheme } from '../theme/types';
import type { PieLabelsOptions, PieOtherOptions, PieSeriesOptions, PieSliceData, PieSliceInput } from '../types';
import { isLightColor, lighten } from '../utils/color';
import { clamp, smoothToward } from '../utils/math';
import { warnDataOnce } from '../utils/poisoned-data-reporter';
import type { SeriesDefinition } from './definition';
import type { HoverInfo, PieHole, PieSeriesRenderer, RenderPadding, SeriesRenderContext, SliceInfo } from './types';

const DEFAULT_LABELS: Required<PieLabelsOptions> = {
  mode: 'outside',
  content: 'both',
  fontSize: 11,
  // 2.5° ≈ 0.7% of the pie. The PAV pass handles the resulting vertical
  // crowding; raise when labels-per-slice still crosses into illegible.
  minSliceAngle: 2.5,
  elbowLen: 12,
  legPad: 6,
  // Radial distance from the pie edge to the label ring. The label then
  // extends horizontally outward by `railWidth` so the text anchor sits
  // past a consistent-length horizontal tail.
  distance: 14,
  railWidth: 16,
  // Multiplier on fontSize for min vertical gap between same-side labels.
  // 1.8 gives each label room to breathe without spreading so aggressively
  // that PAV collapses into a centered block on dense datasets.
  labelGap: 1.8,
};

const DEFAULT_OPTIONS: PieSeriesOptions = {
  innerRadiusRatio: 0,
  // 1.15° ≈ 0.02 rad — same visual default as before the radians→degrees switch.
  padAngle: 1.15,
  // Softly rounded slice corners by default, matching the bar/candlestick
  // families. Pass 0 for sharp wedges. Thin rings and narrow slices clamp it
  // down automatically.
  cornerRadius: 3,
  sliceLabels: { ...DEFAULT_LABELS },
  // Motion off by default: label draw-in + hover explode both skipped.
  animate: false,
  // Small-slice grouping on by default: dense datasets collapse into the top
  // slices plus a single "Other" so outside labels stay legible.
  other: true,
  // Radial depth gradient (lighter center → flat edge) on by default. Set
  // false for flat, solid-color slices.
  gradient: true,
};

/**
 * Resolved grouping config. `color` stays optional: when the user doesn't
 * override it, the aggregate is painted with the theme's `pie.otherColor`
 * at render time (themes are unknown when display data is computed).
 */
type ResolvedOtherOptions = Required<Omit<PieOtherOptions, 'color'>> & Pick<PieOtherOptions, 'color'>;

const DEFAULT_OTHER: ResolvedOtherOptions = {
  maxSlices: 8,
  label: 'Other',
};

/** Resolve the `other` grouping option. Returns `null` when grouping is off. */
function resolveOther(other: PieSeriesOptions['other']): ResolvedOtherOptions | null {
  if (other === false) return null;
  if (other === true || other === undefined) return DEFAULT_OTHER;

  return { ...DEFAULT_OTHER, ...other };
}

const DEG_TO_RAD = Math.PI / 180;

/** A `null` value is no reading: a slice of zero, which the legend and tooltip report as 0. */
function withoutNulls(slices: readonly PieSliceInput[]): PieSliceData[] {
  if (!slices.some((slice) => slice.value === null)) return slices as PieSliceData[];

  return slices.map((slice) => ({ ...slice, value: slice.value ?? 0 }));
}

function mergeLabelOpts(existing: PieLabelsOptions | undefined, incoming: PieLabelsOptions): PieLabelsOptions {
  return { ...(existing ?? {}), ...incoming };
}

/** Resolve a `PieLabelsOptions` partial against {@link DEFAULT_LABELS}. */
function resolveLabels(labels: PieLabelsOptions | undefined): Required<PieLabelsOptions> {
  return { ...DEFAULT_LABELS, ...(labels ?? {}) };
}

/**
 * Resolve a `shadow?: boolean | {...}` option into concrete outer-drop-shadow
 * style fields. Values stay in CSS px; the render path multiplies by the
 * pixel ratio. Defaults aim for a soft, contemporary "lift" look.
 */
function resolveShadow(shadow: NonNullable<PieSeriesOptions['shadow']>): {
  color: string;
  blur: number;
  offsetX: number;
  offsetY: number;
} {
  const base = { color: 'rgba(0, 0, 0, 0.22)', blur: 24, offsetX: 0, offsetY: 10 };
  if (shadow === true || shadow === false) return base;

  return { ...base, ...shadow };
}

/**
 * Resolve an `innerShadow?: boolean | {...}` option. Returns the rim color
 * and a `depth` fraction in [0, 1] controlling how far inward the dark band
 * reaches from the outer edge.
 */
function resolveInnerShadow(inner: NonNullable<PieSeriesOptions['innerShadow']>): {
  color: string;
  depth: number;
} {
  const base = { color: 'rgba(0, 0, 0, 0.1)', depth: 0.3 };
  if (inner === true || inner === false) return base;

  return { ...base, ...inner };
}

const TWO_PI = Math.PI * 2;

/**
 * Inputs to {@link computePieGeometry}. Grouped into an object so the helper
 * stays within the project's 3-arg function budget even as outside labels
 * introduce a horizontal `labelReserve`.
 */
interface PieGeometryInput {
  bitmapWidth: number;
  bitmapHeight: number;
  padTop: number;
  padBottom: number;
  /**
   * Horizontal bitmap pixels reserved on each side for outside labels.
   * Subtracted from the width the pie is allowed to consume. Default 0.
   */
  labelReserve?: number;
}

/**
 * Pie-edge aesthetic margin. Keeps the painted disk from touching the canvas
 * edges even when the caller passes `labelReserve = 0`. The outside-label
 * reserve formula compensates for this by dividing by `PIE_FIT_FACTOR`, so
 * labels line up against the canvas edge rather than being eaten by the margin.
 */
const PIE_FIT_FACTOR = 0.85;

/**
 * Minimum share of the constraint-free radius the pie keeps when the
 * outside-label reserve or the vertical padding would otherwise crush it.
 * Long labels on a narrow canvas eat the width; a Title band on a short
 * canvas eats the height — either way the pie collapsed to a dot. The floor
 * caps how much those bands may take: labels get truncated to an ellipsis
 * (`#drawOutsideLabel`) and the disk recenters vertically so it stays inside
 * the bitmap even when it spills into the padding band.
 */
const MIN_PIE_FRACTION = 0.5;

/**
 * Outside labels are auto-hidden when the pie's outer radius falls below
 * this many CSS pixels. Leader lines around a coin-sized pie are unreadable
 * spaghetti — the legend carries the same data, so the pie drops the labels
 * and reclaims their reserve.
 */
const MIN_LABELED_PIE_RADIUS = 20;

/**
 * Compute pie geometry inside an area shrunk by `padTop` / `padBottom`. The
 * pie is centered horizontally on the full width and vertically inside the
 * usable band — that's how it shifts down when a Title overlay reserves space.
 *
 * When `labelReserve > 0` the outer radius shrinks so leader-line labels fit
 * on either side — but never below `MIN_PIE_FRACTION` of the radius the pie
 * would have with no reserve and no padding. Inputs and outputs are all in
 * bitmap pixels so the same helper drives both `render` and `hitTest`.
 */
function computePieGeometry(input: PieGeometryInput): { cx: number; cy: number; maxR: number } {
  const { bitmapWidth, bitmapHeight, padTop, padBottom } = input;
  const reserve = Math.max(0, input.labelReserve ?? 0);

  // Clamp padding so it never exceeds the bitmap. Without the upper bound a
  // malformed setPadding can push `cy` past the bottom edge — the resulting
  // pie has zero radius and would render off-screen anyway, but keeping `cy`
  // inside the bitmap avoids surprising downstream math (shadows, gradients,
  // future overlays that read the center).
  const top = Math.min(Math.max(0, padTop), bitmapHeight);
  const bottom = Math.min(Math.max(0, padBottom), bitmapHeight - top);
  const usableHeight = bitmapHeight - top - bottom;
  const usableWidth = Math.max(0, bitmapWidth - 2 * reserve);

  const cx = bitmapWidth / 2;

  // Radius the reserve + padding leave vs. the radius with no constraints at
  // all. When either band is the binding constraint the pie keeps at least
  // the floor share of the constraint-free radius; roomy layouts are
  // unaffected (the constrained half already wins the max).
  const constrainedHalf = Math.min(usableWidth, usableHeight) / 2;
  const fullHalf = Math.min(bitmapWidth, bitmapHeight) / 2;
  const maxR = Math.max(0, Math.max(constrainedHalf, fullHalf * MIN_PIE_FRACTION) * PIE_FIT_FACTOR);

  // Center in the usable band, but when the floor overrode the band (pie
  // taller than the space between the paddings) slide the center so the disk
  // stays inside the bitmap — overlapping a Title band beats clipping. A
  // couple of pixels of breathing room, shrunk when even that doesn't fit.
  const edgeMargin = Math.min(2, Math.max(0, bitmapHeight / 2 - maxR));
  const bandCenter = top + usableHeight / 2;
  const cy = Math.min(Math.max(bandCenter, maxR + edgeMargin), bitmapHeight - maxR - edgeMargin);

  return { cx, cy, maxR };
}

/**
 * One rounded corner where a slice's straight radial edge (at angle `theta`)
 * meets a circular boundary of radius `ringR` — the outer rim, or the inner
 * rim of a donut hole. The fillet is a circle of the given `radius`,
 * internally tangent to the ring when `outward` is true (it cuts into the
 * outer rim) or externally tangent when `outward` is false (it bulges away
 * from the inner rim, into the slice). `angleSign` is +1 at a slice's start
 * edge — the fillet's arc-tangent point sits at a larger angle than `theta`
 * — and -1 at its end edge.
 *
 * Both tangent points sit at distance `radius` from the fillet center by
 * construction: `lineR` locates the one on the straight edge (still at
 * angle `theta`), `archAngle` the one on the ring (still at radius `ringR`).
 */
function cornerFillet(args: { ringR: number; theta: number; radius: number; outward: boolean; angleSign: 1 | -1 }): {
  fx: number;
  fy: number;
  lineR: number;
  archAngle: number;
} {
  const { ringR, theta, radius, outward, angleSign } = args;
  const centerR = outward ? ringR - radius : ringR + radius;
  const delta = Math.asin(clamp(radius / centerR, 0, 1)) * angleSign;
  const archAngle = theta + delta;

  return {
    fx: centerR * Math.cos(archAngle),
    fy: centerR * Math.sin(archAngle),
    lineR: centerR * Math.cos(delta),
    archAngle,
  };
}

/**
 * Largest corner radius a slice can round with, before its four fillets
 * start overlapping — either along a ring (the outer and inner corners at
 * the same end share the slice's angular span) or across the ring's radial
 * depth (the outer and inner corners on the same straight edge share the
 * distance between them). Callers clamp the requested radius to this value
 * per slice, so thin rings and narrow slices degrade gracefully instead of
 * producing a self-intersecting path.
 */
function maxCornerRadius(args: { outerR: number; innerR: number; halfSpan: number }): number {
  const { outerR, innerR, halfSpan } = args;
  const s = Math.sin(Math.min(halfSpan, Math.PI / 2 - 0.001));

  const outerAngleLimit = (outerR * s) / (1 + s);
  const innerAngleLimit = innerR > 0 ? (innerR * s) / (1 - s) : Infinity;
  const depthLimit = (outerR - innerR) / 2;

  return Math.max(0, Math.min(outerAngleLimit, innerAngleLimit, depthLimit));
}

/**
 * Trim `text` so it paints within `maxWidth` using the context's current
 * font, appending an ellipsis when anything was cut. The common path — text
 * already fits — costs a single `measureText`.
 */
function truncateToWidth(context: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (context.measureText(text).width <= maxWidth) return text;

  let end = text.length - 1;
  while (end > 0 && context.measureText(`${text.slice(0, end)}…`).width > maxWidth) {
    end--;
  }
  if (end <= 0) return '';

  return `${text.slice(0, end)}…`;
}

/**
 * Layout record for a single outside label. `anchorX/Y` is the dot on the
 * slice edge (never moves). `elbowX/Y` is the radial kink point out from the
 * anchor along the slice midangle (also never moves after layout). `labelY`
 * is the text / rail y **after** the de-cluster pass — may differ from
 * `elbowY` when neighbors on the same side got pushed apart. Used only
 * during a render pass; not persisted between frames.
 */
interface OutsideLabelLayout {
  anchorX: number;
  anchorY: number;
  elbowX: number;
  elbowY: number;
  side: 1 | -1;
  // Label anchor on the outer label ring. X is pinned to the slice midangle's
  // natural radial position; Y is the PAV-adjusted value. Rails stay short
  // because the label sits near its own slice, not at a canvas-wide column.
  labelX: number;
  labelY: number;
  text: string;
  color: string;
}

// Thin wrapper over the shared blend-toward-white: guards non-hex (pie slice
// colors may be any CSS color) and expands shorthand `#rgb` so the 6-digit-only
// `lighten` doesn't read NaN channels, while reusing the one lighten impl.
function lightenColor(hex: string, amount: number): string {
  if (!hex.startsWith('#')) return hex;

  const full = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex;

  return lighten(full, amount);
}

/**
 * Parse a CSS color (hex or `rgb[a](...)`) to its RGBA channels in [0..255]
 * and [0..1] for alpha. Unsupported formats fall back to opaque black — good
 * enough for the inner-shadow rim blend where a sensible default is better
 * than a renderer crash.
 */
function parseCssColor(input: string): { r: number; g: number; b: number; a: number } {
  if (input.startsWith('#')) {
    // Expand shorthand `#rgb` — the fixed slices below would read half a
    // channel and NaN the rest (same guard as `lightenColor` above).
    const full = input.length === 4 ? `#${input[1]}${input[1]}${input[2]}${input[2]}${input[3]}${input[3]}` : input;

    return {
      r: parseInt(full.slice(1, 3), 16) || 0,
      g: parseInt(full.slice(3, 5), 16) || 0,
      b: parseInt(full.slice(5, 7), 16) || 0,
      a: 1,
    };
  }
  const match = input.match(/^rgba?\s*\(([^)]+)\)$/i);
  if (match) {
    const parts = match[1].split(',').map((p) => p.trim());
    return {
      r: Number.parseFloat(parts[0]) || 0,
      g: Number.parseFloat(parts[1]) || 0,
      b: Number.parseFloat(parts[2]) || 0,
      a: parts[3] === undefined ? 1 : Number.parseFloat(parts[3]),
    };
  }

  return { r: 0, g: 0, b: 0, a: 1 };
}

/**
 * Alpha-over composite: paint `overlay` on top of `base`, return the opaque
 * resulting color as a hex string. Used to resolve the inner-shadow rim
 * blend into a concrete gradient stop color.
 */
function blendOver(base: string, overlay: string): string {
  const b = parseCssColor(base);
  const o = parseCssColor(overlay);
  const a = o.a;
  const r = Math.round(o.r * a + b.r * (1 - a));
  const g = Math.round(o.g * a + b.g * (1 - a));
  const bb = Math.round(o.b * a + b.b * (1 - a));

  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${bb.toString(16).padStart(2, '0')}`;
}

export class PieRenderer implements PieSeriesRenderer {
  readonly kind = 'pie' as const;
  #data: PieSliceData[] = [];
  /**
   * Slices actually rendered. Equals {@link #data} unless "other" grouping is
   * active and the dataset exceeds `maxSlices` — then the smallest slices are
   * summed into a synthetic "Other" slice appended at the end. Every read
   * path (render, hit-test, hover / slice info, label reserve) goes through
   * this array so the grouped view is consistent across all surfaces.
   */
  #display: PieSliceData[] = [];
  /**
   * Index of the synthetic "Other" slice in {@link #display}, or -1 when
   * grouping didn't apply. Lets the color resolution pick the theme's muted
   * `pie.otherColor` for the aggregate instead of the next palette color.
   */
  #otherIndex = -1;
  #options: PieSeriesOptions;
  /** Index of the hovered slice (-1 = none). Set via {@link setHoverIndex}. */
  #hoverIndex = -1;
  /** Animated offset per slice (0..1), smoothly interpolated toward target. */
  #sliceOffsets: number[] = [];
  /** Drawn share of the full turn per display slice. It springs to the data's share on a data update. */
  #shares: ScalarSpring[] = [];
  /** Sweep per display slice in the last painted frame, so `hitTest` matches the screen. */
  #paintedAngles: number[] = [];
  #lastRenderTime = 0;
  /**
   * Outside-label reveal progress (0..1). Eased toward 1 on mount / data-swap
   * when `animate` is on; drives the leader-line draw-in and label fade-in
   * stagger. When `animate` is off (the default) this stays pinned at 1 so
   * labels paint fully-revealed on the first frame.
   */
  #labelReveal = 1;
  /**
   * Initial-load reveal clock — armed on the first empty → non-empty seed;
   * slices unfurl clockwise from 12 o'clock, then {@link #labelReveal}
   * chains in. Armed with `entryMs / 2` because the wave's full window is
   * `2 ×` its per-element duration and the pie treats `entryMs` as the
   * total sweep time.
   */
  readonly #introWave = new IntroWave();
  /**
   * Cached horizontal bitmap-pixel reserve for outside labels. Invalidated on
   * `setData` / `updateOptions`; computed lazily on first `render` call per
   * frame using the live canvas context for accurate `measureText`.
   */
  #labelReserveCache: { fontScale: number; font: string; reserve: number } | null = null;
  /**
   * Horizontal reserve the last `render` actually applied — 0 when outside
   * labels were auto-hidden below `MIN_LABELED_PIE_RADIUS`. `hitTest` reads
   * this instead of the measurement cache so hover geometry always matches
   * the painted frame.
   */
  #renderedLabelReserve = 0;
  #hole: PieHole | null = null;
  /** Subscribers notified on setData (pie has no TimeSeriesStore to piggy-back on). */
  #dataListeners: Array<() => void> = [];

  constructor(options?: Partial<PieSeriesOptions>) {
    this.#options = this.#mergeOptions(DEFAULT_OPTIONS, options ?? {});
  }

  /**
   * Merge partial options onto a base, deep-merging `sliceLabels` and `other`
   * so callers can override one field (e.g. `mode` or `maxSlices`) without
   * dropping sibling defaults.
   */
  #mergeOptions(base: PieSeriesOptions, incoming: Partial<PieSeriesOptions>): PieSeriesOptions {
    const merged: PieSeriesOptions = { ...base, ...incoming };
    if (incoming.sliceLabels !== undefined) {
      merged.sliceLabels = mergeLabelOpts(base.sliceLabels, incoming.sliceLabels);
    }
    if (typeof incoming.other === 'object' && typeof base.other === 'object') {
      merged.other = { ...base.other, ...incoming.other };
    }

    return merged;
  }

  /**
   * Build the display array from the raw data. When grouping applies, the
   * largest `maxSlices - 1` slices are kept in their original order; the rest
   * are summed into one "Other" slice appended at the end. Ranking uses the
   * layout-sanitized value so negative / non-finite entries can never outrank
   * a real slice.
   */
  #computeDisplayData(): PieSliceData[] {
    this.#otherIndex = -1;

    const other = resolveOther(this.#options.other);
    if (!other || this.#data.length <= other.maxSlices) return this.#data;

    const keepCount = Math.max(1, other.maxSlices - 1);
    const ranked = this.#data
      .map((slice, index) => ({ index, value: this.#sliceValue(slice.value) }))
      .sort((a, b) => b.value - a.value);
    const kept = new Set<number>();
    for (const entry of ranked.slice(0, keepCount)) {
      kept.add(entry.index);
    }

    const display: PieSliceData[] = [];
    let otherValue = 0;
    for (let i = 0; i < this.#data.length; i++) {
      if (kept.has(i)) {
        display.push(this.#data[i]);
      } else {
        otherValue += this.#sliceValue(this.#data[i].value);
      }
    }
    display.push({ label: other.label, value: otherValue, color: other.color });
    this.#otherIndex = display.length - 1;

    return display;
  }

  /**
   * Paint color for one display slice: explicit slice color → theme-driven
   * "Other" color for the synthetic aggregate → palette by index. The
   * `axis.textColor` fallback matches what {@link createTheme} derives for
   * `pie.otherColor`, so hand-built theme literals without the `pie` block
   * get the same muted tone.
   */
  #sliceColor(args: { index: number; palette: readonly string[]; theme: ChartTheme }): string {
    const { index, palette, theme } = args;
    const slice = this.#display[index];
    if (slice?.color) return slice.color;
    if (index === this.#otherIndex) return theme.pie?.otherColor ?? theme.axis.textColor;

    return palette[index % palette.length];
  }

  getData(): PieSliceData[] {
    return this.#data;
  }

  setData(data: unknown): void {
    const hadData = this.#data.length > 0;
    const slices = withoutNulls((data ?? []) as PieSliceInput[]);
    this.#reportUndrawable(slices);
    const previous = this.#display;
    this.#data = slices;
    this.#display = this.#computeDisplayData();
    // Keep the hover offsets of a live update, so a hovered slice stays out.
    if (this.#sliceOffsets.length !== this.#display.length) {
      this.#sliceOffsets = new Array(this.#display.length).fill(0);
    }

    // First seed only (empty → non-empty): arm the clockwise slice sweep.
    // Bulk re-seeds of a live series must never replay the intro.
    if (!hadData && this.#display.length > 0) {
      this.#introWave.arm(this.#entryMs() / 2);
    }
    this.#retargetShares({ previous, glide: hadData });

    // Reset reveal to 0 when either motion source is engaged (`animate`, or
    // the intro sweep that the labels chain after); otherwise keep it pinned
    // at 1 so the new data paints fully-revealed.
    this.#labelReveal = this.#options.animate || this.#introWave.active ? 0 : 1;
    this.#labelReserveCache = null;
    for (const listener of this.#dataListeners) {
      listener();
    }
  }

  /** The layout gives a negative or non-finite slice no arc; without a warning it just vanishes. */
  #reportUndrawable(slices: readonly PieSliceData[]): void {
    const undrawable = slices.filter((slice) => {
      const drawable = Number.isFinite(slice.value) && slice.value >= 0;

      return !drawable;
    });
    if (undrawable.length === 0) return;

    const first = undrawable[0];
    const count = undrawable.length === 1 ? '1 slice' : `${undrawable.length} slices`;
    warnDataOnce({
      token: this,
      topic: 'pie-undrawable',
      message:
        `pie: ${count} drawn with no arc, first "${first.label}" with value ${first.value}. ` +
        'A pie shows shares of a positive total; negative and non-finite values take no arc.',
    });
  }

  /**
   * Point each slice's spring at its share of the new total. A slice keeps its
   * spring by label, so a fast feed bends the motion without a kick; a new
   * slice grows from 0. When slices leave, the kept shares are scaled up to
   * fill the turn, so no gap opens.
   */
  #retargetShares(args: { previous: readonly PieSliceData[]; glide: boolean }): void {
    const now = performance.now();
    const total = this.#total();

    // Springs of a repeated label queue in slice order: the n-th "A" keeps the n-th "A" spring.
    const springsByLabel = new Map<string, ScalarSpring[]>();
    for (let i = 0; i < args.previous.length; i++) {
      const spring = this.#shares[i];
      if (spring === undefined) continue;

      const label = args.previous[i].label;
      const queue = springsByLabel.get(label) ?? [];
      queue.push(spring);
      springsByLabel.set(label, queue);
    }

    const kept = this.#display.map((slice) => springsByLabel.get(slice.label)?.shift());
    const keptShare = kept.reduce((sum, spring) => sum + (spring?.current ?? 0), 0);

    // With no slice in common there is nothing to glide from.
    const glide = args.glide && keptShare > 0 && !prefersReducedMotion();
    const settleMs = glide ? this.#updateMs() : 0;
    const rescale = Math.abs(keptShare - 1) > 1e-6;

    this.#shares = this.#display.map((slice, i) => {
      const target = total > 0 ? this.#sliceValue(slice.value) / total : 0;
      const previous = kept[i];

      if (settleMs === 0) {
        const spring = previous ?? new ScalarSpring(target);
        spring.snap(target, { now });

        return spring;
      }

      const fresh = previous === undefined || rescale;
      const spring = fresh ? new ScalarSpring((previous?.current ?? 0) / keptShare) : previous;
      if (fresh || spring.target !== target) spring.retarget(target, { now, settleMs });

      return spring;
    });
  }

  onDataChanged(listener: () => void): () => void {
    this.#dataListeners.push(listener);
    return () => {
      const i = this.#dataListeners.indexOf(listener);
      if (i >= 0) this.#dataListeners.splice(i, 1);
    };
  }

  updateOptions(options: Partial<PieSeriesOptions>): void {
    const prevMode = this.#options.sliceLabels?.mode;
    this.#options = this.#mergeOptions(this.#options, options ?? {});
    const nextMode = this.#options.sliceLabels?.mode;

    // Reveal animation restarts when outside-mode is newly engaged so the
    // leader lines draw in, rather than popping into place — but only when
    // `animate` is on; otherwise the labels snap to their final position.
    if (nextMode === 'outside' && prevMode !== 'outside') {
      this.#labelReveal = this.#options.animate ? 0 : 1;
    }

    // Grouping options may have changed — rebuild the display array and keep
    // the offsets in lockstep with its length so hover animation state never
    // indexes past the slice list (or keeps a stale tail alive).
    const previous = this.#display;
    this.#display = this.#computeDisplayData();
    if (this.#sliceOffsets.length !== this.#display.length) {
      this.#sliceOffsets = new Array(this.#display.length).fill(0);
    }

    // The data can change in the same render, before its options arrive; it must not glide then.
    const updatesOff = this.#updateMs() === 0;
    if (this.#display !== previous || updatesOff) {
      this.#retargetShares({ previous, glide: !updatesOff });
    }

    this.#labelReserveCache = null;
  }

  getColor(): string {
    return this.#display[0]?.color ?? this.#options.colors?.[0] ?? '#888';
  }

  /** Slices, those still leaving included: the same rows `getSliceInfo` lists. */
  getTotalLength(): number {
    return this.#display.length;
  }

  getLayerCount(): number {
    return 1;
  }

  setLayerVisible(_index: number, _visible: boolean): void {
    // Pie doesn't have layers.
  }

  isLayerVisible(_index: number): boolean {
    return true;
  }

  getLayerColors(): string[] {
    return [this.getColor()];
  }

  applyTheme(theme: ChartTheme, prev: ChartTheme): void {
    // Pie derives colors from the active theme at render time via the palette,
    // so no cached paint state to rewrite. But the outside-label reserve is
    // measured against the live font and cached — typography changes must
    // invalidate it so hitTest (which reads the cache ahead of the next render)
    // doesn't use a stale reserve from the previous theme.
    if (theme.typography.fontFamily !== prev.typography.fontFamily) {
      this.#labelReserveCache = null;
    }
  }

  /** Hit-test: which slice is at this bitmap coordinate? Returns index or -1. */
  hitTest(bx: number, by: number, bitmapWidth: number, bitmapHeight: number, padding?: RenderPadding): number {
    if (this.#display.length === 0) return -1;

    const total = this.#total();
    if (total <= 0) return -1;

    // Reserve actually applied by the last render (0 when labels were
    // auto-hidden). Before the first render it is 0 — hit-testing against a
    // slightly-larger pie is harmless for the single frame it takes the
    // renderer to prime.
    const labelReserve = this.#renderedLabelReserve;
    const { cx, cy, maxR } = computePieGeometry({
      bitmapWidth,
      bitmapHeight,
      padTop: padding?.top ?? 0,
      padBottom: padding?.bottom ?? 0,
      labelReserve,
    });
    const outerR = maxR;
    const innerR = outerR * this.#options.innerRadiusRatio;

    const dx = bx - cx;
    const dy = by - cy;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > outerR || dist < innerR) return -1;

    // Angle from top (matching render start)
    let mouseAngle = Math.atan2(dy, dx) + Math.PI / 2;
    if (mouseAngle < 0) mouseAngle += TWO_PI;

    const angles = this.#sliceAngles();
    let angle = 0;
    for (let i = 0; i < this.#display.length; i++) {
      const sliceAngle = angles[i];
      if (mouseAngle >= angle && mouseAngle < angle + sliceAngle) return i;

      angle += sliceAngle;
    }

    return -1;
  }

  setHoverIndex(index: number): boolean {
    if (this.#hoverIndex === index) return false;

    this.#hoverIndex = index;

    return true;
  }

  getHoverIndex(): number {
    return this.#hoverIndex;
  }

  getHoverInfo(theme: ChartTheme): HoverInfo | null {
    if (this.#hoverIndex < 0) return null;

    const slice = this.#display[this.#hoverIndex];
    if (!slice) return null;

    const total = this.#total();
    const palette = this.#options.colors ?? theme.seriesColors;

    return {
      label: slice.label,
      value: slice.value,
      percent: total > 0 ? (this.#sliceValue(slice.value) / total) * 100 : 0,
      color: this.#sliceColor({ index: this.#hoverIndex, palette, theme }),
    };
  }

  getHole(): PieHole | null {
    return this.#hole;
  }

  getSliceInfo(theme: ChartTheme): SliceInfo[] | null {
    if (this.#display.length === 0) return null;

    const total = this.#total();
    const palette = this.#options.colors ?? theme.seriesColors;

    return this.#display.map((d, i) => ({
      label: d.label,
      value: d.value,
      percent: total > 0 ? (this.#sliceValue(d.value) / total) * 100 : 0,
      color: this.#sliceColor({ index: i, palette, theme }),
    }));
  }

  /** Resolved slice-sweep duration — `entryMs` with the `false` sentinel
   *  normalized to `0` (pie stores raw public options, unlike the
   *  time-series renderers which normalize at the merge boundary). */
  #entryMs(): number {
    const raw = this.#options.entryMs;
    if (raw === false) return 0;

    return raw ?? DEFAULT_PIE_ENTRY;
  }

  /** Resolved slice-resize duration, with `false` normalized to `0`. */
  #updateMs(): number {
    const raw = this.#options.updateMs;
    if (raw === false) return 0;

    return Math.max(0, raw ?? DEFAULT_PIE_UPDATE);
  }

  /** Sweep per display slice: the last painted frame, or the data shares before the first paint. */
  #sliceAngles(): number[] {
    if (this.#paintedAngles.length === this.#display.length) return this.#paintedAngles;

    const total = this.#total();

    return this.#display.map((slice) => (total > 0 ? (this.#sliceValue(slice.value) / total) * TWO_PI : 0));
  }

  /**
   * Settle every reveal clock when a render pass has nothing to paint
   * (empty display or non-positive total). The clocks only advance inside
   * the paint path, so leaving them armed here would hold
   * {@link needsAnimation} true forever and busy-loop the frame scheduler
   * over a blank chart.
   */
  #settleRevealState(): void {
    this.#introWave.finish();
    this.#labelReveal = 1;
    for (const share of this.#shares) {
      share.snap(share.target);
    }
  }

  /** Returns true if animation is still in progress. */
  get needsAnimation(): boolean {
    if (this.#introWave.active) return true;
    if (this.#shares.some((share) => share.current !== share.target)) return true;

    // Label reveal runs on its own after the intro sweep (`animate` may be
    // off), so it must keep the frame loop alive independently. Resolved
    // mode, not the raw option — the default `sliceLabels: undefined`
    // resolves to `'outside'`. Runs until the render pass snaps the reveal
    // to exactly 1 — a lower cutoff would freeze the last stagger slots
    // (their local progress remaps `(reveal - 0.9) / 0.1`) mid-flight.
    if (resolveLabels(this.#options.sliceLabels).mode === 'outside' && this.#labelReveal < 1) return true;

    if (!this.#options.animate) return false;

    for (let i = 0; i < this.#sliceOffsets.length; i++) {
      const target = i === this.#hoverIndex ? 1 : 0;
      if (Math.abs(this.#sliceOffsets[i] - target) > 0.01) return true;
    }

    return false;
  }

  dispose(): void {
    this.#dataListeners = [];
    this.#data = [];
    this.#display = [];
    this.#otherIndex = -1;
    this.#sliceOffsets = [];
    this.#shares = [];
    this.#paintedAngles = [];
    this.#lastRenderTime = 0;
  }

  /**
   * @internal Test-only accessor for the animated slice offsets. The backing
   * `#sliceOffsets` field is ECMAScript-private and can't be reached via a
   * type-cast escape hatch, so the pie-animation regression tests use this
   * method to assert convergence behavior. Do not call from production code.
   */
  _inspectSliceOffsets(): readonly number[] {
    return this.#sliceOffsets;
  }

  /**
   * Layout-only sanitized slice value: finite and positive, else 0. Negative
   * and non-finite values would corrupt the arc sweep (a negative slice drags
   * the running angle backwards, desyncing fills / labels / hit-test, and a
   * `NaN` slips past the `total <= 0` guard since `NaN <= 0` is false), so they
   * contribute nothing to the geometry. The original value is still surfaced
   * verbatim in reported SliceInfo / HoverInfo.
   */
  #sliceValue(value: number): number {
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  /** Sum of layout-sanitized slice values — the denominator for every arc
   *  sweep and percentage. Always finite and ≥ 0. */
  #total(): number {
    let sum = 0;
    for (const d of this.#display) {
      sum += this.#sliceValue(d.value);
    }

    return sum;
  }

  /** Build the text shown for one slice given the resolved content mode. */
  #formatSliceLabel(slice: PieSliceData, total: number, content: Required<PieLabelsOptions>['content']): string {
    const percent = total > 0 ? (this.#sliceValue(slice.value) / total) * 100 : 0;
    const pctText = `${percent.toFixed(percent >= 10 ? 0 : 1)}%`;

    if (content === 'percent') return pctText;
    if (content === 'label') return slice.label;

    return `${slice.label}  ${pctText}`;
  }

  /** The widest text a slice label can show, so a live percent change cannot resize the pie. */
  #widestSliceLabel(slice: PieSliceData, content: Required<PieLabelsOptions>['content']): string {
    const widestPercent = '100%';

    if (content === 'percent') return widestPercent;
    if (content === 'label') return slice.label;

    return `${slice.label}  ${widestPercent}`;
  }

  /**
   * Bitmap-pixel horizontal reserve needed for outside labels. Measured using
   * the live `context` so font metrics match the paint path exactly. Cached
   * until `setData` / `updateOptions` fires (`#labelReserveCache` is cleared).
   *
   * Keyed by both `fontScale` (= `horizontalPixelRatio` — HiDPI changes) and
   * the active `context.font` string so a theme swap that changes the font
   * family / size busts the cache and triggers a fresh measurement.
   */
  #computeLabelReserve(
    context: CanvasRenderingContext2D,
    labels: Required<PieLabelsOptions>,
    fontScale: number,
  ): number {
    const font = context.font;
    if (
      this.#labelReserveCache &&
      this.#labelReserveCache.fontScale === fontScale &&
      this.#labelReserveCache.font === font
    ) {
      return this.#labelReserveCache.reserve;
    }

    let maxWidth = 0;
    for (const slice of this.#display) {
      const text = this.#widestSliceLabel(slice, labels.content);
      const w = context.measureText(text).width;
      if (w > maxWidth) maxWidth = w;
    }

    // A label's horizontal extent past the pie edge on its own side is:
    //   distance (radial to the label anchor) + railWidth (horizontal tail)
    //   + legPad (gap before text) + text width + a small safety cushion.
    // `distance` is clamped against `elbowLen` here to mirror the layout
    // formula so reserve and paint agree. Divided by PIE_FIT_FACTOR because
    // `computePieGeometry` shrinks the final radius by the same factor —
    // without this compensation the reserve would undershoot on narrow
    // canvases and labels would clip at the edge.
    const effectiveDistance = Math.max(labels.distance, labels.elbowLen);
    const extent = maxWidth + (effectiveDistance + Math.max(0, labels.railWidth) + labels.legPad + 4) * fontScale;
    const reserve = extent / PIE_FIT_FACTOR;

    this.#labelReserveCache = { fontScale, font, reserve };

    return reserve;
  }

  /**
   * Trace one slice's outline with its four corners rounded (two on the
   * outer rim, plus two on the inner rim when `innerR > 0`) instead of the
   * plain `arc` + `lineTo` sharp-corner path. `cornerRadius` must already be
   * clamped by the caller ({@link maxCornerRadius}) — this only draws.
   *
   * Each fillet is a small circle tangent to the ring and to the slice's
   * straight edge; the main arcs are inset to the fillets' tangent angles
   * instead of the slice's raw start/end angles. A closure keeps the sweep
   * direction for each fillet's tiny arc correct regardless of which corner
   * it's rounding, by always turning the shorter way between its two tangent
   * points rather than reasoning about clockwise/anticlockwise per corner.
   */
  #traceRoundedSlice(
    context: CanvasRenderingContext2D,
    args: {
      sliceCx: number;
      sliceCy: number;
      outerR: number;
      innerR: number;
      startAngle: number;
      endAngle: number;
      cornerRadius: number;
    },
  ): void {
    const { sliceCx, sliceCy, outerR, innerR, startAngle, endAngle, cornerRadius } = args;

    const point = (r: number, theta: number): [number, number] => [
      sliceCx + r * Math.cos(theta),
      sliceCy + r * Math.sin(theta),
    ];
    const fillet = (fx: number, fy: number, from: [number, number], to: [number, number]): void => {
      const fcx = sliceCx + fx;
      const fcy = sliceCy + fy;
      const a0 = Math.atan2(from[1] - fcy, from[0] - fcx);
      const a1 = Math.atan2(to[1] - fcy, to[0] - fcx);
      let delta = a1 - a0;
      while (delta > Math.PI) delta -= TWO_PI;
      while (delta <= -Math.PI) delta += TWO_PI;
      context.arc(fcx, fcy, cornerRadius, a0, a0 + delta, delta < 0);
    };

    const outerStart = cornerFillet({
      ringR: outerR,
      theta: startAngle,
      radius: cornerRadius,
      outward: true,
      angleSign: 1,
    });
    const outerEnd = cornerFillet({
      ringR: outerR,
      theta: endAngle,
      radius: cornerRadius,
      outward: true,
      angleSign: -1,
    });
    const outerStartLine = point(outerStart.lineR, startAngle);
    const outerStartArc = point(outerR, outerStart.archAngle);
    const outerEndArc = point(outerR, outerEnd.archAngle);
    const outerEndLine = point(outerEnd.lineR, endAngle);

    if (innerR > 0) {
      const innerStart = cornerFillet({
        ringR: innerR,
        theta: startAngle,
        radius: cornerRadius,
        outward: false,
        angleSign: 1,
      });
      const innerEnd = cornerFillet({
        ringR: innerR,
        theta: endAngle,
        radius: cornerRadius,
        outward: false,
        angleSign: -1,
      });
      const innerStartLine = point(innerStart.lineR, startAngle);
      const innerEndLine = point(innerEnd.lineR, endAngle);
      const innerEndArc = point(innerR, innerEnd.archAngle);
      const innerStartArc = point(innerR, innerStart.archAngle);

      context.moveTo(...innerStartLine);
      context.lineTo(...outerStartLine);
      fillet(outerStart.fx, outerStart.fy, outerStartLine, outerStartArc);
      context.arc(sliceCx, sliceCy, outerR, outerStart.archAngle, outerEnd.archAngle);
      fillet(outerEnd.fx, outerEnd.fy, outerEndArc, outerEndLine);
      context.lineTo(...innerEndLine);
      fillet(innerEnd.fx, innerEnd.fy, innerEndLine, innerEndArc);
      context.arc(sliceCx, sliceCy, innerR, innerEnd.archAngle, innerStart.archAngle, true);
      fillet(innerStart.fx, innerStart.fy, innerStartArc, innerStartLine);

      return;
    }

    context.moveTo(sliceCx, sliceCy);
    context.lineTo(...outerStartLine);
    fillet(outerStart.fx, outerStart.fy, outerStartLine, outerStartArc);
    context.arc(sliceCx, sliceCy, outerR, outerStart.archAngle, outerEnd.archAngle);
    fillet(outerEnd.fx, outerEnd.fy, outerEndArc, outerEndLine);
    context.lineTo(sliceCx, sliceCy);
  }

  /**
   * Draw one outside label: anchor dot → radial elbow (per-slice, at slice
   * midangle) → short diagonal to the de-cluster-adjusted rail y → horizontal
   * rail → text. Keeping the elbow local to each slice is what stops leader
   * lines from cutting across the pie when several small slices cluster near
   * 12 o'clock or 6 o'clock.
   */
  #drawOutsideLabel(args: {
    context: CanvasRenderingContext2D;
    entry: OutsideLabelLayout;
    textColor: string;
    labels: Required<PieLabelsOptions>;
    hpr: number;
    progress: number;
    bitmapWidth: number;
  }): void {
    const { context, entry, textColor, labels, hpr, progress, bitmapWidth } = args;

    if (progress <= 0) return;

    const { anchorX, anchorY, elbowX, elbowY, side, text, color, labelX, labelY } = entry;
    // Label sits next to its own slice on the outer label ring — rails stay
    // short. Text starts `legPad` past the label anchor in the textAlign
    // direction.
    const textX = labelX + side * labels.legPad * hpr;

    // Progress drives a three-segment draw-in: anchor dot → elbow → rail/text.
    // Weights 0.15 / 0.45 / 0.40 make the dot pop first, then the diagonal
    // grows, then the horizontal rail slides out with the text.
    const dotP = clamp(progress / 0.15, 0, 1);
    const elbowP = clamp((progress - 0.15) / 0.45, 0, 1);
    const railP = clamp((progress - 0.6) / 0.4, 0, 1);

    context.save();
    context.globalAlpha = dotP;
    context.fillStyle = color;
    context.beginPath();
    context.arc(anchorX, anchorY, 2.5 * hpr, 0, TWO_PI);
    context.fill();
    context.restore();

    if (elbowP > 0) {
      context.save();
      context.globalAlpha = elbowP;
      context.strokeStyle = color;
      context.lineWidth = 1 * hpr;
      context.lineCap = 'round';
      context.beginPath();
      context.moveTo(anchorX, anchorY);

      // Segment 1: anchor → local elbow (natural radial direction).
      const segAX = anchorX + (elbowX - anchorX) * elbowP;
      const segAY = anchorY + (elbowY - anchorY) * elbowP;
      context.lineTo(segAX, segAY);

      if (railP > 0) {
        // Segment 2: elbow → (labelX, labelY). After Stage 3 the elbow has
        // already been shifted to `labelY`, so this leg is a pure horizontal
        // rail; `labelY` may differ from its natural radial position when
        // PAV spread adjacent-slice labels to resolve a vertical collision.
        const segBX = elbowX + (labelX - elbowX) * railP;
        const segBY = elbowY + (labelY - elbowY) * railP;
        context.lineTo(segBX, segBY);
      }

      context.stroke();
      context.restore();
    }

    if (railP > 0) {
      // When the radius floor in `computePieGeometry` overrode the label
      // reserve, the text may no longer fit between its anchor and the canvas
      // edge — trim to an ellipsis instead of clipping mid-glyph.
      const edgePad = 2 * hpr;
      const maxTextWidth = side >= 0 ? bitmapWidth - edgePad - textX : textX - edgePad;
      const paintText = truncateToWidth(context, text, maxTextWidth);
      if (paintText.length === 0) return;

      context.save();
      context.globalAlpha = railP;
      context.fillStyle = textColor;
      context.textAlign = side >= 0 ? 'left' : 'right';
      context.textBaseline = 'middle';
      context.fillText(paintText, textX, labelY);
      context.restore();
    }
  }

  /**
   * Lay out one outside label per eligible slice. Returns entries in original
   * slice order so the caller can map by index to reveal progress / explode.
   *
   * Radial per-slice layout: each label sits on its own slice's radial ray at
   * radius `outerR + distance`. Rails stay short regardless of slice angle
   * because the label is placed next to its slice, not at a canvas-wide
   * column. PAV resolves vertical crowding by adjusting Y (labelX stays
   * pinned to the slice's midangle ray).
   *
   * Side assignment is purely geometric (sign of cos). `balanceSides` is a
   * no-op here because each label's X is tied to its slice — forcing a slice
   * to the opposite side would mean flipping text direction without moving
   * the label, which would push text across the pie.
   */
  #layoutOutsideLabels(args: {
    cx: number;
    cy: number;
    outerR: number;
    total: number;
    palette: readonly string[];
    theme: ChartTheme;
    labels: Required<PieLabelsOptions>;
    hpr: number;
    bitmapHeight: number;
  }): Array<OutsideLabelLayout | null> {
    const { cx, cy, outerR, total, palette, theme, labels, hpr, bitmapHeight } = args;
    const entries: Array<OutsideLabelLayout | null> = new Array(this.#display.length).fill(null);
    const elbowRadial = labels.elbowLen * hpr;
    // Clamp `distance` against `elbowLen` so the label ring sits outside the
    // elbow stub — otherwise the stub would point inward on a pure-radial
    // slice.
    const distance = Math.max(labels.distance, labels.elbowLen) * hpr;
    const railWidth = Math.max(0, labels.railWidth) * hpr;

    type Pending = { entry: OutsideLabelLayout };
    const pending: Pending[] = [];

    let angle = -Math.PI / 2;
    const minSliceRad = labels.minSliceAngle * DEG_TO_RAD;
    const angles = this.#sliceAngles();

    for (let i = 0; i < this.#display.length; i++) {
      const slice = this.#display[i];
      const sliceAngle = angles[i];

      if (sliceAngle >= minSliceRad) {
        const midAngle = angle + sliceAngle / 2;
        const explodeOffset = this.#sliceOffsets[i] * (8 * hpr);
        const cos = Math.cos(midAngle);
        const sin = Math.sin(midAngle);
        const side: 1 | -1 = cos >= 0 ? 1 : -1;
        const anchorX = cx + cos * (outerR + explodeOffset);
        const anchorY = cy + sin * (outerR + explodeOffset);
        const elbowX = cx + cos * (outerR + explodeOffset + elbowRadial);
        const elbowY = cy + sin * (outerR + explodeOffset + elbowRadial);
        // Label anchor = radial point on the outer ring + a fixed horizontal
        // extension (`railWidth`) in the text direction. This keeps the
        // elbow → label horizontal leg a consistent length for every slice
        // regardless of midangle, so the visible "rail" doesn't shrink to
        // nothing for near-pole labels.
        const ringX = cx + cos * (outerR + explodeOffset + distance);
        const labelX = ringX + side * railWidth;
        const labelY = cy + sin * (outerR + explodeOffset + distance);

        const entry: OutsideLabelLayout = {
          anchorX,
          anchorY,
          elbowX,
          elbowY,
          side,
          labelX,
          labelY,
          text: this.#formatSliceLabel(slice, total, labels.content),
          color: this.#sliceColor({ index: i, palette, theme }),
        };
        entries[i] = entry;
        pending.push({ entry });
      }

      angle += sliceAngle;
    }

    // PAV packing per side. Sort by labelY ascending (top first) and let the
    // natural geometric order drive the stacking — no slice-index tie-break,
    // because forcing an earlier (farther-from-pole) slice above a later
    // (closer-to-pole) one flips the Y relation and drags labels far from
    // their slices.
    const minGap = Math.max(1, labels.fontSize * labels.labelGap) * hpr;
    const topBound = labels.fontSize * hpr;
    const bottomBound = bitmapHeight - labels.fontSize * hpr;

    for (const side of [1, -1] as const) {
      const onSide: OutsideLabelLayout[] = [];
      for (const p of pending) {
        if (p.entry.side === side) onSide.push(p.entry);
      }
      if (onSide.length === 0) continue;

      onSide.sort((a, b) => a.labelY - b.labelY);

      // Each group covers onSide[startIdx..startIdx+count-1]. Center is the
      // weighted mean of member ideal y's (sumIdeal / count); members occupy
      // [center - (count-1)*minGap/2 .. center + (count-1)*minGap/2] at
      // minGap spacing.
      type Group = { count: number; sumIdeal: number; startIdx: number };
      const groups: Group[] = [];

      for (let i = 0; i < onSide.length; i++) {
        groups.push({ count: 1, sumIdeal: onSide[i].labelY, startIdx: i });

        // Cascade-merge while the last group's top overlaps the previous
        // group's bottom at minGap spacing.
        while (groups.length >= 2) {
          const a = groups[groups.length - 2];
          const b = groups[groups.length - 1];
          const aCenter = a.sumIdeal / a.count;
          const bCenter = b.sumIdeal / b.count;
          const aBottom = aCenter + ((a.count - 1) * minGap) / 2;
          const bTop = bCenter - ((b.count - 1) * minGap) / 2;

          if (bTop >= aBottom + minGap) break;

          a.count += b.count;
          a.sumIdeal += b.sumIdeal;
          groups.pop();
        }
      }

      // Bound fixup. Shift the first group down if it pokes above topBound,
      // cascade-merging forward; then shift the last group up if it pokes
      // below bottomBound, cascade-merging backward. If the result is a
      // single group taller than the viewport, center it — a few labels at
      // the edges is the least-bad option for a fully-saturated side.
      if (groups.length > 0) {
        const first = groups[0];
        const fCenter = first.sumIdeal / first.count;
        const fTop = fCenter - ((first.count - 1) * minGap) / 2;
        if (fTop < topBound) {
          first.sumIdeal += (topBound - fTop) * first.count;

          while (groups.length >= 2) {
            const a = groups[0];
            const b = groups[1];
            const aCenter = a.sumIdeal / a.count;
            const bCenter = b.sumIdeal / b.count;
            const aBottom = aCenter + ((a.count - 1) * minGap) / 2;
            const bTop = bCenter - ((b.count - 1) * minGap) / 2;
            if (bTop >= aBottom + minGap) break;

            a.count += b.count;
            a.sumIdeal += b.sumIdeal;
            groups.splice(1, 1);
          }
        }
      }

      if (groups.length > 0) {
        const last = groups[groups.length - 1];
        const lCenter = last.sumIdeal / last.count;
        const lBottom = lCenter + ((last.count - 1) * minGap) / 2;
        if (lBottom > bottomBound) {
          last.sumIdeal -= (lBottom - bottomBound) * last.count;

          while (groups.length >= 2) {
            const a = groups[groups.length - 2];
            const b = groups[groups.length - 1];
            const aCenter = a.sumIdeal / a.count;
            const bCenter = b.sumIdeal / b.count;
            const aBottom = aCenter + ((a.count - 1) * minGap) / 2;
            const bTop = bCenter - ((b.count - 1) * minGap) / 2;
            if (bTop >= aBottom + minGap) break;

            a.count += b.count;
            a.sumIdeal += b.sumIdeal;
            groups.pop();
          }
        }
      }

      // Saturation fallback: a single oversized group gets centered.
      const viewCenter = (topBound + bottomBound) / 2;
      for (const g of groups) {
        const span = (g.count - 1) * minGap;
        const c = g.sumIdeal / g.count;
        if (span > bottomBound - topBound && c - span / 2 < topBound) {
          g.sumIdeal = viewCenter * g.count;
        }
      }

      // Emit final labelY per member at PAV-computed positions. Natural
      // Y-sort order preserved — earliest-sorted (smallest ideal Y) lands
      // on top.
      for (const g of groups) {
        const center = g.sumIdeal / g.count;
        for (let k = 0; k < g.count; k++) {
          onSide[g.startIdx + k].labelY = center + (k - (g.count - 1) / 2) * minGap;
        }
      }
    }

    // Stage 3: re-anchor the elbow so the leader line ends with a HORIZONTAL
    // segment into the text. The elbow sits at labelY (so the elbow → label
    // leg is pure horizontal); its X is chosen so the horizontal leg runs
    // OUTWARD — toward the text, never back into the pie.
    //
    // Two cases:
    // - |dy| ≤ elbowLen: compute the circle-around-anchor X offset that
    //   corresponds to a natural radial stub.
    // - |dy| > elbowLen: degenerate (near-pole slices where labelY is far
    //   from anchorY vertically). Put the elbow halfway between anchorX and
    //   labelX so both legs move monotonically in the text direction.
    //
    // In either case the final elbowX is clamped to the interval spanned by
    // anchorX and labelX so it never overshoots past the label — that's
    // what was producing the reversed rails at small `distance`, where the
    // natural circle offset could exceed the label's horizontal reach
    // `|cos| * distance`.
    for (const p of pending) {
      const e = p.entry;
      const dy = e.labelY - e.anchorY;
      let proposedElbowX: number;
      if (Math.abs(dy) <= elbowRadial) {
        const dx = e.side * Math.sqrt(Math.max(0, elbowRadial * elbowRadial - dy * dy));
        proposedElbowX = e.anchorX + dx;
      } else {
        proposedElbowX = (e.anchorX + e.labelX) / 2;
      }
      const lo = Math.min(e.anchorX, e.labelX);
      const hi = Math.max(e.anchorX, e.labelX);
      e.elbowX = Math.max(lo, Math.min(hi, proposedElbowX));
      e.elbowY = e.labelY;
    }

    return entries;
  }

  render(ctx: SeriesRenderContext): void {
    if (this.#display.length === 0) {
      this.#hole = null;
      this.#settleRevealState();

      return;
    }

    const { scope, theme, padding } = ctx;
    const { context, bitmapSize, horizontalPixelRatio, verticalPixelRatio } = scope;

    const now = performance.now();
    // Clamp dt: when the renderer goes idle (animation finished, no markDirty),
    // `lastRenderTime` is stale by however long the user paused. An unclamped dt
    // makes the next hover snap to its target in one frame — which looks like
    // "animation stopped working" after the first burst of activity.
    const dt = this.#lastRenderTime ? Math.min(0.05, (now - this.#lastRenderTime) / 1000) : 0;
    this.#lastRenderTime = now;

    const total = this.#total();
    if (total <= 0) {
      this.#hole = null;
      this.#settleRevealState();

      return;
    }

    // Initial-load sweep: slices unfurl clockwise from 12 o'clock behind
    // `revealAngle`; labels chain in once the sweep completes.
    this.#introWave.tick(now);
    const introActive = this.#introWave.active;
    const revealAngle = -Math.PI / 2 + this.#introWave.sweep() * TWO_PI;

    this.#paintedAngles = this.#shares.map((share) => {
      share.tick(now);

      return share.current * TWO_PI;
    });
    const angles = this.#paintedAngles;

    // Hovered-slice explode offset. When `animate` is off (the default) the
    // effect is skipped entirely — the hovered slice stays in place, and
    // hover feedback is left to the tooltip / legend / cursor change.
    const hoverRate = 12;
    while (this.#sliceOffsets.length < this.#display.length) {
      this.#sliceOffsets.push(0);
    }
    if (this.#options.animate) {
      for (let i = 0; i < this.#display.length; i++) {
        const target = i === this.#hoverIndex ? 1 : 0;
        this.#sliceOffsets[i] = smoothToward(this.#sliceOffsets[i], target, hoverRate, dt);
      }
    }

    const labels = resolveLabels(this.#options.sliceLabels);

    // Tween reveal only when the entrance animation is opted in; otherwise
    // the value stays pinned at 1 (set in `setData` / `updateOptions`) and
    // labels paint fully revealed from the first frame. Font set before
    // measuring so `measureText` reports paint-accurate widths.
    context.font = `${labels.fontSize * horizontalPixelRatio}px ${theme.typography.fontFamily}`;
    if (labels.mode === 'outside' && !introActive && this.#labelReveal < 1) {
      this.#labelReveal = smoothToward(this.#labelReveal, 1, 6, dt);
      // The exponential never reaches 1 on its own; snap once the residual
      // is invisible so the last staggered labels finish their rails and the
      // frame loop can go idle.
      if (this.#labelReveal >= 0.995) this.#labelReveal = 1;
    }

    const palette = this.#options.colors ?? theme.seriesColors;
    let labelReserve = labels.mode === 'outside' ? this.#computeLabelReserve(context, labels, horizontalPixelRatio) : 0;

    // Padding arrives in CSS pixels; geometry is in bitmap pixels.
    const geometryInput = {
      bitmapWidth: bitmapSize.width,
      bitmapHeight: bitmapSize.height,
      padTop: padding.top * verticalPixelRatio,
      padBottom: padding.bottom * verticalPixelRatio,
    };
    let { cx, cy, maxR } = computePieGeometry({ ...geometryInput, labelReserve });

    // Coin-sized pie — leader-line labels degenerate into overlapping
    // spaghetti. Drop them, reclaim their reserve, and let the legend carry
    // the per-slice data.
    let outsideLabelsVisible = labels.mode === 'outside';
    if (outsideLabelsVisible && maxR < MIN_LABELED_PIE_RADIUS * horizontalPixelRatio) {
      outsideLabelsVisible = false;
      labelReserve = 0;
      ({ cx, cy, maxR } = computePieGeometry({ ...geometryInput, labelReserve }));
    }

    // hitTest mirrors the effective reserve so hover geometry matches paint.
    this.#renderedLabelReserve = labelReserve;

    const outerR = maxR;
    const innerR = outerR * this.#options.innerRadiusRatio;
    this.#hole = {
      x: cx / horizontalPixelRatio,
      y: cy / verticalPixelRatio,
      innerRadius: innerR / horizontalPixelRatio,
      outerRadius: outerR / horizontalPixelRatio,
    };
    // A sole visible slice is a full disk: a pad would cut a seam at 12 o'clock.
    const visibleSliceCount = this.#display.filter((slice) => this.#sliceValue(slice.value) > 0).length;
    const soleSlice = visibleSliceCount === 1;
    const pad = soleSlice ? 0 : this.#options.padAngle * DEG_TO_RAD;
    const requestedCornerRadius = (this.#options.cornerRadius ?? 3) * horizontalPixelRatio;
    const explodeDistance = 8 * horizontalPixelRatio;
    const shadow = this.#options.shadow ?? false;
    const shadowStyle = resolveShadow(shadow);
    const innerShadow = this.#options.innerShadow ?? false;
    const innerShadowStyle = resolveInnerShadow(innerShadow);
    const useGradient = this.#options.gradient !== false;

    let angle = -Math.PI / 2;

    // Draw slices
    for (let i = 0; i < this.#display.length; i++) {
      const sliceAngle = angles[i];
      const startAngle = angle + pad / 2;
      let endAngle = angle + sliceAngle - pad / 2;
      const midAngle = angle + sliceAngle / 2;
      const color = this.#sliceColor({ index: i, palette, theme });

      // Clockwise unfurl: a slice the reveal front hasn't reached is skipped
      // entirely; the slice under the front renders partially, its trailing
      // edge pinned to `revealAngle` until the sweep passes.
      if (introActive) {
        if (startAngle >= revealAngle) {
          angle += sliceAngle;
          continue;
        }

        endAngle = Math.min(endAngle, revealAngle);
      }

      // Degenerate slice — sliceAngle collapses below pad, leaving no
      // visible wedge once the two pad/2 gaps are carved out. Advance the
      // cursor and skip the fill; if we didn't, canvas.arc would interpret
      // the inverted start/end as an anticlockwise sweep and fill nearly
      // the whole disk with this slice's color.
      if (endAngle <= startAngle) {
        angle += sliceAngle;
        continue;
      }

      // Explode offset
      const offset = this.#sliceOffsets[i] * explodeDistance;
      const ox = Math.cos(midAngle) * offset;
      const oy = Math.sin(midAngle) * offset;
      const sliceCx = cx + ox;
      const sliceCy = cy + oy;

      const fullRing = soleSlice && endAngle - startAngle >= TWO_PI - 1e-6;
      const cornerRadius =
        requestedCornerRadius > 0.5 && !fullRing
          ? Math.min(requestedCornerRadius, maxCornerRadius({ outerR, innerR, halfSpan: (endAngle - startAngle) / 2 }))
          : 0;

      context.beginPath();
      if (fullRing) {
        context.arc(sliceCx, sliceCy, outerR, 0, TWO_PI);
        if (innerR > 0) {
          // Opposite winding cuts the hole under the default nonzero fill rule.
          context.moveTo(sliceCx + innerR, sliceCy);
          context.arc(sliceCx, sliceCy, innerR, TWO_PI, 0, true);
        }
      } else if (cornerRadius > 0.5) {
        this.#traceRoundedSlice(context, { sliceCx, sliceCy, outerR, innerR, startAngle, endAngle, cornerRadius });
      } else {
        context.arc(sliceCx, sliceCy, outerR, startAngle, endAngle);
        if (innerR > 0) {
          context.arc(sliceCx, sliceCy, innerR, endAngle, startAngle, true);
        } else {
          context.lineTo(sliceCx, sliceCy);
        }
      }
      context.closePath();

      // Slice fill. The radial depth gradient (lighter center → flat edge) is
      // on by default; `gradient: false` paints a flat solid color instead.
      // `innerShadow` is orthogonal — when on it adds a dark rim band near the
      // outer edge via the same gradient (a second stop blending the slice
      // color toward the rim color, no extra draw pass), so it still applies
      // even with the depth highlight disabled. `depth` ∈ (0, 1] places the
      // inflection at `(1 - depth)` of the radial span.
      if (useGradient || innerShadow) {
        const grad = context.createRadialGradient(sliceCx, sliceCy, innerR || 0, sliceCx, sliceCy, outerR);
        grad.addColorStop(0, useGradient ? lightenColor(color, 0.15) : color);
        if (innerShadow) {
          const inflection = Math.max(0, Math.min(0.999, 1 - innerShadowStyle.depth));
          grad.addColorStop(inflection, color);
          grad.addColorStop(1, blendOver(color, innerShadowStyle.color));
        } else {
          grad.addColorStop(1, color);
        }
        context.fillStyle = grad;
      } else {
        context.fillStyle = color;
      }

      // Ambient shadow (opt-in) + hover-lift shadow (animate-gated). The
      // two stack additively: the hover offset just deepens the ambient.
      const hoverDepth = this.#sliceOffsets[i];
      if (shadow || hoverDepth > 0.01) {
        const ambientAlpha = shadow ? 1 : 0;
        const hoverAlpha = hoverDepth;
        context.shadowColor = shadow ? shadowStyle.color : 'rgba(0,0,0,0.25)';
        context.shadowBlur = (shadowStyle.blur * ambientAlpha + 12 * hoverAlpha) * horizontalPixelRatio;
        context.shadowOffsetX = shadowStyle.offsetX * ambientAlpha * horizontalPixelRatio + ox * 0.3 * hoverAlpha;
        context.shadowOffsetY = shadowStyle.offsetY * ambientAlpha * verticalPixelRatio + oy * 0.3 * hoverAlpha;
      }
      context.fill();
      context.shadowColor = 'transparent';
      context.shadowBlur = 0;
      context.shadowOffsetX = 0;
      context.shadowOffsetY = 0;

      angle += sliceAngle;
    }

    if (labels.mode === 'none') return;
    if (labels.mode === 'outside' && !outsideLabelsVisible) return;

    // Labels pass — mode dispatches to either on-slice text (inside) or
    // leader-line layout (outside). `measureText` uses the font set above.
    angle = -Math.PI / 2;

    const textColor = theme.tooltip.textColor;

    if (labels.mode === 'outside') {
      const layout = this.#layoutOutsideLabels({
        cx,
        cy,
        outerR,
        total,
        palette,
        theme,
        labels,
        hpr: horizontalPixelRatio,
        bitmapHeight: bitmapSize.height,
      });

      // Stagger step scales down at high slice counts so the last slice's
      // start never exceeds 0.9 of the reveal — fixes the ≥17-slice case
      // where a fixed 0.06 step pushed `staggerStart` past 1, making the
      // denominator `1 - staggerStart` go negative and slices 17+ pop to
      // full opacity on frame 1.
      const staggerStep = layout.length > 1 ? Math.min(0.06, 0.9 / (layout.length - 1)) : 0;

      for (let i = 0; i < layout.length; i++) {
        const entry = layout[i];
        if (entry === null) continue;

        const staggerStart = i * staggerStep;
        const progress = clamp((this.#labelReveal - staggerStart) / (1 - staggerStart), 0, 1);
        this.#drawOutsideLabel({
          context,
          entry,
          textColor,
          labels,
          hpr: horizontalPixelRatio,
          progress,
          bitmapWidth: bitmapSize.width,
        });
      }

      return;
    }

    // inside mode
    const labelR = innerR > 0 ? (outerR + innerR) / 2 : outerR * 0.65;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    const minSliceRad = labels.minSliceAngle * DEG_TO_RAD;

    for (let i = 0; i < this.#display.length; i++) {
      const slice = this.#display[i];
      const sliceAngle = angles[i];
      if (sliceAngle >= minSliceRad) {
        const midAngle = angle + sliceAngle / 2;
        const offset = this.#sliceOffsets[i] * explodeDistance;
        const sliceColor = this.#sliceColor({ index: i, palette, theme });
        const text = this.#formatSliceLabel(slice, total, labels.content);

        // Skip when the text won't fit the slice chord at `labelR`, or when a
        // donut ring is too thin for the font. Only enforce the chord check
        // for slices narrower than a half-circle — `2 * labelR * sin(θ/2)`
        // is the chord between two points `θ` apart, which is a useful
        // width bound only while `θ < π`. Wide slices (> 180°) have more
        // than half the disk available and the chord formula would start
        // shrinking again, falsely reporting "no fit" for a slice that
        // visibly has tons of room.
        const textWidth = context.measureText(text).width;
        const minRing = labels.fontSize * 1.2 * horizontalPixelRatio;
        const chord = sliceAngle < Math.PI ? 2 * labelR * Math.sin(sliceAngle / 2) : 2 * labelR;
        const tooNarrow = textWidth > chord - 4 * horizontalPixelRatio;
        const tooThin = innerR > 0 && labelR - innerR < minRing;
        // During the intro sweep each label fades in just behind the reveal
        // front, so text never sits on a wedge that hasn't unfurled yet.
        const introAlpha = introActive ? clamp((revealAngle - (angle + sliceAngle)) / 0.35, 0, 1) : 1;
        if (!tooNarrow && !tooThin && introAlpha > 0) {
          const lx = cx + Math.cos(midAngle) * (labelR + offset);
          const ly = cy + Math.sin(midAngle) * (labelR + offset);
          const faded = introAlpha < 1;
          if (faded) {
            context.save();
            context.globalAlpha *= introAlpha;
          }
          context.fillStyle = isLightColor(sliceColor) ? '#000000' : '#ffffff';
          context.fillText(text, lx, ly);
          if (faded) context.restore();
        }
      }
      angle += sliceAngle;
    }
  }
}

/** Series definition for `chart.addSeries` — keeps the chart renderer-agnostic
 *  so hosts that never render pies don't bundle this module. */
export const PieSeriesDef: SeriesDefinition<PieSeriesOptions> = {
  type: 'pie',
  create: (_env, options) => new PieRenderer({ ...options }),
};
