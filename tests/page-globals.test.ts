import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithAssumptions } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-page-globals-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function fixture(text: string) {
  const file = join(dir, `case${count++}.ts`);
  writeFileSync(file, text);
  return file;
}
async function check(text: string) {
  const { verified, diagnostics } = await verify([fixture(text)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}

test('a function can be a value beside undefined, null and scalars', async () => {
  const { verified, diagnostics } = await verify([
    fixture(`type G = { (name: string): void; (name: string, n: number): void };
/** @ensures result === x */
export function same(x: G | undefined): G | undefined { return x; }
/** @ensures typeof result === 'function' */
export function first(x: G | undefined, y: G | null): G {
  if (typeof x === 'function') return x;
  if (y != null) return y;
  throw new Error('none');
}
/** @ensures typeof x === 'string' ? result === x : result === '' */
export function text(x: string | G): string { return typeof x === 'string' ? x : ''; }
/** @ensures result === (x ?? y) */
export function either(x: G | undefined, y: G | undefined): G | undefined { return x ?? y; }
/** @ensures typeof result === 'function' */
export function guarded(x: unknown): G { if (typeof x !== 'function') throw new TypeError('x'); return x as G; }
/** @ensures typeof result === 'function' */
export function missing(x: G | undefined): G | undefined { return x; }
/** @ensures result === true */
export function equal(x: G | undefined, y: G | undefined): boolean { return x === y; }
export function cast(x: unknown): G | undefined { return x as G; }
export function any(x: any): G | undefined { return x; }
export function called(x: G | undefined): number { if (x) x('a'); return 1; }
`),
  ]);
  expect(verified).toEqual(['same', 'first', 'text', 'either', 'guarded']);
  expect(diagnostics.map((d) => [d.line, d.message])).toEqual([
    [22, 'Unsupported statement: ExpressionStatement'],
    [16, 'Postcondition failed'],
    [18, 'Postcondition failed'],
    [20, 'Return type invariant failed: Function|undefined'],
    [21, 'Return type invariant failed: Function|undefined'],
  ]);
  expect(diagnostics[1]!.counterexample).toMatchObject({ x: 'undefined' });
});

const gtag = (body: string) => `/// <reference lib="dom" />
export {};
type Gtag = { (command: 'js', date: Date): void; (command: 'event', name: string): void };
declare global { interface Window { dataLayer: unknown[]; gtag?: Gtag } }
function gtag() {}
/**
 * @ensures callable: typeof window === 'undefined' ? result === undefined : typeof result === 'function'
 * @ensures stored: typeof window === 'undefined' || result === window.gtag
 * @ensures kept: typeof window === 'undefined' || old(window.gtag) === undefined || result === old(window.gtag)
 * @ensures made: typeof window === 'undefined' || old(window.gtag) !== undefined || result === gtag
 * @ensures queue: typeof window === 'undefined' || Array.isArray(window.dataLayer)
 * @ensures same: typeof window === 'undefined' || !old(window.dataLayer) || window.dataLayer === old(window.dataLayer)
 */
export function getGtag(): Window['gtag'] | undefined {
  if (typeof window === 'undefined') return undefined;
  ${body}
}`;
const queue = 'window.dataLayer = window.dataLayer || [];';
const store = 'window.gtag ??= gtag as unknown as Gtag;';

test('a helper returns a function from window, or stores one there', async () => {
  expect(await check(gtag(`${queue} ${store} return window.gtag;`))).toEqual({
    verified: ['gtag', 'getGtag'],
    messages: [],
  });
});

test.each([
  ['nothing is stored', `${queue} return window.gtag;`, 'callable'],
  ['undefined is returned', `${queue} ${store} return undefined;`, 'callable'],
  ['another function is returned', `${queue} ${store} return gtag as unknown as Gtag;`, 'stored'],
  ['a function is replaced', `${queue} window.gtag = gtag as unknown as Gtag; return window.gtag;`, 'kept'],
  ['the queue is replaced', `window.dataLayer = []; ${store} return window.gtag;`, 'same'],
  ['there is no queue', `${store} return window.gtag;`, 'queue'],
])('the contract of the helper fails if %s', async (_, body, clause) => {
  const { verified, diagnostics } = await verify([fixture(gtag(body))]);
  expect(verified).toEqual(['gtag']);
  expect(diagnostics.map((d) => [d.message, d.clause])).toEqual([['Postcondition failed', clause]]);
});

const page = `interface W { g?: () => void; n?: number; a?: any; q?: unknown[]; u?: unknown; o?: { x: number }; m?: 'a' | 'b' }
declare const w: W | undefined;
declare const v: W | undefined;
function f(): void {}
`;
const on = (text: string, result = 'void', rest = '') => `${page}
export function test(${rest}): ${result} { if (typeof w === 'undefined') throw new Error('none'); ${text} }`;

test('properties of a declared global are read, tested and written', async () => {
  const { verified, messages } = await check(`${page}
/** @ensures result === undefined || typeof result === 'function' */
export function get(): (() => void) | undefined { return typeof w === 'undefined' ? undefined : w.g; }
/** @ensures typeof w === 'undefined' || (old(w.n) === undefined ? w.n === 5 : Object.is(w.n, old(w.n))) */
export function nullish(): void { if (typeof w !== 'undefined') w.n ??= 5; }
/** @ensures typeof w === 'undefined' || (Object.is(old(w.n), 0) ? w.n === 5 : true)
 * @ensures typeof w === 'undefined' || w.q === old(w.q) */
export function falsy(): void { if (typeof w !== 'undefined') w.n ||= 5; }
/** @ensures typeof w === 'undefined' || old(w.g) !== undefined || w.g === undefined */
export function truthy(): void { if (typeof w !== 'undefined') w.g &&= f; }
/** @requires typeof w !== 'undefined' && w.g !== undefined
 * @ensures typeof result === 'function' */
export function required(): unknown { return typeof w === 'undefined' ? 0 : w.g; }
/** @ensures typeof w === 'undefined' ? result === 0 : result === 1 */
export function there(): number { return typeof w === 'undefined' ? 0 : 1; }`);
  expect(messages).toEqual([]);
  expect(verified).toEqual(['f', 'get', 'nullish', 'falsy', 'truthy', 'required', 'there']);
});

test.each([
  ['a value of type any is no function', on('return w.a;', '(() => void) | undefined'), 'Return type invariant failed'],
  ['a stored value has the declared type', on('w.g = w.a;'), 'Type invariant failed: Function|undefined'],
  ['the global can be absent', `${page}export function test(): void { w!.n = 1; }`, 'w can be undefined'],
  [
    'the absence is not tested',
    `/// <reference lib="dom" />
export {};
declare global { interface Window { n?: number } }
export function test(): void { window.n = 1; }`,
    'window can be undefined',
  ],
  ['delete', on('delete w.g;'), 'delete is unsupported'],
  ['an alias', on('const x = w; x.n = 1; w.n = 2;'), 'w can appear here only in'],
  ['two globals', on("if (typeof v !== 'undefined') v.n = 1; w.n = 2;"), 'w and v can be the same object'],
  ['an object parameter', on('w.n = 1; return o.n;', 'number', 'o: { n: number }'), 'could be w itself'],
  ['a call of a function', on('w.n = 1; f();'), 'can run other code'],
  ['a call of a property', on('w.g?.(); w.n = 1;'), 'Unsupported statement'],
  ['a conversion that runs code', on('w.n = 1; return String(w.u);', 'string'), 'can run other code'],
  [
    'a conversion that runs code in an arrow function without statements',
    `${page}export const test = (): string => typeof w === 'undefined' ? '' : String(w.u);`,
    'can run other code',
  ],
  ['a read of nothing', on('return w?.n;', 'number | undefined'), '?. throws where w is absent'],
  ['an object in a property', on('return w.o === undefined;', 'boolean'), 'The type of w.o is unsupported'],
  ['a literal type', on("w.m = x as 'a';", 'void', 'x: string'), 'can be something other than "a"'],
  ['an array in a loop', on('for (let i = 0; i < 3; i++) w.q = [];'), 'Create the array before the loop'],
  ['an inner function', on('const h = () => w!.n; w.n = 1;'), 'before the inner function'],
  ['a compound assignment', on('w.n = 1; w.n += 1;'), 'Assign w.n only as w.x = value'],
  [
    'the global itself',
    `${page.replace('n?: number', 'n?: number; w?: number')}
export function test(): void { if (typeof w !== 'undefined') w.w = undefined; }`,
    'or the object itself',
  ],
  [
    'an async function',
    `${page}export async function test(): Promise<void> { if (typeof w !== 'undefined') w.n = 1; }`,
    'other code can change',
  ],
])('rejects %s', async (_, text, message) => {
  const { verified, messages } = await check(text);
  expect(verified).not.toContain('test');
  expect(messages.join('\n')).toContain(message);
});

test('no checked function calls one that uses a global', async () => {
  const { verified, messages } = await check(`${page}
export function get(): number { return typeof w === 'undefined' ? 0 : (w.n ?? 0); }
export function twice(): boolean { return get() === get(); }`);
  expect(verified).toEqual(['f', 'get']);
  expect(messages).toEqual([
    'get uses properties of w, so checked code cannot call it. Pass its result as a parameter',
  ]);
});

test('a write cannot replace a function of a script', async () => {
  const script = `/** @ensures result === 1 */
function foo(): number { return 1; }
/** @ensures result === 1 */
function use(): number { return foo(); }`;
  const module = `/// <reference lib="dom" />
export {};
declare global { interface Window { foo?: () => number } }
export function test(): void { if (typeof window !== 'undefined') window.foo = undefined; }`;
  const { verified, diagnostics } = await verify([fixture(script), fixture(module)]);
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message).join('\n')).toContain('window.foo can be another global');
});

