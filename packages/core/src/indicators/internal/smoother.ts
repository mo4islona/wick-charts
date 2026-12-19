/**
 * An exponential moving average with an SMA seed: the first value comes at
 * the `period`-th input and is the mean of the first `period` inputs.
 */
export class Smoother {
  readonly #period: number;
  readonly #alpha: number;
  #count = 0;
  #value = 0;
  #seedSum = 0;
  #saved = { count: 0, value: 0, seedSum: 0 };

  /** `alpha` defaults to 2 / (period + 1); Wilder's smoothing uses 1 / period. */
  constructor(period: number, alpha = 2 / (period + 1)) {
    this.#period = period;
    this.#alpha = alpha;
  }

  /** Appends `x`, or with `replace` recomputes the newest step from `x`. */
  add(x: number, replace: boolean): number | null {
    if (replace && this.#count > 0) {
      this.#count = this.#saved.count;
      this.#value = this.#saved.value;
      this.#seedSum = this.#saved.seedSum;
    } else {
      this.#saved = { count: this.#count, value: this.#value, seedSum: this.#seedSum };
    }

    this.#count++;

    if (this.#count <= this.#period) {
      this.#seedSum += x;
      if (this.#count < this.#period) return null;

      this.#value = this.#seedSum / this.#period;

      return this.#value;
    }

    this.#value += this.#alpha * (x - this.#value);

    return this.#value;
  }

  reset(): void {
    this.#count = 0;
    this.#value = 0;
    this.#seedSum = 0;
  }
}
