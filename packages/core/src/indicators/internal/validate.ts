export function assertPeriod(name: string, value: number): void {
  if (Number.isInteger(value) && value > 0) return;

  throw new RangeError(`${name} must be a positive integer, got ${value}.`);
}

export function assertFinite(name: string, value: number): void {
  if (Number.isFinite(value)) return;

  throw new RangeError(`${name} must be a finite number, got ${value}.`);
}
