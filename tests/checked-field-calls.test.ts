import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// TypeScript keeps what a check says about a field after a call. Only a call that can change the field undoes the check.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-checked-field-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function read(lines: string, helpers: string, top = '') {
  const folder = mkdtempSync(join(dir, String(++index)));
  const [store, reader] = ['store.ts', 'reader.ts'].map((name) => join(folder, name));
  writeFileSync(
    store!,
    `${top}
export interface Stack { current: number | null; other: number; label: string }
export interface Frame { shot: number }
export const kept: Stack[] = [];
${helpers}
export function record(stack: Stack, list: number[], frame: Frame): void {
  ${lines}
}`,
  );
  writeFileSync(
    reader!,
    `import type { Frame } from './store.js';
/** @ensures Object.is(result, frame.shot) */
export function shotOf(frame: Frame): number { return frame.shot; }`,
  );
  const { verified, diagnostics } = await verify([store!, reader!]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const push = 'frame.shot = stack.current;';

test.each([
  ['a call before a return', 'if (stack.current === null) { clear(stack); return; }', 'stack.current = null;'],
  [
    'a call before a throw',
    'if (stack.current === null) { clear(stack); throw new Error(); }',
    'stack.current = null;',
  ],
  [
    'a call that only reads',
    'if (stack.current === null) return; clear(stack);',
    'Object.is(stack.current, stack.other);',
  ],
  ['a store in another field', 'if (stack.current === null) return; clear(stack);', "stack.label = '';"],
  [
    'a store in a new object',
    'if (stack.current === null) return; clear(stack);',
    'const copy = { ...stack }; for (const key of Object.keys(copy) as (keyof Stack)[]) copy[key] = null as never;',
  ],
  [
    'a function that calls itself',
    'if (stack.current === null) return; clear(stack);',
    'if (stack.label.length > 3) clear({ ...stack, label: stack.label.slice(1) });',
  ],
])('keeps a check across %s', async (_, lines, body) => {
  const { verified, messages } = await read(`${lines} ${push}`, `function clear(stack: Stack): void { ${body} }`);
  expect(messages.filter((message) => message.startsWith('Field shot'))).toEqual([]);
  expect(verified).toContain('shotOf');
});

const checked = 'if (stack.current === null) return;';
test.each([
  ['stores it', `${checked} clear(stack);`, 'stack.current = null;'],
  ['stores it in a nested call', `${checked} clear(stack);`, 'inner(stack);'],
  ['stores it through an alias', `${checked} clear(stack);`, 'const same = stack; same.current = null;'],
  ['stores it through a saved object', `${checked} clear(stack);`, 'for (const one of kept) one.current = null;'],
  ['deletes it', `${checked} clear(stack);`, 'delete (stack as Partial<Stack>).current;'],
  ['uses a pattern', `${checked} clear(stack);`, '({ a: stack.current } = { a: null });'],
  ['uses a calculated key', `${checked} clear(stack);`, "for (const key of ['current'] as const) stack[key] = null;"],
  ['uses Object.assign', `${checked} clear(stack);`, 'Object.assign(stack, { current: null });'],
  ['uses Reflect.set', `${checked} clear(stack);`, "Reflect.set(stack, 'current', null);"],
  ['runs a callback', `${checked} clear(stack);`, 'hooks.forEach((hook) => hook(stack));'],
  ['passes a function', `${checked} clear(stack);`, 'kept.forEach(inner);'],
  ['runs a setter', `${checked} clear(stack);`, 'new Holder(stack).value = 1;'],
  ['stores it in an object of the module', `${checked} clear(stack);`, 'shared.current = null;'],
  [
    'breaks out of a loop',
    `for (;;) { if (stack.current === null) return; if (stack.label) { clear(stack); break; } }`,
    'stack.current = null;',
  ],
  [
    'continues a loop',
    `if (stack.current === null) return; for (const _ of list) { if (stack.label) { clear(stack); continue; } }`,
    'stack.current = null;',
  ],
  [
    'throws into a catch',
    `${checked} try { if (stack.label) { clear(stack); throw new Error(); } } catch {}`,
    'stack.current = null;',
  ],
])('drops a check if the call %s', async (_, lines, body) => {
  const { verified, messages } = await read(
    `${lines} ${push}`,
    `const hooks: ((stack: Stack) => void)[] = [inner];
const shared: Stack = { current: null, other: 0, label: '' };
kept.push(shared);
function inner(stack: Stack): void { stack.current = null; }
class Holder { constructor(private stack: Stack) {} set value(v: number) { this.stack.current = null; } }
function clear(stack: Stack): void { ${body} }`,
  );
  expect(verified).not.toContain('shotOf');
  expect(messages).toContainEqual(expect.stringContaining('can change it after a check'));
});

test.each([
  ['has no body', 'declare function clear(stack: Stack): void;', 'clear(stack);'],
  [
    'has overloads',
    'function clear(stack: Stack): void; function clear(stack: Stack, n?: number): void { stack.current = null; }',
    'clear(stack);',
  ],
  ['has a default', 'function clear(stack: Stack, n = (stack.current = null)): void {}', 'clear(stack);'],
  [
    'is another function later',
    'let clear = (stack: Stack): void => {}; clear = (s) => { s.current = null; };',
    'clear(stack);',
  ],
  ['is a parameter', 'function run(clear: () => void): void { clear(); }', 'run(() => { stack.current = null; });'],
  [
    'is a generator',
    'function* clear(stack: Stack) { stack.current = null; yield 1; }',
    'for (const _ of clear(stack)) {}',
  ],
  ['waits', 'async function clear(stack: Stack) { stack.current = null; }', 'void clear(stack);'],
])('drops a check if the function %s', async (_, outside, call) => {
  const { verified, messages } = await read(`${checked} ${call} ${push}`, outside);
  expect(verified).not.toContain('shotOf');
  expect(messages).toContainEqual(expect.stringContaining('can change it after a check'));
});

test('drops a check if the call replaces the object that holds the field', async () => {
  const { verified, messages } = await read(
    `let own = stack; const swap = () => { own = kept[0]!; }; if (own.current === null) return; swap(); frame.shot = own.current;`,
    '',
  );
  expect(verified).not.toContain('shotOf');
  expect(messages).toContainEqual(expect.stringContaining('can change it after a check'));
});

// The types of Node.js declare structuredClone themselves, and other functions that can run any code.
const withNode = async (call: string) => {
  const types = join(dir, 'node_modules', '@types', 'node');
  mkdirSync(types, { recursive: true });
  writeFileSync(
    join(types, 'index.d.ts'),
    'declare function structuredClone(value: string): string; declare function emit(value: string): void;',
  );
  return read(
    `${checked} clear(stack); ${push}`,
    `function clear(stack: Stack): void { ${call}; }`,
    '/// <reference types="node" />',
  );
};

test('keeps a check across structuredClone from the types of Node.js', async () => {
  expect((await withNode('structuredClone(stack.label)')).verified).toContain('shotOf');
});

test('drops a check if the call runs another function of Node.js', async () => {
  const { verified, messages } = await withNode('emit(stack.label)');
  expect(verified).not.toContain('shotOf');
  expect(messages).toContainEqual(expect.stringContaining('can change it after a check'));
});
