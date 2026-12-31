import { dom } from './platforms.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithAssumptions, verifyWithEvidence } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-assumptions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('lists only used decoding methods and their source declarations', () => {
  const output = execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'packages/cli/src/cli.ts',
      'check',
      '--assumptions',
      '--types',
      'node',
      'examples/platform/buffer.vts',
    ],
    { encoding: 'utf8' },
  );
  const { assumptions, diagnostics } = JSON.parse(output);
  expect(diagnostics).toEqual([]);
  expect(assumptions).toMatchObject([
    {
      name: 'readUInt24LE',
      file: expect.stringMatching(/buffer\.vts$/),
      line: 2,
      numericMode: 'mixed',
      trusted: [
        { name: 'Buffer.[index]', declaration: expect.stringContaining('readonly [index: number]: uint8') },
        { name: 'Buffer.length' },
        {
          name: 'Buffer.readUInt16LE',
          file: expect.stringMatching(/buffer\.d\.ts$/),
          line: expect.any(Number),
          declaration: expect.stringContaining('@encoding le'),
        },
        { name: 'Buffer.readUInt8' },
      ],
    },
  ]);
});

test('makes an edited byte model visible even when emitted JS is identical', async () => {
  const file = join(dir, 'sample.vts');
  const pack = join(dir, 'pack.d.ts');
  writeFileSync(file, 'export function read(b:Buffer): number requires b.length >= 2; { return b.readUInt16LE(0); }');
  const check = async (order: string) => {
    writeFileSync(
      pack,
      readFileSync('packages/core/contracts/node/buffer.d.ts', 'utf8').replace('@encoding le', '@encoding ' + order),
    );
    const result = await verifyWithAssumptions([file, pack]);
    expect(result.diagnostics).toEqual([]);
    return { code: (await compile([file, pack])).outputs[0].javascript, proof: result.assumptions[0] };
  };
  const a = await check('le');
  const b = await check('be');
  expect(a.code).toBe(b.code);
  expect(a.proof).not.toEqual(b.proof);
});

test('records transitive assumptions once and excludes failed declarations', async () => {
  const path = join(dir, 'caller.vts');
  writeFileSync(
    path,
    `
    function leaf(x: number): number {return Math.abs(x);}
    function caller(x: number): number {return leaf(x);}
    function broken():number ensures result === 1; {return 2;}
  `,
  );
  const { assumptions, ...report } = await verifyWithAssumptions([path]);
  expect(report).toEqual(await verify([path]));
  expect(assumptions).toMatchObject([
    { name: 'leaf', trusted: [{ name: 'Math.abs' }] },
    { name: 'caller', callees: ['leaf'], trusted: [{ name: 'Math.abs' }] },
  ]);
});

test('reports array assumptions and per-function modes including isolated scope', async () => {
  const { assumptions } = await verifyWithAssumptions(['examples/native/samples.vts', 'examples/lookup.js']);
  expect(assumptions.find((x) => x.name === 'sample')).toMatchObject({
    scope: 'module',
    numericMode: 'mixed',
    parameters: [
      { name: 'values', sort: 'float64[]', dense: true, stable: true },
      { sort: 'number' },
      { sort: 'float32' },
    ],
  });
  const isolated = await verifyWithAssumptions(['examples/lookup.js'], { isolated: true });
  expect(isolated.assumptions[0]).toMatchObject({
    scope: 'isolated',
    name: 'lookup',
    parameters: [{ name: 'samples', dense: true, stable: true }, { name: 'index' }],
  });
});

test('includes ambient element tags without explicit index declarations and standalone calls', async () => {
  const words = join(dir, 'words.vts');
  writeFileSync(words, 'export function first(words: Int16Array): int requires words.length > 0; { return words[0]; }');
  const result = await verifyWithAssumptions([words, 'examples/platform/draw.vts'], {
    compilerOptions: dom,
  });
  expect(result.diagnostics).toEqual([]);
  const keys = result.assumptions.flatMap((a) => a.trusted.map((t) => t.name));
  expect(keys).toContain('Int16Array.[index]');
  expect(keys).toContain('WebGLRenderingContext.drawArrays');
  expect(keys).not.toContain('WebGLRenderingContext.clear');
});

test('maps inlined field accesses to callers and keeps possibly aliased paths separate', async () => {
  const path = join(dir, 'point.js');
  writeFileSync(
    path,
    `class Point {
    x = 0;
    y = 0;
    /** @param {Point} source */
    copy(source) { this.x = source.x; return this; }

    /**
     * @param {Point} other
     * @ensures Object.is(this.x, old(other.x))
     */
    wrapper(other) { return this.copy(other); }

    /**
     * @param {Point} target
     * @ensures result === target
     */
    reverse(target) { return target.copy(this); }

    /** @ensures result === this */
    inPlace() { return this.copy(this); }

    /** @ensures result === this */
    compound() { this.y += this.x; this.y += this.x; return this; }

    /** @ensures Object.is(result, this.min.x) */
    minimum() { return this.min.x; }
  }`,
  );
  const report = await verifyWithAssumptions([path], { isolated: true, numericMode: 'float64' });
  expect(report.diagnostics).toEqual([]);
  expect(Object.fromEntries(report.assumptions.map((item) => [item.name, item.fields]))).toEqual({
    'Point.wrapper': [
      { root: 'this', read: [], write: ['x'] },
      { root: 'other', read: ['x'], write: [] },
    ],
    'Point.reverse': [
      { root: 'target', read: [], write: ['x'] },
      { root: 'this', read: ['x'], write: [] },
    ],
    'Point.inPlace': [{ root: 'this', read: ['x'], write: ['x'] }],
    'Point.compound': [{ root: 'this', read: ['x', 'y'], write: ['y'] }],
    'Point.minimum': [
      { root: 'this', read: ['min'], write: [] },
      { root: 'this.min', read: ['x'], write: [] },
    ],
  });
});

