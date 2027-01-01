import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { checker } from './adversarial-helpers.js';

const check = checker('vts-default-case-');
test('read the size of a map with an empty default', async () => {
  const source = `/** @ensures true */
export function size(stack: ReadonlyMap<string, number> = new Map<string, number>()): number {
  return stack.size;
}
`;
  expect((await check(source, {}, 'ts')).diagnostics).toEqual([]);
});
test('accept a literal cast to a numeric type parameter', async () => {
  const source = `/** @ensures true */
export function flatten<D extends number = 1>(value: number, depth = 1 as D): number {
  return value;
}
`;
  expect((await check(source, {}, 'ts')).diagnostics).toEqual([]);
});
test('read the length of a defaulted string array field', async () => {
  const source = `interface Options { readonly edges?: readonly string[] }
/** @ensures true */
export function count({ edges = ['leading', 'trailing'] }: Options = {}): number {
  return edges.length;
}
`;
  expect((await check(source, {}, 'ts')).diagnostics).toEqual([]);
});
test('a numeric default replaces undefined before the contract reads an any parameter', async () => {
  const source = `/** @requires value === undefined || typeof value === 'number'
 * @ensures implies(value === undefined, result) */
export function pad(value: any = 0): boolean { return value === 0; }
`;
  expect((await check(source, {}, 'ts')).diagnostics).toEqual([]);
});
test.each([
  [
    'map',
    `/** @ensures result === stack.size */
function size(stack:ReadonlyMap<string,number>=new Map<string,number>()):number{return stack.size;}`,
    'size()',
    0,
  ],
  [
    'field',
    `interface Options { readonly edges?: readonly string[] }
  /** @ensures result === edges.length */
  function count({edges=['leading','trailing']}:Options={}):number{return edges.length;}`,
    'count()',
    2,
  ],
  [
    'any',
    `/** @ensures result === (value === 0) */
function pad(value:any=0):boolean{return value===0;}`,
    'pad()',
    true,
  ],
  [
    'cast',
    `/** @ensures Object.is(result, value) */
function flatten<D extends number = 1>(value:number, depth=1 as D):number{return value;}`,
    'flatten(3)',
    3,
  ],
] as const)('omitted %s', async (_, decl, call, expected) => {
  const source = `${decl}
/** @ensures target: result === ${expected} */
export function subject():${typeof expected}{return ${call};}`;
  await expectProofPair({
    source,
    property: 'result === ' + expected,
    replacement: 'result !== ' + expected,
    witness: { $result: String(expected) },
  });
});
