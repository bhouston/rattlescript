import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-array-kinds-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(source: string, extension = '.ts') {
  const file = join(dir, `case${count++}${extension}`);
  writeFileSync(file, source);
  return file;
}
const isFlat = (ensures: string, body: string) => `/**
 * @param {number[] | number[][]} rows
 * @returns {rows is number[]}
 * @ensures ${ensures}
 */
export function isFlat(rows) { ${body} }`;
const body = 'return rows.length === 0 || !Array.isArray(rows[0]);';

test.each([true, false])(
  'proves a type predicate about an array of numbers or of arrays (isolated: %s)',
  async (isolated) => {
    const check = (source: string) => verify([save(source, '.js')], { isolated });
    expect(await check(isFlat('implies(rows.length === 0, result)', body))).toMatchObject({
      verified: ['isFlat'],
      diagnostics: [],
    });
    for (const [ensures, own, message] of [
      ['implies(rows.length === 0, !result)', body, 'Postcondition failed'],
      ['true', 'return true;', 'Return type invariant failed: rows is number[]'],
      ['true', 'return rows.length === 0;', 'Return type invariant failed: rows is number[]'],
    ] as const) {
      const { verified, diagnostics } = await check(isFlat(ensures, own));
      expect(verified).toEqual([]);
      expect(diagnostics).toMatchObject([{ message, counterexample: expect.anything() }]);
    }
  },
);

const typed = `/** @ensures rows.length !== 0 || result */
export function flat(rows: number[] | number[][]): rows is number[] { ${body} }
`;
test('knows that all elements are of one kind', async () => {
  const { verified, diagnostics } = await verify([
    save(`${typed}type Rows = readonly string[] | readonly (readonly number[])[];
/** @ensures result */
export function same(rows: Rows): boolean { return rows.length < 2 || Array.isArray(rows[0]) === Array.isArray(rows[1]); }
/** @ensures result */
export function kinds(rows: Rows): boolean { return rows.every((x: unknown) => typeof x === 'string' || Array.isArray(x)); }
/** @ensures result */
export function wrong(rows: Rows): boolean { return rows.every((x: unknown) => typeof x === 'string'); }
export function text(rows: number[] | string[] | boolean[]): rows is number[] | string[] { return typeof rows[0] !== 'boolean'; }
export function first(rows: number[] | number[][]): number { return flat(rows) && rows.length > 0 ? rows[0]! : 0; }
export function call(xs: number[]): boolean { return flat(xs); }
export function mixed(xs: any[]): boolean { return flat(xs); }`),
  ]);
  expect(verified.toSorted()).toEqual(['call', 'first', 'flat', 'kinds', 'same', 'text']);
  expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Precondition failed calling flat']);
});

test.each([
  ['rows: number[] | number[][]', 'rows[0] = 1;', 'Array parameter rows is changed here'],
  ['rows: number[] | number[][]', 'const other = rows; other[0] = 1;', 'declare each array in its type as readonly'],
  ['rows: number[][] | string[][]', '', 'found an array'],
  ['rows: number[] | { a: number }[]', 'if (typeof rows[0] === "number") return 1;', 'found an array'],
])('refuses f(%s) { %s }', async (param, statement, message) => {
  const { verified, diagnostics } = await verify([
    save(`export function f(${param}): number { ${statement} return rows.length; }`),
  ]);
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test('checks the elements of an argument at run time', async () => {
  const { outputs } = await compile([save(typed)], { checkedExports: true });
  const { flat } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  );
  expect([flat([]), flat([1, 2]), flat([[1], []])]).toEqual([true, true, false]);
  expect(() => flat([1, [2]])).toThrow('precondition failed');
});
