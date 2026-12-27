import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-mask-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(source: string) {
  const file = join(dir, `mask${++id}.js`);
  writeFileSync(file, source);
  return verify([file], { numericMode: 'mixed' });
}

test('constant masks match JavaScript on signed and large safe integers', async () => {
  const values = [
    0,
    -0,
    1,
    -1,
    255,
    -256,
    2 ** 31,
    2 ** 32 - 1,
    -(2 ** 32),
    Number.MAX_SAFE_INTEGER,
    Number.MIN_SAFE_INTEGER,
  ];
  const masks = [0, 5, 255, 1024, 0x7fffffff];
  for (const mask of masks) {
    const functions = values
      .map(
        (value, i) => `/** @param {int} a
     * @requires a === ${Object.is(value, -0) ? '-0' : value}
     * @ensures result === ${value & mask}
     */
     export function f${i}(a) { return a & ${mask}; }`,
      )
      .join('\n');
    const report = await check(functions);
    expect(report.diagnostics, `mask ${mask}`).toEqual([]);
    expect(report.verified).toHaveLength(values.length);
  }
}, 30000);

test('infers mask bounds but rejects an invalidating assignment', async () => {
  const source = `/** @param {string} s
   * @returns {int}
   */
  export function hash(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) { h = (h * 100000000 + 1) & 255; }
    return h;
  }`;
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace('& 255', '& 5'))).diagnostics).toEqual([]);
  const report = await check(source.replace(' & 255;', ' & 255; if (i === 0) h = 1000000000;'));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join(' ')).toContain('Unsafe integer arithmetic');
}, 30000);

test('rejects an incorrect masked result', async () => {
  const report = await check(`/** @param {int} a
   * @requires a === -1
   * @ensures result === 4
   */
  export function bad(a) { return a & 5; }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('bitwise AND converts negative zero to positive zero', async () => {
  const report = await check(`/** @param {int} a
   * @requires Object.is(a, -0)
   * @ensures Object.is(result, 0)
   */
  export function zero(a) { return a & 5; }`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['zero']);
});

test('enforces masked integer preconditions from a contract pack', async () => {
  const source = join(dir, 'pack-user.js');
  const pack = join(dir, 'masks.d.ts');
  writeFileSync(
    pack,
    `interface Sensor {
    /** @requires (x & 5) === 0 */
    read(x: number): number;
  }`,
  );
  writeFileSync(
    source,
    `/** @numeric int
 * @param {Sensor} s
 * @returns {number}
 */
export function good(s) { return s.read(8); }
/** @param {Sensor} s */
export function bad(s) { return s.read(5); }`,
  );
  const report = await verify([source, pack], { numericMode: 'mixed' });
  expect(report.verified, JSON.stringify(report.diagnostics)).toEqual(['good']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Precondition failed calling Sensor.read']);
});

test('checks masked preconditions across a string-returning callee summary', async () => {
  const report = await check(`
/** @param {int} a
 * @requires (a & 5) === 0
 * @ensures result === 'ok'
 * @returns {string}
 */
function label(a) { return 'ok'; }
/** @returns {string}
 * @ensures result === 'ok'
 */
export function good() { return label(8); }
/** @returns {string} */
export function bad() { return label(5); }
`);
  expect(report.verified).toContain('good');
  expect(report.diagnostics.map((diagnostic) => diagnostic.message)).toContain('Precondition failed calling label');
});
