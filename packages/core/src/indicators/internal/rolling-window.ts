/** The last `size` values, with a running sum. */
export class RollingWindow {
  readonly size: number;
  #values: Float64Array;
  #count = 0;
  /** The sum of every value but the newest, so a replacement of the newest value is exact. */
  #settled = 0;

  constructor(size: number) {
    this.size = size;
    this.#values = new Float64Array(size);
  }

  get full(): boolean {
    return this.#count >= this.size;
  }

  get length(): number {
    return Math.min(this.#count, this.size);
  }

  get sum(): number {
    if (this.#count === 0) return 0;

    return this.#settled + this.#values[this.#newest()];
  }

  /** Appends `value`, or with `replace` overwrites the newest value. */
  add(value: number, replace: boolean): void {
    if (replace && this.#count > 0) {
      this.#values[this.#newest()] = value;

      return;
    }

    if (this.#count > 0) this.#settled += this.#values[this.#newest()];

    const at = this.#count % this.size;
    if (this.#count >= this.size) this.#settled -= this.#values[at];

    this.#values[at] = value;
    this.#count++;

    // A running sum drifts in floating point; recount it once per lap.
    if (at === this.size - 1) this.#resync();
  }

  /** The value at `index`, where 0 is the oldest value in the window. */
  at(index: number): number {
    const start = this.#count > this.size ? this.#count % this.size : 0;

    return this.#values[(start + index) % this.size];
  }

  max(): number {
    let result = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < this.length; i++) {
      result = Math.max(result, this.#values[i]);
    }

    return result;
  }

  min(): number {
    let result = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.length; i++) {
      result = Math.min(result, this.#values[i]);
    }

    return result;
  }

  reset(): void {
    this.#count = 0;
    this.#settled = 0;
  }

  #newest(): number {
    return (this.#count - 1) % this.size;
  }

  #resync(): void {
    const newest = this.#newest();
    let settled = 0;
    for (let i = 0; i < this.length; i++) {
      if (i !== newest) settled += this.#values[i];
    }

    this.#settled = settled;
  }
}
