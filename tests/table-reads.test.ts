import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-regressions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
test.each([false, true])('#1704 isolated=%s', async (isolated) => {
  const file = join(dir, '1704.js');
  writeFileSync(
    file,
    String.raw`const SETTINGS = Object.freeze({ gain: 2, matrix: Object.freeze({ a: 1.5, b: 2.5 }) });

/**
 * @param {number} x
 * @returns {number}
 * @requires 0 <= x && x <= 1
 * @ensures result >= 0
 */
export function apply(x) {
    return x * SETTINGS.matrix.a;
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1732 isolated=%s', async (isolated) => {
  const file = join(dir, '1732.js');
  writeFileSync(
    file,
    String.raw`const letters = Object.freeze(["M", "T", "W"]);

/**
 * @returns {string[]}
 * @ensures result.length === 3
 */
export function copy() {
  return [...letters];
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1742 isolated=%s', async (isolated) => {
  const file = join(dir, '1742.js');
  writeFileSync(
    file,
    String.raw`const months = 'Jan_Feb_Mar'.split('_');

/**
 * @param {int} index
 * @returns {string}
 * @requires 0 <= index && index < 3
 * @ensures first: implies(index === 0, result === 'Jan')
 */
export function monthName(index) {
    return months[index];
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1743 isolated=%s', async (isolated) => {
  const file = join(dir, '1743.js');
  writeFileSync(
    file,
    String.raw`/** @type {Record<string, readonly string[]>} */
const forms = { day: ['day', 'days'], week: ['week', 'weeks'] };

/**
 * @param {string} unit
 * @returns {string}
 * @requires unit === 'day' || unit === 'week'
 * @ensures day: implies(unit === 'day', result === 'days')
 */
export function plural(unit) {
    return forms[unit][1];
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1744 isolated=%s', async (isolated) => {
  const file = join(dir, '1744.js');
  writeFileSync(
    file,
    String.raw`/**
 * @param {'day' | 'week'} unit
 * @param {boolean} past
 * @returns {string}
 * @ensures week: implies(unit === 'week', result === 'a week')
 */
export function unitName(unit, past) {
    const names = { day: past ? 'yesterday' : 'a day', week: 'a week' };
    return names[unit];
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});

test.each([false, true])('mutation and unknown keys prevent a proof, isolated=%s', async (isolated) => {
  for (const [name, code] of [
    [
      'changed',
      `const rows={day:["day","days"]};
      rows.day[1]="wrong";
      /** @returns {string}
       * @ensures result === "days" */
      export function f(){return rows["day"][1];}`,
    ],
    [
      'split',
      `const names="Jan_Feb".split("_");
      /** @returns {string}
       * @ensures result === "Jan" */
      export function f(){return names[1];}`,
    ],
    [
      'missing',
      `/** @param {'day'|'week'} key
       * @returns {string}
       * @ensures result === "day" */
      export function f(key){const names={day:"day",week:"week"};return names[key];}`,
    ],
  ]) {
    const file = join(dir, name + '.js');
    writeFileSync(file, code!);
    const report = await verify([file], { isolated });
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.length).toBeGreaterThan(0);
  }
});

const item = `/** @typedef {{ x: number, y: number, name: string, opt?: number, inner: { a: number, b: number } }} Item */
`;
const read = (key: string, type: string, result: string, ensures: string, code: string) => `${item}
/** @param {Item} item
 * @param {${type}} ${key}
 * @returns {${result}}
 * @ensures ${ensures} */
export function f(item, ${key}) { ${code} }`;
test.each([false, true])('a field of a parameter with a key that has known values, isolated=%s', async (isolated) => {
  const check = async (code: string) => {
    const file = join(dir, 'key.js');
    writeFileSync(file, code);
    const { verified, diagnostics } = await verify([file], { isolated });
    return { verified, messages: diagnostics.map((d) => d.message) };
  };
  const axis = "'x' | 'y'";
  for (const [ensures, wrong, type, code, result = 'number'] of [
    ["implies(k === 'x', Object.is(result, item.x))", "implies(k === 'x', Object.is(result, item.y))", axis],
    ['Object.is(result, item[k])', 'Object.is(result, item.x)', axis, "return k === 'x' ? item.x : item.y;"],
    ["implies(k === 'a', Object.is(result, item.inner.a))", 'result === 0', "'a' | 'b'", 'return item.inner[k];'],
    [
      "implies(k !== 'x', result === item.name)",
      "typeof result === 'number'",
      "'x' | 'name'",
      undefined,
      'number | string',
    ],
    [
      "implies(k === 'opt', Object.is(result, item.opt))",
      'result !== undefined',
      "'x' | 'opt'",
      undefined,
      'number | undefined',
    ],
  ] as const) {
    const lines = code ?? 'return item[k];';
    expect(await check(read('k', type, result, ensures, lines))).toEqual({ verified: ['f'], messages: [] });
    expect(await check(read('k', type, result, wrong, lines))).toEqual({
      verified: [],
      messages: ['Postcondition failed'],
    });
  }
  const elements = (bound: string) => `${item}
/** @param {readonly Item[]} items
 * @param {int} i
 * @param {${axis}} k
 * @returns {number}
 * @requires i >= 0${bound}
 * @ensures implies(k === 'x', Object.is(result, items[i].x)) */
export function f(items, i, k) { return items[i][k]; }`;
  expect(await check(elements(' && i < items.length'))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(elements(''))).toEqual({ verified: [], messages: ['Array index out of bounds'] });
});

test('a finite key on a dictionary can select a missing entry', async () => {
  const file = join(dir, 'finite-dictionary-key.ts');
  writeFileSync(
    file,
    `
export function required(p: Record<string, number>, k: 'x' | 'y'): number { return p[k]; }
/** @ensures Object.is(result, p[k]) */
export function maybe(p: Record<string, number>, k: 'x' | 'y'): number | undefined { return p[k]; }`,
  );
  const { verified, diagnostics } = await verify([file]);
  expect(verified).toEqual(['maybe']);
  expect(diagnostics).toMatchObject([{ message: 'p[k] can be undefined', counterexample: expect.any(Object) }]);
});

test('a key that can name no known field is refused', async () => {
  const file = join(dir, 'unknown-key.ts');
  for (const [parameters, message] of [
    ['p: { x: number; y: number }, k: string', /TS7053|The key must name a field/],
    ["p: { x: { a: number }; y: { a: number } }, k: 'x' | 'y'", 'Read record fields by name'],
  ] as const) {
    writeFileSync(file, `export function f(${parameters}): unknown { return p[k]; }`);
    const { verified, diagnostics } = await verify([file]);
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message).join('\n')).toMatch(message);
  }
});

const dictionary = `interface Props {
  readonly id: number;
  readonly [key: string]: number;
}`;

test('a precondition can restrict a string key to named and dictionary fields', async () => {
  await expectProofPair({
    source: `${dictionary}
      /** @requires key === 'id' || 'width' === key
       * @ensures target: Object.is(result, props[key]) */
      export function subject(props: Props, key: string): number | undefined {
        return props[key];
      }`,
    property: 'Object.is(result, props[key])',
    replacement: 'result !== undefined',
    witness: { key: '"width"' },
  });
});

test('a compared key still has to name a supported field on every path', async () => {
  const file = join(dir, 'unguarded-dictionary-key.ts');
  for (const guard of ["key === 'width' || key === 'constructor'", "key === 'width' || key !== 'id'"]) {
    writeFileSync(
      file,
      `${dictionary}
      /** @requires ${guard} */
      export function subject(props: Props, key: string): number | undefined { return props[key]; }`,
    );
    const { verified, diagnostics } = await verify([file]);
    expect(verified).toEqual([]);
    expect(diagnostics).toMatchObject([{ message: 'The key must name a field of the object' }]);
  }
});
