import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import type { Bool } from 'z3-solver';
import { getContext } from '../packages/core/src/engine.js';
import { certifyUnsat, checkDerivation, ProofTape, type DerivationStep } from '../packages/core/src/certificates.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-kinds-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Each entry: a contract and body that is certified, and a wrong contract for the same body.
const functions: Record<string, [string, string, string]> = {
  square: ['a: bigint', '@ensures result >= 0n', '@ensures result > 0n'],
  signs: ['a: bigint, b: bigint', '@requires a <= 0n && b <= 0n\n@ensures result >= 0n', '@ensures result >= 0n'],
  bounded: [
    'a: bigint, b: bigint',
    '@requires 0n <= a && a <= 10n && 0n <= b && b <= 10n\n@ensures result <= 100n',
    '@requires 0n <= a && a <= 10n && 0n <= b && b <= 10n\n@ensures result <= 99n',
  ],
  cube: ['a: bigint', '@requires a >= 3n\n@ensures result >= 27n', '@requires a >= 3n\n@ensures result >= 28n'],
  expand: ['a: bigint, b: bigint', '@ensures result === a * b + a * a', '@ensures result === a * b + a'],
  remainder: ['a: bigint', '@ensures 0n <= result && result < 7n', '@ensures 0n <= result && result < 6n'],
  quotient: [
    'a: bigint',
    '@requires a >= 0n\n@ensures result * 3n <= a && a < result * 3n + 3n',
    '@ensures result * 3n <= a && a < result * 3n + 3n',
  ],
  odd: ['a: bigint', '@ensures result !== 1n', '@ensures result !== 2n'],
  joined: [
    'a: string, b: string',
    '@requires a.length < 1000 && b.length < 1000\n@ensures result.length === a.length + b.length',
    '@requires a.length < 1000 && b.length < 1000\n@ensures result.length === a.length + b.length + 1',
  ],
  either: ['a: boolean, b: boolean', '@ensures result === (!a || !b)', '@ensures result === (!a && !b)'],
  rise: [
    'items: readonly bigint[], k: int',
    '@requires 0 <= k && k < items.length - 1\n@requires items[k] <= items[k + 1]\n@ensures result >= 0n',
    '@requires 0 <= k && k < items.length - 1\n@requires items[k] <= items[k + 1]\n@ensures result > 0n',
  ],
};
const bodies: Record<string, string> = {
  square: 'bigint { return a * a; }',
  signs: 'bigint { return a * b; }',
  bounded: 'bigint { return a * b; }',
  cube: 'bigint { return a * a * a; }',
  expand: 'bigint { return a * (b + a); }',
  remainder: 'bigint { const r = a % 7n; return r < 0n ? r + 7n : r; }',
  quotient: 'bigint { return a / 3n; }',
  odd: 'bigint { return 2n * a; }',
  joined: 'string { return a + b; }',
  either: 'boolean { return !(a && b); }',
  rise: 'bigint { return items[k + 1] - items[k]; }',
};
function write(name: string, wrong: boolean) {
  const [parameters, right, twin] = functions[name];
  const contract = (wrong ? twin : right).split('\n').join('\n * ');
  const file = join(dir, `${name}-${wrong}.ts`);
  writeFileSync(
    file,
    `import { type int } from '@verifyscript/core';\n/**\n * ${contract}\n */\nexport function ${name}(${parameters}): ${bodies[name]}\n`,
  );
  return [file];
}

test.each(Object.keys(functions))('%s has a checked certificate and its wrong twin has neither', async (name) => {
  expect(await verify(write(name, false), { requireCertificates: true })).toEqual({
    verified: [name],
    diagnostics: [],
  });
  const wrong = write(name, true);
  expect((await verify(wrong)).verified).toEqual([]);
  expect((await verify(wrong, { requireCertificates: true })).verified).toEqual([]);
});

