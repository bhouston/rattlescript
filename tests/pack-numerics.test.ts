import { platform } from './platforms.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verifyWithAssumptions } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-pack-types-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(body: string, pack?: string) {
  const source = join(dir, 'input.vts');
  const path = join(dir, 'reader.d.ts');
  writeFileSync(source, body);
  if (pack) writeFileSync(path, pack);
  return verifyWithAssumptions(pack ? [source, path] : [source], {
    compilerOptions: pack ? {} : platform,
    numericMode: 'mixed',
  });
}

test('refined fields, arguments and results share the mixed numeric rules', async () => {
  const report = await check(
    `
    function level(m: Meter): float64 ensures 0 <= result && result <= 1; {return m.level;}
    function sample(m: Meter): float32 {return m.sample(m.gain, m.level);}
    function invalid(m: Meter): float32 {return m.sample(Infinity, 0.5);}
    function tooHigh(m: Meter): float32 {return m.sample(0, 1.5);}
    function narrow(m: Meter): float64 {return m.scale(0.1);}
    function unit(m: Meter): float64 ensures 0 <= result && result <= 1; {return m.scale(m.value);}
    function wrong(m: Meter): float64 ensures result < 1; {return m.level;}
  `,
    `interface Meter {
    readonly gain: FiniteNumber;
    readonly value: float32;
    readonly level: NormalizedFloat;
    sample(gain: FiniteNumber, level: NormalizedFloat): float32;
    scale(x: float32): NormalizedFloat;
  }`,
  );
  expect(report.verified).toEqual(['level', 'sample', 'unit']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling Meter.sample',
    'Precondition failed calling Meter.sample',
    'Conversion to float32 loses precision. Use Math.fround',
    'Postcondition failed',
  ]);
  expect(report.assumptions[0].trusted).toContainEqual(
    expect.objectContaining({ name: 'Meter.level', declaration: 'readonly level: NormalizedFloat;' }),
  );
});

test('a float32 field that only a library contract reads keeps its precision', async () => {
  // No float32 is equal to 0.1.
  const pack = (type: string) => `interface Meter {
    readonly value: ${type};
    /** @requires this.value !== 0.1 */
    read(): float64;
  }`;
  const source = 'function read(m: Meter): float64 {return m.read();}';
  expect((await check(source, pack('float32'))).verified).toEqual(['read']);
  expect((await check(source, pack('float64'))).diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling Meter.read',
  ]);
});

test('checks integer boundaries, narrower clauses, typed index signatures and negative search keys', async () => {
  const report = await check(`
    function search(a: Uint32Array): int ensures result === -1; {return a.indexOf(-1);}
    function byte(b: Buffer): int requires b.length > 0; ensures result >= 0 && result <= 255; {return b[0];}
    function invalidByte(b: Buffer): boolean {return b.includes(256);}
    function max(p: GPURenderPassEncoder): int {p.setStencilReference(4294967295);return 1;}
    function overflow(p: GPURenderPassEncoder): int {p.setStencilReference(4294967296);return 1;}
    function badDispatch(p: GPUComputePassEncoder): int {p.dispatchWorkgroups(65536,0,0);return 1;}
  `);
  expect(report.verified).toEqual(['search', 'byte', 'max']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling Buffer.includes',
    'Precondition failed calling GPURenderPassEncoder.setStencilReference',
    'Precondition failed calling GPUComputePassEncoder.dispatchWorkgroups',
  ]);
});

test('typed methods keep explicit constraints and numeric receiver fields', async () => {
  const report = await check(
    `
    function good(r: Reader): int ensures 0 <= result && result <= 255; {return r.get(0);}
    function bad(r: Reader): int {return r.get(256);}
  `,
    `interface Reader {
    /** @range 1 256 */
    readonly length: uint32;
    /** @requires i < this.length */
    get(i: NonNegativeInteger): uint8;
  }`,
  );
  expect(report.verified).toEqual(['good']);
  expect(report.diagnostics[0].message).toBe('Precondition failed calling Reader.get');
});

test.each([
  ['/** @range 0 256 */\nreadonly n: uint8;', /exceeds declared type/],
  ['/** @range 0 1 */\nreadonly n: float64;', /floating field/],
  ['/** @reads 2\n * @encoding le */\nread(offset: int): uint8;', /does not match/],
  ['/** @requires x > 0 */\n/** stray */\nread(x: int): int;', /contract tag/],
])('never trusts an invalid typed declaration %s', async (member, reason) => {
  const report = await check('function f(): int {return 1;}', 'interface Invalid {\n' + member + '\n}');
  expect(report.diagnostics.map((d) => d.message).join()).toMatch(reason);
});

test.each(['UInt8', 'uint8<number>'])('an unknown field type %s is not a numeric type', async (type) => {
  const report = await check('function f(x: Invalid): int {return x.n;}', `interface Invalid { readonly n: ${type}; }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([expect.stringMatching(/^Record fields must be number/)]);
});
