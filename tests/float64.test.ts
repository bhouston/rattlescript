import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import {
  verify,
  compile,
  verifyWithTests,
  verifyWithEvidence,
  createVerificationSession,
} from '../packages/core/src/verify.js';

const literal = (n: number) => (Object.is(n, -0) ? '-0' : String(n));
const options = { numericMode: 'float64' } as const;
const directory = mkdtempSync(join(tmpdir(), 'verifyscript-float-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
function fixture(source: string, extension = 'vts') {
  const file = join(directory, 'example' + ++id + '.' + extension);
  writeFileSync(file, source);
  return file;
}
async function check(source: string) {
  return verify([fixture(source)], options);
}

test('verifies the example and executes its emitted JavaScript at the boundaries', async () => {
  const result = await compile(['examples/float64/clamp.vts'], options);
  expect(result.diagnostics).toEqual([]);
  const { clampUnit } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(result.outputs[0].javascript)
  );
  for (const x of [-Infinity, -1, -0, 0, Number.MIN_VALUE, 0.25, 1, 2, Infinity]) {
    expect(clampUnit(x)).toBe(Math.min(1, Math.max(0, x)));
  }
});

test('checks ordinary TypeScript and JSDoc with the same binary64 model', async () => {
  const file = fixture(
    `
 import { ensures } from '@verifyscript/core';
 export function magnitude(x:number):number{
   ensures((result:number)=>Number.isNaN(x) || result>=0);
   return Math.abs(x);
 }
 `,
    'ts',
  );
  const result = await verify([file, 'examples/float64/reciprocal.js'], options);
  expect(result.diagnostics).toEqual([]);
});

test('finds a real rounding error, blocking code generation', async () => {
  const report = await compile(['examples/failing/rounding.vts'], options);
  expect(report.outputs).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { $result: String(0.1 + 0.2) },
  });
});

test('models double rounding boundaries, overflow, gradual underflow and division', async () => {
  const report = await check(`
 export function boundaries():boolean
   ensures result;
 {
   assert 1 + Number.EPSILON / 2 === 1;
   assert 1 + Number.EPSILON > 1;
   assert Number.MAX_VALUE * 2 === Infinity;
   assert Number.MIN_VALUE === 5e-324;
   assert Object.is(-Number.MIN_VALUE / 2, -0);
   assert Number.isNaN(0 / 0);
   assert 1 / 0 === Number.POSITIVE_INFINITY;
   assert 1 / -0 === Number.NEGATIVE_INFINITY;
   assert Number.isNaN(Infinity - Infinity);
   return 3 / 2 === 1.5;
 }`);
  expect(report.diagnostics).toEqual([]);
});

test('distinguishes SameValue from strict equality for both zeros and NaN', async () => {
  const report = await check(`
 export function equality(x:number):boolean
   ensures result;
 {
  assert 0 === -0 && !Object.is(0,-0);
  assert (x !== x) === Number.isNaN(x);
  assert Object.is(x,x);
  assert Object.is(x,NaN) === Number.isNaN(x);
  assert (x >= 0 || x < 0) === !Number.isNaN(x);
  assert !Number.isNaN(x) || !(x <= x);
  return Object.is(Math.sign(-0),-0);
 }`);
  expect(report.diagnostics).toEqual([]);
});

test.each(['NaN', 'Infinity', '-Infinity', '-0', '5e-324', '-1.5'])(
  'prints exact model values for %s',
  async (value) => {
    const result = await check(`
 function echo(x:number):number
  requires Object.is(x,${value});
  ensures !Object.is(result,x);
 {return x;}`);
    expect(result.diagnostics[0]).toMatchObject({
      message: 'Postcondition failed',
      counterexample: { x: value, $result: value },
    });
  },
);

test('checks classification against JavaScript at the exponent and safe integer boundaries', async () => {
  const values = [
    NaN,
    Infinity,
    -Infinity,
    0,
    -0,
    Number.MIN_VALUE,
    -Number.MIN_VALUE,
    1,
    -3.5,
    0.5,
    1 + Number.EPSILON,
    2 ** 51 + 0.5,
    2 ** 52 - 0.5,
    2 ** 52,
    2 ** 53 - 1,
    2 ** 53,
    Number.MAX_VALUE,
  ];
  const lines = values.map((x) => {
    const input = literal(x);
    return ['isFinite', 'isNaN', 'isInteger', 'isSafeInteger']
      .map((name) => {
        const method = Number[name as 'isFinite' | 'isNaN' | 'isInteger' | 'isSafeInteger'];
        return `assert Number.${name}(${input}) === ${method(x)};`;
      })
      .join('\n');
  });
  const report = await check('function classify():boolean {' + lines.join('\n') + ' return true; }');
  expect(report.diagnostics).toEqual([]);
});

