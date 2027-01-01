import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { dom, node } from './platforms.js';
const dir = mkdtempSync(resolve('utf8-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function check(source: string, compilerOptions = dom) {
  const file = join(dir, 'input.ts');
  writeFileSync(file, source);
  return verify([file], { compilerOptions });
}
test.each([
  ['Buffer.byteLength(text, "utf8")', node],
  ['Buffer.from(text).length', node],
  ['new TextEncoder().encode(text).length', dom],
] as const)('bounds %s', async (expr, platform) => {
  const report = await check(
    `
 /** @ensures result >= text.length && result <= 3 * text.length */
 export function size(text:string):number{return ${expr};}
 /** @ensures text !== '' || result === 0 */
 export function empty(text:string):number{return ${expr};}
 /** @ensures target: result === text.length */
 export function wrong(text:string):number{return ${expr};}
 `,
    platform,
  );
  expect(report.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 6,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
  expect(report.verified).toEqual(['size', 'empty']);
});
test('default UTF-8 decoding may shorten a byte sequence', async () => {
  const report = await check(`
 /** @ensures result.length <= bytes.length */
 export function decoded(bytes:Uint8Array):string{return new TextDecoder().decode(bytes);}
 /** @ensures target: result.length === bytes.length */
 export function wrong(bytes:Uint8Array):string{return new TextDecoder().decode(bytes);}`);
  expect(report.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 4,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
  expect(report.verified).toEqual(['decoded']);
});
test('hex output has different length bounds', async () => {
  const report = await check(
    `/** @ensures true */
 export function other(text:string):number{return Buffer.from(text,'hex').length;}`,
    node,
  );
  expect(report.diagnostics[0]?.message).toContain('UTF-8 encoding');
});

test('runtime byte counts include the empty input, a surrogate pair and a lone surrogate', () => {
  for (const text of ['', 'A', 'é', '字', '😀', '\ud800']) {
    const bytes = new TextEncoder().encode(text);
    expect(bytes.length).toBe(Buffer.byteLength(text, 'utf8'));
    expect(bytes.length).toBe(Buffer.from(text).length);
    expect(bytes.length).toBeGreaterThanOrEqual(text.length);
    expect(bytes.length).toBeLessThanOrEqual(3 * text.length);
    expect(new TextDecoder().decode(bytes).length).toBeLessThanOrEqual(bytes.length);
  }
});
