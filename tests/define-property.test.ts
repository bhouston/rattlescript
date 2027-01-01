import { test, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

async function run(code: string, ext = 'ts') {
  const dir = mkdtempSync(join(tmpdir(), 'vs-descriptor-'));
  try {
    const file = join(dir, 'input.' + ext);
    writeFileSync(file, code);
    return await verify([file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const js = `/**
 * @param {string} name
 * @returns {{ name: string }}
 * @ensures result.name === name
 */
export function create(name) {
  const request = { name: name };
  Object.defineProperty(request, 'secure', { get: () => true });
  return request;
}`;
test('a getter added to a new object leaves its data intact', async () => {
  expect((await run(js, 'js')).verified).toEqual(['create']);
  expect((await run(js.replace('result.name === name', 'result.name !== name'), 'js')).diagnostics).toMatchObject([
    { line: 4, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});
const tsSource = `/** @ensures target: result === (key !== '') */
export function add(query: Record<string, string>, key: string, value: string): boolean {
  Object.defineProperty(query, key, { value, writable: true, enumerable: true, configurable: true });
  return key !== '';
}`;
test('a string descriptor on a write-only dictionary', async () => {
  await expectProofPair({
    source: tsSource,
    name: 'add',
    property: "result === (key !== '')",
    replacement: "result !== (key !== '')",
    witness: {},
  });
});

test.each([
  js.replace('() => true', '() => name'),
  js.replace('get: () => true', 'value: false'),
  js.replace("'secure'", 'name'),
])('rejects a replacement, dynamic name or unsupported descriptor %s', async (text) => {
  const result = await run(text, 'js');
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toContain('Object.defineProperty');
});

test.each([
  tsSource.replace('return key', 'const next = query[key]; return key'),
  tsSource.replace('return key !==', 'return query[key] !=='),
  tsSource.replace('writable: true', 'writable: !!key'),
  tsSource.replace('Object.defineProperty', 'const alias = query; Object.defineProperty'),
])('rejects a dictionary read, alias or dynamic descriptor flag %s', async (text) => {
  expect((await run(text)).verified).toEqual([]);
});

test('the value expression still has to satisfy its precondition', async () => {
  const code =
    `/** @requires s !== ''
 * @ensures result === s */
function text(s: string): string { return s; }
` + tsSource.replace('value, writable', 'value:text(value), writable');
  expect((await run(code)).diagnostics[0]?.message).toContain('Precondition failed calling text');
});

test('a replacement getter cannot preserve an old field', async () => {
  const report = await run(js.replace("'secure'", "'name'"), 'js');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('Field name can be a getter');
});

test('a checked call cannot preserve a dictionary entry across a write', async () => {
  const report = await run(
    tsSource +
      `
/** @ensures result */
export function unchanged(query: Record<string,string>): boolean {
  const before=query.x;
  const changed=add(query,'x','new');
  return query.x===before;
}`,
  );
  expect(report.verified).not.toContain('unchanged');
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
