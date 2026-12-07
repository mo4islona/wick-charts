/**
 * Animation config — single home for:
 *
 *   1. Default durations (`DEFAULT_*`) — shared baselines consumed by
 *      {@link AnimationConfig.resolve}, the renderer factories, and the
 *      axis tick-fade tracker.
 *   2. Public {@link AnimationsConfig} shape — what users pass to
 *      `ChartOptions.animations`.
 *   3. Runtime {@link AnimationConfig} class — resolved view with every
 *      field concrete plus `defaults(kind)` / `overrides(kind)` helpers
 *      for the chart's `addXSeries` option-merge.
 */

import type { SeriesKind } from '../series/types';
import type { VisibleRange, YRange } from '../types';
import { spring } from './spring';
import { type AnimationTime, resolveAnimationTime } from './time';
import type { TransitionFactory } from './transition';
import { hermite } from './y-range-hermite';
import { snap } from './y-range-snap';

// =============================================================================
// Internal shared baselines
// =============================================================================

const DEFAULT_SERIES_ENTRY = 250;
const DEFAULT_SERIES_SMOOTH = 250;
const DEFAULT_SERIES_INTRO = 500;

/**
 * History-prepend reveal — per-element wave duration; the full reveal lasts
 * ~2×. Shorter than the initial-load intro: load-more fires repeatedly while
 * the user pans, so the reveal must read as a soft arrival, not a ceremony.
 */
export const DEFAULT_HISTORY_REVEAL = 400;

// =============================================================================
// Per-series-type defaults (public)
// =============================================================================

/** Line entrance tween duration. */
export const DEFAULT_LINE_ENTRY = DEFAULT_SERIES_ENTRY;
/** Line live-value chase duration. */
export const DEFAULT_LINE_SMOOTH = DEFAULT_SERIES_SMOOTH;
/** Line initial-load reveal — per-element wave duration; the full intro lasts ~2×. */
export const DEFAULT_LINE_INTRO = DEFAULT_SERIES_INTRO;
/** Pulse cycle period for the line last-point halo. Periodic loop, not a one-shot transition. */
export const DEFAULT_LINE_PULSE = 600;

/** Candlestick entrance tween duration. */
export const DEFAULT_CANDLESTICK_ENTRY = DEFAULT_SERIES_ENTRY;
/** Candlestick live OHLC chase duration. */
export const DEFAULT_CANDLESTICK_SMOOTH = DEFAULT_SERIES_SMOOTH;
/** Candlestick initial-load reveal — per-candle wave duration; the full intro lasts ~2×. */
export const DEFAULT_CANDLESTICK_INTRO = DEFAULT_SERIES_INTRO;

/** Bar entrance tween duration. */
export const DEFAULT_BAR_ENTRY = DEFAULT_SERIES_ENTRY;
/** Bar live-value chase duration. */
export const DEFAULT_BAR_SMOOTH = DEFAULT_SERIES_SMOOTH;
/** Bar initial-load reveal — per-bar wave duration; the full intro lasts ~2×. */
export const DEFAULT_BAR_INTRO = DEFAULT_SERIES_INTRO;

/** Histogram fade-and-grow of a bin that new data adds — longer than a bar's, so a new bin reads as one. */
export const DEFAULT_HISTOGRAM_ENTRY = 450;
/** Histogram ease of each bar and quantile line to new data — slow enough to follow the shape change. */
export const DEFAULT_HISTOGRAM_SMOOTH = 600;
/** Histogram first-data reveal — per-bar wave duration; the full wave lasts ~2×. */
export const DEFAULT_HISTOGRAM_INTRO = 900;

/** Band entrance tween duration. */
export const DEFAULT_BAND_ENTRY = DEFAULT_SERIES_ENTRY;
/** Band live-edge chase duration. */
export const DEFAULT_BAND_SMOOTH = DEFAULT_SERIES_SMOOTH;
/** Band initial-load reveal — per-element wave duration; the full intro lasts ~2×. */
export const DEFAULT_BAND_INTRO = DEFAULT_SERIES_INTRO;

/** Scatter scale-in and fade of an appended point. */
export const DEFAULT_SCATTER_ENTRY = 300;
/** Scatter ease of the last point to its new value and size. */
export const DEFAULT_SCATTER_SMOOTH = DEFAULT_SERIES_SMOOTH;
/** Scatter initial-load pop-in — per-marker wave duration; the full intro lasts ~2×. */
export const DEFAULT_SCATTER_INTRO = DEFAULT_SERIES_INTRO;
/** Scatter cluster fold and unfold on a zoom. */
export const DEFAULT_SCATTER_CLUSTER = 300;

/** Pie initial-load slice sweep — total clockwise unfurl duration on first seed. */
export const DEFAULT_PIE_ENTRY = 600;
/** Pie slice resize on a data update. */
export const DEFAULT_PIE_UPDATE = 500;

/** Heatmap per-cell entrance duration — the diagonal reveal wave. */
export const DEFAULT_HEATMAP_ENTRY = 600;
/** Heatmap in-place value/color tween and hover-lift ease. */
export const DEFAULT_HEATMAP_UPDATE = 300;

/** Sankey first-data cascade, start to end: sources grow, bands run and fill their targets. */
export const DEFAULT_SANKEY_ENTRY = 1400;
/** Sankey morph to new data and the hover dim ease. */
export const DEFAULT_SANKEY_UPDATE = 500;

/** Gauge first-data sweep from `min` to the value, with the track fading in. */
export const DEFAULT_GAUGE_ENTRY = 900;
/** Gauge glide from the value on screen to a new one. */
export const DEFAULT_GAUGE_UPDATE = 500;