// Linear rows over the key 0, with the constant under -1.
const row = (x: bigint, c: bigint) =>
  new Map([
    [0, x],
    [-1, c],
  ]);
const unused = () => {
  throw new Error('no product expected');
};
const combine = (a: number, b: number, scaleA: string, scaleB: string): DerivationStep => ({
  rule: 'combine',
  rows: [a, b],
  scales: [scaleA, scaleB],
});

test('a derivation rounds toward the integers and rejects each tampered step', () => {
  // 2x >= 1 and 2x <= 1 have the rational solution 1/2 and no integer one.
  const rows = [row(2n, -1n), row(-2n, 1n)];
  const steps = [combine(0, 0, '1', '0'), combine(1, 1, '1', '0'), combine(2, 3, '1', '1')];
  expect(checkDerivation(rows, steps, unused)).toBe(true);
  const tampered: unknown[] = [
    null,
    [],
    steps.slice(0, 2),
    [combine(0, 1, '1', '1')],
    [steps[0], steps[1], combine(2, 3, '1', '2')],
    [steps[0], steps[1], combine(2, 3, '-1', '1')],
    [steps[0], steps[1], combine(2, 3, '1', '1.0')],
    [steps[0], steps[1], combine(2, 3, '01', '1')],
    [steps[0], steps[1], { ...steps[2], scales: [1, 1] }],
    [steps[0], steps[1], { ...steps[2], scales: ['1'] }],
    [steps[0], steps[1], { rule: 'combine', rows: [2, 3] }],
    [steps[0], steps[1], combine(2, 4, '1', '1')],
    [steps[0], steps[1], combine(2, -1, '1', '1')],
    [steps[0], steps[1], { ...steps[2], rows: [2, 3.5] }],
    [steps[0], steps[1], { ...steps[2], rows: ['2', '3'] }],
    [steps[0], steps[1], { ...steps[2], rows: [2, 3, 3] }],
    [steps[0], steps[1], { ...steps[2], rule: 'assume' }],
    [steps[0], steps[1], steps[2], combine(0, 0, '1', '0')],
    [steps[2], steps[0], steps[1]],
    Array.from({ length: 10001 }, () => steps[0]),
  ];
  for (const change of tampered) expect(checkDerivation(rows, change, unused)).toBe(false);
});

test('no derivation of three short steps refutes rows that an integer satisfies', () => {
  // x = 1 satisfies 2x >= 1 and 2x <= 3. So does x = -1 for 2x <= -1 and 2x >= -3.
  for (const rows of [
    [row(2n, -1n), row(-2n, 3n)],
    [row(-2n, -1n), row(2n, 3n)],
  ]) {
    const scales = ['0', '1', '2', '3'];
    let tried = 0;
    for (const a of scales)
      for (const b of scales)
        for (const c of scales)
          for (const d of scales)
            for (const [i, j] of [
              [0, 1],
              [2, 3],
              [0, 3],
              [2, 1],
            ]) {
              const steps = [combine(0, 0, a, '0'), combine(1, 1, b, '0'), combine(i, j, c, d)];
              expect(checkDerivation(rows, steps, unused)).toBe(false);
              tried++;
            }
    expect(tried).toBe(1024);
  }
});

async function record(formulas: Bool[]) {
  const tape = new ProofTape();
  expect(tape.step('a.ts', 'f', 1, formulas, false)).toBeUndefined();
  const [step] = tape.recording.steps;
  if (step.rule !== 'derivation') throw new Error('Expected a derivation');
  const replay = (derivations: unknown, against = formulas) =>
    new ProofTape({
      format: 'verifyscript-linear-v1',
      steps: [{ ...step, formulas: against.map((f) => f.sexpr()), derivations: derivations as DerivationStep[][] }],
    }).step('a.ts', 'f', 1, against, false);
  expect(replay(JSON.parse(JSON.stringify(step.derivations)))).toBeUndefined();
  return { derivations: step.derivations, replay };
}
const invalid = 'Invalid proof derivation';