test('window is not told apart from its other names', async () => {
  const { verified, messages } = await check(`/// <reference lib="dom" />
export {};
declare global { interface Window { n?: number } var n: number | undefined }
export function self1(): unknown { if (typeof window === 'undefined') return 0; window.n = 1; return self.n; }
export function global1(): unknown { if (typeof window === 'undefined') return 0; window.n = 1; return globalThis.n; }
export function bare(): unknown { if (typeof window === 'undefined') return 0; window.n = 1; return n; }`);
  expect(verified).toEqual([]);
  expect(messages).toHaveLength(3);
});

test('checked exports test a function that is passed as a value', async () => {
  const { diagnostics, outputs } = await compile(
    [
      fixture(`/** @ensures result === x */
export function same(x: ((name: string) => void) | undefined): ((name: string) => void) | undefined { return x; }`),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  const { javascript } = outputs[0]!;
  const { same } = (await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript))) as {
    same: (x?: unknown) => unknown;
  };
  expect(same(test)).toBe(test);
  expect(same()).toBeUndefined();
  for (const wrong of [null, 1, {}]) expect(() => same(wrong)).toThrow(TypeError);
});

test('checked exports refuse a function that uses a global', async () => {
  const { diagnostics } = await compile(
    [fixture(`${page}export function test(): void { if (typeof w !== 'undefined') w.n = 1; }`)],
    { checkedExports: true },
  );
  expect(diagnostics.map((d) => d.message)).toEqual(['Checked exports cannot use properties of w']);
});

