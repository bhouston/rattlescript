import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-optional-parameters-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
async function check(source: string, ext = 'ts') {
  const folder = join(root, String(count++));
  mkdirSync(folder);
  const file = join(folder, 'm.' + ext);
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file], { isolated: ext === 'js' });
  return { verified: verified.toSorted(), messages: diagnostics.map((d) => d.message) };
}

const failed = { verified: [], messages: ['Postcondition failed'] };
const create = 'constructor() { this.x = 0; }';
const cls = (members: string, constructor = create, before = '') =>
  `${before}export class P {\n  x: number;\n  ${constructor}\n${members}\n}\n`;
const get = '/** @ensures Object.is(result, this.x) */\nget1(): number { return this.x; }\n';

describe('a method without a contract', () => {
  test.each([
    ['an object', 'copyTo(out?: P): P { out ||= new P(); out.x = this.x; return out; }'],
    ['an object without a default', 'has(p?: P): boolean { return !!p; }'],
    ['an array', 'sum(xs?: number[]): number { return xs ? xs.length : 0; }'],
    ['a callback', 'each(f?: (x: number) => void): void { f?.(this.x); }'],
    ['a type parameter', 'to<T extends P>(p?: T): T | undefined { return p; }'],
  ])('does not stop its class: %s that can be omitted', async (_, method) => {
    expect(await check(cls(get + method))).toEqual({ verified: ['P.get1'], messages: [] });
  });

  test('still counts for the fields that it changes', async () => {
    const zero = '/** @ensures result === 0 */\nget1(): number { return this.x; }\n';
    expect(await check(cls(zero + 'set1(f?: P): void { this.x = f ? 1 : 2; }'))).toEqual(failed);
  });

  test('still has to keep the class invariant', async () => {
    const source = cls(
      get + 'set1(xs?: number[]): void { this.x = xs ? 1 : -1; }',
      create,
      '/** @invariant this.x >= 0 */\n',
    );
    const { messages } = await check(source);
    expect(messages).toEqual([expect.stringContaining('Cannot check that this member keeps the class invariant')]);
  });

  // Whether the checker can follow the store. A wrong store is an error either way.
  test.each([
    ['a field', true, 'this.x = V;', ''],
    ['an alias of this', true, 'const s = this; s.x = V;', ''],
    ['a setter', false, 'this.v = V;', '/** @requires n >= 0 */\nset v(n: number) { this.x = n; }'],
    ['a calculated key', false, "const k = 'x' as string; (this as any)[k] = V;", ''],
    ['Object.assign', false, 'Object.assign(this, { x: V });', ''],
    ['Object.defineProperty', false, "Object.defineProperty(this, 'x', { value: V });", ''],
    ['a pattern', false, '[this.x] = [V];', ''],
    ['a callback', false, '[V].forEach((n) => { this.x = n; });', ''],
    ['a function that gets this', false, 'put(this, V);', '', 'function put(p: P, n: number) { p.x = n; }\n'],
  ])('is an error if it breaks the invariant through %s', async (_, followed, store, member, before = '') => {
    const source = (value: number, type: string) =>
      cls(
        `${get}set1(n?: ${type}): void { ${store.replace('V', String(value))} }\n${member}`,
        create,
        before + '/** @invariant this.x >= 0 */\n',
      );
    const errors = async (value: number, type = 'number') =>
      (await check(source(value, type))).messages.filter(
        (m) => !m.startsWith('Object parameter') && !m.startsWith('P is a class'),
      );
    expect(await errors(-7)).not.toEqual([]);
    // Without a type that the checker supports, even the right store is an error.
    // A function that stores in a field of the class also stops the use of the invariant.
    const unchecked = await errors(7, 'symbol');
    expect(unchecked).toContainEqual(
      expect.stringContaining('Cannot check that this member keeps the class invariant'),
    );
    if (!before) expect(unchecked).toHaveLength(1);
    if (followed) expect(await errors(7)).toEqual([]);
  });

  test('of a subclass still replaces the one that a method calls', async () => {
    const one =
      'one(p?: P): number { return 1; }\n/** @ensures result === 1 */\ntwo(): number { return this.one(this); }\n';
    const subclass = 'export class Q extends P { one(p?: P): number { return 2; } }';
    const { verified, messages } = await check(cls(one) + subclass);
    expect(verified).toEqual([]);
    expect(messages).toContain('P.one is overridden in Q');
  });

  test('is a reason to reject a method that calls it', async () => {
    const source = cls(
      'sum(xs?: number[]): number { return xs ? xs.length : 0; }\n/** @ensures result === 0 */\nzero(): number { return this.sum(); }',
    );
    const { verified, messages } = await check(source);
    expect(verified).toEqual([]);
    expect(messages).toEqual(['Expected every argument of this.sum']);
  });
});