/** Radial progress first-data sweep of each ring from 0, with the tracks fading in. */
export const DEFAULT_RADIAL_PROGRESS_ENTRY = 900;
/** Radial progress glide of each ring from its value on screen to a new one. */
export const DEFAULT_RADIAL_PROGRESS_UPDATE = 500;

/** Radar first-data growth of each polygon from the center, with the web drawing in. */
export const DEFAULT_RADAR_ENTRY = 1100;
/** Radar morph to new values, the hover focus and the legend toggle. */
export const DEFAULT_RADAR_UPDATE = 500;

/** Depth initial-load reveal — the walls grow outward from mid; the full reveal lasts ~2×. */
export const DEFAULT_DEPTH_INTRO = DEFAULT_SERIES_INTRO;
/** Depth morph between order-book updates, mid-marker glide and hover ease. */
export const DEFAULT_DEPTH_UPDATE = 500;

// =============================================================================
// Axis durations
// =============================================================================

/**
 * Baseline settle time for the X spring on streaming retargets. Streaming
 * also feeds the cadence EMA which tunes the per-tick settle time to
 * `EMA × slack` (see `StreamingCadence.pickSettleMs`), so this constant is
 * the floor used until a few ticks have been observed.
 */
export const DEFAULT_X_SETTLE_MS = 200;

/**
 * One-shot settle time applied to X spring retargets driven by user gestures
 * (pan, wheel zoom) and programmatic `fitContent`. Stays short so wheel-zoom
 * sequences feel responsive — the streaming baseline can be 3× the producer
 * cadence (≥ 750 ms at 250 ms feeds) which would feel sluggish for a gesture.
 */
export const DEFAULT_X_GESTURE_MS = 150;

/**
 * Outward Y settle duration — applied when a bound moves *away* from the
 * current centre to reach a new extreme. Fast so the entering value doesn't
 * render off-canvas.
 */
export const DEFAULT_Y_SETTLE_MS = 250;

/**
 * Inward Y settle *cap* — the time to contract by a full range's worth after
 * a recent extreme leaves the window. The engine scales the actual contract
 * duration by the contraction magnitude (see {@link ViewportEngine}), so a
 * big outlier easing off takes the full budget (the long "sticky-Y" hold)
 * while a small recede finishes proportionally sooner. Long so the chart
 * holds the wider bound when an outlier scrolls off.
 */
export const DEFAULT_Y_STICKY_MAX_MS = 2500;

/**
 * Floor for the dynamic inward Y settle — the minimum contract duration, hit
 * by tiny contractions. Above it, duration scales with the contraction
 * magnitude up to {@link DEFAULT_Y_STICKY_MAX_MS}. Keeps small receders snappy
 * (no multi-second crawl over a few pixels) while still damping the
 * highest-frequency bound noise. A scalar `sticky` (equal min/max) restores
 * the legacy fixed-duration contract.
 */
export const DEFAULT_Y_STICKY_MIN_MS = 500;

/**
 * Short-ease applied to the Y animator while a user gesture is active.
 * Default Y sticky-contract (2500 ms) is intentionally long for streaming
 * feeds, but during pan/zoom the user explicitly chose a new view, so
 * contractions should converge in roughly one frame per wheel tick instead
 * of crawling over the full sticky budget.
 */
export const DEFAULT_Y_GESTURE_MS = 100;

/**
 * Default duration for {@link AnimationsConfig.toggle} — the cross-fade
 * applied to series alpha AND the one-shot Y-range re-fit override used for
 * the same toggle, so the fade and the axis adjustment settle on the same
 * frame.
 */
export const DEFAULT_TOGGLE_MS = 250;

/** Axis tick label cross-fade duration. */
export const DEFAULT_TICKS_MS = 250;

/**
 * Whole-grid reveal / hide fade. Longer than the per-tick cross-fade: the
 * reveal runs against a settling chart, and a quick ramp reads as a pop.
 */
export const DEFAULT_GRID_MS = 400;

// =============================================================================
// Public `AnimationsConfig` input surface
// =============================================================================

/**
 * Animation behavior knobs grouped by surface:
 *
 * - `axis.y` — Y bound chase: pluggable curve, expand/contract/gesture
 *   settle times.
 * - `axis.x` — X viewport: streaming settle + gesture override.
 * - `axis.ticks` — axis tick label cross-fade.
 * - `toggle` — series visibility (alpha fade + Y re-fit, locked to one
 *   duration so they finish on the same frame).
 * - `series.{line,candlestick,bar,band,pie,heatmap,depth,sankey,gauge,radialProgress,radar,histogram,scatter}` — per-series-type data tweens.
 *
 * Top-level `false` disables every animation category. `axis: false`
 * disables both axes and ticks. `axis.y: false` / `axis.x: false` disables
 * that axis only. Series-type-level `false` (`series: { line: false }`)
 * disables that type only.
 *
 * The per-series numeric fields (`entry` / `smooth` / `pulse`) also exist
 * on individual series options (`<XSeries options={{ entryMs }}>`). The
 * chart-level field acts as the default for any series that hasn't set its
 * own override; an explicit `series.<type>: false` (or top-level `false`)
 * is a hard disable that overrides per-series.
 */
