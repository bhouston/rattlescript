import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// An assertion such as `xs.pop()!` hides a missing element, unless a test shows that there is one.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-taken-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string) {
  const file = join(dir, `${++index}.ts`);
  writeFileSync(file, code);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const queue = (body: string, element = 'number') => `export class Queue {
  private xs: ${element}[] = [];
  private other: ${element}[] = [];
  private last: number = 0;
  put(x: ${element}): void { this.xs.push(x); }
  drop(): void { this.xs = []; }
  get emptied(): boolean { this.xs = []; return true; }
  take(n: number): void { ${body} }
  /** @ensures Object.is(result, this.last) */
  get(): number { return this.last; }
}`;

test.each([
  'if (this.xs.length > 0) this.last = this.xs.pop()!;',
  'if (this.xs.length) { const x = this.xs.shift()!; this.last = x; }',
  'if (n > 0 && this.xs.length >= 1) this.last = this.xs.pop()!;',
  'while (this.xs.length !== 0) this.last = this.xs.pop()!;',
  'if (this.xs.length === 0) return; this.last = this.xs.pop()!;',
  'if (!this.xs.length || n > 0) return; this.last = this.xs.pop()!;',
  'this.last = this.xs.length > 1 ? this.xs.pop()! : 0;',
  'if (this.xs.length > 0 && n * 2 > 1) this.last = this.xs.pop()!;',
])('takes an element after a test: %s', async (body) => {
  expect(await check(queue(body))).toMatchObject({ verified: expect.arrayContaining(['Queue.get']), messages: [] });
});

test.each([
  'this.last = this.xs.pop()!;',
  'if (this.xs.length >= 0) this.last = this.xs.pop()!;',
  'if (this.xs.length === 0) this.last = this.xs.pop()!;',
  'if (this.xs.length > 0 || n > 0) this.last = this.xs.pop()!;',
  'if (this.other.length > 0) this.last = this.xs.pop()!;',
  'if (this.xs.length > 0) { this.drop(); this.last = this.xs.pop()!; }',
  'if (this.xs.length > 0) { this.xs = []; this.last = this.xs.pop()!; }',
  'if (this.xs.length > 0) { this.xs.length = 0; this.last = this.xs.pop()!; }',
  'if (this.xs.length > 0) { this.xs.pop(); this.last = this.xs.pop()!; }',
  'if (this.xs.length > 0) for (let i = 0; i < n; i++) this.last = this.xs.pop()!;',
  'if (this.xs.length > 0 && (this.xs.pop() ?? 0) > 1) this.last = this.xs.pop()!;',
  'if (this.xs.length > 0) [1].forEach(() => { this.last = this.xs.pop()!; });',
  'if (this.xs.length > 0 && this.emptied) this.last = this.xs.pop()!;',
  'if (this.xs.length > 0) queueMicrotask(() => { this.last = this.xs.pop()!; });',
  'const xs = this.xs; if (xs.length > 0) { const xs: number[] = []; this.last = xs.pop()!; }',
  'const o = { valueOf: () => { this.xs = []; return 1; } }; if (this.xs.length > 0 && +o > 0) this.last = this.xs.pop()!;',
  'const o = { toString: () => { this.xs = []; return ""; } }; if (this.xs.length > 0 && `${o}` === "") this.last = this.xs.pop()!;',
  'const o = { valueOf: () => { this.xs = []; return 1; } }; if (this.xs.length > 0 && o < { valueOf: () => n }) this.last = this.xs.pop()!;',
])('does not trust an assertion that can hide a missing element: %s', async (body) => {
  const { verified, messages } = await check(queue(body));
  expect(verified).not.toContain('Queue.get');
  expect(messages).toContainEqual(expect.stringContaining('pop()! hides a possible undefined'));
});

test('a test of the length does not show that an element is defined', async () => {
  const { verified } = await check(
    queue('if (this.xs.length > 0) this.last = this.xs.pop()!;', '(number | undefined)'),
  );
  expect(verified).not.toContain('Queue.get');
});

const editor = (type: string, body: string) => `export class Editor {
  private ring: string[] = [];
  private value: ${type};
  constructor(start: ${type}) { this.value = start; }
  peek(): string | undefined { return this.ring[0]; }
  insert(before: string, count: number): void { ${body} }
  /** @ensures Object.is(result, this.value) */
  get(): ${type} { return this.value; }
}`;

test.each([
  "this.value = before.slice(1) + this.peek()! + 'x';",
  'const start = before.trim(); this.value = start + this.peek()!;',
  'this.value = this.peek()! + (`${count}` + this.peek()!);',
])('a sum with a text is a text: %s', async (body) => {
  expect(await check(editor('string', body))).toMatchObject({
    verified: expect.arrayContaining(['Editor.get']),
    messages: [],
  });
});

test.each([
  ['string', 'this.value = this.peek()!;'],
  ['string', 'this.value = this.peek()! + this.peek()!;'],
  ['string', "this.value = count > 0 ? this.peek()! : 'x' + this.peek()!;"],
  ['string', 'this.value = JSON.stringify(this.ring) + this.peek()!;'],
  ['string', 'let start = before.trim(); start = this.peek()!; this.value = start + this.peek()!;'],
])('a sum without a sure text can be another value: %s = %s', async (type, body) => {
  const { verified, messages } = await check(editor(type, body));
  expect(verified).not.toContain('Editor.get');
  expect(messages).toContainEqual(expect.stringContaining('hides a possible undefined'));
});