test('a recorded product derivation replays, and no change to one of its steps does', async () => {
  const ctx = await getContext();
  const a = ctx.Int.const('a');
  const { derivations, replay } = await record([a.ge(3), a.mul(a).mul(a).lt(27)]);
  const [steps] = derivations;
  expect(steps.some((step) => step.rule === 'multiply')).toBe(true);
  expect(steps.some((step) => step.rule === 'combine')).toBe(true);
  for (const [i, step] of steps.entries()) {
    const change = (to: unknown) => replay([steps.map((s, at) => (at === i ? to : s))]);
    expect(replay([steps.filter((_, at) => at !== i)])).toBe(invalid);
    expect(change({ ...step, rule: 'square' })).toBe(invalid);
    expect(change({ ...step, rows: [step.rows[0], 1000] })).toBe(invalid);
    // A step may not read itself or a later step.
    expect(change({ ...step, rows: [step.rows[0], 3 + i] })).toBe(invalid);
    if (step.rule === 'multiply') {
      expect(change({ rule: 'combine', rows: step.rows, scales: ['1', '1'] })).toBe(invalid);
      // The product with the negated goal in place of a premise.
      expect(change({ ...step, rows: [1, 1] })).toBe(invalid);
    } else {
      const [first, second] = step.scales;
      expect(change({ ...step, scales: [String(BigInt(first) + 1n), second] })).toBe(invalid);
      expect(change({ ...step, scales: ['-' + first, second] })).toBe(invalid);
      expect(change({ ...step, scales: [Number(first), Number(second)] })).toBe(invalid);
      expect(change({ rule: 'multiply', rows: step.rows })).toBe(invalid);
    }
  }
  // The same steps do not prove the weaker premise a >= 2, for which a = 2 is a counterexample.
  expect(replay(derivations, [a.ge(2), a.mul(a).mul(a).lt(27)])).toBe(invalid);
  expect(replay(derivations, [a.ge(3), a.mul(a).mul(a).lt(28)])).toBe(invalid);
});

test('only a square is known to be nonnegative', async () => {
  const ctx = await getContext();
  const [x, y] = [ctx.Int.const('x'), ctx.Int.const('y')];
  expect(certifyUnsat([x.mul(x).lt(0)])).toBe(true);
  expect(certifyUnsat([x.mul(y).mul(y).mul(x).lt(0)])).toBe(true);
  expect(certifyUnsat([x.mul(y).lt(0)])).toBe(false);
  expect(certifyUnsat([x.mul(x).mul(y).lt(0)])).toBe(false);
  expect(certifyUnsat([x.mul(x).mul(x).lt(0)])).toBe(false);
  expect(certifyUnsat([x.mul(x).le(0)])).toBe(false);
  // Products are compared as polynomials.
  expect(certifyUnsat([x.mul(y).neq(y.mul(x))])).toBe(true);
  expect(certifyUnsat([x.add(1).mul(x.sub(1)).neq(x.mul(x).sub(1))])).toBe(true);
  expect(certifyUnsat([x.add(1).mul(x.sub(1)).neq(x.mul(x).add(1))])).toBe(false);
  // The sign of a product needs the signs of both factors.
  expect(certifyUnsat([x.ge(0), y.ge(0), x.mul(y).lt(0)])).toBe(true);
  expect(certifyUnsat([x.ge(0), x.mul(y).lt(0)])).toBe(false);
  expect(certifyUnsat([x.ge(0), y.le(0), x.mul(y).lt(0)])).toBe(false);
});