test('an optional field can be undefined', async () => {
  const optional = (post: string, result: string, type = 'number') =>
    check(`export class P { y?: ${type}; x = 0;\n/** @ensures ${post} */\nm(): boolean { return ${result}; } }`);
  for (const type of ['number', 'string', 'P', 'number[]', '() => void'])
    expect(await optional('result === (this.y === undefined)', 'this.y === undefined', type), type).toEqual({
      verified: ['P.m'],
      messages: [],
    });
  for (const [result, type] of [
    ['this.y !== undefined'],
    ['this.y === undefined'],
    ["typeof this.y === 'number'"],
    ['this.y !== undefined', 'P'],
  ])
    expect((await optional('result', result!, type)).verified, result).toEqual([]);
});

test('an optional field needs a type', async () => {
  const { verified, messages } = await check(`export class P { y? = 1; x = 0;\n${get}}`);
  expect(verified).toEqual([]);
  expect(messages).toEqual(['Declare the type of this optional member']);
});

describe('an object that the body creates if it is omitted', () => {
  const copy = (post: string, start = 'out ||= new P();', type = 'out?: P') =>
    `/** @ensures ${post} */\ncopyTo(${type}): P { ${start} out.x = this.x; return out; }\n`;
  test.each(['||=', '??='])('%s', async (operator) => {
    const start = `out ${operator} new P();`;
    expect(await check(cls(copy('Object.is(result.x, this.x)', start)))).toEqual({
      verified: ['P.copyTo'],
      messages: [],
    });
    // It can also be the receiver or another object.
    expect(await check(cls(copy('result.x === 0', start)))).toEqual(failed);
  });

  test('a caller passes it or omits it', async () => {
    const set = 'one(out?: P): P { out ||= new P(); out.x = 1; return out; }\n';
    const same = '/** @ensures Object.is(this.x, old(this.x)) */\n';
    const source = (call: string) => cls(`${set}${same}m(): number { const p = ${call}; return p.x; }`);
    expect((await check(source('this.one()'))).verified).toEqual(['P.m']);
    expect((await check(source('this.one(undefined)'))).verified).toEqual(['P.m']);
    expect((await check(source('this.one(new P())'))).verified).toEqual(['P.m']);
    expect(await check(source('this.one(this)'))).toEqual(failed);
  });

  test('the constructor can make numbers of its parameters', async () => {
    const source = (constructor: string, before = '') => cls(copy('Object.is(result.x, this.x)'), constructor, before);
    const number = 'constructor(x: string | number = 0) { this.x = Number(x); }';
    expect((await check(source(number))).verified).toEqual(['P.copyTo']);
    const own = 'function Number(x: unknown): number { throw new Error(`${x}`); }\n';
    expect((await check(source(number, own))).verified).toEqual([]);
    const effect = 'constructor(x = 0) { this.x = x; n++; }';
    expect(await check(source(effect, 'let n = 0;\n'))).toEqual({
      verified: [],
      messages: ['Unsupported parameter default'],
    });
  });

  const first = expect.stringContaining('The default of out must be its first use');
  test.each([
    [
      'a contract reads the parameter',
      '/** @ensures out !== undefined */\nm(out?: P): P { out ||= new P(); return out; }',
    ],
    [
      'the body reads it before',
      '/** @ensures result === 1 */\nm(out?: P): number { if (!out) return 2; out ||= new P(); return 1; }',
    ],
    [
      'the default is in a branch',
      '/** @ensures result === 1 */\nm(out?: P): number { if (this.x) out ||= new P(); return 1; }',
    ],
  ])('is unsupported if %s', async (_, method) => {
    expect(await check(cls(method))).toEqual({ verified: [], messages: [first] });
  });

  test('without a default the method tests it', async () => {
    const source = (post: string) => cls(`/** @ensures ${post} */\nm(out?: P): number { return out ? 2 : 1; }`);
    expect((await check(source('result === (out ? 2 : 1)'))).verified).toEqual(['P.m']);
    expect(await check(source('result === 1'))).toEqual(failed);
  });

  test('in JavaScript', async () => {
    const source = (type: string, post: string) => `export class P {
  constructor() { /** @type {number} */ this.x = 0; }
  /** @param {${type}\n   * @returns {P}\n   * @ensures ${post} */
  copyTo(out) { out ||= new P(); out.x = this.x; return out; }
}`;
    for (const type of ['P} [out]', 'P|undefined} out', 'P|null} [out]']) {
      expect((await check(source(type, 'Object.is(result.x, this.x)'), 'js')).verified).toEqual(['P.copyTo']);
      expect(await check(source(type, 'result.x === 1'), 'js')).toEqual(failed);
    }
  });
});