test('preserves signed zeros, NaN and infinities in Math operations', async () => {
  const report = await check(`
 function extremes(x:number):number
   ensures Object.is(result,x);
 {
   assert Object.is(Math.abs(-0),0);
   assert Object.is(Math.min(0,-0),-0);
   assert Object.is(Math.min(-0,0),-0);
   assert Object.is(Math.max(0,-0),0);
   assert Object.is(Math.max(-0,0),0);
   assert Number.isNaN(Math.min(1,NaN,x));
   assert Number.isNaN(Math.max(NaN,0));
   assert Math.sign(-Infinity) === -1 && Math.sign(Infinity) === 1;
   return Math.max(-Infinity, Math.min(x, Infinity));
 }`);
  expect(report.diagnostics).toEqual([]);
});

test('uses binary64 throughout spec functions, branches and proven call summaries', async () => {
  const report = await check(`
 spec function finite(x:number):boolean {return Number.isFinite(x);}
 type Finite = number where finite;
 function positive(x:Finite):Finite
   ensures result >= 0;
 {
   let value=x;
   if(x<0) value=-x;
   return value;
 }
 function use(x:Finite):boolean
   ensures result;
 {return positive(x)>=0;}
 `);
  expect(report.diagnostics).toEqual([]);
});

test('explicit safe-integer and float64 modes differ on NaN and fractional literals', async () => {
  const path = fixture('function reflexive(x:number):boolean ensures result; {return x===x;}');
  expect((await verify([path], { numericMode: 'safe-integer' })).diagnostics).toEqual([]);
  expect((await verify([path], options)).diagnostics[0].counterexample?.x).toBe('NaN');
  expect(
    (await verify(['examples/failing/rounding.vts'], { numericMode: 'safe-integer' })).diagnostics[0].message,
  ).toMatch(/safe integer/);
});

test.each([
  ['function f(x:readonly number[]):number {return x[0];}', /Array parameters/],
  ['function f(x:DataView):number {return x.byteLength;}', /Library object/],
  ['function f(x:number):number decreases x; {return x;}', /bigint termination/],
  ['function f(x:number):number ensures forall(0,1,i=>true); {return x;}', /Quantifiers/],
] as const)('fails closed on unsupported constructs %s', async (source, pattern) => {
  const report = await check(source);
  expect(report.diagnostics[0]?.message).toMatch(pattern);
  expect(report.verified).toEqual([]);
});

test('matches JavaScript division classification for all exceptional operand pairs', async () => {
  const operands = [0, -0, NaN, Infinity, -Infinity, 1, -1, Number.MIN_VALUE, Number.MAX_VALUE];
  const cases = operands.flatMap((a) =>
    operands.map((b) => `assert Number.isNaN(${literal(a)} / ${literal(b)}) === ${Number.isNaN(a / b)};`),
  );
  const report = await check('function divisions(): boolean {' + cases.join('\n') + ' return true; }');
  expect(report.diagnostics).toEqual([]);
});

test('inlines float calls and rejects unsupported linear certificates', async () => {
  const file = fixture(`
    function half(): number
      ensures result > 0;
    { return 0.5; }
    export function useHalf(): number
      ensures result === 0.5;
    { return half(); }
  `);
  const config = { ...options, inlineCalls: true };
  expect((await compile([file], config)).diagnostics).toEqual([]);
  const checked = await compile([file], { ...config, requireCertificates: true });
  expect(checked.outputs).toEqual([]);
  expect(checked.diagnostics[0].message).toContain('no certificate that the independent checker can check');
});

test('preserves fractional counterexamples in generated tests', async () => {
  const file = fixture(
    `/**
   * @param {number} x
   * @requires x === 0.5
   * @ensures result === 0
   */
  export function broken(x) { return x; }`,
    'js',
  );
  const report = await verifyWithTests([file], join(directory, 'broken.test.mjs'), options);
  expect(report.tests).toContain('subject0(0.5)');
});