test('a quotient and a remainder have the definition of the divisor in the formula', async () => {
  const ctx = await getContext();
  const [x, y] = [ctx.Int.const('x'), ctx.Int.const('y')];
  for (const divisor of [3, -3]) {
    expect(certifyUnsat([x.mod(divisor).ge(3)])).toBe(true);
    expect(certifyUnsat([x.mod(divisor).lt(0)])).toBe(true);
    expect(certifyUnsat([x.mod(divisor).ge(2)])).toBe(false);
    expect(certifyUnsat([x.mod(divisor).le(0)])).toBe(false);
    expect(certifyUnsat([x.div(divisor).mul(divisor).gt(x)])).toBe(true);
    expect(certifyUnsat([x.div(divisor).mul(divisor).le(x.sub(3))])).toBe(true);
    expect(certifyUnsat([x.div(divisor).mul(divisor).lt(x)])).toBe(false);
    expect(certifyUnsat([x.div(divisor).mul(divisor).le(x.sub(2))])).toBe(false);
    expect(certifyUnsat([x.div(divisor).mul(divisor).add(x.mod(divisor)).neq(x)])).toBe(true);
  }
  // Division by zero has no definition.
  expect(certifyUnsat([x.mod(0).lt(0)])).toBe(false);
  expect(certifyUnsat([x.div(0).mul(0).gt(x)])).toBe(false);
  expect(certifyUnsat([x.mod(y).lt(0)])).toBe(false);
  expect(certifyUnsat([y.neq(0), x.mod(y).lt(0)])).toBe(true);
  expect(certifyUnsat([y.gt(0), x.mod(y).ge(y)])).toBe(true);
  expect(certifyUnsat([y.lt(0), x.mod(y).ge(y.neg())])).toBe(true);
  expect(certifyUnsat([y.lt(0), x.mod(y).ge(y.neg().sub(1))])).toBe(false);
  // Six divides x, so three does. It does not follow that four does.
  expect(certifyUnsat([x.mod(6).eq(0), x.mod(3).neq(0)])).toBe(true);
  expect(certifyUnsat([x.mod(6).eq(0), x.mod(4).neq(0)])).toBe(false);
});

test('a recorded divisibility derivation is refused for another divisor and with a case missing', async () => {
  const ctx = await getContext();
  const x = ctx.Int.const('x');
  const claim = (divisor: number) => [x.mod(divisor).eq(0), x.add(2).mod(divisor).neq(0)];
  const { derivations, replay } = await record(claim(2));
  expect(derivations.length).toBe(2);
  // x = 0 satisfies the same formulas for the divisor 3.
  expect(replay(derivations, claim(3))).toBe(invalid);
  expect(replay(derivations, claim(-2))).toBeUndefined();
  expect(replay([derivations[0]])).toBe(invalid);
  expect(replay([derivations[1]])).toBe(invalid);
  expect(replay([derivations[1], derivations[0]])).toBe(invalid);
  expect(replay([derivations[0], derivations[0]])).toBe(invalid);
  expect(replay([...derivations, derivations[0]])).toBe(invalid);
  expect(replay([derivations[0], []])).toBe(invalid);
  expect(replay(null)).toBe(invalid);
});