describe('a scalar that can be undefined', () => {
  test.each([
    ['a ?? 1', 'a?: number', 'number', 'a === undefined ? result === 1 : Object.is(result, a)', 'return a ?? 1;'],
    [
      'a comparison',
      'a?: number',
      'number',
      'a === undefined ? result === 5 : result === 1',
      'if (a === undefined) return 5; return 1;',
    ],
    [
      'a conditional',
      'a?: number',
      'number',
      'a === undefined ? result === 5 : result === 1',
      'return a === undefined ? 5 : 1;',
    ],
    [
      'typeof',
      'a?: number',
      'number',
      'a === undefined ? result === 5 : result === 1',
      "return typeof a === 'number' ? 1 : 5;",
    ],
    [
      'a new value',
      'a?: number',
      'number',
      'a === undefined ? result === 4 : Object.is(result, a)',
      'if (a === undefined) a = 4; return a;',
    ],
    ['a flag', 'a?: boolean', 'number', 'a === true ? result === 1 : result === 2', 'return a ? 1 : 2;'],
    ['a string', 'a?: string', 'string', "a === undefined ? result === 'z' : result === a", "return a ?? 'z';"],
    [
      'a type with undefined',
      'a: number | undefined',
      'number',
      'a === undefined ? result === 1 : Object.is(result, a)',
      'return a ?? 1;',
    ],
    [
      'a field in its place',
      'a?: number',
      'number',
      'a === undefined ? Object.is(result, this.x) : Object.is(result, a)',
      'return a ?? this.x;',
    ],
  ])('%s', async (_, parameter, result, post, body) => {
    const source = (ensures: string) => cls(`/** @ensures ${ensures} */\nm(${parameter}): ${result} { ${body} }`);
    expect(await check(source(post))).toEqual({ verified: ['P.m'], messages: [] });
    // The other case of the parameter.
    expect(await check(source(`a !== undefined || !(${post})`))).toEqual(failed);
    expect(await check(source(`a === undefined || !(${post})`))).toEqual(failed);
  });

  test('a caller passes it, omits it or passes its own', async () => {
    const m = 'm(a?: number): number { return a ?? 1; }\n';
    const calls = (one: number, three: number) => `/** @ensures result === ${one} */
omits(): number { return this.m(); }
/** @ensures result === ${one} */
passes(): number { return this.m(undefined); }
/** @ensures result === ${three} */
gives(): number { return this.m(3); }
/** @ensures b === undefined ? result === ${one} : result !== result || result === b */
own(b?: number): number { return this.m(b); }`;
    expect((await check(cls(m + calls(1, 3)))).verified).toEqual(['P.gives', 'P.omits', 'P.own', 'P.passes']);
    expect((await check(cls(m + calls(3, 1)))).messages).toEqual(Array(4).fill('Postcondition failed'));
  });

  test('a requirement can rule out undefined', async () => {
    const m =
      '/** @requires a !== undefined\n * @ensures Object.is(result, a) */\nm(a?: number): number { return a!; }\n';
    const call = (args: string) => `/** @ensures result === 1 */\nn(): number { return this.m(${args}); }`;
    expect((await check(cls(m + call('1')))).verified).toEqual(['P.m', 'P.n']);
    expect(await check(cls(m + call('')))).toEqual({
      verified: ['P.m'],
      messages: ['Precondition failed calling P.m'],
    });
    const unproved = '/** @ensures true */\nm(a?: number): number { return a!; }';
    expect(await check(cls(unproved))).toEqual({ verified: [], messages: ['a can be undefined'] });
  });

  test('a constructor', async () => {
    const constructor = `/** @ensures a === undefined ? this.x === 0 : Object.is(this.x, a) */
  constructor(a?: number) { this.x = a ?? 0; }`;
    const make = (args: string) => `/** @ensures result.x === 0 */\nm(): P { return new P(${args}); }`;
    expect((await check(cls(make(''), constructor))).verified).toEqual(['P.constructor', 'P.m']);
    expect(await check(cls(make('1'), constructor))).toEqual({ ...failed, verified: ['P.constructor'] });
  });

  const tagged = (tags: string, method: string, more = '') => `export class P {
  constructor() { /** @type {number} */ this.x = 0; }
  ${more}
  /** ${tags.replaceAll('\n', '\n   * ')} */
  ${method}
}`;
  test.each(['number', 'string', 'boolean', 'uint8'])('a tag with brackets: {%s} [a]', async (type) => {
    const source = (post: string, name = '[a]') =>
      tagged(`@param {${type}} ${name}\n@returns {boolean}\n@ensures ${post}`, 'm(a) { return a === undefined; }');
    expect(await check(source('result === (a === undefined)'), 'js')).toEqual({ verified: ['P.m'], messages: [] });
    expect(await check(source('!result'), 'js')).toEqual(failed);
    // The default in a tag is a comment, and only the code can give one.
    expect(await check(source('!result', '[a=1]'), 'js')).toEqual(failed);
    expect((await check(source('!result', 'a'), 'js')).verified).toEqual(['P.m']);
    expect((await check(source('!result', '[a=1]').replace('m(a)', 'm(a = 1)'), 'js')).verified).toEqual(
      ['number', 'uint8'].includes(type) ? ['P.m'] : [],
    );
  });

  test('a caller can leave out an argument whose tag has brackets', async () => {
    const m = '/** @param {number} [a]\n   * @returns {number} */\n  m(a) { return a ?? 2; }';
    const source = (value: number) =>
      tagged(`@returns {number}\n@ensures result === ${value}`, 'n() { return this.m(); }', m);
    expect((await check(source(2), 'js')).verified).toEqual(['P.n']);
    expect(await check(source(3), 'js')).toEqual(failed);
  });

  test('null and undefined stay distinct for an optional class parameter', async () => {
    const source = tagged(
      '@param {P|null} [a]\n@returns {boolean}\n@ensures !result',
      'm(a) {return a === undefined;}',
    );
    expect(await check(source, 'js')).toEqual(failed);
    expect(new Function(source.replace('export class', 'class') + ';return new P().m()')()).toBe(true);
  });
  test.each(['Array<number>', "('low'|'high')", 'Object'])(
    'anything else in brackets needs a default: {%s} [a]',
    async (type) => {
      const source = tagged(
        `@param {${type}} [a]\n@returns {boolean}\n@ensures !result`,
        'm(a) { return a === undefined; }',
      );
      expect(await check(source, 'js')).toEqual({
        verified: [],
        messages: [
          expect.stringContaining('Use an optional scalar, class instance or readonly collection of scalars here'),
        ],
      });
    },
  );

  test.each(['o?: P): number { o ||= new P();', 'o: P = new P()): number {'])(
    'beside a call that omits an object: h(%s',
    async (h) => {
      const source = (value: number) =>
        cls(`h(${h} return o.x; }\n/** @ensures result === ${value} */\nm(a?: number): number { return this.h(); }`);
      expect((await check(source(0))).verified).toEqual(['P.m']);
      expect(await check(source(1))).toEqual(failed);
    },
  );

  test('a numeric type', async () => {
    const source = (type: string) =>
      `import type { int, uint8 } from '@verifyscript/core';\n${cls(
        `/** @ensures 0 <= result && result < 256 */\nm(n?: ${type}): number { return n ?? 7; }`,
      )}`;
    expect((await check(source('uint8'))).verified).toEqual(['P.m']);
    expect(await check(source('int'))).toEqual(failed);
  });
});
