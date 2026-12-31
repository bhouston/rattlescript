import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const direct = `
interface Fill { readonly color?: string }
/** @ensures color: true */
export function read(text: string): Fill { return text === '' ? {} : { color: text }; }
/** @ensures target: implies(text === '', !result) */
export function hasColor(text: string): boolean {
  return read(text).color != null;
}`;
const nested = `
interface Range { readonly start: number; readonly end: number }
/** @ensures start: Object.is(result.start, range.end) */
function flip(range: Range): Range { return { start: range.end, end: range.start }; }
/** @ensures target: Object.is(result.x.start, x.end) */
export function flipBoth(x: Range, y: Range): { readonly x: Range; readonly y: Range } {
  return { x: flip(x), y: flip(y) };
}`;
test('read a field directly', async () => {
  await expectProofPair({
    source: direct,
    property: "implies(text === '', !result)",
    replacement: "implies(text === '', result)",
    name: 'hasColor',
    witness: { text: '""' },
  });
});
test('two nested calls', async () => {
  await expectProofPair({
    source: nested,
    property: 'Object.is(result.x.start, x.end)',
    replacement: '!Object.is(result.x.start, x.end)',
    name: 'flipBoth',
    witness: {},
  });
});

async function check(source: string) {
  const dir = mkdtempSync(join(tmpdir(), 'record-calls-'));
  try {
    const file = join(dir, 'sample.ts');
    writeFileSync(file, source);
    return await verify([file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('an unread result still checks its call precondition', async () => {
  const report = await check(
    nested
      .replace('/** @ensures start:', '/**\n * @requires range.end === 1\n * @ensures start:')
      .replace('/** @ensures target:', '/**\n * @requires x.end === 1 && y.end === 2\n * @ensures target:'),
  );
  expect(report.diagnostics).toMatchObject([{ message: expect.stringMatching(/Precondition/) }]);
});
test('a later call cannot justify an earlier precondition', async () => {
  const report = await check(
    `
/**
 * @requires text !== ''
 * @ensures result === text
 */
function first(text:string):string {return text;}
` + direct.replace('read(text).color != null', 'first(text) === read(text).color'),
  );
  expect(report.diagnostics).toMatchObject([{ message: expect.stringMatching(/JavaScript evaluates/) }]);
});
test('a guarded call is not moved out of its branch', async () => {
  const report = await check(direct.replace('read(text).color != null', "text !== '' && read(text).color != null"));
  expect(report.diagnostics).toMatchObject([{ message: expect.stringMatching(/Bind a call that returns an object/) }]);
});
