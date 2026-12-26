import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-branches-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let index = 0;
function check(body: string, ensures: string) {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(
    path,
    `class Pair {
    x = 0;
    y = 0;
    /** @param {number} value */
    set(value) { this.x = value; return this; }
    /** @param {number} value
     * @requires value > 0
     * @ensures this.x === value
     */
    positive(value) { this.x = value; return this; }
    /** @param {Pair} p
     * @param {number} s
     * @ensures result === this
     * @ensures ${ensures}
     */
    change(p, s) { ${body} return this; }
  }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

test('early receiver returns bypass subsequent writes and preconditions', async () => {
  const result = await check('if (!(s > 0)) return this.set(0); this.positive(s);', 'Object.is(this.x, s > 0 ? s : 0)');
  expect(result).toEqual({ verified: ['Pair.positive', 'Pair.change'], diagnostics: [] });
});

test('conditional writes use the last value through either alias', async () => {
  const result = await check(
    'this.x = 0; if (s > 0) { this.x = 1; p.set(2); } else { p.set(3); this.x = 4; } this.y = p.x;',
    `this.x === (s > 0 ? (p === this ? 2 : 1) : 4)
     * @ensures this.y === (s > 0 ? 2 : (p === this ? 4 : 3))`,
  );
  expect(result.diagnostics).toEqual([]);
});

test('nested conditions retain the input on paths without a write', async () => {
  const result = await check(
    'if (s > 0) { if (this.x > 0) this.set(1); }',
    'Object.is(this.x, s > 0 && old(this.x) > 0 ? 1 : old(this.x))',
  );
  expect(result.diagnostics).toEqual([]);
});

test('merges scalar local assignments across branches', async () => {
  const result = await check('let temp = s; if (s < 0) temp = -s; this.x = temp;', 'Object.is(this.x, s < 0 ? -s : s)');
  expect(result.diagnostics).toEqual([]);
});

test('reports wrong results on an early return path', async () => {
  const result = await check('if (s === 0) return this.set(1); this.x = 0;', 'this.x === 0');
  expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('checks the identity of the result on every return path', async () => {
  const result = await check('if (s === 0) return p.set(1); this.x = 0;', 'true');
  expect(result.verified).toEqual(['Pair.positive']);
  expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('snapshots use entry values, allow earlier definitions and cannot hide an overwrite', async () => {
  const post = `Object.is(this.x, twice)
     * @snapshot input = this.x
     * @snapshot twice = input + input`;
  expect((await check('this.x += this.x;', post)).diagnostics).toEqual([]);
  expect((await check('this.x = 0;', post)).diagnostics[0]?.message).toBe('Postcondition failed');
});

test.each([
  's = 1',
  'result = 1',
  'x = this.set(1)',
  'x = missing',
  'x = y\n     * @snapshot y = 1',
  'x = 1\n     * @snapshot x = 2',
])('rejects invalid entry definitions %s', async (definition) => {
  const report = await check('this.x = s;', 'true\n     * @snapshot ' + definition);
  expect(report.verified).not.toContain('Pair.change');
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

// Both arms leave the same value, which is not the one from before the branch.
const same: [body: string, right: string, wrong: string][] = [
  ['let x = 5; if (c > 1) { x = c; } else { x = c; } return x;', 'result === c', 'result === 5'],
  ['if (c > 1) { d = c; } else { d = c; } return d;', 'result === c', 'result === d'],
  ['let x = 5; if (c > 1) x = c; else if (c < 0) x = c; else x = c; return x;', 'result === c', 'result === 5'],
  ['let x = 5; if (c > 1) { if (d > 1) x = c; else x = c; } return x;', 'result === (c > 1 ? c : 5)', 'result === 5'],
  ['let x = 5; if (c > 1) { x = c; } else { x = c; } x = x + 1; return x;', 'result === c + 1', 'result === 6'],
  [
    'let x = 5; for (let i = 0; i < 3; i++) { if (d > i) { x = c; } else { x = c; } if (d > 7) break; }  return x;',
    'result === c || result === 5',
    'result === 5',
  ],
  ['let b = false; if (c > 1) { b = true; } else { b = true; } return b ? c : 0;', 'result === c', 'result === 0'],
];
test.each(same)('both arms can assign the same value: %s', async (body, right, wrong) => {
  const verdict = async (ensures: string) => {
    const path = join(directory, `same${++index}.ts`);
    const requires = '@requires c > -100 && c < 100';
    writeFileSync(
      path,
      `import type { int } from '@rattlescript/core';
/** ${requires}
 * @ensures ${ensures} */
export function f(c: int, d: int): int { ${body} }`,
    );
    const { verified, diagnostics } = await verify([path]);
    return [verified, diagnostics.map((d) => d.message)];
  };
  expect(await verdict(right)).toEqual([['f'], []]);
  expect(await verdict(wrong)).toEqual([[], [expect.stringMatching(/^Postcondition failed/)]]);
  // oxlint-disable-next-line no-new-func -- the wrong contract also fails when the code runs
  const run = new Function('c', 'd', body) as (c: number, d: number) => number;
  expect(run(7, 3)).toBe(body.includes('+ 1;') ? 8 : 7);
});

test('both arms can write the same value to a field', async () => {
  const body = 'this.x = 5; if (s > 0) { this.x = s; } else { this.x = s; }';
  expect((await check(body, 'Object.is(this.x, s)')).verified).toContain('Pair.change');
  expect((await check(body, 'this.x === 5')).verified).not.toContain('Pair.change');
});
