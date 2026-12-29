import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-void-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(source: string, options: Options = {}, ext = 'ts') {
  const path = join(dir, `void${++id}.${ext}`);
  writeFileSync(path, (ext === 'ts' ? "import type { int } from '@verifyscript/core';\n" : '') + source);
  const { verified, diagnostics } = await verify([path], options);
  return { verified, diagnostics, messages: diagnostics.map((d) => d.message) };
}

const absent = (ensures: string, test: string) => `/**
 * @param {unknown} value
 * @returns {boolean}
 * @ensures ${ensures}
 */
export function absent(value) {
  return ${test};
}`;
const isolated = (ensures: string, test: string) => check(absent(ensures, test), { isolated: true }, 'js');

test.each(['value === void 0', 'void 0 === value', 'value === (void (0))'])(
  'an isolated check of an unknown value: %s',
  async (test) => {
    expect(await isolated('result === (value === undefined)', test)).toMatchObject({
      verified: ['absent'],
      messages: [],
    });
    expect(await isolated('result === (value !== undefined)', test)).toMatchObject({
      verified: [],
      diagnostics: [{ line: 4, message: 'Postcondition failed', counterexample: expect.anything() }],
    });
  },
);

test.each([
  ['x?: int', 'int', 'if (x === void 0) return 0; return x;', 'result === (x === undefined ? 0 : x)'],
  ['x?: int', 'int', 'return x === undefined ? 0 : x;', 'result === (x === void 0 ? 0 : x)'],
  ['x?: int', 'int | undefined', 'let y: int | undefined = void 0; return y;', 'result === undefined'],
  [
    'x: int | undefined',
    'int',
    'switch (x) { case void 0: return 1; default: return 2; }',
    'result === (x === undefined ? 1 : 2)',
  ],
  ['x: int', 'int', 'return g(void 0);', 'result === 5'],
  ['o?: { readonly n: int }', 'int', 'return o === void 0 ? 0 : o.n;', 'result === (o === undefined ? 0 : o.n)'],
  [
    'xs?: readonly int[]',
    'int',
    'return xs === void 0 ? 0 : xs.length;',
    'result === (xs === undefined ? 0 : xs.length)',
  ],
  ['xs: readonly int[]', 'boolean', 'return xs[0] === void 0;', 'result === (xs.length === 0)'],
  // Unlike the name, `void 0` cannot be shadowed.
  ['undefined: int', 'boolean', 'return undefined !== void 0;', 'result'],
])('void 0 is undefined: (%s): %s with %s', async (params, returns, body, ensures) => {
  const source = (claim: string) =>
    `/** @ensures result === x */\nfunction g(x: int = 5): int { return x; }\n` +
    `/** @ensures ${claim} */\nexport function f(${params}): ${returns} { ${body} }\n`;
  expect(await check(source(ensures))).toMatchObject({ verified: ['g', 'f'], messages: [] });
  expect(await check(source(`!(${ensures})`))).toMatchObject({ verified: ['g'], messages: ['Postcondition failed'] });
});

test('void 0 in a class method', async () => {
  const source = (value: number) => `export class C {
  constructor() {
    /** @type {number|undefined} */
    this.a = undefined;
  }
  /**
   * @returns {boolean}
   * @ensures result === (this.a === undefined)
   */
  unset() {
    return this.a === void 0;
  }
  /**
   * @returns {void}
   * @ensures this.a === undefined
   */
  clear() {
    this.a = void 0;
  }
  /**
   * @param {number} [x]
   * @returns {number}
   * @ensures result === (x === undefined || x !== x ? 2 : x)
   */
  or(x) {
    return x === void 0 || x !== x ? 2 : x;
  }
  /**
   * @returns {number}
   * @ensures result === ${value}
   */
  two() {
    return this.or(void 0);
  }
}`;
  expect(await check(source(2), {}, 'js')).toMatchObject({
    verified: ['C.unset', 'C.clear', 'C.or', 'C.two'],
    messages: [],
  });
  expect(await check(source(3), {}, 'js')).toMatchObject({
    verified: ['C.unset', 'C.clear', 'C.or'],
    messages: ['Postcondition failed'],
  });
});

test('void 0 for a missing object', async () => {
  const source = (claim: string) => `interface Item { readonly id: int }
/** @ensures ${claim} */
export function first(xs: readonly Item[], skip: boolean): Item | undefined {
  if (skip) return void 0;
  let best: Item | undefined = void 0;
  for (const x of xs) if (x.id === 1) best = x;
  return best;
}`;
  expect(await check(source('result === undefined || !skip'))).toMatchObject({ verified: ['first'], messages: [] });
  expect(await check(source('result !== undefined || !skip'))).toMatchObject({
    verified: [],
    diagnostics: [{ message: expect.stringMatching(/^Postcondition failed/), counterexample: { skip: 'true' } }],
  });
});

test('a constructor helper that returns if a field is unset', async () => {
  const source = (value: number) => `export class Emitter {
  /** @ensures true */
  emit() {
    if (this._names === void 0) return;
    this._names = undefined;
  }
}
export class Group extends Emitter {
  constructor() {
    super();
    /** @type {number} */
    this.count = 0;
    this.emit();
  }
  /**
   * @ensures result === ${value}
   * @returns {number}
   */
  one() { return 1; }
}`;
  expect((await check(source(1), { isolated: true }, 'js')).verified).toContain('Group.one');
  expect((await check(source(2), { isolated: true }, 'js')).messages).toContain('Postcondition failed');
});

test.each([
  'return x === void g();',
  'void g(); return true;',
  'return x === void (x = 1);',
  'return void x === void 0;',
])('void of anything else is rejected: %s', async (body) => {
  const source = `/** @ensures result === 1 */\nfunction g(): int { return 1; }\n/** @ensures true */\nexport function f(x: int): boolean { ${body} }\n`;
  const { verified, messages } = await check(source);
  expect(verified).toEqual(['g']);
  expect(messages).toEqual([expect.stringContaining('void is supported only before a number, as in void 0')]);
});
