import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-implies-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
function fixture(code: string, suffix = '.rts') {
  const path = join(dir, ++index + suffix);
  writeFileSync(path, code);
  return path;
}

test('guards nested reads and erases implication from executable code', async () => {
  const file = fixture(`export function head(xs: readonly bigint[]): bigint
    ensures implies(xs.length > 0, implies(xs[0] !== 0n, result === xs[0]));
    ensures implies(xs.length === 0, result === 0n);
    { return xs.length > 0 ? xs[0] : 0n; }`);
  const { diagnostics, outputs } = await compile([file]);
  expect(diagnostics).toEqual([]);
  expect(outputs[0].javascript.replace(/\/\*\*.*?\*\//gs, '')).not.toContain('implies');
  const { head } = await import('data:text/javascript,' + encodeURIComponent(outputs[0].javascript));
  expect(head([])).toBe(0n);
  expect(head([3n])).toBe(3n);
});

test('checks the consequent on the true path and maps JSDoc diagnostics', async () => {
  const line = ' * @ensures implies(xs.length >= 0, result === xs[0])';
  const file = fixture(
    `/** @param {readonly number[]} xs
${line}
 */
export function head(xs) { return xs.length > 0 ? xs[0] : 0; }`,
    '.js',
  );
  expect((await verify([file])).diagnostics[0]).toMatchObject({
    file,
    line: 2,
    column: line.indexOf('xs[0]') + 1,
    counterexample: { 'xs.length': '0' },
  });
});

test('keeps logical negation on unordered floating-point comparisons', async () => {
  const file = fixture(`function f(x: number): number
    requires Number.isNaN(x);
    ensures implies(x < 0, result === 1);
    { return 0; }`);
  expect((await verify([file], { numericMode: 'float64' })).diagnostics).toEqual([]);
});

const check = (value: string) =>
  verify(
    [
      fixture(
        `class Point {
    x = 0;
    /** @param {number} x
     * @ensures implies(x === 0, Object.is(this.x, old(this.x)))
     * @ensures implies(x !== 0, Object.is(this.x, x))
     */
    update(x) { this.x = x === 0 ? ${value} : x; return this; }
  }`,
        '.js',
      ),
    ],
    { isolated: true, numericMode: 'float64' },
  );
test('checks isolated writes against the original value under a guard', async () => {
  expect((await check('this.x')).verified).toEqual(['Point.update']);
  expect((await check('1')).diagnostics[0]).toMatchObject({ message: 'Postcondition failed' });
});

test('rejects bad arguments and executable implication', async () => {
  for (const expr of ['implies(true)', 'implies(1, false)', 'implies(true, 1)', 'implies(true,false,true)']) {
    expect(
      (await verify([fixture(`function f(): boolean ensures ${expr}; {return true;}`)])).diagnostics.length,
    ).toBeGreaterThan(0);
  }
  expect(
    (await verify([fixture('function f(): boolean {return implies(true, true);}')])).diagnostics[0].message,
  ).toContain('implies');
});

test('preserves an existing user-defined specification named implies', async () => {
  const file = fixture(`spec function implies(a: boolean, b: boolean): boolean {return b;}
    function f(): boolean ensures implies(false,false); {return true;}`);
  expect((await verify([file])).diagnostics[0]).toMatchObject({ message: 'Postcondition failed' });
});

test('preserves the clause name through implication rewrites', async () => {
  const native = fixture('function f(x: number): number ensures positive: implies(x > 0, result > 0); { return 0; }');
  const js = fixture(
    `/** @param {number} x
   * @ensures positive: implies(x > 0, result > 0)
   */
  function f(x) { return 0; }`,
    '.js',
  );
  for (const file of [native, js]) {
    expect((await verify([file])).diagnostics[0]).toMatchObject({
      message: 'Postcondition failed',
      clause: 'positive',
      file,
    });
  }
});

test('interleaves numeric limit and implication edits in source order', async () => {
  const clause = 'small: implies(x <= Uint8.MAX_VALUE, implies(x > 0, result <= Uint8.MAX_VALUE))';
  const native = fixture('function f(x: number): number ensures ' + clause + '; { return 256; }');
  const js = fixture(
    `/** @param {number} x
   * @ensures ${clause}
   */
  function f(x) { return 256; }`,
    '.js',
  );
  for (const file of [native, js]) {
    expect((await verify([file])).diagnostics[0]).toMatchObject({ message: 'Postcondition failed', clause: 'small' });
  }
});

test('rejects contracts that would confuse a declared implies with the contract function', async () => {
  const contract = `/** @param {number} x
 * @returns {number}
 * @ensures implies(false, false) */
export function f(x) { return x; }
`;
  const source = fixture('export function implies() { return false; }\n', '.js');
  for (const own of [
    'function implies() { return false; }',
    'const implies = () => false;',
    `import { implies } from './${source.split('/').at(-1)}';`,
    `import implies from './${source.split('/').at(-1)}';`,
    `import * as implies from './${source.split('/').at(-1)}';`,
  ])
    for (const isolated of [false, true]) {
      const report = await verify([fixture(own + '\n' + contract, '.js')], { isolated });
      expect(report.verified, own).toEqual([]);
      expect(report.diagnostics[0]!.message, own).toBe(
        'Contracts cannot call implies, because the program declares or imports a value with that name',
      );
    }
  // Other declarations and unrelated imports leave the contract function alone.
  const file = fixture('let count = 0;\n' + contract, '.js');
  expect((await verify([file], { isolated: true })).verified).toEqual(['f']);
});

test('a native file never gives its own implies the built-in meaning', async () => {
  const other = fixture('export spec function implies(a: boolean, b: boolean): boolean { return a && b; }');
  const clause = 'ensures implies(x === 1, x === 1); { return x; }';
  // Each of these claims is false or meaningless at x = 0.
  for (const source of [
    `import { implies } from './${basename(other)}';\nexport function f(x: int): int ${clause}`,
    `export function f(x: int, implies: boolean): int ${clause}`,
    `const implies = (a: boolean, b: boolean): boolean => a && b;\nexport function f(x: int): int ${clause}`,
  ]) {
    const report = await verify([fixture(source)]);
    expect(report.verified).not.toContain('f');
    expect(report.diagnostics.length).toBeGreaterThan(0);
  }
  expect((await verify([fixture(`export function f(x: int): int ${clause}`)])).verified).toEqual(['f']);
});
