import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithTests } from '../packages/core/src/verify.js';

const literal = (x: number) => (Object.is(x, -0) ? '-0' : String(x));
const directory = mkdtempSync(join(tmpdir(), 'rattlescript-mixed-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
function fixture(source: string, extension = 'rts') {
  const file = join(directory, 'example' + ++id + '.' + extension);
  writeFileSync(file, source);
  return file;
}

test('erases numeric types, keeps explicit rounding and runs the mixed array example', async () => {
  const result = await compile(['examples/native/samples.rts']);
  expect(result.diagnostics).toEqual([]);
  const { javascript, declarations } = result.outputs[0];
  expect(declarations).toContain('values: readonly number[], index: number, gain: number');
  expect((declarations + javascript).replace(/\/\*\*.*?\*\//gs, '')).not.toMatch(
    /\b(int|float32|float64|rattlescript)\b/,
  );
  expect(javascript).toContain('Math.fround');
  const { sample, sum } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript));
  const values = [-0, NaN, Infinity, Number.MIN_VALUE, 2 ** -149, 1 + 2 ** -24, 16777217, Number.MAX_VALUE];
  for (const [i, value] of values.entries()) expect(sample(values, i, 1)).toBe(Math.fround(value));
  expect(sum([0.1, 0.2])).toBe(0.1 + 0.2);
});

test('mixed declarations preserve integer intermediates, binary64 division and checked calls', async () => {
  const file = fixture(`
    function half(x:int):float64 ensures Number.isFinite(result); {return x / 2;}
    function offset(x:int):int requires x < Number.MAX_SAFE_INTEGER; {return x+1;}
    function fraction():float64 ensures result === 0.5; {return 1/2;}
    function counter(x:int, scale:float64, count:bigint):bigint {return scale*x>0 ? count+1n : count;}
    function wrong():int {return (9007199254740991+2)-9007199254740991;}
    function bad():int {return offset(1.5);}
    function invalid():int {let n:int=1; n=0.5; return n;}
    function overflow(x:int):int {return x+1;}
  `);
  const report = await compile([file]);
  expect(report.outputs).toEqual([]);
  expect(report.verified).toEqual(['half', 'offset', 'fraction', 'counter']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Unsafe integer arithmetic',
    'Conversion to int requires a safe integer',
    'Conversion to int requires a safe integer',
    'Unsafe integer arithmetic',
  ]);
  expect(report.diagnostics[3].counterexample?.x).toBe(String(Number.MAX_SAFE_INTEGER));
});

test('a local holds any number unless its type is narrower', async () => {
  const file = fixture(
    `
    import { requires, type int } from '@rattlescript/core';
    export function sum(xs:readonly number[]):number {
      let s = 0;
      for (const x of xs) { s += x; }
      return s;
    }
    export function explicit(x:number):int { let s:int = 0; s = x; return s; }
    export function safe(x:number):int { requires(Number.isSafeInteger(x)); let s = 0; s = x; return s; }
  `,
    'ts',
  );
  const report = await verify([file], { numericMode: 'mixed' });
  expect(report.verified).toEqual(['sum', 'safe']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Conversion to int requires a safe integer']);
});

test('checks safe narrowing under guards and preserves signed zero on promotion', async () => {
  const file = fixture(`
    function cast(x:float64):int requires Number.isSafeInteger(x); ensures Object.is(result,x); {return x;}
    function guard(x:float64):int {if(Number.isSafeInteger(x)) return x;return 0;}
    function roundtrip(i:int):int {const f:float64=i;return f;}
    /** @numeric int */
    function neg():boolean ensures result; {return Object.is(-0,-0) && Object.is(0 * -1,-0) && Object.is(-0 - 0,-0) && !Object.is(-0 + 0,-0);}
    function sign(i:int):float64 ensures !Object.is(result,-0); {return i;}
    function unsafe(x:float64):int requires x===Infinity; {return x;}
  `);
  const report = await verify([file]);
  expect(report.verified).toEqual(['cast', 'guard', 'roundtrip', 'neg']);
  expect(report.diagnostics).toMatchObject([
    { counterexample: { i: '-0', $result: '-0' } },
    { message: 'Conversion to int requires a safe integer', counterexample: { x: 'Infinity' } },
  ]);
});

test('uses an explicit safe integer guard for checked float indices and arithmetic', async () => {
  const file = fixture(`
    function checked(x:float64):int
      requires Number.isSafeInteger(x) && x<Number.MAX_SAFE_INTEGER;
    {const i:int=x; return i+1;}
    function read(xs:readonly float64[],i:float64):float64
      requires Number.isSafeInteger(i) && i>=0 && i<xs.length;
    {return xs[i];}
    function noGuard(x:float64):int
      requires !Number.isSafeInteger(x) && x===0.25;
    {return x;}
    function absolute(x:int):int {return Math.abs(x)+1;}
  `);
  const report = await verify([file]);
  expect(report.verified).toEqual(['checked', 'read']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Conversion to int requires a safe integer',
    'Unsafe integer arithmetic',
  ]);
});

