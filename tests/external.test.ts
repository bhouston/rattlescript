import { dom, node, packErrors } from './platforms.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-external-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fixture(name: string, source: string) {
  const path = join(dir, name);
  writeFileSync(path, source);
  return path;
}

const pack = fixture(
  'meter.d.ts',
  `
  interface Meter {
    /** @range 0 100 */
    readonly limit: number;
    /**
     * @requires 0 <= start && start <= end
     * @requires end <= this.limit
     * @ensures result === end - start
     */
    span(start: number, end: number): number;
    /**
     * @requires enabled
     * @ensures result === (value <= this.limit)
     */
    accepts(value: number, enabled: boolean): boolean;
    /** @ensures 0 <= result && result <= this.limit */
    sample(): number;
  }
`,
);

test('binds receiver fields and arguments at each call under its branch guard', async () => {
  const file = fixture(
    'meter.rts',
    `
    function measure(m: Meter, end: number, enabled: boolean): number
      ensures 0 <= result && result <= m.limit;
    {
      if (enabled && end >= 1 && m.accepts(end, enabled)) {
        return m.span(1, end);
      }
      return 0;
    }
  `,
  );
  expect(await verify([file, pack], { numericMode: 'safe-integer', inlineCalls: true })).toEqual({
    verified: ['measure'],
    diagnostics: [],
  });
});

test('checks each precondition and keeps distinct external results independent', async () => {
  const file = fixture(
    'unsafe.rts',
    `
    function reversed(m: Meter): number { return m.span(1, 0); }
    function tooLong(m: Meter): number { return m.span(0, m.limit + 1); }
    function unstable(m: Meter): boolean
      ensures result;
    { return m.sample() === m.sample(); }
  `,
  );
  const report = await verify([file, pack], { numericMode: 'safe-integer' });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling Meter.span',
    'Precondition failed calling Meter.span',
    'Postcondition failed',
  ]);
});

test.each([
  '@requires x <',
  '@requires result === x',
  '@requires this.missing > x',
  '@requires x + 1',
  '@requires x > 0; false',
  '@ensures result === unknown(x)',
  '@ensures result === true',
  '@ensures result === x\n * @require x > 0',
])('rejects malformed external clauses even on unused methods: %s', async (clause) => {
  const invalid = fixture(
    'invalid.d.ts',
    `
    interface Invalid {
      /** ${clause} */
      method(x: number): number;
    }
  `,
  );
  expect(await packErrors(invalid)).not.toBe('');
});

test('preserves verified void calls in emitted JavaScript', async () => {
  const report = await compile(['examples/platform/draw.rts'], { compilerOptions: dom });
  expect(report.diagnostics).toEqual([]);
  const { drawTriangle } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(report.outputs[0].javascript)
  );
  const calls: number[][] = [];
  drawTriangle({
    drawingBufferWidth: 640,
    drawingBufferHeight: 480,
    TRIANGLES: 4,
    viewport: (...args: number[]) => calls.push(args),
    drawArrays: (...args: number[]) => calls.push(args),
  });
  expect(calls).toEqual([
    [0, 0, 640, 480],
    [4, 0, 3],
  ]);
});

test('checks graphics argument bounds and enum membership at the call site', async () => {
  const file = fixture(
    'graphics.rts',
    `
    function invalidMode(gl: WebGLRenderingContext): number {
      gl.drawArrays(gl.FLOAT, 0, 3);
      return 0;
    }
    function negativeWidth(gl: WebGL2RenderingContext): number {
      gl.viewport(0, 0, -1, 1);
      return 0;
    }
    function negativeCount(pass: GPUComputePassEncoder): number {
      pass.dispatchWorkgroups(1, -1, 1);
      return 0;
    }
  `,
  );
  const report = await compile([file], { numericMode: 'safe-integer', compilerOptions: dom });
  expect(report.outputs).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling WebGLRenderingContext.drawArrays',
    'Precondition failed calling WebGL2RenderingContext.viewport',
    'Precondition failed calling GPUComputePassEncoder.dispatchWorkgroups',
  ]);
});