export interface AnimationsConfig {
  /**
   * Axis-level animation. `false` collapses both axes and ticks to instant.
   */
  axis?:
    | false
    | {
        /**
         * Y bound chase. `false` snaps Y instantly.
         */
        y?:
          | false
          | {
              /** Y curve. See {@link hermite}, {@link spring}, {@link snap}. */
              curve?: TransitionFactory<YRange>;
              /**
               * Outward settle time — bound expanding to a new extreme.
               *
               * @default {@link DEFAULT_Y_SETTLE_MS}
               */
              settle?: AnimationTime;
              /**
               * Inward (contraction) settle — applied when a bound recedes
               * after an extreme leaves the window (the "sticky-Y" hold).
               *
               * - `{ min, max }` — **dynamic**: the contract duration scales
               *   with the contraction magnitude, from `min` (a tiny recede)
               *   up to `max` (a full-range contraction). Big outliers ease
               *   off slowly while small receders finish quickly, so the axis
               *   doesn't crawl for seconds over a few pixels. Either side
               *   falls back to its default when omitted.
               * - a scalar `AnimationTime` — **fixed**: `min === max`, every
               *   contraction takes the same time regardless of size (the
               *   legacy sticky feel). `false` snaps contractions instantly.
               *
               * @default min {@link DEFAULT_Y_STICKY_MIN_MS}, max {@link DEFAULT_Y_STICKY_MAX_MS}
               */
              sticky?: AnimationTime | { min?: AnimationTime; max?: AnimationTime };
              /**
               * One-shot override during a user gesture (pan/zoom). Shorter
               * than `sticky` so contractions during interaction converge in
               * ~one frame per wheel tick.
               *
               * @default {@link DEFAULT_Y_GESTURE_MS}
               */
              gesture?: AnimationTime;
            };
        /**
         * X viewport. `false` snaps X instantly. The default critically-
         * damped spring carries velocity across retargets so wheel-zoom
         * sequences feel continuous and stream ticks blend smoothly into
         * gesture motion.
         */
        x?:
          | false
          | {
              /** X curve. See {@link spring}, {@link snap}. */
              curve?: TransitionFactory<VisibleRange>;
              /**
               * Streaming settle time. Spring reaches ~99% of the target
               * after this many ms. Used for streaming retargets; the
               * streaming-cadence EMA tunes the effective value upward when
               * data arrives slower than the baseline.
               *
               * @default {@link DEFAULT_X_SETTLE_MS}
               */
              settle?: AnimationTime;
              /**
               * One-shot override applied to user pan/zoom commits and to
               * programmatic `fitContent`.
               *
               * @default {@link DEFAULT_X_GESTURE_MS}
               */
              gesture?: AnimationTime;
            };
        /**
         * Axis tick label cross-fade. `false` makes tick relabel instant.
         *
         * @default {@link DEFAULT_TICKS_MS}
         */
        ticks?: AnimationTime;
        /**
         * Gridline layer opacity: the opening reveal on first paint and the
         * fade out when `grid.visible` flips off. Independent of
         * {@link ticks}, which owns the per-tick cross-fade on relabel.
         * `false` makes the grid appear and disappear instantly.
         *
         * @default {@link DEFAULT_GRID_MS}
         */
        grid?: AnimationTime;
      };
  /**
   * Series-visibility toggle duration. Drives BOTH the renderer's alpha
   * cross-fade and the engine's Y re-fit ease, so the two animations land
   * on the same frame. `false` makes `setSeriesVisible` instant.
   *
   * @default {@link DEFAULT_TOGGLE_MS}
   */
  toggle?: AnimationTime;
  /**
   * Per-series-type data animations. `false` disables every per-point
   * animation across every series. Setting a single type to `false`
   * (`series: { line: false }`) disables that type only.
   *
   * Per-series options (`<LineSeries options={{ entryMs, smoothMs, pulseMs }}>`)
   * win over chart-level numeric values. The chart-level field becomes the
   * default for series that don't set their own.
   */
  series?:
    | false
    | {
        /**
         * Line-series tweens. `false` disables all line animations
         * (entrance, live-smoothing, pulse).
         */
        line?:
          | false
          | {
              /**
               * Per-point entrance duration. `false` disables the entrance
               * (equivalent to `entryAnimation: 'none'`).
               *
               * @default {@link DEFAULT_LINE_ENTRY}
               */
              entry?: AnimationTime;
              /**
               * Initial-load reveal — the line draws itself left-to-right
               * on the first data seed, with a glowing head riding the
               * reveal front. The value is the per-element wave duration;
               * the full sweep lasts ~2×. `false` / `0` disables the intro.
               *
               * @default {@link DEFAULT_LINE_INTRO}
               */
              intro?: AnimationTime;
              /**
               * Last-value chase duration on `updateLastPoint`. `false` /
               * `0` snaps to the target instantly.
               *
               * @default {@link DEFAULT_LINE_SMOOTH}
               */
              smooth?: AnimationTime;
              /**
               * Halo cycle period at the line tail. Periodic loop, not a
               * one-shot. `false` / `0` turns the halo off entirely (drawing
               * and animation loop).
               *
               * @default {@link DEFAULT_LINE_PULSE}
               */
              pulse?: AnimationTime;
            };
        /**
         * Candlestick tweens. `false` disables candle entrance + OHLC chase.
         */
        candlestick?:
          | false
          | {
              /**
               * Per-candle entrance duration. `false` disables the entrance
               * (equivalent to `entryAnimation: 'none'`).
               *
               * @default {@link DEFAULT_CANDLESTICK_ENTRY}
               */
              entry?: AnimationTime;
              /**
               * Initial-load reveal — candles unfold in a left-to-right
               * wave on the first data seed. The value is the per-candle
               * wave duration; the full wave lasts ~2×. `false` / `0`
               * disables the intro.
               *
               * @default {@link DEFAULT_CANDLESTICK_INTRO}
               */
              intro?: AnimationTime;
              /**
               * Live OHLC chase duration on `updateLastPoint`. `false` / `0`
               * snaps to the target instantly.
               *
               * @default {@link DEFAULT_CANDLESTICK_SMOOTH}
               */
              smooth?: AnimationTime;
            };
        /**
         * Bar-series tweens. `false` disables bar entrance + value chase.
         */
        bar?:
          | false
          | {
              /**
               * Per-bar entrance duration. `false` disables the entrance
               * (equivalent to `entryAnimation: 'none'`).
               *
               * @default {@link DEFAULT_BAR_ENTRY}
               */
              entry?: AnimationTime;
              /**
               * Initial-load reveal — bars grow from the baseline in a
               * left-to-right wave on the first data seed. The value is the
               * per-bar wave duration; the full wave lasts ~2×. `false` /
               * `0` disables the intro.
               *
               * @default {@link DEFAULT_BAR_INTRO}
               */
              intro?: AnimationTime;
              /**
               * Live value chase duration on `updateLastPoint`. `false` /
               * `0` snaps to the target instantly.
               *
               * @default {@link DEFAULT_BAR_SMOOTH}
               */
              smooth?: AnimationTime;
            };
        /**
         * Histogram tweens. `false` disables the first-data reveal, the bin
         * entrance and the ease of bars and quantile lines to new data.
         */
        histogram?:
          | false
          | {
              /**
               * Fade-and-grow of a bin that new data adds.
               *
               * @default {@link DEFAULT_HISTOGRAM_ENTRY}
               */
              entry?: AnimationTime;
              /**
               * First-data reveal — bars grow from zero in a left-to-right
               * wave. The value is the per-bar duration; the wave lasts ~2×.
               *
               * @default {@link DEFAULT_HISTOGRAM_INTRO}
               */
              intro?: AnimationTime;
              /**
               * Ease of each bar and quantile line to new data.
               *
               * @default {@link DEFAULT_HISTOGRAM_SMOOTH}
               */
              smooth?: AnimationTime;
            };
        /**
         * Band-series tweens. `false` disables band entrance, intro and
         * edge chase.
         */
        band?:
          | false
          | {
              /**
               * Per-point entrance duration. `false` disables the entrance
               * (equivalent to `entryAnimation: 'none'`).
               *
               * @default {@link DEFAULT_BAND_ENTRY}
               */
              entry?: AnimationTime;
              /**
               * Initial-load reveal on the first data seed. The value is the
               * per-element wave duration; the full reveal lasts ~2×.
               * `false` / `0` disables the intro.
               *
               * @default {@link DEFAULT_BAND_INTRO}
               */
              intro?: AnimationTime;
              /**
               * Edge chase duration on `updateLastPoint`. `false` / `0`
               * snaps to the target instantly.
               *
               * @default {@link DEFAULT_BAND_SMOOTH}
               */
              smooth?: AnimationTime;
            };
        /**
         * Scatter tweens. `false` disables the pop-in intro, the entrance
         * of appended points, the ease of the last point and the cluster
         * fold and unfold.
         */
        scatter?:
          | false
          | {
              /**
               * Scale-in and fade of an appended point.
               *
               * @default {@link DEFAULT_SCATTER_ENTRY}
               */
              entry?: AnimationTime;
              /**
               * Initial-load pop-in, left to right. The value is the
               * per-marker duration; the full reveal lasts ~2×.
               *
               * @default {@link DEFAULT_SCATTER_INTRO}
               */
              intro?: AnimationTime;
              /**
               * Ease of the last point to its new value and size on
               * `updateLastPoint`.
               *
               * @default {@link DEFAULT_SCATTER_SMOOTH}
               */
              smooth?: AnimationTime;
              /**
               * Markers fly into the cluster they merge into, and out of
               * the cluster they split from.
               *
               * @default {@link DEFAULT_SCATTER_CLUSTER}
               */
              cluster?: AnimationTime;
            };
        /**
         * Pie segment entry/update tweens. `false` disables the slice
         * entry sweep and the slice resize.
         */
        pie?:
          | false
          | {
              /**
               * Initial-load reveal — slices unfurl clockwise over this
               * total duration on the first data seed, then the outside
               * labels chain in. `false` / `0` disables the intro.
               *
               * @default {@link DEFAULT_PIE_ENTRY}
               */
              entry?: AnimationTime;
              /**
               * Slice resize duration when data changes.
               *
               * @default {@link DEFAULT_PIE_UPDATE}
               */
              update?: AnimationTime;
            };
        /**
         * Heatmap tweens. `false` disables the entrance wave, value tween,
         * and hover lift.
         */
        heatmap?:
          | false
          | {
              /**
               * Per-cell entrance duration — the diagonal reveal wave on
               * first paint / grid-shape change.
               *
               * @default {@link DEFAULT_HEATMAP_ENTRY}
               */
              entry?: AnimationTime;
              /**
               * In-place value/color tween and hover-lift ease.
               *
               * @default {@link DEFAULT_HEATMAP_UPDATE}
               */
              update?: AnimationTime;
            };
        /**
         * Order book tweens. `false` disables the intro, the update
         * morph, the mid-marker glide and the hover ease.
         */
        depth?:
          | false
          | {
              /**
               * Initial-load reveal — both walls grow outward from mid while
               * their steps rise from 0. The full reveal lasts ~2×.
               *
               * @default {@link DEFAULT_DEPTH_INTRO}
               */
              intro?: AnimationTime;
              /**
               * Morph from the book on screen to each snapshot or delta, the
               * mid-marker glide and the hover-highlight ease.
               *
               * @default {@link DEFAULT_DEPTH_UPDATE}
               */
              update?: AnimationTime;
            };
        /**
         * Sankey tweens. `false` disables the reveal, the data morph and
         * the hover dim ease.
         */
        sankey?:
          | false
          | {
              /**
               * First-data cascade, start to end: sources grow, bands run
               * to their targets and fill them, labels fade in.
               *
               * @default {@link DEFAULT_SANKEY_ENTRY}
               */
              entry?: AnimationTime;
              /**
               * Morph from the diagram on screen to new data, and the hover
               * dim ease.
               *
               * @default {@link DEFAULT_SANKEY_UPDATE}
               */
              update?: AnimationTime;
            };
        /**
         * Gauge tweens. `false` disables the first-data sweep and the value glide.
         */
        gauge?:
          | false
          | {
              /**
               * First-data sweep: the arc grows from `min` to the value while
               * the track and the end labels fade in.
               *
               * @default {@link DEFAULT_GAUGE_ENTRY}
               */
              entry?: AnimationTime;
              /**
               * Glide from the value on screen to a new one.
               *
               * @default {@link DEFAULT_GAUGE_UPDATE}
               */
              update?: AnimationTime;
            };
        /**
         * Radial progress tweens. `false` disables the first-data sweep and the value glide.
         */
        radialProgress?:
          | false
          | {
              /**
               * First-data sweep: each ring grows from 0 to its value while
               * the tracks fade in.
               *
               * @default {@link DEFAULT_RADIAL_PROGRESS_ENTRY}
               */
              entry?: AnimationTime;
              /**
               * Glide of each ring from its value on screen to a new one.
               *
               * @default {@link DEFAULT_RADIAL_PROGRESS_UPDATE}
               */
              update?: AnimationTime;
            };
        /**
         * Radar tweens. `false` disables the first-data growth, the morph and the hover focus ease.
         */
        radar?:
          | false
          | {
              /**
               * First-data growth: the web draws in and each polygon grows
               * from the center, axis by axis.
               *
               * @default {@link DEFAULT_RADAR_ENTRY}
               */
              entry?: AnimationTime;
              /**
               * Morph from the polygons on screen to new values, the hover
               * focus and the legend toggle.
               *
               * @default {@link DEFAULT_RADAR_UPDATE}
               */
              update?: AnimationTime;
            };
      };
}