const forwarded = gtag(`${queue} ${store} return window.gtag;`)
  .replace('unknown[]', 'any[]')
  .replace(
    'function gtag() {}',
    `/**
 * @ensures window.dataLayer === old(window.dataLayer)
 * @ensures window.dataLayer.length === old(window.dataLayer.length) + 1
 * @ensures window.dataLayer[old(window.dataLayer.length)] === arguments
 * @ensures window.dataLayer[old(window.dataLayer.length)].length === arguments.length
 * @ensures Object.is(window.dataLayer[old(window.dataLayer.length)][1], arguments[1])
 */
function gtag() { window.dataLayer.push(arguments); }`,
  );
test('a strict page forwarder appends the native arguments to the existing queue', async () => {
  const report = await verifyWithAssumptions([fixture(forwarded)], { proofLevels: true });
  expect(report.verified).toEqual(['gtag', 'getGtag']);
  expect(report.assumptions).toMatchObject([
    { name: 'gtag', nativeQueuePush: 'window.dataLayer' },
    { name: 'getGtag', globalObjects: ['window'] },
  ]);
  expect(report.proofLevels).toMatchObject([
    { name: 'gtag', level: 'conditional', reasons: expect.arrayContaining(['window.dataLayer uses native push']) },
    { name: 'getGtag', level: 'conditional', reasons: [expect.stringContaining('properties of window')] },
  ]);
});

test('a native event escapes once, with all actual arguments in order', async () => {
  const source = gtag(`${queue} ${store} return window.gtag;`).replace(
    'function gtag() {}',
    'function gtag() { window.dataLayer.push(arguments); }',
  );
  expect(await check(source)).toEqual({ verified: ['gtag', 'getGtag'], messages: [] });
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const dataLayer: unknown[] = ['previous'];
  const get = new Function('window', 'exports', js + ';return getGtag;')({ dataLayer }, {});
  const payload = {};
  get()('event', 'open', payload);
  expect(dataLayer).toHaveLength(2);
  expect(dataLayer[0]).toBe('previous');
  const event = dataLayer[1] as IArguments;
  expect(Object.prototype.toString.call(event)).toBe('[object Arguments]');
  expect(Array.from(event)).toEqual(['event', 'open', payload]);
  expect(event[2]).toBe(payload);
});
test.each([
  ['extra push', forwarded.replace('+ 1', '+ 2')],
  ['wrong order', forwarded.replace('arguments[1]', 'arguments[0]')],
  ['fixed arity', forwarded.replace('=== arguments.length', '=== 2')],
])('a strict page forwarder refutes %s', async (_, source) => {
  expect((await check(source)).messages).toContain('Postcondition failed');
});
test.each([
  'const args = arguments; window.dataLayer.push(args);',
  'arguments[0] = 42; window.dataLayer.push(arguments);',
  'window.dataLayer.push(arguments, arguments);',
  'window.dataLayer.push(arguments); window.dataLayer.push(arguments);',
  'window.dataLayer?.push(arguments);',
])('rejects an unsupported forwarding body %s', async (body) => {
  expect((await check(forwarded.replace('window.dataLayer.push(arguments);', body))).verified).not.toContain('gtag');
});
test('rejects a replaced queue push', async () => {
  expect((await check(forwarded + '\nwindow.dataLayer.push = () => 0;')).verified).not.toContain('gtag');
});