test('proves signs of sums of squares and absolute differences without assuming finite results', async () => {
  const report = await check(`
    function distance(x: number, y: number): number
      requires Number.isFinite(x) && Number.isFinite(y);
      ensures result >= 0;
    {
      const d = x - y;
      return d * d + Math.abs(y) + x * x;
    }
    function dot(x: number, y: number, z: number, w: number): number
      ensures Object.is(result, y*x + w*z);
    { return x*y + z*w; }
  `);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(2);
});

test('preserves NaN from equal infinities and rejects negative products', async () => {
  const report = await check(`
    function distance(x: number): number
      requires !Number.isNaN(x) && !Number.isFinite(x);
      ensures result >= 0;
    {
      const d = x - x;
      return d * d + Math.abs(x);
    }
    function product(x: number, y: number): number
      requires x === -1 && y === 1;
      ensures result >= 0;
    { return x * y; }
  `);
  expect(report.diagnostics.map((d) => d.counterexample?.$result)).toEqual(['NaN', '-1']);
});

test('models binary64 square root exactly and retains the executable domain check', async () => {
  const report = await check(`
    function root(x: number): number
      requires x >= 0;
      ensures Object.is(result, Math.sqrt(x));
      ensures Number.isFinite(result) === Number.isFinite(x);
    { return Math.sqrt(x); }
    function constants(): number
      ensures Object.is(Math.sqrt(-0), -0);
      ensures Number.isNaN(Math.sqrt(-1));
      ensures Math.sqrt(Infinity) === Infinity;
      ensures result === 1.4142135623730951;
    { return Math.sqrt(2); }
    function wrong(): number ensures result === 3; { return Math.sqrt(4); }
    function negative(): number { return Math.sqrt(-1); }
  `);
  expect(report.verified).toEqual(['root', 'constants']);
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { $result: '2' } },
    { message: 'Precondition failed calling Math.sqrt' },
  ]);
});

test('checks endpoint weights for arbitrary finite data, including both signs of zero', async () => {
  const report = await check(`
    function lerp(x: number, y: number, t: number): number
      requires Number.isFinite(x) && Number.isFinite(y);
      ensures t !== 0 || result === x;
      ensures t !== 1 || result === y;
    { return (1 - t) * x + t * y; }
    function sign(t: number): number
      ensures t !== 0 || Object.is(result, -t);
    { return t * -2; }
    function invalid(t: number): number
      ensures t !== 0 || Number.isNaN(result);
    { return Infinity * t; }
    function wrong(t: number): number
      ensures t !== 0 || Object.is(result, 0);
    { return t * 2; }
    function noGuard(t: number): number
      requires t === 2;
      ensures t === 0 || result === 0;
    { return t * 3; }
  `);
  expect(report.verified).toEqual(['lerp', 'sign', 'invalid']);
  expect(report.diagnostics.map((d) => d.counterexample?.$result)).toEqual(['-0', '6']);
});

test('checks endpoint branches separately and finds cancellation in an unguarded interpolation', async () => {
  const report = await check(`
    function inverse(x: number, y: number, v: number): number
      ensures x === y || v !== y || result === 1;
      ensures x !== y || result === 0;
    {
      if (x === y || v === x) return 0;
      if (v === y) return 1;
      return (v - x) / (y - x);
    }
    function interpolate(x: number, y: number, t: number): number
      requires x === 1e16 && y === 1 && t === 1;
      ensures result === y;
    { return x + (y - x) * t; }
  `);
  expect(report.verified).toEqual(['inverse']);
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { x: '10000000000000000', y: '1', t: '1', $result: '0' } },
  ]);
});

test('models directed rounding and Math.round ties, preserving zeros and exceptional values', async () => {
  const report = await check(`
    function rounding(): number
      ensures Object.is(Math.trunc(-0.25), -0);
      ensures Object.is(Math.ceil(-0.25), -0);
      ensures Math.floor(-0.25) === -1;
      ensures Object.is(Math.round(-0.5), -0);
      ensures Math.round(-1.5) === -1 && Math.round(1.5) === 2;
      ensures Math.round(0.49999999999999994) === 0;
      ensures Math.round(-0.5000000000000001) === -1;
      ensures Math.round(Infinity) === Infinity && Number.isNaN(Math.round(NaN));
      ensures result === -2;
    { return Math.trunc(-2.75); }
  `);
  expect(report.diagnostics).toEqual([]);
});