// =============================================================================
// Resolved runtime shape — used internally by chart + viewport-engine
// =============================================================================

/** Resolved per-axis Y durations. */
export interface ResolvedYAxisAnimation {
  curve: TransitionFactory<YRange>;
  settleMs: number;
  /** Inward contract cap (public `sticky.max`) — full-range contraction. */
  stickyMs: number;
  /** Inward contract floor (public `sticky.min`) — a tiny recede. */
  stickyFloorMs: number;
  gestureMs: number;
}

/** Resolved per-axis X durations. */
export interface ResolvedXAxisAnimation {
  curve: TransitionFactory<VisibleRange>;
  settleMs: number;
  gestureMs: number;
}

/** Resolved per-series numeric durations (Pie / Heatmap / Depth / Sankey / Gauge / Radial progress have their own `updateMs`). */
export interface ResolvedSeriesAnimations {
  line: { entryMs: number; smoothMs: number; pulseMs: number; introMs: number };
  candlestick: { entryMs: number; smoothMs: number; introMs: number };
  bar: { entryMs: number; smoothMs: number; introMs: number };
  band: { entryMs: number; smoothMs: number; introMs: number };
  pie: { entryMs: number; updateMs: number };
  heatmap: { entryMs: number; updateMs: number };
  depth: { introMs: number; updateMs: number };
  sankey: { entryMs: number; updateMs: number };
  gauge: { entryMs: number; updateMs: number };
  radialProgress: { entryMs: number; updateMs: number };
  radar: { entryMs: number; updateMs: number };
  histogram: { entryMs: number; smoothMs: number; introMs: number };
  scatter: { entryMs: number; smoothMs: number; introMs: number; clusterMs: number };
}

