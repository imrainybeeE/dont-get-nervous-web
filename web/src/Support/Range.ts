/** A half-open integer range: `lowerBound` included, `upperBound` excluded. Plain data, so it survives IndexedDB and
 *  structuredClone. */
export interface Range {
  readonly lowerBound: number;
  readonly upperBound: number;
}

export function range(lowerBound: number, upperBound: number): Range {
  if (upperBound < lowerBound) throw new RangeError(`Range requires lowerBound <= upperBound (${lowerBound}, ${upperBound})`);
  return { lowerBound, upperBound };
}

export const count = (r: Range): number => r.upperBound - r.lowerBound;
export const isEmpty = (r: Range): boolean => r.upperBound === r.lowerBound;
export const contains = (r: Range, value: number): boolean => value >= r.lowerBound && value < r.upperBound;
export const rangesEqual = (a: Range, b: Range): boolean => a.lowerBound === b.lowerBound && a.upperBound === b.upperBound;
export const overlaps = (a: Range, b: Range): boolean =>
  a.lowerBound < b.upperBound && b.lowerBound < a.upperBound;
/** Clamps a range to `limits`. */
export function clamped(r: Range, limits: Range): Range {
  const lower = Math.min(Math.max(r.lowerBound, limits.lowerBound), limits.upperBound);
  const upper = Math.min(Math.max(r.upperBound, limits.lowerBound), limits.upperBound);
  return { lowerBound: lower, upperBound: upper };
}
/** The integers in the range, in order. */
export function indices(r: Range): number[] {
  const result: number[] = [];
  for (let i = r.lowerBound; i < r.upperBound; i++) result.push(i);
  return result;
}
/** A string key for Maps and Sets. */
export const rangeKey = (r: Range): string => `${r.lowerBound}:${r.upperBound}`;