test('numeric fallback selects the right operand only for NaN and both zeros', async () => {
  const report = await check(`
    function fallback(x: number): number
      ensures Object.is(result, x === 0 || Number.isNaN(x) ? 1 : x);
    { return x || 1; }
    function shortCircuit(): number
      ensures result === Infinity;
    { return Infinity || Math.sqrt(-1); }
  `);
  expect(report.diagnostics).toEqual([]);
});

test('uses deterministic trig calls without equating different functions or suppressing domain checks', async () => {
  const report = await check(`
    function angle(x: number, y: number): number
      requires !Number.isNaN(x) && !Number.isNaN(y);
      ensures Object.is(result, Math.atan2(y, x) + 3.141592653589793);
    { return Math.atan2(y, x) + Math.PI; }
    function sine(x: number): number
      requires Number.isFinite(x);
      ensures Object.is(result, Math.sin(x));
    { return Math.sin(x); }
    function wrong(x: number): number
      requires Number.isFinite(x);
      ensures Object.is(result, Math.cos(x));
    { return Math.sin(x); }
    function invalid(): number { return Math.cos(Infinity); }
  `);
  expect(report.verified).toEqual(['angle', 'sine']);
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed', abstract: true },
    { message: 'Precondition failed calling Math.cos' },
  ]);
});

test('propagates signs and NaN through extrema of squared lengths', async () => {
  const report = await check(`
    function radius(x:number, y:number):number
      requires !Number.isNaN(x) && !Number.isNaN(y);
      ensures result >= 0;
    { return Math.sqrt(Math.max(x*x, y*y)); }
    function negative():number ensures result >= 0; { return Math.min(4*4, -1); }
    function invalid():number ensures result >= 0; { return Math.max(4*4, NaN*NaN); }
  `);
  expect(report.verified).toEqual(['radius']);
  expect(report.diagnostics.map((d) => d.counterexample?.$result)).toEqual(['-1', 'NaN']);
});

test('propagates bounds through clamping and alternative returns without dropping NaN or outliers', async () => {
  const report = await check(`
    function clamp(x:number):number
      ensures Number.isNaN(result) || (0 <= result && result <= 1);
    { if (x < 0) return 0; if (x > 1) return 1; return Math.max(0, Math.min(1, x)); }
    function axis(x:number):number
      requires !Number.isNaN(x);
      ensures result >= 0;
    { const w = Math.max(-1,Math.min(1,x)); return Math.sqrt(1-w*w); }
    function outside():number ensures result <= 1; { return Math.max(1,2); }
    function negative():number ensures result >= 0; { if (true) return -1; return 0; }
    function invalid():number ensures result >= 0; { return Math.max(0,NaN); }
  `);
  expect(report.verified).toEqual(['clamp', 'axis']);
  expect(report.diagnostics.map((d) => d.counterexample?.$result)).toEqual(['2', '-1', 'NaN']);
});

test('square root guards can discharge repeated predicates but still expose real counterexamples', async () => {
  const report = await check(
    `
    function guarded(x: number, y: number): number
      requires Number.isFinite(x) && Number.isFinite(y);
      ensures result >= 0;
    {
      const r = Math.sqrt(x*x + y*y);
      if (r === 0) return 0;
      return Math.acos(Math.max(-1, Math.min(1,x/r)));
    }
    function invalid(x: number): number
      requires x === 0;
      ensures result > 0;
    { return Math.sqrt(x); }
  `,
  );
  expect(report.verified).toEqual(['guarded']);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
}, 60000);

test('absolute value preserves a two-sided unit bound but requires both sides', async () => {
  const report = await check(
    `
    function angle(a: number, b: number, c: number, d: number): number
      requires !Number.isNaN(a * b + c * d);
      ensures Object.is(result, Math.acos(Math.abs(Math.max(-1, Math.min(1, a * b + c * d)))));
    { return Math.acos(Math.abs(Math.max(-1, Math.min(1, a * b + c * d)))); }
    function wrong(): number ensures result <= 1; { return Math.abs(Math.min(1, -2)); }
  `,
  );
  expect(report.verified).toEqual(['angle']);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample: { $result: '2' } }]);
}, 120000);

