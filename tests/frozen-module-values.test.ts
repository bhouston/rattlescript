import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

async function check(source: string) {
  const dir = mkdtempSync(join(tmpdir(), 'vs-frozen-'));
  try {
    const file = join(dir, 'subject.js');
    writeFileSync(file, source);
    return await verify([file], { isolated: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const fields = `const SETTINGS = Object.freeze({ clear: 0.25 });
const CLEAR = SETTINGS.clear;
/**
 * @param {number} x
 * @returns {boolean}
 * @ensures target: result === (x > 0.25)
 */
export function clear(x) { return x > CLEAR; }`;
const rows = `const STEPS = Object.freeze([Object.freeze({ day: 10, offset: 1 }), Object.freeze({ day: 20, offset: 2 })]);
/**
 * @param {number} day
 * @returns {number}
 * @ensures target: !(day < 10) || result === 1
 */
export function offsetAt(day) { return day < STEPS[1].day ? STEPS[0].offset : STEPS[1].offset; }`;

const mapped = rows.replace(
  /^const STEPS = .*;/,
  'const STEPS = Object.freeze([[10, 1], [20, 2]].map(([day, offset]) => Object.freeze({ day, offset })));',
);

test.each([
  [mapped, 'offsetAt', '!(day < 10) || result === 1', 'day >= 10 || result === 1', { day: 'NaN' }, 5],
  [fields, 'clear', 'result === (x > 0.25)', 'x !== 1 || !result', { x: '1' }, 6],
  [rows, 'offsetAt', '!(day < 10) || result === 1', 'day >= 10 || result === 1', { day: 'NaN' }, 5],
] as const)('isolated frozen field in %s', async (source, name, property, control, counterexample, line) => {
  expect(await check(source)).toMatchObject({ verified: [name], diagnostics: [] });
  expect((await check(source.replace(property, control))).diagnostics).toMatchObject([
    { clause: 'target', message: 'Postcondition failed', counterexample, line },
  ]);
});

test('an outer freeze cannot protect a writable row', async () => {
  const source = rows.replace('Object.freeze({ day: 10, offset: 1 })', '{ day: 10, offset: 1 }');
  expect((await check(source)).diagnostics[0]?.message).toMatch(/unknown/);
});

test('an isolated projection does not copy a field from a mutable object', async () => {
  const source = fields.replace('Object.freeze({ clear: 0.25 })', '{ clear: 0.25 }');
  expect((await check(source)).diagnostics[0]?.message).toContain("Cannot find name 'CLEAR'");
});
