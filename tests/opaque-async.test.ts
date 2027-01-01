import { afterAll, expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'vs-opaque-async-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(body: string) {
  const path = join(dir, 'array' + ++id + '.ts');
  writeFileSync(path, body);
  return verify([path], { compilerOptions: { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], types: [] } });
}

const signal = `/** @ensures result === name */
export async function load(name: string, signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw new Error('stopped');
  return name;
}
`;
const callback = `/** @ensures result === name */
export async function load(name: string, wait: (name: string) => Promise<void>): Promise<string> {
  await wait(name);
  return name;
}
`;
const union = `/** @ensures result === name */
export async function save(name: string, content: string | Uint8Array): Promise<string> {
  return name;
}
`;
test.each([
  [signal, 'load'],
  [callback, 'load'],
  [union, 'save'],
] as const)('checks async input %#', async (source, name) => {
  expect(await check(source)).toMatchObject({ verified: [name], diagnostics: [] });
  expect((await check(source.replace('result === name', 'result !== name'))).diagnostics).toMatchObject([
    { line: 1, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});

test('a second signal read can change', async () => {
  const source = signal.replace('return name;', "if (signal.aborted) return 'changed';return name;");
  expect((await check(source)).diagnostics).toMatchObject([
    { line: 1, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});
test('an awaited callback can transfer control to catch', async () => {
  const source = callback.replace('await wait(name);', "try {await wait(name);} catch {return 'failed';}");
  expect((await check(source)).diagnostics).toMatchObject([
    { line: 1, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});
test.each([
  callback.replace('await wait(name);', 'wait(name);'),
  callback.replace('await wait(name);', 'const run = wait; await run(name);'),
  signal.replace('signal.aborted', 'signal.reason'),
  union.replace('return name;', 'if (content.length === 0) return name;return name;'),
])('refuses unmodeled observations %#', async (source) => {
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('Other code can run while an async function waits');
});
test('a checked caller cannot assume a callback has no effects', async () => {
  const source =
    callback +
    `
declare function waiting(s:string):Promise<void>;
/** @ensures result === 'x' */
export async function caller():Promise<string> {return await load('x',waiting);}`;
  const report = await check(source);
  expect(report.verified).toEqual(['load']);
  expect(report.diagnostics[0]?.message).toMatch(/opaque input/);
});
