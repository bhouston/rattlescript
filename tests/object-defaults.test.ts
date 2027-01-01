// A parameter with a new object as its default, as in `getPoint(t, target = new Vector())`.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-object-defaults-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
async function check(files: Record<string, string>, isolated = true) {
  const dir = mkdtempSync(join(root, 'p'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text + '\n');
  const { verified, diagnostics } = await verify([join(dir, 'a.js')], isolated ? { isolated } : {});
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const vector = (x = 0) => `export class V {
  /** @param {number} x */
  constructor(x = ${x}) { this.x = x; }
}`;
const method = (params: string, tags: string, head: string, body: string) => `
  /** ${params}
   * ${tags} */
  ${head} { ${body} }`;
const user = (...methods: string[]) => `export class C {
  constructor() { this.n = 0; }${methods.join('')}
}`;
const same = method('@param {V} o', '@returns {V}\n   * @ensures result === o', 'same(o = new V())', 'return o;');

describe('a new object as a default', () => {
  test.each<[string, string, string, string, string]>([
    ['an omitted argument', '', 'result === 7', 'call()', 'return this.same().x;'],
    ['undefined', '', 'result === 7', 'call()', 'return this.same(undefined).x;'],
    ['a new object in each call', '', 'result === false', 'call()', 'return this.same() === this.same();'],
    ['an argument', '@param {V} v', 'result === true', 'call(v)', 'return this.same(v) === v;'],
    ['another object than any argument', '@param {V} v', 'result === false', 'call(v)', 'return this.same() === v;'],
  ])('a call with %s', async (_, params, post, head, body) => {
    const returns = /true|false/.test(post) ? 'boolean' : 'number';
    const call = (ensures: string) => method(params, `@returns {${returns}}\n   * @ensures ${ensures}`, head, body);
    const right = await check({ 'a.js': vector(7) + user(same, call(post)) });
    expect(right).toEqual({ verified: ['C.same', 'C.call'], messages: [] });
    const wrong = await check({ 'a.js': vector(7) + user(same, call(post.replace('===', '!=='))) });
    expect(wrong).toEqual({ verified: ['C.same'], messages: ['Postcondition failed'] });
  });

  test('the method itself knows no field of the default', async () => {
    const read = method(
      '@param {V} o',
      '@returns {number}\n   * @ensures result === 7',
      'read(o = new V())',
      'return o.x;',
    );
    expect(await check({ 'a.js': vector(7) + user(read) })).toEqual({
      verified: [],
      messages: ['Postcondition failed'],
    });
  });

  test('two defaults are two objects only if a call omits one', async () => {
    const both = (requires: string) =>
      method(
        '@param {V} a\n   * @param {V} b',
        `@returns {number}${requires}\n   * @ensures result === 1`,
        'both(a = new V(), b = new V())',
        'a.x = 1; b.x = 2; return a.x;',
      );
    expect((await check({ 'a.js': vector() + user(both('')) })).messages).toEqual(['Postcondition failed']);
    const call = (args: string) =>
      method('@param {V} v', '@returns {number}\n   * @ensures result === 1', 'call(v)', `return this.both(${args});`);
    const run = (args: string) => check({ 'a.js': vector() + user(both('\n   * @requires a !== b'), call(args)) });
    expect((await run('v')).verified).toEqual(['C.both', 'C.call']);
    expect((await run('v, v')).messages).toEqual(['Precondition failed calling C.both']);
  });

  test.each([true, false])('the class is that of the file with the method (isolated: %s)', async (isolated) => {
    const get = method(
      '@param {V} o',
      '@returns {number}\n   * @ensures Object.is(result, o.x)',
      'get(o = new V())',
      'return o.x;',
    );
    const call = (x: number) =>
      method('@param {C} c', `@returns {number}\n   * @ensures result === ${x}`, 'call(c)', 'return c.get();').replace(
        'call',
        'call' + x,
      );
    const { verified, messages } = await check(
      {
        'lib.js': vector(1) + user(get),
        'a.js': `import { C } from './lib.js';\n${vector(2)}\nexport class D { constructor() { this.n = 0; }${call(1)}${call(2)} }`,
      },
      isolated,
    );
    expect(verified).toContain('D.call1');
    expect(verified).not.toContain('D.call2');
    expect(messages).toEqual(['Postcondition failed']);
  });

  const unsupported = 'Unsupported parameter default';
  test.each<[string, string, string]>([
    ['extra arguments', vector(), 'o = new V(1, 2)'],
    ['another class', vector() + '\nexport class W { constructor() { this.x = 0; } }', 'o = new W()'],
    ['null', vector(), 'o = null'],
    ['a call', 'let n = 0;\nconst f = () => n++;\nexport class V { constructor() { this.x = f(); } }', 'o = new V()'],
    ['an effect', 'let n = 0;\nexport class V { constructor() { this.x = 0; n++; } }', 'o = new V()'],
    ['a throw', 'export class V { constructor() { this.x = 0; throw 1; } }', 'o = new V()'],
    ['a setter', 'export class V { constructor() { this.x = 0; } set x(v) { throw v; } }', 'o = new V()'],
    ['another result', 'export class V { constructor() { this.x = 0; return {}; } }', 'o = new V()'],
    ['a missing argument', 'export class V { constructor(x) { this.x = x; } }', 'o = new V()'],
    ['a base class', 'class B {}\nexport class V extends B { constructor() { super(); this.x = 0; } }', 'o = new V()'],
    ['an invariant', '/** @invariant this.x >= 1 */\n' + vector(), 'o = new V()'],
    [
      'a narrower field',
      'export class V { constructor(x = 300) {\n/** @type {uint8} */\nthis.x = x; } }',
      'o = new V()',
    ],
  ])('rejects a default with %s', async (_, declaration, head) => {
    const read = method('@param {V} o', '@returns {V}\n   * @ensures result === o', `read(${head})`, 'return o;');
    const { verified, messages } = await check({ 'a.js': declaration + '\n' + user(read) });
    expect(verified).toEqual([]);
    expect(messages.join()).toContain(unsupported);
  });

  test.each<[string, string, string]>([
    ['a read', '', 'return o.y;'],
    ['a read through a local', '', 'const a = o; return a.y;'],
    ['a getter', 'get y2() { return this.y; }', 'return o.y2;'],
    ['a static member instead', 'static y = 1;', 'return o.y;'],
  ])('rejects %s of a field that the default does not have', async (_, member, body) => {
    const declaration = `export class V { constructor() { this.x = 0; } setY() { this.y = 1; } ${member} }\n`;
    const any = 'result <= 0 || result > 0 || Number.isNaN(result)';
    const read = method('@param {V} o', `@returns {number}\n   * @ensures ${any}`, 'read(o = new V())', body);
    expect(await check({ 'a.js': declaration + user(read) })).toEqual({
      verified: [],
      messages: ['The default new V() has no field y'],
    });
  });
});

test('a curve initializes a fresh vector only for an omitted or undefined target', async () => {
  const source = `export class Vector3 {
    /** @param {number} x
     * @param {number} y
     * @param {number} z */
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  }
  export class LineCurve3 {
    /** @param {number} t
     * @param {Vector3} [optionalTarget]
     * @returns {Vector3}
     * @ensures result === optionalTarget
     * @ensures Object.is(result.x, t) && result.y === 1
     */
    getPoint(t, optionalTarget = new Vector3()) {
      optionalTarget.x = t;
      optionalTarget.y = 1;
      return optionalTarget;
    }
    /** @param {Vector3} v
     * @returns {boolean}
     * @ensures result
     */
    sample(v) {
      const a = this.getPoint(2);
      const b = this.getPoint(3, undefined);
      const c = this.getPoint(4, v);
      return a !== b && a !== v && b !== v && a.z === 0 && b.z === 0 &&
        a.x === 2 && b.x === 3 && v.x === 4 && c === v;
    }
  }`;
  expect(await check({ 'a.js': source })).toEqual({
    verified: ['LineCurve3.getPoint', 'LineCurve3.sample'],
    messages: [],
  });
  for (const wrong of ['a === b', 'v.z === 0', 'c !== v'])
    expect(await check({ 'a.js': source.replace('a !== b', wrong) })).toEqual({
      verified: ['LineCurve3.getPoint'],
      messages: ['Postcondition failed'],
    });
});

test('method defaults read the receiver, a string literal and a new object with numeric arguments', async () => {
  const source = `${vector()}
export class Timer {
  constructor() {
    /** @type {number} */
    this.step = 1;
    /** @type {string} */
    this.name = '';
  }
  /** @param {number} n
   * @ensures result === (n > 10)
   * @returns {boolean} */
  isLong(n = this.step) { return n > 10; }
  /** @param {string} name
   * @ensures this.name === name */
  rename(name = 'any') { this.name = name; }
  /** @param {V} p
   * @ensures Object.is(result, p.x)
   * @returns {number} */
  read(p = new V(1 / 0)) { return p.x; }
  /** @ensures result
   * @returns {boolean} */
  check() {
    this.step = 11;
    this.rename();
    return this.isLong() && this.name === 'any' && this.read() > 1;
  }
}`;
  const right = await check({ 'a.js': source });
  expect(right.messages).toEqual([]);
  expect(right.verified).toContain('Timer.check');
  const wrong = await check({ 'a.js': source.replace('step = 11', 'step = 9') });
  expect(wrong.messages).toEqual(['Postcondition failed']);
});

test('an output default can use the implicit constructor with a field initializer', async () => {
  const code = `export class Point {
    /** @type {number} */
    x = 0;
    /** @param {number} factor
     * @param {Point} [out]
     * @returns {Point}
     * @ensures result === out
     */
    scale(factor, out = new Point()) {
      out.x = this.x * factor;
      return out;
    }
  }`;
  expect(await check({ 'a.js': code })).toEqual({ verified: ['Point.scale'], messages: [] });
  const wrong = code.replace('result === out', 'result !== this');
  expect((await check({ 'a.js': wrong })).messages).toEqual(['Postcondition failed']);
  expect((await check({ 'a.js': code.replace('x = 0;', 'x = Math.random();') })).messages).toContain(
    'Unsupported parameter default',
  );
});