test('strings, truth values and unread terms are unknowns with no more than their definition', async () => {
  const ctx = await getContext();
  const [x, y] = [ctx.Int.const('x'), ctx.Int.const('y')];
  const [p, q] = [ctx.Bool.const('p'), ctx.Bool.const('q')];
  const [s, t] = [ctx.String.const('s'), ctx.String.const('t')];
  const f = ctx.Function.declare('f', x.sort, x.sort);
  const cells = ctx.Array.const('cells', x.sort, x.sort);
  expect(certifyUnsat([s.length().lt(0)])).toBe(true);
  expect(certifyUnsat([s.length().le(0)])).toBe(false);
  expect(certifyUnsat([s.concat(t).length().neq(s.length().add(t.length()))])).toBe(true);
  expect(certifyUnsat([s.concat(t).length().lt(s.length())])).toBe(true);
  expect(certifyUnsat([s.concat(t).length().le(s.length())])).toBe(false);
  expect(certifyUnsat([p, p.not()])).toBe(true);
  expect(certifyUnsat([p, q.not()])).toBe(false);
  expect(certifyUnsat([p.eq(q), p, q.not()])).toBe(true);
  expect(certifyUnsat([p.xor(q), p, q])).toBe(true);
  expect(certifyUnsat([p.xor(q), p])).toBe(false);
  expect(certifyUnsat([p.and(q).not().eq(p.not().or(q.not())).not()])).toBe(true);
  expect(certifyUnsat([p.and(q).not().eq(p.not().and(q.not())).not()])).toBe(false);
  expect(certifyUnsat([ctx.If(p, x.ge(1), x.ge(2)), x.le(0)])).toBe(true);
  expect(certifyUnsat([ctx.If(p, x.ge(1), x.ge(2)), x.le(1)])).toBe(false);
  expect(certifyUnsat([f.call(x).lt(f.call(x))])).toBe(true);
  expect(certifyUnsat([cells.select(x).lt(cells.select(x))])).toBe(true);
  // Equal arguments are not known to give equal results, and a term has no sign.
  expect(certifyUnsat([x.eq(y), f.call(x).lt(f.call(y))])).toBe(false);
  expect(certifyUnsat([f.call(x).lt(0)])).toBe(false);
  expect(certifyUnsat([cells.select(x).lt(0)])).toBe(false);
});

// Compare with Z3 on generated formulas: whatever is certified must have no model.
test('no generated formula with a model is certified', async () => {
  const ctx = await getContext();
  let seed = 503;
  const pick = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const ints = ['a', 'b', 'c'].map((name) => ctx.Int.const(name));
  const bools = ['p', 'q'].map((name) => ctx.Bool.const(name));
  const [s, t] = [ctx.String.const('s'), ctx.String.const('t')];
  const cells = ctx.Array.const('cells', ints[0].sort, ints[0].sort);
  const f = ctx.Function.declare('f', ints[0].sort, ints[0].sort);
  type Int = (typeof ints)[number];
  function term(depth: number): Int {
    const kind = pick(depth <= 0 ? 2 : 14);
    if (kind === 0) return ints[pick(3)];
    if (kind === 1) return ctx.Int.val(pick(9) - 4);
    const [x, y] = [term(depth - 1), term(depth - 1)];
    if (kind < 4) return x.add(y);
    if (kind === 4) return x.sub(y);
    if (kind < 7) return x.mul(y);
    if (kind === 7) return x.div([2, 3, -2, 5, 1, -1, 0][pick(7)]);
    if (kind === 8) return x.mod([2, 3, -2, 5, 1, -3, 0][pick(7)]);
    if (kind === 9) return ctx.If(formula(depth - 1), x, y) as Int;
    if (kind === 10) return x.neg();
    if (kind === 11) return (pick(2) ? s.length() : s.concat(t).length()) as Int;
    if (kind === 12) return cells.select(x) as Int;
    return pick(2) ? (f.call(x) as Int) : pick(2) ? x.div(y) : x.mod(y);
  }
  function formula(depth: number): Bool {
    const kind = pick(depth <= 0 ? 6 : 13);
    const x = () => term(depth - 1);
    const g = () => formula(depth - 1);
    if (kind === 0) return x().ge(x());
    if (kind === 1) return x().lt(x());
    if (kind === 2) return x().eq(x());
    if (kind === 3) return x().neq(x());
    if (kind === 4) return x().le(x());
    if (kind === 5) return pick(3) ? x().gt(x()) : bools[pick(2)];
    if (kind === 6) return g().not();
    if (kind === 7) return g().and(g());
    if (kind === 8) return g().or(g());
    if (kind === 9) return g().implies(g());
    if (kind === 10) return g().eq(g());
    if (kind === 11) return g().xor(g());
    return ctx.If(g(), g(), g()) as Bool;
  }
  let certified = 0;
  for (let i = 0; i < 600; i++) {
    const formulas = Array.from({ length: 1 + pick(4) }, () => formula(1 + pick(3)));
    if (!certifyUnsat(formulas)) continue;
    certified++;
    const solver = new ctx.Solver();
    for (const item of formulas) solver.add(item);
    expect([await solver.check(), formulas.map((item) => item.sexpr())]).toEqual(['unsat', expect.anything()]);
  }
  expect(certified).toBeGreaterThan(10);
}, 120_000);

