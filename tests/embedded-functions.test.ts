import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'vs-embedded-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function check(code: string, extension: string, contractsOnly = false) {
  const file = join(dir, `f${++count}.${extension}`);
  writeFileSync(file, code);
  return verify([file], { contractsOnly });
}

test.each([
  [
    'passes.element0',
    'ts',
    `export const passes = [
  /** @ensures target: result === text */
  (text: string): string => text,
];`,
  ],
  [
    'same.argument0',
    'ts',
    `function keep(run: (x: number) => number): (x: number) => number {
  return run;
}
export const same = keep(
  /** @ensures target: Object.is(result, x) */
  (x: number): number => x,
);`,
  ],
  [
    'default.read',
    'js',
    `export default {
  /**
   * @param {string} name
   * @returns {null}
   * @ensures target: result === null
   */
  read(name) {
    return null;
  },
};`,
  ],
  [
    'default.adapter',
    'js',
    `const isNode = typeof process !== 'undefined';

export default isNode &&
  /**
   * @param {string} text
   * @returns {string}
   * @ensures target: result === text
   */
  function adapter(text) {
    return text;
  };`,
  ],
])('checks %s', async (name, extension, code) => {
  const good = await check(code, extension);
  // In a full file check, keep has its own unsupported function parameter.
  // Checking only contracts must prove the arrow without a diagnostic.
  if (name === 'same.argument0') {
    expect(await check(code, extension, true)).toMatchObject({ verified: [name], diagnostics: [] });
  }
  const other = name === 'same.argument0' ? [{ message: expect.stringContaining('add @pure run') }] : [];
  expect(good.diagnostics).toMatchObject(other);
  expect(good.verified).toContain(name);
  const bad = await check(code.replace(/target: ([^*\n]+)/, 'target: !($1)'), extension);
  expect(bad.verified).not.toContain(name);
  expect(bad.diagnostics).toMatchObject([
    ...other,
    {
      line: code.split('@ensures')[0]!.split('\n').length,
      clause: 'target',
      message: 'Postcondition failed',
      counterexample: expect.any(Object),
    },
  ]);
});

test('reading an untyped host global still needs its declaration', async () => {
  const result = await check(
    `const enabled = process !== undefined;
export default enabled &&
  /** @returns {number}
   * @ensures result === 1 */
  function active() { return 1; };`,
    'js',
  );
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toContain("Cannot find name 'process'");
});

test.each([
  ['the receiver', 'export default {\n/** @ensures true */\nm(): number { return this.n; }, n: 1 };', 'uses this'],
  [
    'the private name',
    'export const a = [\n/** @ensures true */\nfunction own(): number { return own(); }];',
    'uses its own name',
  ],
  [
    'a later spread',
    'export default {\n/** @ensures true */\nm(): number { return 1; }, ...other };',
    'may replace default.m',
  ],
])('refuses %s', async (_, source, reason) => {
  const result = await check(source, 'ts');
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toContain(reason);
});

test('checked exports refuse a default object whose method cannot be guarded', async () => {
  const file = join(dir, 'export.js');
  writeFileSync(
    file,
    `export default {
    /** @returns {number}
     * @ensures result === 1 */
    read() { return 1; }
  };`,
  );
  const result = await compile([file], { checkedExports: true });
  expect(result.diagnostics[0]?.message).toContain('Checked exports cannot check calls of default.read');
  expect(result.outputs).toEqual([]);
});
