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
