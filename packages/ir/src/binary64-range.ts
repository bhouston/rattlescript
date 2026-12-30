/** Enclosure of possible results including a separate NaN flag. */
export interface Binary64Range {
  /** Both endpoints are NaN if no ordered value is possible. */
  min: number;
  /** Upper endpoint of the ordered results. */
  max: number;
  /** Whether the result can be NaN. */
  mayNaN: boolean;
}

const tiny = Number.MIN_VALUE;
const largest = Number.MAX_VALUE;

// -0 is immediately below +0.
const below = (x: number, y: number) => x < y || (Object.is(x, -0) && Object.is(y, 0));

export function hull(values: number[]): Binary64Range {
  const ordered = values.filter((x) => !Number.isNaN(x));
  return {
    min: ordered.length ? Math.min(...ordered) : NaN,
    max: ordered.length ? Math.max(...ordered) : NaN,
    mayNaN: ordered.length !== values.length,
  };
}

// On each rectangle of fixed sign and class (infinity, nonzero finite,
// signed zero, NaN), the rounded basic operations are monotone in each
// operand or constant. Include both finite neighbors of each discontinuity.
export function corners({ min, max: upper, mayNaN }: Binary64Range) {
  if (Number.isNaN(min)) return [NaN];
  const values = [min];
  if (!Object.is(min, upper)) {
    for (const v of [-largest, -tiny, -0, 0, tiny, largest]) if (below(min, v) && below(v, upper)) values.push(v);
    values.push(upper);
  }
  if (mayNaN) values.push(NaN);
  return values;
}

export const operations = new Map<string, (x: number, y: number) => number>([
  ['+', (x, y) => x + y],
  ['-', (x, y) => x - y],
  ['*', (x, y) => x * y],
  ['/', (x, y) => x / y],
]);