test('uses a variable-width Buffer read contract and a typed array search guarantee', async () => {
  const file = fixture(
    'bytes.rts',
    `
    function lastThree(b: Buffer): number
      requires b.length >= 3;
      ensures 0 <= result && result <= 16777215;
    { return b.readUIntLE(b.length - 3, 3); }
    function short(b: Buffer): number
      requires b.length === 2;
    { return b.readUIntLE(0, 3); }
    function tooWide(b: Buffer): number
      requires b.length === 8;
    { return b.readUIntLE(0, 7); }
    function find(bytes: Uint8Array, value: number): number
      ensures result === -1 || (0 <= result && result < bytes.length);
    { return bytes.indexOf(value); }
  `,
  );
  const report = await verify([file], { numericMode: 'safe-integer', compilerOptions: node });
  expect(report.verified.toSorted()).toEqual(['find', 'lastThree']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(
    Array(2).fill('Precondition failed calling Buffer.readUIntLE'),
  );
});

test('checks float64 static methods without assuming integer results or accepting NaN', async () => {
  const file = fixture(
    'root.rts',
    `
    function root(x: number): number
      requires x >= 0;
      ensures result >= 0;
    { return Math.sqrt(x); }
    function unchecked(x: number): number { return Math.sqrt(x); }
    function nan(): number { return Math.sqrt(NaN); }
  `,
  );
  const report = await verify([file], { numericMode: 'float64' });
  expect(report.verified).toEqual(['root']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(Array(2).fill('Precondition failed calling Math.sqrt'));
  const integer = fixture('integer.rts', 'function bad(): number { return Math.sqrt(2); }');
  expect((await verify([integer], { numericMode: 'safe-integer' })).diagnostics[0]?.message).toMatch(/float64/);
});

test('void entry points can establish argument bounds with preconditions and guards', async () => {
  const file = fixture(
    'dispatch.rts',
    `
    export function dispatch(pass: GPUComputePassEncoder, x: number): void
      requires x <= 65535;
    {
      if (x < 1) return;
      pass.dispatchWorkgroups(x, 1, 1);
    }
  `,
  );
  const report = await compile([file], { numericMode: 'safe-integer', compilerOptions: dom });
  expect(report.diagnostics).toEqual([]);
  expect(report.outputs[0].declarations).toContain('): void');
});

test('rejects a detached precondition even if the method has a valid guarantee', async () => {
  const invalid = fixture(
    'detached.d.ts',
    `
    interface Reader {
      /** @requires x > 0 */
      /** @ensures result === x */
      read(x: number): number;
    }
  `,
  );
  expect(await packErrors(invalid)).toMatch(/contract tag/);
});

test('checks definedness and never assumes a guarantee before proving its precondition', async () => {
  const local = fixture(
    'guard.d.ts',
    `
    interface Guard {
      /**
       * @requires x > 0n
       * @ensures result === x && result > 0n
       */
      positive(x: bigint): bigint;
      /** @requires x + 1 > 0 */
      increment(x: number): void;
    }
  `,
  );
  const file = fixture(
    'guard.rts',
    `
    function bad(g: Guard): bigint { return g.positive(0n); }
    function overflow(g: Guard): void { g.increment(9007199254740991); }
  `,
  );
  const report = await verify([file, local], { numericMode: 'safe-integer' });
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling Guard.positive',
    'Unsafe integer arithmetic',
  ]);
});

test('rejects external calls in proof-only expressions', async () => {
  const file = fixture(
    'proof.rts',
    `
    function invalid(m: Meter): number
      requires m.sample() > 0;
    { return 0; }
  `,
  );
  expect((await verify([file, pack], { numericMode: 'safe-integer' })).diagnostics[0]?.message).toMatch(
    /executable code/,
  );
});

test('mixed functions retain integer method bounds and floating-point static results', async () => {
  const file = fixture(
    'mixed.rts',
    `
    function rootOfValue(b: Buffer, i: int): float64
      requires 0 <= i && i <= b.length - 2;
      ensures result >= 0;
    { return Math.sqrt(b.readUIntLE(i, 2)); }
  `,
  );
  expect(await verify([file], { compilerOptions: node })).toEqual({
    verified: ['rootOfValue'],
    diagnostics: [],
  });
});

test.each([
  ['read<T>(): number;', 'simple method signature'],
  ['read(...value: number[]): number;', 'simple scalar parameter'],
  [
    '/** @ensures value !== undefined */\nread(value: number): number;',
    'Expected an optional parameter before undefined',
  ],
  [
    '/** @ensures this === undefined */\nread(value?: number): number;',
    'Expected an optional parameter before undefined',
  ],
  [
    'readonly text: string | null;\n/** @requires this.text.length > 0 */\nread(): number;',
    'Unsupported expression in @requires: this.text',
  ],
  ['read(result: number): number;', 'Reserved or duplicate parameter'],
  ['read(): symbol;', 'scalar or void return type'],
  ['/** @float64 @requires true */\nread(): number;', 'single @float64 marker'],
  ['/** @ensures true */\nread(): void;', 'Void methods only support'],
  ['/** @ensures result.length > 0 */\nread(): number;', 'Unsupported expression in @ensures: result.length'],
  ['/** @ensures result?.length > 0 */\nread(): string;', 'Unsupported expression in @ensures: result?.length'],
  ['/** @ensures result.size > 0 */\nread(): string;', 'Unsupported expression in @ensures: result.size'],
])('rejects invalid contract pack signature %s', async (signature, message) => {
  const method = signature.includes('/**') ? signature : '/** @requires true */\n' + signature;
  const path = fixture('signature.d.ts', 'interface Meter {\n' + method + '\n}');
  expect(await packErrors(path)).toMatch(message);
});

test('string parameters, results and clauses constrain calls', async () => {
  const local = fixture(
    'names.d.ts',
    `interface Names {
  readonly prefix: string;
  /** @requires key !== '' && key.length <= this.prefix.length
   * @ensures result === key || result === 'none'
   * @ensures result.length > 0 */
  find(key: string): string;
}`,
  );
  const file = fixture(
    'names.rts',
    `
    function good(n: Names): boolean
      requires n.prefix.length >= 1;
      ensures result;
    { const found = n.find("a"); return found === "a" || found === "none"; }
    function empty(n: Names): string { return n.find(""); }
    function long(n: Names): string requires n.prefix === "a"; { return n.find("ab"); }
    function other(n: Names): boolean
      requires n.prefix.length >= 1;
      ensures result;
    { return n.find("a") === "a"; }
    function fresh(n: Names): boolean
      requires n.prefix.length >= 1;
      ensures result;
    { const a = n.find("a"); const b = n.find("a"); return a === b; }
  `,
  );
  const report = await verify([file, local]);
  expect(report.verified).toEqual(['good']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling Names.find',
    'Precondition failed calling Names.find',
    'Postcondition failed',
    'Postcondition failed',
  ]);
});
