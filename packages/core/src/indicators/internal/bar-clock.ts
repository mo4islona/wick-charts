/** Tells a new bar from a revision of the last bar. */
export class BarClock {
  #last = Number.NEGATIVE_INFINITY;

  /** Returns `true` when `time` replaces the last bar. */
  next(time: number): boolean {
    if (!Number.isFinite(time)) throw new RangeError(`Bar time must be a finite number, got ${time}.`);

    if (time < this.#last) {
      throw new RangeError(`Bar time ${time} is before the last bar (${this.#last}). Call reset() to start again.`);
    }

    const replace = time === this.#last;
    this.#last = time;

    return replace;
  }

  reset(): void {
    this.#last = Number.NEGATIVE_INFINITY;
  }
}
