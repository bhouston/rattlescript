import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-identity-map-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function check(source: string, js = false, isolated = false) {
  const file = join(dir, 'copy' + count++ + (js ? '.js' : '.ts'));
  writeFileSync(file, source);
  return verify([file], { isolated });
}
const copy = `type Node = { readonly a: number };

/** @ensures copies.has(value) || result === value */
export function copyOf(value: Node, copies: ReadonlyMap<Node, Node>): Node {
  return copies.get(value) ?? value;
}`;
test.each(['ReadonlyMap', 'Map', 'WeakMap'])('lookup by identity in %s', async (map) => {
  const code = copy.replace('ReadonlyMap', map);
  expect(await check(code)).toMatchObject({ diagnostics: [], verified: ['copyOf'] });
  expect((await check(code.replace('copies.has(value) || ', ''))).diagnostics[0]?.message).toContain(
    'Postcondition failed',
  );
});
test.each([false, true])('JS object in isolated mode %j', async (isolated) => {
  const code = `/** @param {object} value
 * @param {WeakMap<object,object>} copies
 * @returns {object}
 * @ensures copies.has(value) || result === value */
export function copyOf(value, copies) {
  return copies.get(value) ?? value;
}`;
  expect(await check(code, true, isolated)).toMatchObject({ diagnostics: [], verified: ['copyOf'] });
});

test('equal fields need not denote one key', async () => {
  const code = `type Node = {readonly a: number};
 /** @requires left.a === right.a
  * @ensures result === copies.has(right) */
 export function same(left: Node, right: Node, copies: ReadonlyMap<Node,Node>): boolean {
   return copies.has(left);
 }`;
  expect((await check(code)).diagnostics[0]?.message).toContain('Postcondition failed');
  expect((await check(code.replace('left.a === right.a', 'left === right'))).diagnostics).toEqual([]);
});

test('read an entry or undefined', async () => {
  const code = `type Node = {readonly a: number};
 /** @ensures copies.has(value) || result === undefined */
 export function find(value: Node, copies: WeakMap<Node,Node>): Node | undefined {
  return copies.get(value);
 }`;
  expect((await check(code)).diagnostics).toEqual([]);
});

test.each(['copies.delete(value);', 'copies.set(value,value);', 'const other = copies;'])(
  'reject an unsupported map use %s',
  async (usage) => {
    const report = await check(copy.replace('ReadonlyMap', 'Map').replace('return copies', usage + ' return copies'));
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]?.message).toContain('only has and get');
  },
);

test('the same key gives the same value', async () => {
  const code = `type Node = {readonly a: number};
 /** @ensures !copies.has(value) || result === copies.get(value)! */
 export function lookup(copies: Map<Node,Node>, value: Node): Node {
  return copies.has(value) ? copies.get(value)! : value;
 }`;
  expect((await check(code)).diagnostics).toEqual([]);
  expect(
    (await check(code.replace('copies.has(value) ? copies.get(value)! : value', 'copies.get(value)!'))).diagnostics[0]
      ?.message,
  ).toContain('key may be missing');
});

test('a private WeakSet only remembers a required Map argument', async () => {
  const code = `const seen=new WeakSet<ReadonlyMap<string, number>>();
/** @ensures target: result === sizes.size */
export function remember(sizes:ReadonlyMap<string, number>):number {
  seen.add(sizes);
  return sizes.size;
}`;
  expect(await check(code)).toMatchObject({ verified: ['remember'], diagnostics: [] });
  expect((await check(code.replace('===', '!=='))).diagnostics).toMatchObject([
    { clause: 'target', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  const wrong = code.replace('seen.add(sizes)', 'seen.add(1 as any)');
  expect((await check(wrong)).diagnostics[0]?.message).toContain('module constant');
  for (const variant of [
    'export ' + code,
    code + '\nexport {seen};',
    code + '\nconst read = (k: Map<string, number>) => seen.has(k);',
    code.replace('seen.add(sizes);', 'seen.add(sizes); seen.delete(sizes);'),
  ]) {
    expect((await check(variant)).diagnostics[0]?.message).toContain('module constant');
  }
});
