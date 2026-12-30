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
