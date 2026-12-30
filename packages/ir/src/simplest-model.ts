import type { Bool, FP, Model } from 'z3-solver';
import { displayFloat } from './float64.js';

/** Runs the failing query with extra facts. The model is absent unless a violation was found. */
export type Probe = (facts: Bool[]) => Promise<{ outcome: string; model?: Model }>;

/** Values that every violation needs in some input, when that was proved. */
export type Special = 'NaN or infinite' | 'NaN, infinite or -0';

/** The same set of numbers as a test of a known value and as a fact about an input. */
type Level = [test: (n: number) => boolean, fact: (x: FP) => Bool];

const small = [0, ...Array.from({ length: 10 }, (_, i) => [i + 1, -i - 1]).flat()];

/**
 * Look for a violation with easier numbers than the values that were found. Every model returned comes from the
 * failing query itself with extra facts, so it is always one complete violation. An unanswered probe changes nothing.
 * There is no model when the values found are kept.
 */
export async function simplestModel(start: [input: FP, value: number][], probe: Probe) {
  const inputs = start.map(([x]) => x);
  let values = start.map(([, n]) => n);
  let model: Model | undefined;
  let special: Special | undefined;
  if (!inputs.length) return { model, special };
  const ctx = inputs[0]!.ctx;
  const float = (n: number) => ctx.Float.val(n, ctx.Float.sort64());

  const among = (numbers: number[]): Level => [
    (n) => numbers.some((m) => Object.is(m, n)),
    (x) => ctx.Or(...numbers.map((n) => x.eq(float(n)))),
  ];
  const between = (low: number, high: number): Level => [
    (n) => Object.is(n, 0) || (Math.abs(n) >= low && Math.abs(n) <= high),
    (x) =>
      ctx.Or(
        x.eq(float(0)),
        ctx.And(x.ge(float(low)), x.le(float(high))),
        ctx.And(x.le(float(-low)), x.ge(float(-high))),
      ),
  ];
  const unit = among([0, 1]);
  const integers = among(small);
  const everyday = between(2 ** -10, 2 ** 20);
  const normal = between(2 ** -1022, Number.MAX_VALUE);
  const finite: Level = [Number.isFinite, (x) => x.isNaN().or(x.isInf()).not()];
  const ordinary: Level = [
    (n) => Number.isFinite(n) && !Object.is(n, -0),
    (x) => finite[1](x).and(x.isZero().and(x.isNegative()).not()),
  ];

  const attempt = async (facts: Bool[]) => {
    const { outcome, model: found } = await probe(facts);
    if (found) {
      model?.release();
      model = found;
      values = inputs.map((x) => Number(displayFloat(ctx, found, x)));
    }
    return outcome;
  };
  const all = async ([test, fact]: Level) => (values.every(test) ? 'sat' : attempt(inputs.map(fact)));

  if ((await all(unit)) !== 'sat' && (await all(integers)) !== 'sat') {
    const answer = await all(finite);
    if (answer === 'unsat') special = 'NaN or infinite';
    if (answer === 'sat') {
      const plain = await all(ordinary);
      if (plain === 'unsat') special = 'NaN, infinite or -0';
      if (plain === 'sat' && (await all(normal)) === 'sat') await all(everyday);
    }
  }
  // One special value is often enough, where Infinity - Infinity has two.
  if (special)
    for (const x of inputs.filter((_, i) => !ordinary[0](values[i]!)))
      if ((await attempt(inputs.filter((y) => y !== x).map(integers[1]))) === 'sat') break;
  // Then one input at a time, with the others fixed.
  for (const [i, x] of inputs.entries()) {
    if (special && values.every((n, k) => k === i || ordinary[0](n))) continue;
    const others = inputs.flatMap((y, k) => (k === i ? [] : [y.eq(float(values[k]!))]));
    for (const [test, fact] of [integers, everyday, normal])
      if (test(values[i]!) || (await attempt([fact(x), ...others])) === 'sat') break;
  }
  // The advice for special values needs a model to look at.
  if (special && !model) ({ model } = await probe(inputs.map((x, i) => x.eq(float(values[i]!)))));
  return { model, special };
}