const ZERO_SERIES_ANIMATIONS: ResolvedSeriesAnimations = {
  line: { entryMs: 0, smoothMs: 0, pulseMs: 0, introMs: 0 },
  candlestick: { entryMs: 0, smoothMs: 0, introMs: 0 },
  bar: { entryMs: 0, smoothMs: 0, introMs: 0 },
  band: { entryMs: 0, smoothMs: 0, introMs: 0 },
  pie: { entryMs: 0, updateMs: 0 },
  heatmap: { entryMs: 0, updateMs: 0 },
  depth: { introMs: 0, updateMs: 0 },
  sankey: { entryMs: 0, updateMs: 0 },
  gauge: { entryMs: 0, updateMs: 0 },
  radialProgress: { entryMs: 0, updateMs: 0 },
  radar: { entryMs: 0, updateMs: 0 },
  histogram: { entryMs: 0, smoothMs: 0, introMs: 0 },
  scatter: { entryMs: 0, smoothMs: 0, introMs: 0, clusterMs: 0 },
};

/**
 * Parse the public `sticky` input into the resolved `[floor, cap]` duration
 * pair the engine consumes (`stickyFloorMs` / `stickyMs`):
 *
 * - object `{ min, max }` → dynamic range; each side falls back to its
 *   default when omitted.
 * - scalar `AnimationTime` (number / string / `false`) → fixed contract:
 *   floor equals cap, so magnitude-scaling is a no-op (the legacy feel).
 *   `false` resolves to `0` — contractions snap.
 * - omitted → the default dynamic range.
 */
