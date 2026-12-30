import { beforeAll, expect, test } from 'vitest';
import type { Arith, Bool, Context, SMTArray } from 'z3-solver';
import { getContext } from '../src/engine.js';
import { hasKnownLength, satisfies, writtenOut } from '../src/known-lengths.js';
import { safe } from '../src/terms.js';

let ctx: Context;
let cells: SMTArray, length: Arith, x: Arith, y: Arith, c: Bool;
beforeAll(async () => {
  ctx = await getContext();
  cells = ctx.Array.const('cells', ctx.Int.sort(), ctx.Int.sort());
  [length, x, y] = [ctx.Int.const('length'), ctx.Int.const('x'), ctx.Int.const('y')];
  c = ctx.Bool.const('c');
});

/** An element as the engine reads it. */
const at = (i: Arith | number) => {
  const element = cells.select(typeof i === 'number' ? ctx.Int.val(i) : i) as Arith;
  return ctx.If(safe(element), element, ctx.Int.val(0)) as Arith;
};
const each = (rule: (element: Arith, i: Arith) => Bool, to: Arith = length, from = 0) => {
  const i = ctx.Int.const('i');
  return ctx.ForAll(
    [i],
    i
      .ge(from)
      .and(i.lt(to))
      .implies(rule(at(i), i)),
  ) as Bool;
};
const digit = (element: Arith) => element.ge(0).and(element.le(9)) as Bool;
/** `a % n` as in JavaScript, with the sign of a. */
const rem = (a: Arith, n: number) => ctx.If(a.lt(0), a.neg().mod(n).neg(), a.mod(n)) as Arith;
const follows = async (facts: Bool[], conclusion: Bool[]) => {
  const solver = new ctx.Solver();
  solver.set('rlimit', 5_000_000);
  solver.add(...facts, ctx.And(...conclusion).not());
  return solver.check();
};

test('the written form says the same as the original', async () => {
  const three = length.eq(3);
  const sum = at(0).add(at(1)).add(at(2)) as Arith;
  const cases: Record<string, Bool[]> = {
    range: [three, each(digit), sum.gt(20)],
    'a length from another fact': [x.eq(3), length.eq(x), each(digit), sum.lt(5)],
    'a rule behind an implication': [three, length.gt(2).implies(each(digit)), sum.eq(27)],
    'a rule that does not hold': [three, each(digit).not(), sum.eq(1)],
    'a rule in one case': [three, ctx.Or(c.and(each(digit)), c.not().and(at(0).eq(-4))), at(0).lt(3)],
    'cases with different ranges': [three, each(digit), ctx.Or(x.eq(2), x.eq(5)), at(0).lt(x), x.ge(2)],
    'a strict and a mirrored comparison': [three, each((e) => ctx.Int.val(3).gt(e).and(ctx.Int.val(-3).lt(e)) as Bool)],
    'a start after 0': [three, each((e) => e.eq(7), length, 1), at(0).eq(2)],
    'no elements': [length.eq(0), each((e) => e.lt(e)), x.gt(1)],
    'the position in a rule': [three, each((e, i) => e.eq(i.mul(2)) as Bool), sum.eq(6)],
    'a negative remainder': [three, each((e) => e.ge(-9).and(e.le(0)) as Bool), rem(sum, 4).eq(-3)],
    'a remainder of any sign': [three, each((e) => e.ge(-9).and(e.le(9)) as Bool), rem(sum, 4).eq(x)],
    'a remainder in a remainder': [
      three,
      each(digit),
      x.eq(rem(ctx.Int.val(11).sub(rem(at(0).mul(3).add(at(1).mul(12)) as Arith, 11)) as Arith, 11)),
      y.eq(at(2).add(x.mul(2)).mod(11)),
    ],
    'a remainder by another number': [three, each(digit), x.eq((sum.mod(7) as Arith).mul(5).mod(3))],
    'a multiple of the number': [three, each(digit), sum.mul(22).add(35).mod(11).eq(x)],
    'a position in a range': [
      three,
      each(digit),
      x.ge(0),
      x.lt(3),
      at(x).gt(4),
      at(ctx.Int.val(2).sub(x) as Arith).lt(2),
    ],
    'a comparison without an answer': [three, each(digit), ctx.Distinct(at(0), at(1)), ctx.If(c, at(0), x).gt(4)],
    'values that are settled': [three, each((e) => e.eq(5)), ctx.If(at(0).gt(4), x, y).eq(1), c.or(at(1).lt(5))],
    contradiction: [three, each(digit), sum.gt(27)],
  };
  for (const [name, formulas] of Object.entries(cases)) {
    const written = writtenOut(ctx, formulas)!;
    expect(written, name).toBeDefined();
    expect(written.formulas.map((formula) => formula.sexpr()).join(), name).not.toContain('forall');
    const names = written.elements.map(([element, short]) =>
      short.eq(ctx.If(safe(element), element, ctx.Int.val(0)) as Arith),
    );
    expect(await follows([...formulas, ...names], written.formulas), name + ': form').toBe('unsat');
    expect(await follows([...written.formulas, ...names], formulas), name + ': original').toBe('unsat');
  }
}, 60_000);

test('a wrong range or remainder would be found', async () => {
  const formulas = [length.eq(3), each(digit), at(0).add(at(1)).mod(11).eq(x)];
  const { formulas: written, elements } = writtenOut(ctx, formulas)!;
  const names = elements.map(([element, name]) => name.eq(element));
  expect(await follows([...formulas, ...names], [...written, elements[0]![1].lt(9)])).toBe('sat');
  expect(await follows([...formulas, ...names], [...written, x.lt(10)])).toBe('sat');
});

test('only a known and small length is written out', () => {
  expect(writtenOut(ctx, [length.gt(3), each(digit)])).toBeUndefined();
  expect(writtenOut(ctx, [ctx.Or(length.eq(3), length.eq(4)), each(digit)])).toBeUndefined();
  expect(writtenOut(ctx, [length.eq(65), each(digit)])).toBeUndefined();
  expect(writtenOut(ctx, [length.eq(3), at(0).gt(3)])).toBeUndefined();
  expect(hasKnownLength([length.eq(3), each(digit)])).toBe(true);
  expect(hasKnownLength([length.gt(3), each(digit)])).toBe(false);
  expect(hasKnownLength([length.eq(3), at(0).gt(3)])).toBe(false);
});

test('a solution counts only if the original formulas have it', async () => {
  const formulas = [length.eq(3), each(digit), at(0).add(at(1)).add(at(2)).mod(11).eq(4), at(1).gt(x), x.gt(5)];
  const written = writtenOut(ctx, formulas)!;
  const modelWith = async (...extra: Bool[]) => {
    const solver = new ctx.Solver();
    solver.add(...extra);
    expect(await solver.check()).toBe('sat');
    return solver.model();
  };
  expect(await satisfies(ctx, formulas, written, await modelWith(...written.formulas))).toBe(true);
  const [first] = written.elements.map(([, name]) => name);
  expect(await satisfies(ctx, formulas, written, await modelWith(length.eq(3), first!.eq(12)))).toBe(false);
});
