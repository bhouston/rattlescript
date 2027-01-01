import type { Arith, Bool } from 'z3-solver';

// What rounding to nearest, ties to even, always keeps, as facts about the places of the operands and of the result in
// the order of the float64 values (`placeOf` in restate.ts). They follow from three properties of binary64:
// - Rounding is monotone, also where it overflows to an infinity or underflows to 0. So a result cannot pass a float64
//   that the exact result does not pass, such as an operand, 0 or 1.
// - A sum or a difference of two numbers that is not exactly 0 does not round to 0.
// - The sign of a product or a quotient is known even if it is 0.
// The square root of a rounded square needs one more, which holds for base 2: see `rootOfSquare`.

/** The arithmetic operations with facts below. */
export type Operation = '+' | '-' | '*' | '/' | 'sqrt';

/** The bits of Infinity and of 1, which are also their places. */
const top = 0x7ff0000000000000n;
const one = 0x3ff0000000000000n;

/** The place of 2 ** -511, the least number whose square is a normal number. */
const leastFactor = 0x2000000000000000n;

/** Whether a place is that of a number. Every other place stands for NaN. */
export const isNumber = (a: Arith): Bool => a.ge(-top - 1n).and(a.le(top));

/** The place of the absolute value. */
const size = (a: Arith) => a.ctx.If(a.lt(0), a.ctx.Int.val(-1).sub(a), a) as Arith;

/**
 * A fact about `z = Math.sqrt(sum)` for the rounded `square = x * x`. In base 2, the rounded root of a rounded square is
 * exactly the size of x if the square is a normal number (Boldo, "Stupid is as stupid does: taking the square root of the
 * square of a floating-point number", 2015). If the square overflows, the root is Infinity. Rounding is monotone, so the
 * root of a sum that is not below the square is not below that size.
 */
export const rootOfSquare = (z: Arith, sum: Arith, square: Arith, x: Arith): Bool =>
  isNumber(z)
    .and(size(x).ge(leastFactor))
    .and(sum.ge(square))
    .implies(z.ge(size(x)));

/**
 * A nonzero rounded sum or difference involving an operand of magnitude at least 2^-458
 * has magnitude at least 2^-511. Even the gap below 2^-458 is that large. A smaller
 * result would require a distinct binary64 value strictly inside an adjacent gap.
 */
export function squareFactorGap(x: Arith, a: Arith, b: Arith): Bool {
  const threshold = 0x2350000000000000n;
  return isNumber(x)
    .and(size(a).ge(threshold).or(size(b).ge(threshold)))
    .implies(size(x).eq(0).or(size(x).ge(leastFactor)));
}

/**
 * For |x| <= d in this interval, rounding the normal reciprocal of d incurs
 * relative error at most 2^-53. The product before rounding has magnitude
 * at most 1 + 2^-53, so the next number above 1 is a conservative bound.
 */
export function scaledByReciprocal(z: Arith, x: Arith, d: Arith): Bool {
  return size(x)
    .le(d)
    .and(d.ge(leastFactor))
    .and(d.le(0x5fe0000000000000n))
    .implies(size(z).le(one + 1n));
}

/** True facts about `z = x op y`, or about `z = Math.sqrt(x)`. */
export function roundingFacts(op: Operation, z: Arith, x: Arith, y: Arith): Bool[] {
  const { ctx } = z;
  const minus = (a: Arith) => ctx.Int.val(-1).sub(a);
  const when = (test: Bool, ...facts: Bool[]) => test.implies(ctx.And(...facts));
  // Comparisons take -0 for 0.
  const plain = (a: Arith) => ctx.If(a.eq(-1), ctx.Int.val(0), a) as Arith;

  if (op === 'sqrt')
    return [
      isNumber(z).eq(isNumber(x).and(x.ge(-1))),
      // A root lies between its operand and 1. That of either zero is the same zero, and no other root is 0.
      when(
        isNumber(z),
        x.le(0).implies(z.eq(x)),
        x.ge(1).implies(z.ge(1)),
        x.le(one).implies(z.ge(x).and(z.le(one))),
        x.ge(one).implies(z.le(x).and(z.ge(one))),
        x.eq(top).implies(z.eq(top)),
      ),
    ];

  const both = isNumber(x).and(isNumber(y));
  const [r, a, b] = [size(z), size(x), size(y)];
  if (op === '+' || op === '-') {
    // x - y is x + -y for every pair, both zeros and the infinities included.
    const other = op === '+' ? y : minus(y);
    const [p, q, s, opposite] = [plain(x), plain(other), plain(z), plain(minus(other))];
    return [
      isNumber(z).eq(both.and(a.eq(top).and(b.eq(top)).and(p.eq(opposite)).not())),
      when(
        isNumber(z),
        // The sign is exact. A sum is -0 only for -0 + -0.
        s.lt(0).eq(p.lt(opposite)),
        s.gt(0).eq(p.gt(opposite)),
        z.eq(-1).eq(x.eq(-1).and(other.eq(-1))),
        // Adding a zero changes at most the sign of a zero.
        p.eq(0).implies(s.eq(q)),
        q.eq(0).implies(s.eq(p)),
        // The magnitude cannot exceed twice the larger magnitude. Doubling a normal
        // value adds one to its exponent. For a subnormal the place increases less.
        r.le((ctx.If(a.ge(b), a, b) as Arith).add(1n << 52n)),
        // A step up does not go down, and a step down does not go up.
        q.ge(0).implies(s.ge(p)),
        q.le(0).implies(s.le(p)),
        p.ge(0).implies(s.ge(q)),
        p.le(0).implies(s.le(q)),
      ),
    ];
  }

  const sign = z.ge(0).eq(x.ge(0).eq(y.ge(0)));
  if (op === '*')
    return [
      isNumber(z).eq(
        both.and(
          a
            .eq(0)
            .and(b.eq(top))
            .or(a.eq(top).and(b.eq(0)))
            .not(),
        ),
      ),
      when(
        isNumber(z),
        sign,
        // A factor of size at most 1 does not increase the size of the other one, and one of at least 1 does not reduce it.
        b.le(one).implies(r.le(a)),
        a.le(one).implies(r.le(b)),
        b.ge(one).implies(r.ge(a)),
        a.ge(one).implies(r.ge(b)),
        a.eq(0).or(b.eq(0)).implies(r.eq(0)),
        a.eq(top).or(b.eq(top)).implies(r.eq(top)),
      ),
    ];
  return [
    isNumber(z).eq(
      both.and(
        a
          .eq(b)
          .and(a.eq(0).or(a.eq(top)))
          .not(),
      ),
    ),
    when(
      isNumber(z),
      sign,
      b.ge(one).implies(r.le(a)),
      b.le(one).implies(r.ge(a)),
      // A quotient is at most 1 if the sizes are in order, and at least 1 if they are in the opposite one. So x / x is 1.
      a.le(b).implies(r.le(one)),
      a.ge(b).implies(r.ge(one)),
      a.eq(0).or(b.eq(top)).implies(r.eq(0)),
      a.eq(top).or(b.eq(0)).implies(r.eq(top)),
    ),
  ];
}