function resolveSticky(raw: AnimationTime | { min?: AnimationTime; max?: AnimationTime } | undefined): {
  stickyMs: number;
  stickyFloorMs: number;
} {
  if (raw !== null && typeof raw === 'object') {
    return {
      stickyMs: resolveAnimationTime(raw.max, DEFAULT_Y_STICKY_MAX_MS),
      stickyFloorMs: resolveAnimationTime(raw.min, DEFAULT_Y_STICKY_MIN_MS),
    };
  }

  if (raw === undefined) {
    return { stickyMs: DEFAULT_Y_STICKY_MAX_MS, stickyFloorMs: DEFAULT_Y_STICKY_MIN_MS };
  }

  const fixed = resolveAnimationTime(raw, DEFAULT_Y_STICKY_MAX_MS);

  return { stickyMs: fixed, stickyFloorMs: fixed };
}

/**
 * Resolved animation config. Pass the user's `ChartOptions.animations` to
 * {@link AnimationConfig.resolve} once at chart construction; reads stay
 * O(1) and the merge helpers below produce per-series option payloads
 * for the renderer factories.
 *
 * @internal
 */
export class AnimationConfig {
  readonly axis: {
    y: ResolvedYAxisAnimation;
    x: ResolvedXAxisAnimation;
    ticksMs: number;
    gridMs: number;
  };
  readonly toggleMs: number;
  readonly series: ResolvedSeriesAnimations;

  private constructor(
    axis: { y: ResolvedYAxisAnimation; x: ResolvedXAxisAnimation; ticksMs: number; gridMs: number },
    toggleMs: number,
    series: ResolvedSeriesAnimations,
  ) {
    this.axis = axis;
    this.toggleMs = toggleMs;
    this.series = series;
  }

  /**
   * Collapse the public `animations` surface into a resolved config.
   * `animations: false` disables everything; category-level `false`
   * disables every field in that category; otherwise missing fields
   * inherit built-in defaults.
   */
  static resolve(input: boolean | AnimationsConfig | undefined): AnimationConfig {
    if (input === false) {
      return new AnimationConfig(
        {
          y: { curve: snap(), settleMs: 0, stickyMs: 0, stickyFloorMs: 0, gestureMs: 0 },
          x: { curve: snap(), settleMs: 0, gestureMs: 0 },
          ticksMs: 0,
          gridMs: 0,
        },
        0,
        ZERO_SERIES_ANIMATIONS,
      );
    }

    const cfg = input === true || input === undefined ? undefined : input;
    const rawAxis = cfg?.axis;
    const rawY = rawAxis === false ? false : rawAxis?.y;
    const rawX = rawAxis === false ? false : rawAxis?.x;
    const rawTicks = rawAxis === false ? false : rawAxis?.ticks;
    const rawGrid = rawAxis === false ? false : rawAxis?.grid;
    const rawToggle = cfg?.toggle;
    const rawSeries = cfg?.series;

    const y: ResolvedYAxisAnimation =
      rawY === false
        ? {
            curve: snap(),
            settleMs: 0,
            stickyMs: 0,
            stickyFloorMs: 0,
            gestureMs: 0,
          }
        : {
            curve: rawY?.curve ?? hermite(),
            settleMs: resolveAnimationTime(rawY?.settle, DEFAULT_Y_SETTLE_MS),
            ...resolveSticky(rawY?.sticky),
            gestureMs: resolveAnimationTime(rawY?.gesture, DEFAULT_Y_GESTURE_MS),
          };

    const x: ResolvedXAxisAnimation =
      rawX === false
        ? {
            curve: snap<VisibleRange>(),
            settleMs: 0,
            gestureMs: 0,
          }
        : {
            curve: rawX?.curve ?? spring<VisibleRange>(),
            settleMs: resolveAnimationTime(rawX?.settle, DEFAULT_X_SETTLE_MS),
            gestureMs: resolveAnimationTime(rawX?.gesture, DEFAULT_X_GESTURE_MS),
          };

    const ticksMs = rawTicks === false ? 0 : resolveAnimationTime(rawTicks, DEFAULT_TICKS_MS);
    const gridMs = rawGrid === false ? 0 : resolveAnimationTime(rawGrid, DEFAULT_GRID_MS);
    const toggleMs = resolveAnimationTime(rawToggle, DEFAULT_TOGGLE_MS);
    const series = resolveSeriesAnimations(rawSeries);

    return new AnimationConfig({ y, x, ticksMs, gridMs }, toggleMs, series);
  }

