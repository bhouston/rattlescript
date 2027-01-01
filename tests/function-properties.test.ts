import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';
const root = mkdtempSync(join(tmpdir(), 'vs-function-properties-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let index = 0;
function file(code: string) {
  const path = join(root, 'fn' + ++index + '.js');
  writeFileSync(path, code);
  return path;
}
const colour = `/**
 * @param {string} text
 * @returns {string}
 * @ensures suffix: result.endsWith(text + colour.black)
 */
export function colour(text) {
  return colour.red + text + colour.black;
}
colour.red = 'r';
colour.black = 'b';`;

test('an exported function can read its own string fields', async () => {
  const good = await verify([file(colour)]);
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toEqual(['colour']);
  for (const clause of ['!result.endsWith(text + colour.black)', "colour.black === 'b'"]) {
    const bad = await verify([file(colour.replace('result.endsWith(text + colour.black)', clause))]);
    expect(bad.verified).toEqual([]);
    expect(bad.diagnostics).toMatchObject([
      { line: 4, clause: 'suffix', message: 'Postcondition failed', counterexample: expect.any(Object) },
    ]);
  }
});

test('the runtime guard checks own string fields on each invocation', async () => {
  const report = await compile([file(colour)], { checkedExports: true });
  expect(report.diagnostics).toEqual([]);
  const { colour: fn } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(report.outputs[0]!.javascript)
  );
  expect(fn('x')).toBe('rxb');
  fn.black = 't';
  expect(fn('x')).toBe('rxt');
  fn.black = 1;
  expect(() => fn('x')).toThrow('invalid argument colour.black');
  Object.defineProperty(fn, 'black', {
    get() {
      throw new Error('getter called');
    },
  });
  expect(() => fn('x')).toThrow('invalid argument colour.black');
});

test.each([
  ['a second write', colour + "\ncolour.black = 'other';"],
  ['a non-string', colour.replace("= 'b'", '= 1')],
  [
    'a call into user code',
    colour.replace('return colour.red', 'other(); return colour.red') + '\nfunction other() {}',
  ],
  ['a write in the function', colour.replace('return colour.red', "colour.black = 'r'; return colour.red")],
])('refuses %s', async (_, code) => {
  const report = await verify([file(code)]);
  expect(report.verified).not.toContain('colour');
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('a checked caller cannot assume a function property remains stable', async () => {
  const path = file(colour);
  const caller = file(`import { colour } from './fn${index}.js';
/** @returns {string}
 * @ensures true */
export function use() { return colour('x'); }`);
  const report = await verify([path, caller]);
  expect(report.verified).not.toContain('use');
  expect(report.diagnostics[0]?.message).toContain('cannot rely on properties');
});
