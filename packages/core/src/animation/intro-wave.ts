import { easeInOutCubic, easeOutCubic } from './easing';
import { prefersReducedMotion } from './reduced-motion';

/**
 * Initial-load reveal clock shared by the series renderers.
 *
 * Armed once, when a renderer's dataset transitions empty → non-empty (bulk
 * `setData` seed). Bulk *re*-seeds never re-arm — reconciler-driven data
 * swaps must not replay the intro. The clock stamps its start on the first
 * `tick` after arming, so work scheduled before the first paint (multi-layer
 * seeding, options churn) all rides the same wave.
 *
 * Two read shapes, both driven by the per-element duration passed to
 * {@link arm}:
 *
 * - {@link progressAt} — per-element wave: an element at normalized
 *   x-position `p` starts after `p × durationMs` and tweens for
 *   `durationMs`, so the full wave lasts `2 × durationMs`. Eased
 *   ease-out-cubic — same choreography as the heatmap entrance wave.
 * - {@link sweep} — continuous reveal front in `[0, 1]` over the same
 *   `2 × durationMs` window, eased ease-in-out-cubic. Line/pie use this
 *   for their clip-sweep reveals.
 *
 * Honors `prefers-reduced-motion`: arming is a no-op and every read
 * reports settled.
 */
export class IntroWave {
  #durationMs = 0;
  /** `null` = armed but awaiting the first tick to stamp the start. */
  #startTime: number | null = null;
  #done = true;
  /** Clock forwarded by the renderer's `tickAnimations` — keeps test
   *  harnesses (which stub `performance.now`) in control of progression. */
  #now = 0;

  /**
   * Arm the wave for the upcoming first paint. No-op (stays settled) when
   * the duration is zero/negative or the user prefers reduced motion.
   */
  arm(durationMs: number): void {
    if (durationMs <= 0 || prefersReducedMotion()) {
      this.#done = true;

      return;
    }

    this.#durationMs = durationMs;
    this.#startTime = null;
    this.#done = false;
  }

  /** True while the wave still has frames to produce. */
  get active(): boolean {
    return !this.#done;
  }

  /**
   * Advance the clock. Call once per render pass, before any progress
   * reads. Settles the wave once the full `2 × durationMs` window elapsed.
   */
  tick(now: number): void {
    if (this.#done) return;

    this.#now = now;
    if (this.#startTime === null) this.#startTime = now;

    if (now - this.#startTime >= this.#durationMs * 2) this.#done = true;
  }

  /**
   * Eased entrance progress in `[0, 1]` for an element at normalized
   * x-position `position` (0 = left edge of the visible window, 1 = right).
   */
  progressAt(position: number): number {
    if (this.#done) return 1;
    if (this.#startTime === null) return 0;

    const pos = clamp01(position);
    const delay = pos * this.#durationMs;
    const p = clamp01((this.#now - this.#startTime - delay) / this.#durationMs);

    return easeOutCubic(p);
  }

  /**
   * The inverse of {@link progressAt}: the position in `[0, 1)` left of which
   * every element has reached `progress`, in `[0, 1)`; for `0`, the wave
   * front. `-Infinity` when no element has, `Infinity` when all have.
   */
  positionAt(progress: number): number {
    if (this.#done) return Number.POSITIVE_INFINITY;
    if (this.#startTime === null) return Number.NEGATIVE_INFINITY;

    // The inverse of easeOutCubic.
    const raw = 1 - Math.cbrt(1 - progress);
    const position = (this.#now - this.#startTime) / this.#durationMs - raw;
    // An element left of the view waves as one at `0`: at `0` none has passed `progress`.
    if (position <= 0) return Number.NEGATIVE_INFINITY;
    if (position >= 1) return Number.POSITIVE_INFINITY;

    return position;
  }

  /** Eased reveal-front position in `[0, 1]` across the full wave window. */
  sweep(): number {
    if (this.#done) return 1;
    if (this.#startTime === null) return 0;

    const p = clamp01((this.#now - this.#startTime) / (this.#durationMs * 2));

    return easeInOutCubic(p);
  }

  /** Raw (unclamped-by-easing) linear wave progress — drives fades that need
   *  to key off wall-clock position, e.g. the line head-glow bell curve. */
  linear(): number {
    if (this.#done) return 1;
    if (this.#startTime === null) return 0;

    return clamp01((this.#now - this.#startTime) / (this.#durationMs * 2));
  }

  /** Abort the wave — everything reads settled from the next frame. Called
   *  when the user pans/zooms mid-intro. */
  finish(): void {
    this.#done = true;
  }
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;

  return value;
}
