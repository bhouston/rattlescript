import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { analyze } from '../packages/core/src/pipeline.js';
import type { Fn } from '../packages/ir/src/ir.js';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-array-reads-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let nextFile = 0;
function save(source: string) {
  const file = join(root, `m${nextFile++}.ts`);
  writeFileSync(file, source);
  return file;
}

const check = (source: string) => verify([save(source)]);

test('an optional field read uses the fallback for a missing record', async () => {
  const count = (fallback: number) => `/** @ensures implies(items.length === 0, result === 0) */
export function count(items: readonly { value: number }[]) { return items[0]?.value ?? ${fallback} }`;
  expect(await check(count(0))).toEqual({ verified: ['count'], diagnostics: [] });
  expect((await check(count(1))).diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test('a present capture with positive minimum width has a first character', async () => {
  const read = (
    pattern: string,
    guard = 'match[1] !== undefined &&',
  ) => `/** @ensures result === false || text.length > 0 */
export function firstIsA(text: string): boolean {
  const match = text.match(/${pattern}/);
  return match !== null && ${guard} match[1][0] === 'a';
}`;
  expect(await check(read('^(a+)'))).toEqual({ verified: ['firstIsA'], diagnostics: [] });
  expect((await check(read('^(a*)'))).diagnostics.map((d) => d.message)).toContain('String index out of bounds');
  expect((await check(read('^(a)?', ''))).diagnostics.map((d) => d.message)).toContain('This group may be undefined');
});

test('a match at its minimum width can consume the whole input', async () => {
  const normalize = (input: string) => String.raw`/** @ensures text !== '${input}' || result === '\n' */
export function normalize(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}`;
  expect(await check(normalize('\\r'))).toEqual({ verified: ['normalize'], diagnostics: [] });
  expect((await check(normalize('\\rX'))).diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

const attach = `interface Effect {
  (value: string): void;
  test?: (value: string) => boolean;
}
export function attach(effect: Effect): void {
  effect.test = (value) => value !== '';
}`;
const hasLetter = `/** @ensures empty: implies(text === '', !result) */
export const hasLetter = (text: string): boolean => /[a-z]/.test(text);`;
test('a callable parameter with its own test property does not patch RegExp.prototype', async () => {
  expect((await check(attach + '\n' + hasLetter)).verified).toEqual(['hasLetter']);
  expect((await verify([save(attach), save(hasLetter)])).verified).toEqual(['hasLetter']);
});

test.each([
  'RegExp.prototype.test = () => true;',
  attach + '\nattach(RegExp.prototype as any);',
  'export function attach(effect: any) { effect.test = () => true; }',
])('still refuses a possible prototype write in %s', async (source) => {
  expect((await check(source + '\n' + hasLetter)).verified).not.toContain('hasLetter');
});

const router = `interface Router { name: string; match(path: string): boolean }
export function match(this: Router, path: string): boolean {
  this.match = (p) => p === '/';
  return path === '/';
}`;
const hasDrive = `/** @ensures none: implies(path === '', !result) */
export const hasDrive = (path: string): boolean => path.match(/^([A-Za-z]):/) !== null;`;
test('an object that no text can be has a match of its own', async () => {
  expect((await verify([save(router), save(hasDrive)])).verified).toEqual(['hasDrive']);
  expect((await check(hasDrive.replace('!result', 'result'))).verified).toEqual([]);
});

test.each([
  'String.prototype.match = () => null;',
  `${router}\nmatch.call(String.prototype as any, '/');`,
  `${router}\nmatch.call(Object.getPrototypeOf(''), '/');`,
  `${router}\nmatch.call(''.constructor.prototype, '/');`,
  router.replace('this: Router', 'this: any'),
  router.replace('this.match', '(this as any).match'),
  router.replace('name: string; match(path: string): boolean', 'match(path: string): unknown'),
  router.replace('this: Router', 'this: Router | String'),
  'export function set<T>(to: T): void { Object.assign(to, { match: () => null }); }',
])('still refuses a possible write to the match of a text in %s', async (source) => {
  const report = await verify([save(source), save(hasDrive)]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map(({ message }) => message).join()).toContain('match may be replaced by code');
});

test('a skipped sum retains its entry value only when the array is empty', async () => {
  const sum = (
    name: string,
    condition: string,
    result: string,
  ) => `/** @ensures implies(xs.length === ${condition}, !result) */
export function ${name}(xs: readonly number[]): boolean {
  let sum = 0
  for (let i = 0; i < xs.length; i++) sum += xs[i]!
  return ${result}
}`;
  const report = await check(
    [
      sum('nearOne', '0', 'Math.abs(sum - 1) <= 0.5'),
      sum('isOne', '0', 'sum === 1'),
      sum('wrong', '1', 'sum === 1'),
    ].join('\n'),
  );
  expect(report.verified).toEqual(['nearOne', 'isOne']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

// In a loop over headings, tying the second capture's presence to its text exhausts the
// solver budget on an invariant about line numbers. Check the lowering directly (#3152).
test('only the indexed capture of a heading needs a nonempty substring', async () => {
  const file = save(String.raw`/** @ensures result === '' || line.length > 0 */
export function heading(line: string): string {
  const match = line.match(/^(#{1,6})\s+(.+)/);
  if (!match || match[1] === undefined) return '';
  return match[1][0] === '#' ? (match[2] ?? '').trim() : '';
}`);
  const verifiedFunctions: Fn[] = [];
  const report = await analyze([file], false, {}, { verifiedFunctions });
  expect(report.diagnostics).toEqual([]);
  const flags = verifiedFunctions[0]!.body.filter((stmt) => stmt.kind === 'const' && stmt.name.includes('#there'));
  expect(flags).toMatchObject([
    { expr: { kind: 'binary', op: '!==' } },
    { expr: { kind: 'external', spec: { sort: 'boolean' } } },
  ]);
});
