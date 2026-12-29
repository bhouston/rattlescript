import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-entry-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(code: string, extension = '.js') {
  const path = join(dir, 'case' + ++id + extension);
  writeFileSync(path, code);
  return path;
}

// Earcut in Three.js, which assigns its parameters.
const zOrder = (clauses: string[], last = 'x | (y << 1)') => `/**
 * @param {float64} x
 * @param {float64} y
 * @param {float64} minX
 * @param {float64} minY
 * @param {float64} invSize
 * @return {float64}
${clauses.map((clause) => ' * @ensures ' + clause).join('\n')}
 */
function zOrder(x, y, minX, minY, invSize) {
  x = (x - minX) * invSize | 0;
  y = (y - minY) * invSize | 0;

  x = (x | (x << 8)) & 0x00FF00FF;
  x = (x | (x << 4)) & 0x0F0F0F0F;
  x = (x | (x << 2)) & 0x33333333;
  x = (x | (x << 1)) & 0x55555555;

  y = (y | (y << 8)) & 0x00FF00FF;
  y = (y | (y << 4)) & 0x0F0F0F0F;
  y = (y | (y << 2)) & 0x33333333;
  y = (y | (y << 1)) & 0x55555555;

  return ${last};
}
export { zOrder };
`;
const xBit = '(result & 1) === (((old(x) - minX) * invSize) & 1)';
const yBit = '(result & 2) === ((((old(y) - minY) * invSize) & 1) << 1)';

describe('old() of a scalar parameter in a synchronous function', () => {
  test.each([{}, { isolated: true }])(
    'reads the value at entry of a parameter that the body assigns %j',
    async (mode) => {
      const path = fixture(zOrder([xBit, yBit]));
      expect(await verify([path], { ...mode, numericMode: 'float64' })).toMatchObject({
        verified: ['zOrder'],
        diagnostics: [],
      });
      // With the last value of x, which is 1, the first clause would give 0 for the low bit.
      const module = await import(path);
      expect(module.zOrder(2, 1, 1, 0, 1)).toBe(3);
    },
  );

  test('finds the shift that is missing', async () => {
    const path = fixture(zOrder([yBit], 'x | y'));
    expect((await verify([path], { numericMode: 'float64' })).diagnostics).toMatchObject([
      { line: 8, message: 'Postcondition failed' },
    ]);
  });

  test('means the same as the plain name', () =>
    expectProofPair({
      source: `/**
 * @ensures old(x) === x && old(x - 1n) === x - 1n
 * @ensures target: result === old(x) + 1n
 */
export function subject(x: bigint): bigint { x += 1n; return x; }
`,
      property: 'result === old(x) + 1n',
      replacement: 'result === old(x) + 1n && x !== 0n',
      witness: { x: '0' },
    }));

  test.each([{}, { isolated: true }])('gives the caller the value of the argument %j', async (mode) => {
    const code = (claim: string) => `/** @param {bigint} x
 * @returns {bigint}
 * @ensures result === old(x) + 1n
 */
export function next(x) { x += 1n; return x; }
/** @param {bigint} n
 * @returns {bigint}
 * @ensures result === ${claim}
 */
export function twice(n) { n = next(n); return next(n); }
`;
    expect((await verify([fixture(code('old(n) + 2n'))], mode)).diagnostics).toEqual([]);
    expect((await verify([fixture(code('old(n) + 1n'))], mode)).diagnostics).toMatchObject([
      { line: 8, message: 'Postcondition failed' },
    ]);
  });

  test('works in a const arrow function and a .vts file', async () => {
    const arrow =
      '/** @ensures result === old(x) + 1n */\nexport const f = (x: bigint): bigint => { x += 1n; return x; };\n';
    expect((await verify([fixture(arrow, '.ts')])).verified).toEqual(['f']);
    const native = 'export function f(x: bigint): bigint\n  ensures result === old(x) + 1n;\n{ return x + 1n; }\n';
    expect((await verify([fixture(native, '.vts')])).diagnostics).toEqual([]);
  });

  const scalars = 'old() can read only scalar parameters here';
  test.each([
    ['an array', 'xs: readonly bigint[]', 'old(xs.length) === 0', scalars],
    ['an element', 'xs: readonly bigint[]', 'xs.length === 0 || old(xs[0]) === 0n', scalars],
    ['an object', 'o: { readonly a: bigint }', 'old(o.a) === 0n', scalars],
    ['a map', 'm: ReadonlyMap<string, bigint>', 'old(m.size) === 0', scalars],
    ['the result', 'x: bigint', 'old(result) === result', scalars],
    ['a variable of the clause', 'x: bigint', 'forall(0, 1, (i) => old(i) === i)', scalars],
  ])('rejects %s', async (_, parameter, clause, message) => {
    const path = fixture(`/** @ensures ${clause} */\nexport function f(${parameter}): bigint { return 0n; }\n`, '.ts');
    const { verified, diagnostics } = await verify([path]);
    expect(verified).toEqual([]);
    expect(diagnostics).toMatchObject([{ line: 1, message: expect.stringContaining(message) }]);
  });

  test.each([
    ['a precondition', '@requires old(x) > 0n', 'return x;'],
    ['a loop', '@ensures true', '/** @invariant old(x) === x */\n  while (x > 0n) x--;\n  return x;'],
    ['an assertion', '@ensures true', '/** @assert old(x) === x */\n  return x;'],
    ['the body', '@ensures true', 'return old(x);'],
  ])('rejects %s', async (_, tag, body) => {
    const code = `/** @param {bigint} x\n * @returns {bigint}\n * ${tag} */\nexport function f(x) {\n  ${body}\n}\n`;
    for (const mode of [{}, { isolated: true }]) {
      const { verified, diagnostics } = await verify([fixture(code)], mode);
      expect(verified).toEqual([]);
      expect(diagnostics.map((d) => d.message)).toContain('old() is available only in @ensures');
    }
  });

  test('a function of the program with the name old is not the value at entry', async () => {
    const own = 'function old(x) { return 0n; }\n';
    const code = `${own}/** @param {bigint} x\n * @returns {bigint}\n * @ensures result === old(x) */\nexport function f(x) { return x; }\n`;
    for (const mode of [{}, { isolated: true }]) expect((await verify([fixture(code)], mode)).verified).toEqual([]);
  });
});