test('distinguishes branch unions, empty accesses and unavailable descriptor lists', async () => {
  const path = join(dir, 'branches.js');
  writeFileSync(
    path,
    `class Point {
    listener = null;
    /** @param {boolean} horizontal
     * @ensures result === this
     */
    clear(horizontal) {
      if (horizontal) this.x = 0;
      else this.y = 0;
      return this;
    }

    /** @ensures result === 0 */
    zero() { return 0; }

    /** @requires this.listener === null
     * @ensures result === this
     */
    reset() { this.x = 0; this.listener = null; return this; }

    /** @param {Point} a
     * @param {Point} b
     * @param {boolean} first
     * @ensures result === this
     */
    either(a, b, first) { const p = first ? a : b; p.x = 0; return this; }
  }`,
  );
  const report = await verifyWithAssumptions([path], { isolated: true, numericMode: 'float64' });
  expect(report.diagnostics).toEqual([]);
  expect(report.assumptions).toMatchObject([
    { name: 'Point.clear', fields: [{ root: 'this', read: [], write: ['x', 'y'] }] },
    { name: 'Point.zero', fields: [] },
    { name: 'Point.reset', fields: [{ root: 'this', read: [], write: ['listener', 'x'] }] },
    { name: 'Point.either' },
  ]);
  expect(report.assumptions[3]).not.toHaveProperty('fields');
  const proof = await verifyWithEvidence([path], { isolated: true, numericMode: 'float64' });
  expect(proof.diagnostics).toEqual([]);
  expect(proof.evidence.map(({ fields }) => fields)).toEqual(report.assumptions.map(({ fields }) => fields));
});

test('lists the declarations of a nested library object that a function reads', async () => {
  const file = join(dir, 'nested.vts');
  writeFileSync(file, 'export function size(url: URL): int ensures result >= 0; { return url.searchParams.size; }');
  const { assumptions } = await verifyWithAssumptions([file], { compilerOptions: dom });
  const names = assumptions[0]!.trusted.map((d) => d.name);
  expect(names).toContain('URL.searchParams');
  expect(names).toContain('URLSearchParams.size');
  expect(assumptions[0]!.parameters.map((p) => p.name)).toEqual(['url.searchParams.size']);
});

test('proof levels follow class field assumptions through plain record callers', async () => {
  const path = join(dir, 'instances.ts');
  writeFileSync(
    path,
    `class Box { x: bigint = 0n; }
/** @ensures result === b.x */
export function read(b: Box): bigint { return b.x; }
/** @ensures result === b.x */
export function indirect(b: { x: bigint }): bigint { return read(b); }
/** @ensures result === b.x */
export function plain(b: { x: bigint }): bigint { return b.x; }`,
  );
  const report = await verifyWithAssumptions([path], { proofLevels: true });
  expect(report.diagnostics).toEqual([]);
  expect(report.assumptions).toMatchObject([
    { name: 'read', instanceFields: ['Box.x'] },
    { name: 'indirect', callees: ['read'], instanceFields: ['Box.x'] },
    { name: 'plain' },
  ]);
  expect(report.proofLevels).toMatchObject([
    { name: 'read', level: 'conditional', reasons: [expect.stringContaining('Box.x')] },
    { name: 'indirect', level: 'conditional', reasons: [expect.stringContaining('Box.x')] },
    { name: 'plain', level: 'core', reasons: [] },
  ]);
});

test('reports internal regular expression models without looking for a pack declaration', async () => {
  const file = join(dir, 'pattern-models.ts');
  writeFileSync(
    file,
    `/** @ensures result === null || text.includes(result) */
export function first(text: string, pattern: RegExp): string | null {
  const match = text.match(pattern);
  return match ? match[0] : null;
}
/** @ensures result === null || text.includes(result) */
export function caller(text: string): string | null { return first(text, /a+/g); }
`,
  );
  const report = await verifyWithAssumptions([file], { proofLevels: true });
  expect(report.diagnostics).toEqual([]);
  expect(report.proofLevels?.find((item) => item.name === 'caller')).toMatchObject({
    level: 'conditional',
    reasons: expect.arrayContaining(['contract of RegExp', 'contract of String.match']),
  });
  expect(report.assumptions.find((item) => item.name === 'first')?.trusted).toContainEqual(
    expect.objectContaining({ name: 'String.match', file, declaration: expect.stringContaining('substrings') }),
  );
});
