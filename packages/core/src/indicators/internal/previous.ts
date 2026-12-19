/** Remembers the value of the bar before the current one. */
export class PreviousValue {
  #count = 0;
  #last = 0;
  #beforeLast = 0;

  /** Records `x` for the current bar and returns the previous bar's value, or `undefined` on the first bar. */
  add(x: number, replace: boolean): number | undefined {
    if (!replace || this.#count === 0) {
      this.#beforeLast = this.#last;
      this.#count++;
    }

    this.#last = x;

    return this.#count > 1 ? this.#beforeLast : undefined;
  }

  reset(): void {
    this.#count = 0;
  }
}