  /**
   * Per-renderer-type chart-level option payload — merged BEFORE user
   * series options so explicit per-series options always win. Forwards
   * the resolved `entryMs` / `smoothMs` / `pulseMs` straight into the
   * renderer's option shape. `pulseMs` is line-only; bars / candles
   * ignore it.
   */
  defaults(kind: SeriesKind): Record<string, unknown> {
    if (kind === 'line') {
      const { entryMs, smoothMs, pulseMs, introMs } = this.series.line;

      return { entryMs, smoothMs, pulseMs, introMs };
    }

    if (kind === 'candlestick') {
      const { entryMs, smoothMs, introMs } = this.series.candlestick;

      return { entryMs, smoothMs, introMs };
    }

    if (kind === 'pie') {
      const { entryMs, updateMs } = this.series.pie;

      return { entryMs, updateMs };
    }

    if (kind === 'heatmap') {
      const { entryMs, updateMs } = this.series.heatmap;

      return { entryMs, updateMs };
    }

    if (kind === 'depth') {
      const { introMs, updateMs } = this.series.depth;

      return { introMs, updateMs };
    }

    if (kind === 'sankey') {
      const { entryMs, updateMs } = this.series.sankey;

      return { entryMs, updateMs };
    }

    if (kind === 'gauge') {
      const { entryMs, updateMs } = this.series.gauge;

      return { entryMs, updateMs };
    }

    if (kind === 'radialProgress') {
      const { entryMs, updateMs } = this.series.radialProgress;

      return { entryMs, updateMs };
    }

    if (kind === 'radar') {
      const { entryMs, updateMs } = this.series.radar;

      return { entryMs, updateMs };
    }

    if (kind === 'bar') {
      const { entryMs, smoothMs, introMs } = this.series.bar;

      return { entryMs, smoothMs, introMs };
    }

    if (kind === 'histogram') {
      const { entryMs, smoothMs, introMs } = this.series.histogram;

      return { entryMs, smoothMs, introMs };
    }

    if (kind === 'band') {
      const { entryMs, smoothMs, introMs } = this.series.band;

      return { entryMs, smoothMs, introMs };
    }

    if (kind === 'scatter') {
      const { entryMs, smoothMs, introMs, clusterMs } = this.series.scatter;

      return { entryMs, smoothMs, introMs, clusterMs };
    }

    // A custom series kind owns its own option defaults — chart-level
    // `animations.series.*` only names the built-ins.
    return {};
  }

  /**
   * Chart-level forced overrides — `animations.series.<type>: false` (or
   * any category set to `false`) is documented as a hard disable. Merged
   * AFTER user options so the disable can't be undone at the per-series
   * layer.
   */
  overrides(kind: SeriesKind): Record<string, unknown> {
    const out: Record<string, unknown> = {};

    if (kind === 'line') {
      const { entryMs, smoothMs, pulseMs, introMs } = this.series.line;
      if (entryMs === 0) out.entryMs = 0;
      if (smoothMs === 0) out.smoothMs = 0;
      if (pulseMs === 0) out.pulseMs = 0;
      if (introMs === 0) out.introMs = 0;

      return out;
    }

    if (kind === 'pie') {
      const { entryMs, updateMs } = this.series.pie;
      if (entryMs === 0) out.entryMs = 0;
      if (updateMs === 0) out.updateMs = 0;

      return out;
    }

    if (kind === 'heatmap') {
      const { entryMs, updateMs } = this.series.heatmap;
      if (entryMs === 0) out.entryMs = 0;
      if (updateMs === 0) out.updateMs = 0;

      return out;
    }

    if (kind === 'depth') {
      const { introMs, updateMs } = this.series.depth;
      if (introMs === 0) out.introMs = 0;
      if (updateMs === 0) out.updateMs = 0;

      return out;
    }

    if (kind === 'sankey') {
      const { entryMs, updateMs } = this.series.sankey;
      if (entryMs === 0) out.entryMs = 0;
      if (updateMs === 0) out.updateMs = 0;

      return out;
    }

    if (kind === 'gauge') {
      const { entryMs, updateMs } = this.series.gauge;
      if (entryMs === 0) out.entryMs = 0;
      if (updateMs === 0) out.updateMs = 0;

      return out;
    }

    if (kind === 'radialProgress') {
      const { entryMs, updateMs } = this.series.radialProgress;
      if (entryMs === 0) out.entryMs = 0;
      if (updateMs === 0) out.updateMs = 0;

      return out;
    }

    if (kind === 'radar') {
      const { entryMs, updateMs } = this.series.radar;
      if (entryMs === 0) out.entryMs = 0;
      if (updateMs === 0) out.updateMs = 0;

      return out;
    }

    const timed = this.#timedSeries(kind);
    if (timed === null) {
      // A custom series kind isn't named by `animations.series.*` — no forced override.
      return out;
    }

    const { entryMs, smoothMs, introMs } = timed;
    if (entryMs === 0) out.entryMs = 0;
    if (smoothMs === 0) out.smoothMs = 0;
    if (introMs === 0) out.introMs = 0;
    if (kind === 'scatter' && this.series.scatter.clusterMs === 0) out.clusterMs = 0;

    return out;
  }

  /** Durations of a series type with entry / smooth / intro knobs, or `null` for any other kind. */
  #timedSeries(kind: SeriesKind): { entryMs: number; smoothMs: number; introMs: number } | null {
    if (kind === 'candlestick') return this.series.candlestick;
    if (kind === 'bar') return this.series.bar;
    if (kind === 'band') return this.series.band;
    if (kind === 'histogram') return this.series.histogram;
    if (kind === 'scatter') return this.series.scatter;

    return null;
  }
}