test('array instantiation preserves ranges, quantifier polarity and the identity of each index', async () => {
  const ctx = await getContext();
  const xs = ctx.Array.const('xs', ctx.Int.sort(), ctx.Int.sort());
  const [k, i, j] = ['k', 'i', 'j'].map((x) => ctx.Int.const(x));
  const at = xs.select(k).ge(0);
  const all = ctx.ForAll([k], k.ge(0).implies(at));
  const contradiction = [i.lt(0), i.ge(0)];
  expect(certifyUnsat([...contradiction, all])).toBe(true);
  const rounded = ctx.ToInt(ctx.Real.const('unsupported')).eq(xs.select(k));
  expect(certifyUnsat([...contradiction, ctx.ForAll([k], rounded)])).toBe(false);
  expect(certifyUnsat([all, i.ge(0), j.ge(0), xs.select(i).add(xs.select(j)).lt(0)])).toBe(true);
  expect(certifyUnsat([all, i.ge(0), xs.select(i).add(xs.select(j)).lt(0)])).toBe(false);
  expect(certifyUnsat([all.not(), i.ge(0), xs.select(i).ge(0)])).toBe(false);
  expect(certifyUnsat([ctx.Exists([k], at), xs.select(i).lt(0)])).toBe(false);
  expect(certifyUnsat([ctx.ForAll([k, j], k.ge(j).implies(at)), xs.select(i).lt(0)])).toBe(false);
  const b = ctx.Bool.const('b');
  expect(certifyUnsat([ctx.ForAll([b], b), xs.select(i).lt(0)])).toBe(false);
});

test('floating certificates preserve unordered inputs, signed zeros and rounded squares', async () => {
  const ctx = await getContext();
  const sort = ctx.Float.sort64();
  const x = ctx.Float.const('x', sort);
  const y = ctx.Float.const('y', sort);
  const zero = ctx.Float.zero(sort);
  const minus = ctx.Float.zero(sort, true);
  const square = x.mul(ctx.FloatRM.RNE(), x);
  expect(certifyUnsat([x.le(y), y.lt(0), x.ge(0)])).toBe(true);
  expect(certifyUnsat([x.le(y).not(), y.lt(0), x.ge(0)])).toBe(false);
  expect(certifyUnsat([x.le(0), x.neg().lt(0)])).toBe(true);
  expect(certifyUnsat([x.ge(0), x.abs().lt(x)])).toBe(true);
  expect(certifyUnsat([x.abs().ge(x).not()])).toBe(false);
  expect(certifyUnsat([x.isNaN(), x.gt(y)])).toBe(true);
  expect(certifyUnsat([x.isNaN(), x.gt(y).not()])).toBe(false);
  expect(certifyUnsat([x.isZero(), x.lt(0)])).toBe(true);
  expect(certifyUnsat([zero.lt(minus)])).toBe(true);
  expect(certifyUnsat([zero.eq(minus).not()])).toBe(false);
  expect(certifyUnsat([square.lt(0)])).toBe(true);
  expect(certifyUnsat([square.ge(0).not()])).toBe(false);
  expect(certifyUnsat([x.isNaN().not(), square.ge(0).not()])).toBe(true);
  expect(certifyUnsat([x.gt(0), square.gt(0).not()])).toBe(false);
  expect(certifyUnsat([x.isNaN().not(), x.mul(ctx.FloatRM.RNE(), y).lt(0)])).toBe(false);
});
