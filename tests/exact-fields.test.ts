import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithEvidence } from '../packages/core/src/verify.js';
import { dom } from './platforms.js';

const root = mkdtempSync(join(tmpdir(), 'exact-fields-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function source(name: string, body: string) {
  const file = join(root, name + '.ts');
  writeFileSync(file, body);
  return file;
}
const options = { compilerOptions: dom };
const pick = (claim: string) => `/** @ensures ${claim} */
export function pick(gl: WebGLRenderingContext): number { return gl.TRIANGLES; }`;

test('a field with one possible value has exactly that value', async () => {
  expect((await verify([source('right', pick('result === 4'))], options)).verified).toEqual(['pick']);
  const wrong = await verify([source('wrong', pick('result === 5'))], options);
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics[0]!.message).toBe('Postcondition failed');
  // The model lists the values that can vary, not the constants.
  expect(wrong.diagnostics[0]!.counterexample).toHaveProperty(['gl.drawingBufferWidth']);
  expect(wrong.diagnostics[0]!.counterexample).not.toHaveProperty(['gl.TRIANGLES']);
});

test('constants keep their value across a call', async () => {
  const caller = (claim: string) => `/** @requires mode === 4 */
function draw(mode: number): number { return mode; }
export function run(gl: WebGLRenderingContext): number { return draw(${claim}); }`;
  expect((await verify([source('call', caller('gl.TRIANGLES'))], options)).verified).toContain('run');
  expect((await verify([source('miscall', caller('gl.LINES'))], options)).verified).not.toContain('run');
});

test('evidence still names the constant a proof relies on', async () => {
  const report = await verifyWithEvidence([source('evidence', pick('result === 4'))], options);
  expect(report.verified).toEqual(['pick']);
  expect(JSON.stringify(report.evidence)).toContain('gl.TRIANGLES');
});