function resolveSeriesAnimations(raw: AnimationsConfig['series'] | undefined): ResolvedSeriesAnimations {
  if (raw === false) return ZERO_SERIES_ANIMATIONS;

  const rawLine = raw?.line;
  const rawCandle = raw?.candlestick;
  const rawBar = raw?.bar;
  const rawHistogram = raw?.histogram;
  const rawBand = raw?.band;
  const rawPie = raw?.pie;
  const rawHeatmap = raw?.heatmap;
  const rawDepth = raw?.depth;
  const rawSankey = raw?.sankey;
  const rawGauge = raw?.gauge;
  const rawRadialProgress = raw?.radialProgress;
  const rawRadar = raw?.radar;
  const rawScatter = raw?.scatter;

  const line =
    rawLine === false
      ? { entryMs: 0, smoothMs: 0, pulseMs: 0, introMs: 0 }
      : {
          entryMs: resolveAnimationTime(rawLine?.entry, DEFAULT_LINE_ENTRY),
          smoothMs: resolveAnimationTime(rawLine?.smooth, DEFAULT_LINE_SMOOTH),
          pulseMs: resolveAnimationTime(rawLine?.pulse, DEFAULT_LINE_PULSE),
          introMs: resolveAnimationTime(rawLine?.intro, DEFAULT_LINE_INTRO),
        };

  const candlestick =
    rawCandle === false
      ? { entryMs: 0, smoothMs: 0, introMs: 0 }
      : {
          entryMs: resolveAnimationTime(rawCandle?.entry, DEFAULT_CANDLESTICK_ENTRY),
          smoothMs: resolveAnimationTime(rawCandle?.smooth, DEFAULT_CANDLESTICK_SMOOTH),
          introMs: resolveAnimationTime(rawCandle?.intro, DEFAULT_CANDLESTICK_INTRO),
        };

  const bar =
    rawBar === false
      ? { entryMs: 0, smoothMs: 0, introMs: 0 }
      : {
          entryMs: resolveAnimationTime(rawBar?.entry, DEFAULT_BAR_ENTRY),
          smoothMs: resolveAnimationTime(rawBar?.smooth, DEFAULT_BAR_SMOOTH),
          introMs: resolveAnimationTime(rawBar?.intro, DEFAULT_BAR_INTRO),
        };

  const histogram =
    rawHistogram === false
      ? { entryMs: 0, smoothMs: 0, introMs: 0 }
      : {
          entryMs: resolveAnimationTime(rawHistogram?.entry, DEFAULT_HISTOGRAM_ENTRY),
          smoothMs: resolveAnimationTime(rawHistogram?.smooth, DEFAULT_HISTOGRAM_SMOOTH),
          introMs: resolveAnimationTime(rawHistogram?.intro, DEFAULT_HISTOGRAM_INTRO),
        };

  const band =
    rawBand === false
      ? { entryMs: 0, smoothMs: 0, introMs: 0 }
      : {
          entryMs: resolveAnimationTime(rawBand?.entry, DEFAULT_BAND_ENTRY),
          smoothMs: resolveAnimationTime(rawBand?.smooth, DEFAULT_BAND_SMOOTH),
          introMs: resolveAnimationTime(rawBand?.intro, DEFAULT_BAND_INTRO),
        };

  const pie =
    rawPie === false
      ? { entryMs: 0, updateMs: 0 }
      : {
          entryMs: resolveAnimationTime(rawPie?.entry, DEFAULT_PIE_ENTRY),
          updateMs: resolveAnimationTime(rawPie?.update, DEFAULT_PIE_UPDATE),
        };

  const heatmap =
    rawHeatmap === false
      ? { entryMs: 0, updateMs: 0 }
      : {
          entryMs: resolveAnimationTime(rawHeatmap?.entry, DEFAULT_HEATMAP_ENTRY),
          updateMs: resolveAnimationTime(rawHeatmap?.update, DEFAULT_HEATMAP_UPDATE),
        };

  const depth =
    rawDepth === false
      ? { introMs: 0, updateMs: 0 }
      : {
          introMs: resolveAnimationTime(rawDepth?.intro, DEFAULT_DEPTH_INTRO),
          updateMs: resolveAnimationTime(rawDepth?.update, DEFAULT_DEPTH_UPDATE),
        };

  const sankey =
    rawSankey === false
      ? { entryMs: 0, updateMs: 0 }
      : {
          entryMs: resolveAnimationTime(rawSankey?.entry, DEFAULT_SANKEY_ENTRY),
          updateMs: resolveAnimationTime(rawSankey?.update, DEFAULT_SANKEY_UPDATE),
        };

  const gauge =
    rawGauge === false
      ? { entryMs: 0, updateMs: 0 }
      : {
          entryMs: resolveAnimationTime(rawGauge?.entry, DEFAULT_GAUGE_ENTRY),
          updateMs: resolveAnimationTime(rawGauge?.update, DEFAULT_GAUGE_UPDATE),
        };

  const radialProgress =
    rawRadialProgress === false
      ? { entryMs: 0, updateMs: 0 }
      : {
          entryMs: resolveAnimationTime(rawRadialProgress?.entry, DEFAULT_RADIAL_PROGRESS_ENTRY),
          updateMs: resolveAnimationTime(rawRadialProgress?.update, DEFAULT_RADIAL_PROGRESS_UPDATE),
        };

  const radar =
    rawRadar === false
      ? { entryMs: 0, updateMs: 0 }
      : {
          entryMs: resolveAnimationTime(rawRadar?.entry, DEFAULT_RADAR_ENTRY),
          updateMs: resolveAnimationTime(rawRadar?.update, DEFAULT_RADAR_UPDATE),
        };

  const scatter =
    rawScatter === false
      ? { entryMs: 0, smoothMs: 0, introMs: 0, clusterMs: 0 }
      : {
          entryMs: resolveAnimationTime(rawScatter?.entry, DEFAULT_SCATTER_ENTRY),
          smoothMs: resolveAnimationTime(rawScatter?.smooth, DEFAULT_SCATTER_SMOOTH),
          introMs: resolveAnimationTime(rawScatter?.intro, DEFAULT_SCATTER_INTRO),
          clusterMs: resolveAnimationTime(rawScatter?.cluster, DEFAULT_SCATTER_CLUSTER),
        };

  return {
    line,
    candlestick,
    bar,
    band,
    pie,
    heatmap,
    depth,
    sankey,
    gauge,
    radialProgress,
    radar,
    histogram,
    scatter,
  };
}
