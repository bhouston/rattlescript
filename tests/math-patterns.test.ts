import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-regressions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
test.each([false, true])('#1705 isolated=%s', async (isolated) => {
  const file = join(dir, '1705.js');
  writeFileSync(
    file,
    String.raw`const { max } = Math;

/**
 * @param {number} x
 * @returns {number}
 * @requires !Number.isNaN(x)
 * @ensures result >= 0
 */
export function positive(x) {
    return max(0, x);
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('renamed numeric property and method %s', async (isolated) => {
  const file = join(dir, 'pi.js');
  writeFileSync(
    file,
    `const {PI: circle, min: least}=Math;
 /** @returns {number}
  * @ensures result === Math.PI */
 export function f(){ return least(circle,4); }
 /** @returns {number}
  * @ensures result === 4 */
 export function wrong(){ return least(circle,4); }`,
  );
  const report = await verify([file], { isolated });
  expect(report.verified).toEqual(['f']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test.each([false, true])('does not use a shadowed Math as the built-in %s', async (isolated) => {
  const file = join(dir, 'shadow.js');
  writeFileSync(
    file,
    `const Math={max:()=>-1};
 const {max}=Math;
 /** @returns {number}
  * @ensures result >= 0 */
 export function f(){return max(1,0);}`,
  );
  const report = await verify([file], { isolated });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

const mathConstants = ['E', 'LN10', 'LN2', 'LOG10E', 'LOG2E', 'PI', 'SQRT1_2', 'SQRT2'] as const;
test.each([false, true])('each constant of Math has its exact value (isolated %s)', async (isolated) => {
  const file = join(dir, 'constants.js');
  const fn = (name: string, value: string, code: string) =>
    `/** @returns {number}\n * @ensures result === ${value} */\nexport function ${name}() { return ${code}; }\n`;
  writeFileSync(
    file,
    'const HALF = Math.SQRT1_2 / 2;\nconst { LN2: two } = Math;\n' +
      mathConstants
        .map((name) => {
          const value = Math[name];
          return (
            fn(name, String(value), 'Math.' + name) + fn('next' + name, String(value * (1 + 2 ** -52)), 'Math.' + name)
          );
        })
        .join('') +
      fn('half', String(Math.SQRT1_2 / 2), 'HALF') +
      fn('pattern', String(Math.LN2), 'two') +
      `/** @param {number} x
 * @returns {number}
 * @requires 1 <= x && x <= 1e9
 * @ensures !Number.isNaN(result) */
export function level(x) { return Math.log(x) / Math.LN2; }
export class Angle {
  /** @returns {number}
   * @ensures result === HALF */
  half() { return HALF; }
}`,
  );
  const report = await verify([file], { isolated });
  expect(report.verified.toSorted()).toEqual([...mathConstants, 'half', 'pattern', 'level', 'Angle.half'].toSorted());
  expect(report.diagnostics.map((d) => d.message)).toEqual(mathConstants.map(() => 'Postcondition failed'));
});

test('a variable called Math does not have the constants', async () => {
  const file = join(dir, 'own-math.js');
  writeFileSync(
    file,
    'const Math = { LN2: 5 };\n/** @returns {number}\n * @ensures result < 1 */\nexport function f() { return Math.LN2; }',
  );
  expect((await verify([file])).verified).toEqual([]);
});

test.each([false, true])('a destructured Math call checks the ES contract (isolated %s)', async (isolated) => {
  const file = join(dir, 'wave.js');
  writeFileSync(
    file,
    `const { cos: wave } = Math;
/** @param {number} h
 * @returns {number}
 * @requires Number.isFinite(h)
 * @ensures result <= 1 */
export function right(h) { return wave(h); }
/** @param {number} h
 * @returns {number}
 * @requires h === 0
 * @ensures target: result < 1 */
export function wrong(h) { return wave(h); }
/** @param {number} h
 * @returns {number}
 * @ensures true */
export function unsafe(h) { return wave(h); }`,
  );
  const report = await verify([file], { isolated });
  expect(report.verified).toEqual(['right']);
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed', clause: 'target', line: 10, counterexample: { h: expect.any(String) } },
    { message: expect.stringMatching(/Precondition failed/) },
  ]);
});
