import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-mutation-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let index = 0;
function check(contract: string, body: string) {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(
    path,
    `/** @typedef {{ x: number, y: number }} Point */ class Vector { x = 0; y = 0;
    /** @param {Vector|Point} p
     * @param {number} s
     * @return {Vector}
     * ${contract}
     */
    update(p, s) { ${body} return this; }
  }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

test('checks entry snapshots, sequential arithmetic and fluent return identity', async () => {
  const report = await check(
    `@ensures result === this
     * @ensures Object.is( this.x, ( old( this.x ) + old( p.x ) ) * s )
     * @ensures Object.is(this.y, (old(this.y) - this.x) / s)
     * @ensures Object.is(this.z, old(this.z))`,
    'this.x += p.x; this.x *= s; this.y -= this.x; this.y /= s;',
  );
  expect(report).toEqual({ verified: ['Vector.update'], diagnostics: [] });
});

test('keeps values captured by const before receiver writes', async () => {
  const report = await check(
    `@ensures Object.is(this.x, old(p.y))
     * @ensures Object.is(this.y, old(p.x))`,
    'const x = p.x, y = p.y; this.x = y; this.y = x;',
  );
  expect(report).toEqual({ verified: ['Vector.update'], diagnostics: [] });
});

test('maps failures to the specific postcondition and shows entry values', async () => {
  const report = await check(
    `@requires this.x === 1
     * @ensures result === this
     * @ensures this.x === old(this.x)`,
    'this.x = 2;',
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({
    line: 7,
    message: 'Postcondition failed',
    counterexample: { 'this.x': '1' },
  });
});

test('reads and writes a field of an object that has no declared class', async () => {
  const body = 'this.child.x = s; this.x = this.child.x;';
  expect((await check('@ensures Object.is(this.x, s)', body)).verified).toEqual(['Vector.update']);
  expect((await check('@ensures Object.is(this.child.x, old(this.child.x))', body)).diagnostics[0]?.message).toBe(
    'Postcondition failed',
  );
});

test.each([
  ['@ensures true', 'this.x = s; if (s) return p;'],
  ['@ensures true', 'this.x = s; this.mutate();'],
  ['@ensures true', 'this.x = s; const p = 2;'],
  ['@ensures true', 'this.x = s; const s = 2;'],
  ['@ensures true', 'this.x = s; const Math = 2;'],
  ['@ensures Object.is(this.x, 0)', 'this.x = s; this.x %= s;'],
  ['@ensures Object.is(this.x, s)', 'this.x = s; this.x %= 2;'],
  ['@ensures true', 'this.x = s; this.y = ;'],
  ['@ensures old(s) === s', 'this.x = s;'],
  ['@ensures old(this.x, p.x) === s', 'this.x = s;'],
  ['@ensures true, true', 'this.x = s;'],
  ['@ensures true) || (true', 'this.x = s;'],
  ['@ensures true; return true', 'this.x = s;'],
  ['@ensures this.x ===\n     * s', 'this.x = s;'],
  ['@ensures true || (', 'this.x = s;'],
  ['@ensures this.x === x', 'const x = s; this.x = s;'],
])('rejects invalid mutation contracts or bodies %s %s', async (contract, body) => {
  const report = await check(contract, body);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('checks a remainder assigned to a field', async () => {
  const report = await check('@ensures Object.is(this.x, s % 2)', 'this.x = s; this.x %= 2;');
  expect(report).toEqual({ verified: ['Vector.update'], diagnostics: [] });
  const own = '@requires s > 0 && Number.isFinite(s)\n * @ensures Object.is(this.x, 0)';
  expect((await check(own, 'this.x = s; this.x %= s;')).verified).toEqual(['Vector.update']);
});

test('a write to an object of a type that is no class can reach the receiver', async () => {
  expect((await check('@ensures Object.is(p.x, s)', 'p.x = s;')).verified).toEqual(['Vector.update']);
  const report = await check('@ensures Object.is(this.x, old(this.x))', 'p.x = s;');
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('pairs guarded field assignments with a stable test and sequential reads', async () => {
  const report = await check(
    `@requires !Number.isNaN(s)
     * @ensures Object.is(this.x, s >= 0 ? Math.sqrt(s) : 1)
     * @ensures Object.is(this.y, s >= 0 ? this.x : -this.x)`,
    'if (s >= 0) { this.x = Math.sqrt(s); this.y = this.x; } else { this.x = 1; this.y = -this.x; }',
  );
  expect(report.diagnostics).toEqual([]);
  const separate = await check(
    `@ensures Object.is(this.x, s > 0 ? 1 : old(this.x))
     * @ensures Object.is(this.y, s > 0 ? old(this.y) : 2)`,
    'if (s > 0) { this.x = 1; } else { this.y = 2; }',
  );
  expect(separate.diagnostics).toEqual([]);
});

test('uses the defined numeric field model for optional-field fallbacks', async () => {
  const report = await check(
    '@requires p.x !== undefined\n     * @ensures Object.is(this.x, old(p.x))',
    'this.x = p.x !== undefined ? p.x : 1;',
  );
  expect(report.diagnostics).toEqual([]);
});
