import { packErrors } from './platforms.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, compile } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-es-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(code: string) {
  const path = join(dir, 'sample' + ++id + '.rts');
  writeFileSync(path, code);
  return verify([path], { numericMode: 'safe-integer' });
}

test('emits a working PCM sample reader with both byte orders', async () => {
  const { outputs, diagnostics } = await compile(['examples/platform/es.rts']);
  expect(diagnostics).toEqual([]);
  const { limitedSample } = await import('data:text/javascript,' + encodeURIComponent(outputs[0].javascript));
  const view = new DataView(new Uint8Array([0, 1, 255]).buffer);
  expect(limitedSample(view, 400, true)).toBe(-255);
  expect(limitedSample(view, 400, false)).toBe(400);
});

test('checks typed array sizes and buffer lengths', async () => {
  const report = await check(`
    export function bytes(array: Uint32Array, buffer: ArrayBuffer): number
      ensures result >= 0;
    {
      assert array.BYTES_PER_ELEMENT === 4;
      assert array.length * array.BYTES_PER_ELEMENT <= Number.MAX_SAFE_INTEGER;
      assert array.byteOffset >= 0 && array.byteLength >= 0;
      return buffer.byteLength;
    }`);
  expect(report).toEqual({ verified: ['bytes'], diagnostics: [] });
});

test('evaluates non-coercing number predicates, safe bounds and nonempty variadic extrema', async () => {
  const report = await check(`
    export function biggest(a:number,b:number,c:number):number
      ensures Number.isInteger(result) && Number.isFinite(result);
      ensures result >= a && result >= b && result >= c;
    {
      assert !Number.isNaN(a) && Number.isSafeInteger(a);
      assert Number.MIN_SAFE_INTEGER === -9007199254740991;
      assert Number.MAX_SAFE_INTEGER === 9007199254740991;
      assert Math.min(a,b,c) <= c && Math.max(a) === a;
      return Math.max(a,b,c);
    }`);
  expect(report.diagnostics).toEqual([]);
});

test('models 32-bit conversions at signed, unsigned and safe-integer boundaries', async () => {
  const values = [
    Number.MIN_SAFE_INTEGER,
    -2147483648,
    -1,
    0,
    1,
    2,
    2147483647,
    2147483648,
    4294967296,
    Number.MAX_SAFE_INTEGER,
  ];
  const checks = values
    .map(
      (v) => `
      assert Math.imul(${v}, 123456789) === ${Math.imul(v, 123456789)};
      assert Math.clz32(${v}) === ${Math.clz32(v)};`,
    )
    .join('\n');
  const report = await check(`
    export function bits(x:number):number
      ensures 0 <= result && result <= 32;
    {
      ${checks}
      return Math.clz32(x);
    }`);
  expect(report.diagnostics).toEqual([]);
});

test.each([
  ['getInt8', 1, -128, 127],
  ['getUint8', 1, 0, 255],
  ['getInt16', 2, -32768, 32767],
  ['getUint16', 2, 0, 65535],
  ['getInt32', 4, -2147483648, 2147483647],
  ['getUint32', 4, 0, 4294967295],
] as const)('checks the final valid %s and rejects a one-byte overrun', async (method, width, min, max) => {
  const report = await check(`
    export function valid(v:DataView):number
      requires v.byteLength >= ${width};
      ensures result >= ${min} && result <= ${max};
    { return v.${method}(v.byteLength - ${width}); }
    export function overrun(v:DataView):number
      requires v.byteLength >= ${width};
    { return v.${method}(v.byteLength - ${width - 1}${width > 1 ? ', true' : ''}); }`);
  expect(report.verified).toEqual(['valid']);
  expect(report.diagnostics[0]?.message).toBe('Read out of bounds: ' + method);
});

test.each([
  ['Number.isSafeInteger(x + 1)', /Unsafe integer/],
  ['v.getUint16(0, x + 1 > 0) === 0', /Unsafe integer/],
  ['Math.min() === 0', /argument count/],
  ['Math.max() === 0', /argument count/],
  ['v.getUint16(-1) === 0', /out of bounds/],
] as const)('checks every operand of %s', async (body, pattern) => {
  const report = await check(`
    export function bad(v:DataView, x:number):boolean
      requires v.byteLength >= 2;
    { return ${body}; }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(pattern);
});

test('rejects shadowed Number', async () => {
  const report = await check(
    'export function fake(Number: NumberConstructor): number { return Number.MAX_SAFE_INTEGER; }',
  );
  expect(report.verified).toEqual([]);
});

test('number predicates do not coerce bigint or boolean', async () => {
  const report = await check(`
    export function classify(x: bigint):boolean
      ensures result;
    {
      return !Number.isFinite(x) && !Number.isInteger(true) && !Number.isNaN(false) && !Number.isSafeInteger(1n);
    }`);
  expect(report.diagnostics).toEqual([]);
});

test.each([
  ['interface Math {\n/** @intrinsic */\nrandom(): number;\n}', /cannot replace a member of the standard library/],
  ['interface Bad {\n/** @range 0 1 */\nreadonly x: number;\nreadonly [index: number]: number; }', /@elements/],
  ['/** @elements 0 255 */\ninterface Bad { [index: number]: number; }', /readonly/],
  ['interface DataView {\n/** @range 0 255\n * @reads 1 */\nread(offset:number):number;\n}', /Duplicate interface/],
] as const)('rejects an invalid ES-style pack %s', async (declaration, reason) => {
  const file = join(dir, 'pack' + ++id + '.d.ts');
  writeFileSync(file, declaration);
  expect(await packErrors(file)).toMatch(reason);
});
