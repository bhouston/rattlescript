import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-returned-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function save(body: string, result: string, claim: string) {
  const file = join(root, `m${count++}.ts`);
  writeFileSync(
    file,
    `interface P { readonly x: bigint }
  /** @ensures ${claim} */
  export function f(p: P, q:P, b:boolean): ${result} { ${body} }`,
  );
  return file;
}

test.each([
  ['P', 'return p;', 'result === p'],
  ['P | null', 'if (!b) return null; return p;', '(p === result) === b'],
  ['P | null', 'return b ? p : null;', 'b === (result === p)'],
  ['P | undefined', 'if(b) return p; return undefined;', 'b === (p === result)'],
  ['P | null | undefined', 'if(b) return p; return q.x > 1n ? null : undefined;', '!b === (p !== result)'],
])('identity of a direct parameter return for %s', async (result, body, claim) => {
  const file = save(body, result, claim);
  expect((await verify([file])).diagnostics).toEqual([]);
  expect((await verify([save(body, result, `!(${claim})`)])).verified).toEqual([]);
  const { outputs, diagnostics } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { f } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  const p = { x: 1n };
  expect(f(p, { x: 1n }, true)).toBe(p);
  expect(f(p, { x: 1n }, false) === p).toBe(result === 'P');
});

test.each([
  'p = q; return p;',
  'if (b) {const p=q; return p;} return p;',
  'try { return p; } finally { return q; }',
  'if (b) return q; return p;',
  'return {x:p.x};',
])('does not infer identity for %s', async (body) => {
  expect((await verify([save(body, 'P', 'result === p')])).verified).toEqual([]);
});

test('a different parameter can be a distinct object with the same fields', async () => {
  expect((await verify([save('return p;', 'P', 'result === q')])).verified).toEqual([]);
  expect((await verify([save('return p;', 'P', 'result !== q')])).verified).toEqual([]);
});

// Recharts zoom
const zoom = (claim: string, more = '') => `type V = { startRatio: number; endRatio: number };
/** @ensures result.startRatio === 0 && result.endRatio === 1 */
function clamp(v: V): { readonly startRatio: number; readonly endRatio: number } { return { startRatio: 0, endRatio: 1 }; }
/** @ensures ${claim} */
export function zoom(v: V, factor: number): V {
  if (!Number.isFinite(factor) || factor <= 0) return v;
  return clamp({ startRatio: 0, endRatio: 1 });
}
${more}`;
async function run(code: string) {
  const file = join(root, `m${count++}.ts`);
  writeFileSync(file, code);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const input = 'Object.is(result.startRatio, v.startRatio) && Object.is(result.endRatio, v.endRatio)';

test.each([
  [`implies(!Number.isFinite(factor) || factor <= 0, ${input})`, input],
  ['implies(factor === 0 || factor === -1, Object.is(result.endRatio, v.endRatio))', 'result.endRatio === 1'],
  [
    'implies(Number.isNaN(factor) || factor === Infinity, Object.is(result.endRatio, v.endRatio))',
    'result.startRatio === 0',
  ],
  [
    'implies(factor > 0 && factor < 9, result.startRatio === 0 && result.endRatio === 1)',
    'implies(factor > 0, result.endRatio === 1)',
  ],
])('returns a parameter or the fields of a call: %s', async (right, wrong) => {
  expect(await run(zoom(right))).toEqual({ verified: ['clamp', 'zoom'], messages: [] });
  expect(await run(zoom(wrong))).toEqual({ verified: ['clamp'], messages: ['Postcondition failed'] });
});

test('a caller cannot write to a result that can be its argument', async () => {
  const caller = `/** @ensures result === 1 */
export function f(): number { const v: V = { startRatio: 1, endRatio: 2 }; const r = zoom(v, 0); r.startRatio = 5; return v.startRatio; }`;
  const { verified, messages } = await run(zoom('true', caller));
  expect(verified).toEqual(['clamp', 'zoom']);
  expect(messages).toEqual([
    expect.stringContaining('r.startRatio is changed here, but a checked function can only read it'),
  ]);
});
