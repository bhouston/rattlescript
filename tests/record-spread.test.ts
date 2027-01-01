import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { compile, verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'float-ranges-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
async function check(source: string) {
  const file = join(directory, ++id + '.ts');
  writeFileSync(file, source);
  return (await verify([file])).diagnostics;
}

const reducer = `type State = { count: number; active: boolean };
/** @ensures result.active === state.active */
export function reducer(state: State, count: number): State {
  return { ...state, count };
}`;
test('copies fields and lets the explicit value win', async () => {
  expect(await check(reducer)).toEqual([]);
  expect(await check(reducer.replace('result.active === state.active', 'Object.is(result.count, count)'))).toEqual([]);
  expect(
    (await check(reducer.replace('...state, count', '...state, count, active: !state.active')))[0]?.message,
  ).toContain('Postcondition failed');
});
test('uses the last complete record and checks optional fields without a prior value', async () => {
  expect(
    await check(reducer.replace('count: number):', 'other: State):').replace('...state, count', '...other, ...state')),
  ).toEqual([]);
  const optional = reducer.replace('active: boolean', 'active?: boolean');
  expect(await check(optional)).toEqual([]);
  expect(
    (await check(optional.replace('result.active === state.active', 'result.active !== undefined')))[0]?.message,
  ).toContain('Postcondition failed');
  expect((await check(optional.replace('...state, count', 'active:true, ...state, count')))[0]?.message).toContain(
    'optional spread field',
  );
});

const merge = (ensures: string, body: string, parameter = 'options: Options') => `
interface Options { min?: number; req: number; list?: number[] }
/** @ensures ${ensures} */
export function f(${parameter}): number { ${body} }`;
const merged = 'const m = { min: 4, ...options };';
test('merges optional fields over defaults (#1946)', async () => {
  const messages = async (...args: Parameters<typeof merge>) =>
    (await check(merge(...args))).map((d) => d.message).join('\n');
  const missing = 'implies(options.min === undefined, result === 4)';
  for (const [ensures, body, parameter] of [
    [missing, `${merged} return m.min ?? 4;`],
    ['implies(options.min !== undefined, Object.is(result, options.min))', `${merged} return m.min ?? 9;`],
    ['implies(options.min === undefined, result === 4 || result === 9)', `${merged} return m.min ?? 9;`],
    ['implies(options === undefined, result === 4)', `${merged} return m.min ?? 9;`, 'options?: Options'],
    ['result === 5', 'const m = { ...options, min: 5 }; return m.min;'],
    ['result === 5', 'const m = { min: 1, ...options, other: 5 }; const { other } = m; return other;'],
    [
      'implies(b.min !== undefined, Object.is(result, b.min))',
      'const m = { min: 4, ...a, ...b }; return m.min ?? 9;',
      'a: Options, b: Options',
    ],
  ] as const)
    expect(await messages(ensures, body, parameter)).toBe('');
  // The field can be there with the value undefined.
  expect(await messages(missing, `${merged} return m.min ?? 9;`)).toBe('Postcondition failed');
  expect(await messages('result !== 9', `${merged} return m.min === undefined ? 9 : 1;`)).toBe('Postcondition failed');
  expect(await messages('true', `${merged} return m.min + 1;`)).toBe('m.min can be undefined');
  // The type of an object can leave out a field that it has.
  expect(await messages('result === 1', 'const m = { other: 1, ...options }; return m.other;')).toContain(
    'cannot be read',
  );
  expect(await messages('true', `${merged} m.min = 1; return 1;`)).toContain('is changed here');
  expect(await messages('true', `let m = { ...options }; return m.req;`)).toContain('needs a const');
  expect(
    await messages('true', 'const m = { a: 1, ...options }; return m.a;', 'options: Record<string, number>'),
  ).not.toBe('');
});

const readingProgram = `
type Reading = { id: string; meta: { source: string; proof?: string } }
/**
 * @ensures result.id === id
 * @ensures target: implies(proof === 'yes', result.meta.proof === 'yes')
 * @ensures implies(proof === '', result.meta.proof === undefined)
 */
export function reading(id: string, proof: string | undefined): Reading {
  return { id, meta: { source: 'cli', ...(proof ? { proof } : {}) } }
}`;
test('a nested conditional spread adds a field only on the selected branch', async () => {
  await expectProofPair({
    source: readingProgram,
    name: 'reading',
    property: "implies(proof === 'yes', result.meta.proof === 'yes')",
    replacement: "implies(proof === 'yes', result.meta.proof === undefined)",
    witness: { proof: '"yes"' },
  });
});

test('a conditional spread cannot silently overwrite an existing field', async () => {
  const result = await check(readingProgram.replace('...(', "proof: 'default', ...("));
  expect(result.map((d) => d.message).join()).toMatch(/Spread, methods and computed names/);
});

test('an object rest pattern copies the remaining scalar fields of a parameter', async () => {
  await expectProofPair({
    source: `interface Props { readonly domain:number; readonly size:number; readonly gap:number }
    /** @ensures target: Object.is(result, props.gap) */
    export function subject(props:Props): number {
      const { domain, ...rest } = props;
      return rest.gap;
    }`,
    property: 'Object.is(result, props.gap)',
    replacement: 'Object.is(result, props.domain)',
    witness: { 'props.gap': expect.any(String), 'props.domain': expect.any(String) },
  });
});

test('a rest excludes the original key of a renamed binding', async () => {
  const source = `/** @ensures result === '12' */
  export function read(p:{x:string;y:string}): string {
    const {x:first, ...tail} = p;
    return first+tail.y;
  }`;
  expect((await check(source))[0]?.message).toBe('Postcondition failed');
  expect(await check(source.replace("'12'", 'p.x+p.y'))).toEqual([]);
});

test('a type parameter can have inherited properties that rest would leave out', async () => {
  expect(
    (
      await check(`/** @ensures true */
   export function read<T extends {x:string;y:string}>(p:T): string {
     const {x,...tail} = p;
     return tail.y;
   }`)
    ).length,
  ).toBeGreaterThan(0);
});

test('checked exports refuse the enumerability assumption of object rest', async () => {
  const file = join(directory, 'export.ts');
  writeFileSync(
    file,
    `/** @ensures result === p.y */
    export function read(p:{x:string;y:string}):string { const {x,...tail}=p;return tail.y; }`,
  );
  expect((await compile([file], { checkedExports: true })).diagnostics[0]?.message).toMatch(/enumerable spread fields/);
});
