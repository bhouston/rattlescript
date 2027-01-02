import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, createVerificationSession, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-records-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const halves = readFileSync('examples/native/halves.vts', 'utf8');
function save(source: string) {
  const path = join(dir, 'case.vts');
  writeFileSync(path, source);
  return path;
}
const load = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));

test('one record call supplies both guarantees including in checked builds', async () => {
  const result = await compile([save(halves)], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { javascript, declarations } = result.outputs[0];
  expect(declarations).toContain('readonly high: bigint');
  const lib = await load(javascript);
  expect(lib.halves(5n)).toEqual({ low: 2n, high: 3n });
  expect(lib.largerHalf(5n)).toBe(3n);
  expect(() => lib.halves(-1n)).toThrow();
});

test('swapping fields breaks only the ordered guarantee', async () => {
  const source = halves.split('export function larger')[0].replace('low, high: n - low', 'low: n - low, high: low');
  const report = await compile([save(source)]);
  expect(report.diagnostics).toMatchObject([{ clause: 'ordered', message: 'Postcondition failed' }]);
  const model = report.diagnostics[0].counterexample!;
  expect(BigInt(model['$result.low']) + BigInt(model['$result.high'])).toBe(BigInt(model.n));
  expect(BigInt(model['$result.low'])).toBeGreaterThan(BigInt(model['$result.high']));
  expect(report.outputs).toEqual([]);
});

test('weakening the contract invalidates the modular caller proof', async () => {
  const session = createVerificationSession();
  const file = save(halves);
  expect((await session.verify([file])).diagnostics).toEqual([]);
  save(halves.replace(/ensures ordered:.*;/, ''));
  expect((await session.verify([file])).diagnostics).toMatchObject([
    { message: 'Postcondition failed', abstract: true },
  ]);
  expect((await compile([file], { inlineCalls: true })).diagnostics).toEqual([]);
});

const tagged = `
export function positive(n: bigint): {readonly ok: true; readonly value: bigint} | {readonly ok: false}
  ensures result.ok === (n > 0n);
  ensures !result.ok || result.value === n;
{
  if (n > 0n) return {ok:true,value:n};
  return {ok:false};
}
export function clamp(n: bigint): bigint
  ensures result >= 0n;
{
  const p=positive(n);
  return p.ok ? p.value : 0n;
}`;

test('success payload access depends on the tag', async () => {
  const report = await compile([save(tagged)]);
  expect(report.diagnostics).toEqual([]);
  const lib = await load(report.outputs[0].javascript);
  expect(lib.positive(-1n)).toEqual({ ok: false });
  expect(lib.clamp(-1n)).toBe(0n);
  expect(lib.clamp(7n)).toBe(7n);
  const bad = await compile([save(tagged.replace('p.ok ?', '!p.ok ?'))]);
  expect(bad.diagnostics[0].message).toContain('value');
  expect(bad.outputs).toEqual([]);
});

test('a separately typed TS predicate cannot bypass the payload guard', async () => {
  const path = join(dir, 'unchecked.ts');
  writeFileSync(
    path,
    `import { ensures } from '@verifyscript/core';
  export function fail(): {readonly ok:true; readonly value:bigint} | {readonly ok:false} {
    ensures((r:{readonly value:bigint})=>r.value===0n);
    return {ok:false};
  }`,
  );
  const result = await verify([path]);
  expect(result.diagnostics[0].message).toContain('Record payload');
});

test.each([
  halves.replace('const low', 'ghost const low'),
  halves.replace('return pair.high;', 'pair.high=0n; return pair.high;'),
  halves.replace('return pair.high;', 'const alias=pair; return alias.high;'),
  halves.replace('const pair', 'let pair'),
  halves.replace('low, high: n - low', 'get low(){return low}, high: n - low'),
  halves.replace('low, high: n - low', 'low, high: n - low, extra: n'),
])('rejects unsupported result shapes or use %#', async (source) => {
  const report = await compile([save(source)]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
  expect(report.outputs).toEqual([]);
});

test('binary64 record projections preserve empty bounds and signed zero', async () => {
  const source = `export function size(x:number,y:number,w:number,h:number):{readonly x:number;readonly y:number}
  ensures width: Object.is(result.x, w<x || h<y ? 0 : w-x);
  ensures height: Object.is(result.y, w<x || h<y ? 0 : h-y);
  {
    if(w<x || h<y) return {x:0,y:0};
    return {x:w-x,y:h-y};
  }`;
  const report = await compile([save(source)], { numericMode: 'float64' });
  expect(report.diagnostics).toEqual([]);
  const { size } = await load(report.outputs[0].javascript);
  const values = [-Infinity, -1, -0, 0, 2, Infinity, NaN];
  for (const x of values)
    for (const y of values)
      for (const w of values)
        for (const h of values) {
          const empty = x > w || y > h;
          expect(size(x, y, w, h)).toEqual(empty ? { x: 0, y: 0 } : { x: w - x, y: h - y });
        }
  const broken = await compile([save(source.replace('y:h-y', 'y:w-x'))], { numericMode: 'float64' });
  expect(broken.diagnostics[0].clause).toBe('height');
});

test('a generic callback helper can summarize its record with an imported predicate', async () => {
  writeFileSync(
    join(dir, 'growth.vts'),
    `export spec function grew(before:bigint,after:bigint):boolean {
    return after > before;
  }`,
  );
  const file = save(`
    import { grew } from './growth.vts';
    function apply<T>(step:GrowingStep<T>, n:bigint, ctx:T):{readonly next:bigint}
      ensures grew(n,result.next);
    { return {next: step(n,ctx)}; }
    function add(n:bigint, ctx:{readonly d:bigint}):bigint {
      return n + ctx.d * ctx.d + 1n;
    }
    export function run(n:bigint):bigint ensures result > n; {
      const pair=apply(add,n,{d:2n});
      return pair.next;
    }
  `);
  const report = await compile([file]);
  expect(report.diagnostics).toEqual([]);
  const output = report.outputs.find((o) => o.javascript.includes('function run'))!;
  expect(output.javascript).not.toContain('grew');
  expect((await load(output.javascript)).run(7n)).toBe(12n);
});

test('numeric type names in a record result are proved on construction and assumed by callers', async () => {
  const path = join(dir, 'numeric.ts');
  writeFileSync(
    path,
    `import type { int, uint8, float32, FiniteNumber } from '@verifyscript/core';
/**
 * @requires page >= 1 && page <= 10000 && size >= 1 && size <= 100 && total >= 0 && total <= 1000000
 * @ensures result.start <= result.end && result.end <= total
 */
export function range(page: int, size: int, total: int): { readonly start: int; readonly end: int } {
  const start = Math.min((page - 1) * size, total);
  return { start, end: Math.min(start + size, total) };
}
export function byte(x: int): { readonly value: uint8; readonly half: float32 } {
  return { value: Math.max(0, Math.min(255, x)), half: Math.fround(x / 2) };
}
/** @ensures result >= 0 && result <= 255 */
export function read(x: int): int { const b = byte(x); return b.value; }
export function half(x: int): float32 { const b = byte(x); return b.half; }
export function finite(x: number): { readonly ok: true; readonly value: FiniteNumber; readonly near: float32 } | { readonly ok: false } {
  if (Number.isFinite(x)) return { ok: true, value: x, near: Math.fround(x) };
  return { ok: false };
}
/** @ensures Number.isFinite(result) */
export function orZero(x: number): number { const f = finite(x); return f.ok ? f.value : 0; }
`,
  );
  const report = await verify([path]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['range', 'byte', 'read', 'half', 'finite', 'orZero']);
});

test.each([
  ['x: number', 'int', 'x', 'Conversion to int requires a safe integer'],
  ['x: int', 'int', 'x + 1', 'Unsafe integer arithmetic'],
  ['x: number', 'float32', 'x', 'Conversion to float32 loses precision'],
  ['x: int', 'uint8', 'x', 'Return type invariant failed: uint8'],
  ['x: int', 'uint32', 'x', 'Return type invariant failed: uint32'],
  ['x: int', 'NonNegativeInteger', 'x', 'Return type invariant failed: NonNegativeInteger'],
  ['x: number', 'FiniteNumber', 'x', 'Return type invariant failed: FiniteNumber'],
  ['x: number', 'NormalizedFloat', 'x', 'Return type invariant failed: NormalizedFloat'],
])('rejects a record built from %s with a %s field set to %s', async (param, type, value, message) => {
  const path = join(dir, 'built.ts');
  writeFileSync(
    path,
    `import type { ${[...new Set(['int', type])].join(', ')} } from '@verifyscript/core';
export function f(${param}): { readonly ok: true; readonly v: ${type} } | { readonly ok: false } {
  if (x > 300 || x < -300) return { ok: true, v: ${value} };
  return { ok: false };
}`,
  );
  const report = await verify([path]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(1);
  expect(report.diagnostics[0]!.message).toContain(message);
  expect(report.diagnostics[0]!.counterexample).toBeDefined();
});

const numericAlias = 'Use a numeric annotation directly, without aliases or unions';
test.each([
  ['symbol', expect.stringMatching(/^Record fields must be number/)],
  ['Alias', numericAlias],
  ['int | uint8', numericAlias],
])('rejects a record result field of type %s', async (type, message) => {
  const path = join(dir, 'unsupported.ts');
  writeFileSync(
    path,
    `import type { int, uint8 } from '@verifyscript/core';
type Alias = int;
export function f(x: uint8): { readonly v: ${type} } { return { v: x } as never; }`,
  );
  const report = await verify([path]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([message]);
});

test('infers the scalar fields of a fresh TypeScript object result', async () => {
  const file = join(dir, 'inferred.ts');
  const source = `/** @ensures value: result.count === 1 */
    export function count() { return {count: 1}; }`;
  writeFileSync(file, source);
  expect(await verify([file])).toMatchObject({ verified: ['count'], diagnostics: [] });
  writeFileSync(file, source.replace('===', '!=='));
  expect((await verify([file])).diagnostics[0]).toMatchObject({
    message: expect.stringMatching(/^Postcondition failed/),
    clause: 'value',
    counterexample: expect.any(Object),
  });
  writeFileSync(file, source.replace('count: 1', 'get count(){ return 1; }'));
  expect((await verify([file])).diagnostics.length).toBeGreaterThan(0);
});

test('empty literal results declared as any still have a proof obligation', async () => {
  const file = join(dir, 'empty.ts');
  const source = `/** @ensures true */
    export function empty(): any { return {}; }`;
  writeFileSync(file, source);
  expect(await verify([file])).toMatchObject({ verified: ['empty'], diagnostics: [] });
  writeFileSync(file, source.replace('true', 'false'));
  expect((await verify([file])).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
  writeFileSync(file, source.replace('true', 'result.count === 1'));
  expect((await verify([file])).diagnostics.length).toBeGreaterThan(0);
});

test('the length of a string result field is bounded but the string can be empty', async () => {
  const path = join(dir, 'strings.ts');
  writeFileSync(
    path,
    `import type { int } from '@verifyscript/core';
/** @ensures true */
export function text(x: string): { readonly s: string } { return { s: x }; }
/** @ensures result <= 9007199254740991 */
export function length(x: string): int { const y = text(x); return y.s.length; }
/** @ensures result > 0 */
export function positive(x: string): int { const y = text(x); return y.s.length; }`,
  );
  const report = await verify([path]);
  expect(report.verified).toEqual(['text', 'length']);
  expect(report.diagnostics).toMatchObject([
    { line: 6, message: 'Postcondition failed', counterexample: { $result: '0' } },
  ]);
});
