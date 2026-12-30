import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-array-length-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function run(source: string, extension = '.ts', isolated = false) {
  const file = join(dir, `case${++id}${extension}`);
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file], { isolated });
  return { ok: verified.includes('Model.f'), messages: diagnostics.map(({ message }) => message) };
}
const check = (body: string, post: string, params = '') =>
  run(`interface Sized { length: number }
interface Maybe { length: number | null }
class Own { size: number = 0; length: number = 0; }
interface Box { list: number[] }
export class Model {
  weights: number[] = [];
  others: number[] = [];
  items: { id: number }[] = [];
  n: number = 0;
  /** ${params ? '' : '@requires this.weights.length > 0 && this.weights.length < 100'}
   * @ensures ${post} */
  f(${params}): void { ${body} }
}`);
const longer =
  'The new length of the array can be larger than the old one, which leaves holes. Add elements with push instead';
const reads =
  'An element at a constant index is read or written here, and the method changes the length of an array. State a limit of the length in @requires, such as >= 2 instead of === 2';

test.each([
  ['this.weights.length = 0;', 'this.weights.length === 0'],
  ['this.items.length = 0;', 'this.items.length === 0'],
  ['this.weights.length = -0;', 'this.weights.length === 0'],
  ['this.weights.length -= 1;', 'this.weights.length === old(this.weights.length) - 1'],
  ['this.weights.length--;', 'this.weights.length === old(this.weights.length) - 1'],
  ['this.weights.length = this.weights.length;', 'this.weights.length === old(this.weights.length)'],
  ['if (this.weights.length > 3) this.weights.length = 3;', 'this.weights.length <= 3'],
  ['this.weights.length = this.others.length = 0;', 'this.weights.length === 0 && this.others.length === 0'],
])('%s makes no array longer', async (body, post) => {
  expect(await check(body, post)).toEqual({ ok: true, messages: [] });
  expect(await check(body, `!(${post})`)).toEqual({ ok: false, messages: ['Postcondition failed'] });
});

test.each([
  ['this.weights.length = 5;', ''],
  ['this.items.length = 5;', ''],
  ['this.weights.length += 1;', ''],
  ['this.weights.length++;', ''],
  ['++this.weights.length;', ''],
  ['this.weights.length = this.others.length = 0; this.others.length = 1;', ''],
  ['this.others.length = this.weights.length = 5;', ''],
  ['this.n = this.weights.length = 5;', ''],
  ['if (this.weights.length < 5) this.weights.length = 5;', ''],
  ['this.weights.length = 0; this.weights.length = 1;', ''],
  ['this.weights.length = n;', 'n: number'],
  ['const { weights } = this; weights.length = 5;', ''],
  ['const w = this.weights; w.length = 5;', ''],
  ['model.weights.length = 5;', 'model: Model'],
  ['box.list.length = 5;', 'box: Box'],
  // TypeScript lets an array stand for such an object.
  ['sized.length = 5;', 'sized: Sized'],
])('%s with (%s) can make an array longer', async (body, params) => {
  const { ok, messages } = await check(body, 'this.n >= 0 || !(this.n >= 0)', params);
  expect(ok).toBe(false);
  expect(messages).not.toEqual([]);
});

test('the message names the cause', async () => {
  for (const [body, params] of [
    ['this.weights.length = 5;', ''],
    ['this.weights.length++;', ''],
    ['sized.length = 5;', 'sized: Sized'],
  ] as const)
    expect(await check(body, 'true', params)).toEqual({ ok: false, messages: [longer] });
  const { messages } = await check('maybe.length = 5;', 'true', 'maybe: Maybe');
  expect(messages.join()).toContain('The object can be an array, so its length cannot change here');
});

test('an object of a class is no array', async () => {
  expect(await check('own.length = 5;', 'own.length === 5', 'own: Own')).toEqual({ ok: true, messages: [] });
});

test.each([false, true])('JSDoc types, with --isolated: %s', async (isolated) => {
  const text = (length: number) => `export class Model {
  constructor() {
    /** @type {number[]} */
    this.weights = [];
  }
  /** @ensures this.weights.length === ${length} */
  f() { this.weights.length = ${length}; }
}`;
  expect(await run(text(0), '.js', isolated)).toEqual({ ok: true, messages: [] });
  expect(await run(text(5), '.js', isolated)).toEqual({ ok: false, messages: [longer] });
});

test.each([
  ['a stated length', '', 'this.others.length = 0; return this.values[0]!;'],
  ['a variable index', 'i: int', 'this.others.length = 0; return this.values[i]!;'],
  ['a method that calls another one', 'i: int', 'this.reset(); return this.values[i]!;'],
  ['a loop', 'i: int', 'for (let k = 0; k < 2; k++) this.others.length = 0; return this.values[i]!;'],
  ['a loop with a call', 'i: int', 'for (let k = 0; k < 2; k++) this.clear(); return this.values[i]!;'],
  ['a local', 'i: int', 'const a = this.others; a.length = 0; return this.values[i]!;'],
])('an element can be gone where a length changes: %s', async (_, params, body) => {
  const at = params ? 'i' : '0';
  const text = (code: string) => `import type { int } from '@verifyscript/core';
export class Model {
  values: Array<number> = [];
  others: number[] = [];
  clear(): void { this.others.length = 0; }
  reset(): void { this.clear(); }
  /** @requires this.others.length > 1
   * @requires ${params ? 'i >= 0 && i < this.values.length' : 'this.values.length === 2'}
   * @ensures Object.is(result, old(this.values[${at}])) */
  f(${params}): number { ${code} }
}`;
  expect(await run(text(`return this.values[${at}]!;`))).toEqual({ ok: true, messages: [] });
  expect(await run(text(body))).toEqual({ ok: false, messages: [params ? 'Array index out of bounds' : reads] });
});

test.each([false, true])('an element can be gone where a length changes, with --isolated: %s', async (isolated) => {
  const text = (code: string) => `export class Model {
  constructor() {
    /** @type {Array<number>} */
    this.values = [];
    /** @type {number[]} */
    this.others = [];
  }
  /** @requires this.values.length === 2
   * @ensures Object.is(result, old(this.values[0]))
   * @returns {number} */
  f() { ${code} return this.values[0]; }
}`;
  expect(await run(text(''), '.js', isolated)).toEqual({ ok: true, messages: [] });
  expect(await run(text('this.others.length = 0;'), '.js', isolated)).toEqual({ ok: false, messages: [reads] });
});

test.each(['number[]', 'Array<number>'])('two parameters of the type %s can be one array', async (type) => {
  const { messages } = await run(`/** @requires values.length === 2
 * @ensures Object.is(result, values[0]) */
export function f(values: ${type}, others: ${type}): number { others.length = 0; return values[0]!; }`);
  expect(messages).toEqual([expect.stringContaining('Array parameter others is changed here')]);
});