test('checks binary32 at parameters, array reads, calls, writes and returns', async () => {
  const file = fixture(`
    function identity(x:float32):float32 ensures Object.is(x,result); {return x;}
    function read(xs:readonly float32[]):float32 requires xs.length>0; {return xs[0];}
    function tie():float32 ensures result===16777216; {return Math.fround(16777217);}
    function exact():float32 {return identity(0.5);}
    function bad():float32 {return 0.1;}
    function wrong():float32 {return identity(16777217);}
    function assign():float32 {let x:float32=0; x=16777217;return x;}
    function intermediate():float32 {return Math.fround(16777216)+1;}
  `);
  const report = await verify([file]);
  expect(report.verified).toEqual(['identity', 'read', 'tie', 'exact']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(
    Array(4).fill('Conversion to float32 loses precision. Use Math.fround'),
  );
});

test('combines integer bounds, quantified float data and checked indexing', async () => {
  const file = fixture(`
    function first(a:readonly float64[],i:int):float64
      requires 0<=i && i<a.length;
      ensures Object.is(result,a[i]);
    {return a[i];}
    function all(a:readonly float64[]):boolean
      ensures forall(0,a.length,i=>Object.is(a[i],a[i]));
    {return true;}
    function bad(a:readonly float64[]):float64 {return a[0.5];}
    function out(a:readonly float64[],i:int):float64 {return a[i];}
  `);
  const report = await verify([file]);
  expect(report.verified).toEqual(['first', 'all']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Conversion to int requires a safe integer',
    'Array index out of bounds',
  ]);
});

test('checks TypeScript type imports and JSDoc annotations without global flags', async () => {
  const ts = fixture(
    `
    import type { int as Index, float64, float32 } from '@rattlescript/core';
    export function adjust(index:Index,gain:float64):float32{return Math.fround(index*gain);}
    export function bad(x:float64):Index{return x;}
  `,
    'ts',
  );
  const js = fixture(
    `/**
   * @param {import('@rattlescript/core').int} i
   * @param {number} gain
   * @returns {import('@rattlescript/core').float32}
   */
  export function adjust(i,gain){return Math.fround(i*gain);}
  /**
   * @param {number} x
   * @returns {import('@rattlescript/core').int}
   */
  export function bad(x){return x;}
  `,
    'js',
  );
  for (const file of [ts, js]) {
    const report = await verify([file]);
    expect(report.diagnostics.map((d) => d.message)).toEqual(['Conversion to int requires a safe integer']);
    expect(report.verified).toEqual(['adjust']);
  }
});

test('numeric defaults are local and overridden by explicit types', async () => {
  const file = fixture(`
    /** @numeric float64 */
    function floating(x:number):boolean ensures result; {return x===x;}
    /** @numeric int */
    function bounded(x:number,y:float64):boolean ensures result; {return Number.isSafeInteger(x);}
    function legacy(x:number):boolean ensures result; {return x===x;}
  `);
  const report = await verify([file], { numericMode: 'safe-integer' });
  expect(report.verified).toEqual(['bounded', 'legacy']);
  expect(report.diagnostics[0].counterexample?.x).toBe('NaN');
  expect((await verify([file], { numericMode: 'mixed' })).verified).toEqual(['bounded']);
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'packages/cli/src/cli.ts', 'check', ...args, file], {
      encoding: 'utf8',
    });
  expect(run('--mixed', '--float64').status).toBe(2);
  expect(JSON.parse(run('--mixed', '--json').stdout).verified).toEqual(['bounded']);
  expect(JSON.parse(run('--json').stdout).verified).toEqual(['bounded']);
  expect(JSON.parse(run('--safe-integer', '--json').stdout).verified).toEqual(['bounded', 'legacy']);
});

test.each([
  ['function f():int{return 9007199254740993;}', /loses precision/],
  ['function f(x:int):float64{return x+1n;}', /TS2365/],
  ['/** @numeric real */ function f():number{return 1;}', /@numeric/],
  ['function f(x:float64):float64 decreases x; {return x;}', /termination/],
  ['function f(x:float64):float64 {return x%0.5;}', /remainder/],
] as const)('rejects unsupported numeric code %s', async (source, pattern) => {
  const report = await compile([fixture(source)]);
  expect(report.outputs).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(pattern);
});

