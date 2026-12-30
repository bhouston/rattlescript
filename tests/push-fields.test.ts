import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-push-fields-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function run(source: string) {
  const file = join(dir, `case${++id}.ts`);
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file]);
  return { ok: verified.includes('Best.f'), messages: diagnostics.map(({ message }) => message) };
}
const check = (method: string) =>
  run(`interface Item { id: number; score: number }
interface Extra { id: number; name?: string; max: number | null }
export class Best {
  items: Item[] = [];
  extras: Extra[] = [];
  scores: Array<number> = [];
  others: Array<number> = [];
  names: string[] = [];
  /** @ensures this.scores.length === 0 */
  reset(): number { this.scores = []; return 1; }
  ${method}
}`);
const proved = { ok: true, messages: [] };
const refuted = { ok: false, messages: ['Postcondition failed'] };
const grows = (field: string, by: number) => `this.${field}.length === old(this.${field}.length) + ${by}`;

test.each([
  ['a number', 'scores', 1, 'v: number', 'this.scores.push(v);'],
  ['a string', 'names', 1, 'v: string', 'this.names.push(v);'],
  ['an object', 'items', 1, 'item: Item', 'this.items.push(item);'],
  ['two elements', 'items', 2, 'id: number, item: Item', 'this.items.push({ id, score: 1 }, item);'],
  ['an object with empty fields', 'extras', 1, 'id: number', 'this.extras.push({ id, name: undefined, max: null });'],
  ['no element', 'scores', 0, '', 'this.scores.push();'],
  ['one of two', 'names', 1, 'b: boolean', "if (b) this.names.push('a'); else this.names.push('b');"],
  ['a new array', 'scores', 1, '', 'const n = this.scores.length; this.scores.push(n);'],
])('push adds %s', async (_, field, by, params, body) => {
  const text = (count: number) => `/** @requires this.${field}.length < 1000
   * @ensures ${grows(field, count)} */
  f(${params}): void { ${body} }`;
  expect(await check(text(by))).toEqual(proved);
  expect(await check(text(by + 1))).toEqual(refuted);
});

test('two fields can hold one array', async () => {
  const text = (apart: string) => `/** @requires this.scores.length < 9 ${apart}
   * @ensures ${grows('others', 0)} */
  f(): void { this.scores.push(1); }`;
  expect(await check(text(''))).toEqual(refuted);
  expect(await check(text('&& this.scores !== this.others'))).toEqual(proved);
});

test('push keeps the class invariant and the limit of a length', async () => {
  const text = (limit: number) =>
    run(`/** @invariant this.few.length <= 3 */
export class Best {
  few: Array<number>;
  constructor() { this.few = []; }
  /** @requires this.few.length < ${limit}
   * @ensures this.few.length > 0 */
  f(): void { this.few.push(1); }
}`);
  expect(await text(3)).toEqual(proved);
  expect(await text(4)).toEqual({ ok: false, messages: ['Precondition failed calling Best invariant at exit'] });
  expect(await check(`/** @ensures ${grows('names', 1)} */ f(): void { this.names.push('a'); }`)).toEqual({
    ok: false,
    messages: ['Type invariant failed: uint32'],
  });
});

test('push changes the array that the field had before the arguments', async () => {
  const text = (length: number) => `/** @requires this.scores.length < 9
   * @ensures this.scores.length === ${length} */
  f(): void { this.scores.push(this.reset()); }`;
  expect(await check(text(0))).toEqual(proved);
  expect(await check(text(1))).toEqual(refuted);
  class Best {
    scores = [5];
    reset() {
      this.scores = [];
      return 1;
    }
  }
  const best = new Best();
  best.scores.push(best.reset());
  expect(best.scores).toEqual([]);
});

test.each([
  ['the result', 'f(): number { return this.scores.push(1); }', 'as a statement'],
  ['a spread', 'f(): void { this.scores.push(...[1, 2]); }', 'as a statement'],
  ['another method', 'f(): void { this.scores.pop(); }', 'as a statement'],
  ['a read-only array', 'f(xs: readonly number[]): void { this.scores.push(1); }', 'with a readonly array'],
  ['a read of an element', 'f(): void { this.scores.push(this.others[0]); }', ''],
  ['a search', 'f(): void { if (!this.scores.includes(1)) this.scores.push(1); }', ''],
])('push is refused with %s', async (_, method, message) => {
  const { ok, messages } = await check(`/** @requires this.scores.length < 9 && this.others.length === 1
   * @ensures this.scores.length >= 0 */
  ${method}`);
  expect(ok).toBe(false);
  expect(messages).toEqual([expect.stringContaining(message)]);
  expect(messages[0]).not.toContain('failed');
});
