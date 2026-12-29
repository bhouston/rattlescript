import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { getContext } from '../packages/core/src/engine.js';
import { floating, roundUnit, scaleUnit, unitImplies, type FloatTerm } from '../packages/core/src/float64.js';
import { verifyWithEvidence, verify, type Options } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-scaled-unit-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(functions: string[], options: Options = {}, extension = '.ts') {
  const file = join(dir, 'case' + id++ + extension);
  writeFileSync(file, functions.join('\n'));
  return verify([file], options);
}
const fn = (name: string, claim: string, body: string) =>
  `/** @ensures ${claim} */\nexport function ${name}(): number { return ${body}; }`;
const last = 1 - Number.EPSILON / 2;

test('verifies dice and other scaled random numbers', async () => {
  const sizes = [2, 6, 20, 52, 100, 1000];
  const names = [...sizes.map((n) => 'roll' + n), 'below', 'centered', 'negative', 'constant'];
  const report = await check([
    ...sizes.map((n) => fn('roll' + n, `1 <= result && result <= ${n}`, `Math.floor(Math.random() * ${n}) + 1`)),
    fn('below', 'result < 0.1', '0.1 * Math.random()'),
    fn('centered', '-5 <= result && result < 5', 'Math.random() * 10 - 5'),
    fn('negative', 'result >= -6 && 0 >= result', 'Math.floor(Math.random() * -6)'),
    `const SIDES = 6;`,
    fn('constant', '1 <= result && result <= 6', 'Math.floor(Math.random() * SIDES) + 1'),
  ]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(names.toSorted());
}, 60_000);

test('uses a parameter bound and names the trusted random contract', async () => {
  const report = await check(
    [
      '/** @param {number} x\n * @returns {number}\n * @requires x >= 0 && x <= 0.99\n * @ensures 1 <= result && result <= 6 */',
      'export function pick(x) { return Math.floor(x * 6) + 1; }',
    ],
    { isolated: true },
    '.js',
  );
  expect(report).toMatchObject({ diagnostics: [], verified: ['pick'] });
  const file = join(dir, 'evidence.ts');
  writeFileSync(file, fn('roll', '1 <= result && result <= 6', 'Math.floor(Math.random() * 6) + 1'));
  const die = await verifyWithEvidence([file]);
  const goal = die.evidence[0]!.goals.find((g) => g.violation === 'Postcondition failed');
  expect(goal?.support?.used).toEqual([{ kind: 'external', name: 'Math.random' }]);
}, 60_000);

// Each claim fails for a value that Math.random() may return.
test.each([
  ['result <= 5', 'Math.floor(Math.random() * 6) + 1', last],
  ['result >= 2', 'Math.floor(Math.random() * 6) + 1', 0],
  ['result > -6', 'Math.floor(Math.random() * -6)', last],
  // The product rounds up to the constant.
  ['result < 5e-324', 'Math.random() * 5e-324', last],
  // The sum rounds up to 2.
  ['result < 2', 'Math.random() * 1 + 1', last],
  // 0 * Infinity is NaN.
  ['result >= 0', 'Math.random() * Infinity', 0],
  // Math.random() may return -0 under its contract.
  ['result > 0', '1 / (Math.random() * 6)', -0],
])(
  'does not verify %s for %s',
  async (claim, body, input) => {
    const evaluate = new Function('Math', `const result = ${body}; return ${claim};`);
    expect(evaluate({ floor: Math.floor, random: () => input })).toBe(false);
    const report = await check([fn('wrong', claim, body)], { queryResourceLimit: 500_000 });
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]!.message).toMatch(
      /^(?:Postcondition failed|Inconclusive solver result for unproved postcondition)/,
    );
  },
  60_000,
);

test('does not extend the bound beyond the unit interval', async () => {
  const pick = (requires: string) =>
    check([
      `/** @requires ${requires}\n * @ensures 1 <= result && result <= 6 */\nexport function pick(x: number): number { return Math.floor(x * 6) + 1; }`,
    ]);
  for (const requires of ['x === 1', 'x === -0.5', 'x !== x']) {
    const report = await pick(requires);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]!.message).toContain('Postcondition failed');
  }
}, 60_000);

test('derived bounds enclose the runtime results', async () => {
  const ctx = await getContext();
  const sort = ctx.Float.sort64();
  const literal = (x: number) => floating(ctx.Float.val(x, sort));
  let seed = 346;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const special = [0, 1, 6, 0.1, 1e16, 1e-320, Number.MIN_VALUE, 2 ** -1022, Number.MAX_VALUE, Infinity];
  const constants = [...special, ...Array.from({ length: 12 }, () => (random() + 0.5) * 2 ** (random() * 80 - 40))];
  const signed = constants.flatMap((c) => [c, -c]);
  const inputs = [-0, 0, Number.MIN_VALUE, 1e-310, 2 ** -1022, 2 ** -53, 0.5, 1 - Number.EPSILON, last];
  for (let i = 0; i < 40; i++) inputs.push(random(), random() * 2 ** (-60 * random()));
  const operations = {
    '+': (x: number, y: number) => x + y,
    '-': (x: number, y: number) => x - y,
    '*': (x: number, y: number) => x * y,
    '/': (x: number, y: number) => x / y,
  };
  const misses: unknown[] = [];
  const unit = floating(ctx.Float.const('unit', sort));
  const inspect = (term: FloatTerm, evaluate: (x: number) => number, label: unknown[]) => {
    const { min, max, mayNaN } = term.scaledUnit!.range;
    for (const x of inputs) {
      const y = evaluate(x);
      if (Number.isNaN(y) ? !mayNaN : !(min <= y && y <= max)) misses.push([...label, x, y, min, max]);
      for (const bound of [min, max].filter((v) => !Number.isNaN(v)))
        for (const [op, holds] of [
          ['<', y < bound],
          ['<=', y <= bound],
          ['>', y > bound],
          ['>=', y >= bound],
        ] as const)
          if (!holds && unitImplies(op, term, literal(bound))) misses.push([...label, x, op, bound]);
    }
  };
  for (const c of signed) {
    const product: FloatTerm = { ...unit, scaledUnit: scaleUnit('*', unit, literal(c)) };
    inspect(product, (x) => x * c, ['*', c]);
    for (const method of ['floor', 'ceil', 'trunc', 'round', 'sign'] as const)
      inspect({ ...unit, scaledUnit: roundUnit(method, product) }, (x) => Math[method](x * c), [method, c]);
    for (const [op, apply] of Object.entries(operations))
      for (const d of [6, -0, -1e16, Number.MIN_VALUE, Infinity]) {
        inspect({ ...unit, scaledUnit: scaleUnit(op, product, literal(d)) }, (x) => apply(x * c, d), [c, op, d]);
        inspect({ ...unit, scaledUnit: scaleUnit(op, literal(d), product) }, (x) => apply(d, x * c), [d, op, c]);
      }
  }
  expect(misses).toEqual([]);
  // The largest input reaches the upper endpoint, so the bound is not loose.
  expect(scaleUnit('*', unit, literal(6))!.range.max).toBe(6 * last);
  expect(scaleUnit('*', unit, literal(Number.MIN_VALUE))!.range.max).toBe(Number.MIN_VALUE);
  // A compound term is not mistaken for a constant.
  const sum = floating(ctx.Float.val(1, sort).add(ctx.FloatRM.RNE(), unit.z));
  expect(scaleUnit('*', unit, sum)).toBeUndefined();
}, 60_000);