test('checks binary32 boundary values against JavaScript and preserves signed division', async () => {
  const values = [
    -0,
    0,
    NaN,
    -Infinity,
    Infinity,
    Number.MIN_VALUE,
    -Number.MIN_VALUE,
    2 ** -150,
    2 ** -149,
    0.1,
    1 + 2 ** -24,
    1 + 3 * 2 ** -24,
    16777217,
    Number.MAX_VALUE,
  ];
  const tests = values.map((x) => `assert Object.is(Math.fround(${literal(x)}),${literal(Math.fround(x))});`);
  const file = fixture(`/** @numeric float64 */
  function check():boolean{
    ${tests.join('\n')}
    assert Object.is(1 / -0,-Infinity);
    assert Number.isNaN(0/0);
    assert !Number.isFinite(1/0);
    return true;
  }`);
  expect((await verify([file])).diagnostics).toEqual([]);
});

test('generated tests retain Object.is and signed integer zeros across promotions', async () => {
  const file = fixture(
    `
  import {ensures,type int,type float64} from '@rattlescript/core';
  export function zero(x:int):float64{
    ensures((result:number)=>!Object.is(result,-0));
    return x;
  }`,
    'ts',
  );
  const result = await verifyWithTests([file], join(directory, 'replay.test.mjs'));
  expect(result.tests).toContain('subject0(-0)');
  expect(result.tests).toContain('Object.is(result,');
});

test('checks concise JSDoc numbers across arrays, calls, returns, and local writes', async () => {
  const file = fixture(
    `
    /**
     * @param {readonly float32[]} samples
     * @param {int} index
     * @returns {float32}
     * @requires 0 <= index && index < samples.length
     * @ensures Object.is(result, samples[index])
     */
    export function sample(samples, index) { return samples[index]; }

    /**
     * @param {float32} x
     * @returns {float64}
     */
    export function widen(x) { return x; }

    /** @param {float64} x */
    export function badCall(x) { return widen(x); }

    /** @returns {int} */
    export function badReturn() { return 1.5; }

    export function badLocal() {
      /** @type {float32} */
      let x = 0;
      x = 0.1;
      return x;
    }
  `,
    'js',
  );
  const result = await verify([file]);
  expect(result.verified).toEqual(['sample', 'widen']);
  expect(result.diagnostics.map((d) => d.message)).toEqual([
    'Conversion to float32 loses precision. Use Math.fround',
    'Conversion to int requires a safe integer',
    'Conversion to float32 loses precision. Use Math.fround',
  ]);
});

test('concise JSDoc types respect user typedefs and preserve TypeScript diagnostics', async () => {
  const shadow = fixture(
    `
    /** @typedef {number} float32 */
    /** @returns {float32} */
    export function own() { return 0.1; }
  `,
    'js',
  );
  expect((await verify([shadow], { numericMode: 'float64' })).diagnostics).toEqual([]);
  const typo = fixture(
    `
    /** @param {float32} x
     * @returns {floot64} */
    export function typo(x) { return x; }
  `,
    'js',
  );
  expect((await verify([typo])).diagnostics[0].message).toContain('floot64');
});

test.each(['uint8 | number', 'Alias'])('rejects unsupported nested numeric annotation %s', async (annotation) => {
  const file = fixture(
    `
    /** @typedef {uint8} Alias */
    /** @returns {${annotation}} */
    export function bad() { return 256; }
  `,
    'js',
  );
  expect((await verify([file])).diagnostics[0]?.message).toContain('numeric annotation directly');
});

test('integer remainder checks zero divisors and floating diagnostics name the operand type', async () => {
  const source = (left: string, right: string, divisor: string, marker = '') =>
    `/** ${marker}@param {${left}} a
 * @param {${right}} b
 */
export function mod(a, b) { return a % ${divisor}; }`;
  for (const input of [source('int', 'int', 'b'), source('number', 'number', 'b', '@numeric int\n * ')]) {
    const report = await verify([fixture(input, 'js')]);
    expect(report.diagnostics.map((diagnostic) => diagnostic.message)).toContain('Division by zero');
  }
  expect((await verify([fixture(source('int', 'int', '0'), 'js')])).diagnostics.map((d) => d.message)).toContain(
    'Division by zero',
  );
  for (const divisor of ['-1', '4'])
    expect((await verify([fixture(source('int', 'int', divisor), 'js')])).diagnostics).toEqual([]);
  for (const [left, right, expected, name] of [
    ['float64', 'int', 'float64', 'a'],
    ['int', 'float64', 'float64', 'b'],
    ['float32', 'int', 'float32', 'a'],
  ]) {
    const report = await verify([fixture(source(left, right, 'b'), 'js')]);
    expect(report.diagnostics.map((diagnostic) => diagnostic.message)).toContain(
      `Unsupported ${expected} remainder. Use x % 1 for a fraction or a positive integer literal after rounding to a safe integer. Declare ${name} as int if it is always whole`,
    );
  }
});