test('small-angle accuracy is an explicit, local and revocable runtime assumption', async () => {
  const runtime = { ...options, smallAngleTrigImplementation: 'example runtime v1' };
  const file = fixture(`
    function near(x: number): number
      requires -0.0009765625 <= x && x <= 0.0009765625;
      ensures result >= 0.9999990463256836;
    { return Math.cos(x); }
    function linear(): number
      ensures result >= 0.0009765622671693563;
    { return Math.sin(0.0009765625); }
  `);
  const report = await verifyWithEvidence([file], runtime);
  expect(report.diagnostics).toEqual([]);
  expect(report.evidence.map((e) => e.smallAngleTrig)).toEqual(
    Array(2).fill({
      implementation: runtime.smallAngleTrigImplementation,
      maxAbsInput: 2 ** -10,
      maxAbsError: 2 ** -52,
    }),
  );
  const session = createVerificationSession();
  expect((await session.verify([file], runtime)).verified).toHaveLength(2);
  expect((await session.verify([file], options)).verified).toEqual([]);
  const bad = await verify(
    [
      fixture(`
    function tight(): number ensures result >= 0.9999999; { return Math.cos(0.0009765625); }
    function outside(): number ensures result >= 0.9; { return Math.cos(0.001); }
    function infinite(): number { return Math.sin(Infinity); }
    function nan(): number { return Math.cos(NaN); }
  `),
    ],
    runtime,
  );
  expect(bad.diagnostics.map((d) => d.message)).toEqual([
    'Postcondition failed',
    'Postcondition failed',
    'Precondition failed calling Math.sin',
    'Precondition failed calling Math.cos',
  ]);
});

test('the single translation of an isolated float product gets the configured solver limit', async () => {
  const file = fixture(
    `/**
 * @param {float64} seconds
 * @param {float64} scale
 * @returns {float64}
 * @requires scale === 1000 && seconds >= 0 && seconds <= 86400
 * @ensures result >= 0 && result <= 86400000
 * @ensures implies(seconds === 2.5, result === 2500)
 */
function secondsToMillis(seconds, scale) {
  return seconds * scale;
}`,
    'js',
  );
  const result = await verify([file], { isolated: true, numericMode: 'safe-integer' });
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toEqual(['secondsToMillis']);
});

test('normalizing a clamped sample retains its endpoints and range', async () => {
  const source = `/**
 * @numeric float64
 * @requires Number.isFinite(b)
 * @ensures 0 <= result && result <= 1
 * @ensures b > 0 || result === 0
 * @ensures b < 255 || result === 1
 */
export function dequantizeU8ToFloat(b: number): number {
  return Math.max(0, Math.min(255, b)) / 255;
}`;
  const report = await verify([fixture(source, 'ts')], { numericMode: 'safe-integer' });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['dequantizeU8ToFloat']);
});

test('a normalized range still excludes NaN, a negative quotient and an outlier', async () => {
  const report = await check(`
    function invalid(): number ensures result <= 1;
    { return Math.max(0, Math.min(255, NaN)) / 255; }
    function negative(): number ensures result >= 0;
    { return Math.max(0, Math.min(255, 255)) / -255; }
    function outside(): number ensures result <= 1;
    { return Math.max(510, Math.min(255, 0)) / 255; }
    function choice(b: boolean): number ensures result <= 1;
    { return (b ? Math.min(255, 1) : 510) / 255; }
    function zero(): number ensures result <= 1;
    { return Math.min(0, -1) / -0; }
  `);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.counterexample?.$result)).toEqual(['NaN', '-1', '2', '2', 'Infinity']);
});

test('Math.clz32 reads the low 32 bits after truncation', async () => {
  const property = '0 <= result && result <= 32';
  await expectProofPair({
    source: `/** @requires Number.isInteger(value) && 0 <= value && value <= 4294967295
 * @ensures target: ${property} */
export const subject = (value: number) => 32 - Math.clz32(value);`,
    property,
    replacement: 'value !== 1 || result !== 1',
    witness: { value: '1' },
  });
  const values = [NaN, Infinity, -Infinity, -0, 0.99, 1.5, -1.5, 4294967296.25, 2 ** 31];
  const cases = values.map(
    (x, i) => `function f${i}():number ensures result === ${Math.clz32(x)}; {return Math.clz32(${literal(x)});}`,
  );
  const report = await check(cases.join('\n'));
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(values.length);
});
