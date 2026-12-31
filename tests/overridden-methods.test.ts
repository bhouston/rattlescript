// Calls that can run the method of a subclass, and reads that can run its getter, rely on the contract of the base class,
// and each override is checked against it (#811). In each case, the right program verifies. Its wrong twin breaks a contract in Node and is rejected.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import { createVerificationSession, verify, verifyWithAssumptions } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-overridden-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function write(files: Record<string, string>) {
  const folder = join(root, String(count++));
  mkdirSync(folder);
  return Object.entries(files).map(([name, text]) => {
    writeFileSync(join(folder, name), text);
    return join(folder, name);
  });
}
async function check(files: Record<string, string>, isolated = false) {
  const options = isolated ? { isolated, numericMode: 'float64' as const } : {};
  const { verified, diagnostics } = await verify(write(files), options);
  return { verified: verified.toSorted(), messages: [...new Set(diagnostics.map((d) => d.message))] };
}
/** The wrong and the right program of a source with places such as `<<wrong|||right>>`. */
const twins = (source: string) =>
  [1, 2].map((i) => source.replace(/<<([\s\S]*?)\|\|\|([\s\S]*?)>>/g, (...match) => match[i])) as [string, string];
const run = (source: string, ...names: string[]) =>
  evaluate(ts.transpileModule(source, { compilerOptions: { target: 9, module: 99 } }).outputText, ...names);

const shapes = `export class Shape {
  /**
   * @ensures result >= 0
   * @returns {number}
   */
  area() { return 0; }
}
export class Square extends Shape {
  constructor() {
    super();
    /** @type {number} */
    this.size = -1;
  }
  /**<<
   * @requires this.size >= 0|||>>
   * @ensures result >= 0
   * @returns {number}
   */
  area() { return this.size<<||| > 0 ? this.size : 0>>; }
}
`;
const holder = `export class Holder {
  constructor() {
    /** @type {Shape} */
    this.shape = new Shape();
  }
  /**
   * @ensures result >= 0
   * @returns {number}
   */
  shapeArea() { return this.shape.area(); }
}
`;

describe.each([false, true])('with isolated: %s', (isolated) => {
  test('an override has to keep the contract of the base method', async () => {
    const [wrong, right] = twins(shapes + holder);
    expect(await check({ 'shape.js': right }, isolated)).toEqual({
      verified: ['Holder.shapeArea', 'Shape.area', 'Square.area'],
      messages: [],
    });
    expect(await check({ 'shape.js': wrong }, isolated)).toEqual({
      verified: ['Shape.area'],
      messages: [
        'Square.area overrides Shape.area, but needs more: the contract of Shape.area does not imply @requires this.size >= 0',
        'Unverified callee Shape.area, because its override Square.area is not verified',
      ],
    });
    const { Holder, Square } = run(wrong, 'Holder', 'Square');
    const made = new Holder();
    made.shape = new Square();
    expect(made.shapeArea()).toBe(-1);
  });

  test('the subclass can be in another file that is checked', async () => {
    const [base, square] = shapes.split('export class Square');
    const [wrong, right] = twins(`import { Shape } from './shape.js';\nexport class Square${square}`);
    const files = (derived: string) => ({ 'shape.js': base + holder, 'square.js': derived });
    expect((await check(files(right), isolated)).verified).toEqual(['Holder.shapeArea', 'Shape.area', 'Square.area']);
    const report = await check(files(wrong), isolated);
    expect(report.verified).toEqual(['Shape.area']);
    expect(report.messages.join()).toMatch(/Square\.area overrides Shape\.area, but needs more/);
  });
});

/** A base class and a subclass with a method `m`, and a user of the base class. */
const classes = (base: string, derived: string, user: string, before = '') => `${before}export class B {
  x: number = 0;
  ${base}
}
export class D extends B {
  size: number = -5;
  constructor() { super(); }
  ${derived}
}
export class H {
  b: B = new B();
  ${user}
}
`;
const area = '/** @ensures result >= 0 */\n  m(): number { return 0; }';
const user = '/** @ensures result >= 0 */\n  f(): number { return this.b.m(); }';
const writes = (ensures: string, code: string, tag = '@writes this.x') =>
  `/** ${tag}\n   * @ensures ${ensures} */\n  m(): void { ${code} }`;
const positive = 'this.x >= 0';
type Objects = ReturnType<typeof run>;
/** Whether the contract of `H.f` holds for a run of it. */
type Holds = (objects: Objects) => boolean;
const keeps: Holds = ({ h }) => h.f() >= 0;

/** Check that the right program verifies, and that the wrong one breaks its contract in Node and is rejected. */
async function differs(_: string, source: string, holds: Holds, message: RegExp) {
  const [wrong, right] = twins(source);
  const good = await check({ 'main.ts': right });
  expect(good.messages).toEqual([]);
  expect(good.verified).toContain('H.f');
  const bad = await check({ 'main.ts': wrong });
  expect(bad.verified).not.toContain('H.f');
  expect(bad.messages.join('\n')).toMatch(message);
  const names = /\bE\b/.test(wrong) ? ['H', 'D', 'E'] : ['H', 'D'];
  const { H, D, E } = run(wrong, ...names);
  const h = new H();
  h.b = new (E ?? D)();
  let kept: boolean;
  try {
    kept = holds({ h, D });
  } catch {
    kept = false;
  }
  expect(kept).toBe(false);
}

describe('the wrong twin is rejected', () => {
  test.each<[string, string, Holds, RegExp]>([
    [
      'a weaker @ensures',
      classes(area, '/** @ensures result >= <<-5|||0>> */\n  m(): number { return <<this.size|||1>>; }', user),
      keeps,
      /D\.m overrides B\.m, but does not keep its @ensures result >= 0/,
    ],
    [
      'a field that the base method does not list',
      classes(
        area,
        '/** @ensures result >= 0 */\n  m(): number { <<this.x = -1; |||>>return 1; }',
        '/** @requires this.b.x === 0\n   * @ensures this.b.x === 0 */\n  f(): void { this.b.m(); }',
      ),
      ({ h }) => (h.f(), h.b.x === 0),
      /D\.m overrides B\.m, but writes this\.x, which is not in the @writes of B\.m/,
    ],
    [
      'a base method that writes and does not say so',
      classes(
        '/** <<|||@writes this.x\n   * >>@ensures result >= 0 */\n  m(): number { this.x = 0; return 0; }',
        '/** @ensures result >= 0 */\n  m(): number { return 1; }',
        '/** @requires this.b.x === 3\n   * @ensures <<this.b.x === 3|||true>> */\n  f(): void { this.b.m(); }',
      ),
      ({ h, D }) => ((h.b = new (Object.getPrototypeOf(D))()), (h.b.x = 3), h.f(), h.b.x === 3),
      /B\.m changes this\.x, and a subclass overrides it\. List what it changes in @writes/,
    ],
    [
      'the value of a field before the call',
      classes(
        writes(positive, 'this.x = 0;'),
        writes(positive, 'this.x = 7;'),
        '/** @ensures <<this.b.x === 0|||this.b.x >= 0>> */\n  f(): void { this.b.x = 0; this.b.m(); }',
      ),
      ({ h }) => (h.f(), h.b.x === 0),
      /Postcondition failed/,
    ],
    [
      'another name of the object that changes',
      classes(
        writes(positive, 'this.x = 0;'),
        writes(positive, 'this.x = 7;'),
        '/** @requires o.x === 3\n   * @ensures o.x === 3<<||| || o.x >= 0>> */\n  f(o: B): void { this.b.m(); }',
      ),
      ({ h }) => ((h.b.x = 3), h.f(h.b), h.b.x === 3),
      /Postcondition failed/,
    ],
    [
      'old(...) in the contract of the call',
      classes(
        writes('this.x > old(this.x) || !(old(this.x) < 100)', 'if (this.x < 100) this.x = 100;'),
        writes('this.x > old(this.x) || !(old(this.x) < 100)', 'if (this.x < 100) this.x = <<this.x - 1|||101>>;'),
        '/** @requires this.b.x === 3\n   * @ensures this.b.x > 3 */\n  f(): void { this.b.x = 4; this.b.m(); }',
      ),
      ({ h }) => ((h.b.x = 3), h.f(), h.b.x > 3),
      /does not keep its @ensures this\.x > old\(this\.x\)/,
    ],
    [
      'the state at the call, and not at the start of the caller',
      classes(
        writes('Object.is(this.x, old(this.x)) || this.x === 9', 'this.x = 9;'),
        writes('Object.is(this.x, old(this.x)) || this.x === 9', 'if (this.x > 100) this.x = 9;'),
        '/** @requires this.b.x === 3\n   * @ensures this.b.x === <<3|||4>> || this.b.x === 9 */\n  f(): void { this.b.x = 4; this.b.m(); }',
      ),
      ({ h }) => ((h.b.x = 3), h.f(), h.b.x === 3),
      /Postcondition failed/,
    ],
    [
      'a narrower class of a parameter',
      classes(
        '/** @ensures result >= 0 */\n  m(p: P): number { return 0; }',
        '/** @ensures result >= 0 */\n  m(p: <<Q|||P>>): number { return p.<<w|||v>> === 1 ? 1 : <<p.w === 2 ? 2 : -1|||3>>; }',
        '/** @ensures result >= 0 */\n  f(p: P): number { return this.b.m(p); }',
        'export class P {\n  v: number = 0;\n}\nexport class Q extends P {\n  w: number = 1;\n  constructor() { super(); }\n}\n',
      ),
      ({ h }) => h.f({ v: 0 }) >= 0,
      /./,
    ],
    [
      'a narrower literal type of a parameter',
      classes(
        "/** @ensures result >= 0 */\n  m(p: 'a' | 'b'): number { return 0; }",
        "/** @ensures result >= <<-1|||0>> */\n  m(p: 'a'<<||| | 'b'>>): number { return p === 'a' ? 1 : <<-1|||2>>; }",
        "/** @ensures result >= 0 */\n  f(): number { return this.b.m('b'); }",
      ),
      keeps,
      /./,
    ],
    [
      'a subclass of a subclass',
      classes(area, '/** @ensures result >= 0 */\n  m(): number { return 1; }', user) +
        'export class E extends D {\n  constructor() { super(); }\n  /** @ensures result >= <<-1|||0>> */\n  m(): number { return <<-1|||1>>; }\n}\n',
      ({ h }) => h.f() >= 0,
      /E\.m overrides B\.m, but does not keep its @ensures result >= 0/,
    ],
    [
      'a call on this in the base class',
      classes(
        area + '\n  /** @ensures result >= 1 */\n  t(): number { return this.m() + 1; }',
        '/** @ensures result >= <<-5|||0>> */\n  m(): number { return <<this.size|||1>>; }',
        '/** @ensures result >= 1 */\n  f(): number { return this.b.t(); }',
      ),
      ({ h }) => h.f() >= 1,
      /D\.m overrides B\.m, but does not keep its @ensures result >= 0/,
    ],
    [
      'an override that throws',
      classes(
        area,
        '/** @ensures result >= 0 */\n  m(): number { <<if (this.size < 0) throw new Error(); |||>>return 1; }',
        '/** @ensures result >= 0 */\n  f(): number { let r = <<-1|||0>>; try { r = this.b.m(); } catch { return r; } return r; }',
      ),
      keeps,
      /./,
    ],
    [
      'a constructor that calls the method',
      classes(
        area,
        '/** @ensures result >= 0 */\n  m(): number { return this.size === -5 ? 1 : <<-1|||0>>; }',
        user,
      ).replace('constructor() { super(); }', '/** @ensures true */\n  constructor() { super(); }'),
      ({ h, D }) => h.f() >= 0 && D.prototype.m.call({}) >= 0,
      /D\.m overrides B\.m, but does not keep|Postcondition failed/,
    ],
    [
      'an object result',
      classes(
        '/** @writes this.x\n   * @ensures result === this\n   * @ensures this.x === 1 */\n  m(): B { this.x = 1; return this; }',
        '/** @writes this.x\n   * @ensures this.x === 1 */\n  m(): B { this.x = 1; return <<this.o|||this>>; }\n  o: B = this;',
        '/** @ensures result === 1 */\n  f(): number { return this.b.m().x; }',
      ),
      ({ h, D }) => ((h.b.o = new D()), h.f() === 1),
      /D\.m overrides B\.m, but does not keep its @ensures result === this/,
    ],
    [
      'an override without a contract',
      classes(area, '<<|||/** @ensures result >= 0 */>>\n  m(): number { return <<this.size|||1>>; }', user),
      keeps,
      /B\.m is overridden in D, where it has no contract\. Give it one to check it against B\.m/,
    ],
    [
      'a field with a function in the subclass',
      classes(area, '<<m|||n>> = (): number => -1;', user),
      keeps,
      /B\.m is overridden in D/,
    ],
    [
      'a getter in the subclass',
      classes(
        area,
        '/** @ensures true */\n  k(): void { }\n  get <<m|||n>>(): () => number { return () => -1; }',
        user,
      ),
      keeps,
      /./,
    ],
    [
      'an assignment to the prototype',
      classes(area, '/** @ensures result >= 0 */\n  m(): number { return 1; }', user) +
        '<<D.prototype.m = () => -1;|||>>\n',
      keeps,
      /replaced/,
    ],
    [
      'a class expression',
      classes(area, '/** @ensures result >= 0 */\n  m(): number { return 1; }', user) +
        'export const E = (() => <<class extends D { m(): number { return -1; } }|||D>>)();\n',
      keeps,
      /B\.m is overridden in Anonymous/,
    ],
    [
      'a class invariant that the caller does not know',
      `${classes(area, '/** @ensures result >= 0 */\n  m(): number { return <<this.size + 5|||1>>; }', user).replace(
        'export class D',
        '<</** @invariant this.size >= -5 */\n|||>>export class D',
      )}`,
      ({ h }) => ((h.b.size = -9), h.f() >= 0),
      /B\.m is overridden in D, which has a class invariant/,
    ],
  ])('%s', differs);
});

// The result can be a new object, or one that the caller knows by another name.
describe('an object as the result', () => {
  const p = 'export class P {\n  x: number = 0;\n  n: P | null = null;\n  constructor() {}\n}\n';
  const made = '/** @ensures true */\n  m(p: P): P { return new P(); }';
  const given = (code: string) => `/** @ensures true */\n  m(p: P): P { ${code} }`;
  const zero = (code: string) => `/** @requires p.x === 0\n   * @ensures result.x === 0 */\n  m(p: P): P { ${code} }`;
  const both = (code: string, sure: string, ...more: string[]) =>
    `/** @ensures <<${sure}|||${[sure, ...more].join(' || ')}>> */\n  f(): number { const p = new P(); ${code} }`;
  const at: Holds = ({ h }) => h.f() === 0;
  const post = /Postcondition failed/;
  // `w` is new, so the caller cannot name it, and it holds the object of the caller.
  const holder = `/** @invariant this.p.x >= 0 */
export class W {
  p: P;
  /** @requires p.x >= 0 */
  constructor(p: P) { this.p = p; }
}
export class V {
  w: W;
  constructor(w: W) { this.w = w; }
}
`;
  const wraps = (of: string) =>
    `/** @requires p.x >= 0\n   * @ensures true */\n  m(p: P): V { return new V(new W(${of})); }`;
  const wrap = (of: string) => `/** @requires p.x >= 0\n   * @ensures true */\n  m(p: P): W { return new W(${of}); }`;
  const broken = ({ P }: Parameters<Holds>[0]['a']) => Object.assign(new P(), { x: -5 });
  test.each<[string, string, Holds, RegExp]>([
    [
      'has only what the contract says',
      classes(
        '/** @ensures result.x >= 0 */\n  m(): P { return new P(); }',
        '/** @ensures result.x >= 0 */\n  m(): P { const p = new P(); p.x = <<-5|||5>>; return p; }',
        '/** @ensures result >= 0 */\n  f(): number { return this.b.m().x; }',
        p,
      ),
      keeps,
      /D\.m overrides B\.m, but does not keep its @ensures result\.x >= 0/,
    ],
    [
      'can be an object of the caller',
      classes(
        made,
        given('return p;'),
        both('const r = this.b.m(p); r.x = 1; return p.x;', 'result === 0', 'result === 1'),
        p,
      ),
      at,
      post,
    ],
    [
      'can be the same one again',
      classes(
        zero('return new P();'),
        zero('return p;'),
        both('const r = this.b.m(p); const s = this.b.m(p); r.x = 1; return s.x;', 'result === 0', 'result === 1'),
        p,
      ),
      at,
      post,
    ],
    [
      'can lead to an object of the caller',
      classes(
        made,
        given('const r = new P(); r.n = p; return r;'),
        both('const n = this.b.m(p).n; if (n !== null) { n.x = 1; } return p.x;', 'result === 0', 'result === 1'),
        p,
      ),
      at,
      post,
    ],
    [
      'can come from an earlier iteration',
      classes(
        made,
        given('const r = new P(); r.n = p; return r;'),
        `p: P = new P();\n  ${both(
          `let i = 0;
    /** @invariant i >= 0 && i <= 2
     * @decreases 2 - i */
    while (i < 2) { const n = this.p.n; if (n !== null) { n.x = 1; } this.p = this.b.m(p); i = i + 1; }
    return p.x;`,
          'result === 0',
          'true',
        )}`,
        p,
      ),
      at,
      post,
    ],
    [
      'is no object that the caller makes later',
      classes(
        made,
        given('const r = new P(); return r;'),
        '/** @ensures result >= 0 */\n  f(): number { const r = this.b.m(new P()); const p = new P(); p.x = <<-1|||1>>; r.x = 5; return p.x; }',
        p,
      ),
      keeps,
      post,
    ],
    [
      'can hold an object of the caller in one with an invariant',
      classes(
        wraps('new P()'),
        wraps('p'),
        '/** @ensures true */\n  f(): V { const p = new P(); const v = this.b.m(p); p.x = <<-1|||1>>; return v; }',
        p + holder,
      ),
      ({ h }) => h.f().w.p.x >= 0,
      /This can break the invariant of another W/,
    ],
    // The invariant of the new `W` holds where the call returns it, and not where `f` starts.
    [
      'can hold an object that broke the invariant before the call',
      classes(
        wrap('new P()'),
        wrap('p'),
        `/** @requires o.x === -5
   * @ensures <<result === 1|||result === 1 || result === 2>> */
  f(o: P): number { o.x = 1; const w = this.b.m(o); w.p.x = 2; return o.x; }`,
        p + holder,
      ),
      ({ h, a }) => h.f(broken(a)) === 1,
      post,
    ],
    [
      'can keep an object that broke the invariant before the call',
      classes(
        wraps('new P()'),
        wraps('p'),
        '/** @requires o.x === -5\n   * @ensures true */\n  f(o: P): V { o.x = 1; const v = this.b.m(o); o.x = <<-1|||3>>; return v; }',
        p + holder,
      ),
      ({ h, a }) => h.f(broken(a)).w.p.x >= 0,
      /This can break the invariant of another W/,
    ],
    [
      'can be a new object with an invariant from a getter',
      classes(
        'p: P = new P();\n  /** @ensures true */\n  get m(): W { return new W(new P()); }',
        '/** @ensures true */\n  get m(): W { return this.p.x >= 0 ? new W(this.p) : new W(new P()); }',
        `/** @requires this.b.p.x === -5
   * @ensures <<result === 1|||result === 1 || result === 2>> */
  f(): number { this.b.p.x = 1; const w = this.b.m; w.p.x = 2; return this.b.p.x; }`,
        p + holder,
      ),
      ({ h }) => {
        h.b.p.x = -5;
        return h.f() === 1;
      },
      post,
    ],
    [
      'can come from an earlier iteration and have an invariant',
      classes(
        wraps('new P()'),
        wraps('p'),
        `v: V | null = null;
  /** @requires p.x === 0
   * @ensures true */
  f(p: P): V | null {
    <<let i = 0;
    /** @invariant i >= 0 && i <= 1 && p.x === 0
     * @decreases 1 - i */
    while (i < 1) { this.v = this.b.m(p); i = i + 1; }|||this.v = this.b.m(p);>>
    p.x = <<-1|||1>>;
    return this.v;
  }`,
        p + holder,
      ),
      ({ h, a }) => h.f(new a.P()).w.p.x >= 0,
      /A loop cannot call B\.m, which can return a new object, in a method that can break the invariant/,
    ],
    [
      'can be null',
      classes(
        '/** @ensures true */\n  m(): P | null { return new P(); }',
        '/** @ensures true */\n  m(): P | null { return null; }',
        '/** @ensures true */\n  f(): number { const r = this.b.m(); return <<r!.x|||r === null ? 0 : r.x>>; }',
        p,
      ),
      ({ h }) => h.f() === 0,
      /null/,
    ],
    [
      'can be the result of a getter',
      classes(
        'p: P = new P();\n  /** @ensures true */\n  get m(): P { return new P(); }',
        '/** @ensures true */\n  get m(): P { return this.p; }',
        '/** @ensures <<result === 0|||true>> */\n  f(): number { this.b.p.x = 0; const r = this.b.m; r.x = 1; return this.b.p.x; }',
        p,
      ),
      at,
      post,
    ],
  ])('%s', differs);

  test('with isolated', async () => {
    const js = (x: number) => `export class P {
  constructor() { this.x = 0; }
}
export class B {
  /** @ensures result.x >= 0
   * @returns {P} */
  m() { return new P(); }
}
export class D extends B {
  /** @ensures result.x >= 0
   * @returns {P} */
  m() { const p = new P(); p.x = ${x}; return p; }
}
export class H {
  /** @ensures result >= 0
   * @param {B} b
   * @returns {number} */
  f(b) { return b.m().x; }
}
`;
    expect((await check({ 'a.js': js(5) }, true)).verified).toEqual(['B.m', 'D.m', 'H.f']);
    expect((await check({ 'a.js': js(-5) }, true)).verified).toEqual(['B.m']);
  });
});

// The proof of an override knows nothing about a private object of the module, so it takes its parameters for other objects.
describe.each(['{P} p', '{P | null} p', '{P} [p]'])('a private object of the module as the argument %s', (param) => {
  const doc = `/** @ensures result === 1\n   * @param ${param}\n   * @returns {number} */`;
  const source = (body: string, more = '', outside = '') => `class P {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
}
/** @scratch */
const s = new P();
class B {
  ${doc}
  m(p) { return 1; }
}
class D extends B {
  ${doc.replace(param, '{P} p')}
  own(p) { return p === s ? 2 : 1; }
  ${doc}
  m(p) { return ${param === '{P} p' ? 'p === s ? 2 : 1' : 'p ? this.own(p) : 1'}; }
}
${outside}class H {
  constructor() {
    /** @type {B} */
    this.b = new B();
  }
  ${more}
  /** @ensures result === 1
   * @returns {number} */
  f() { const p = new P(); ${body} }
}
`;
  // A function takes no object of a class that can be missing.
  const through = `/** @ensures result === 1
 * @param {B} b
 * @param {P} p
 * @returns {number} */
function through(b, p) { return b.m(p); }
`;
  const go = `${doc}\n  go(p) { return this.b.m(p); }`;
  test.each<[string, string]>([
    ['in the call itself', source('return this.b.m(<<s|||p>>);')],
    ['under another name', source('const q = <<s|||p>>; return this.b.m(q);')],
    ['through a method', source('return this.go(<<s|||p>>);', go)],
    ...(param === '{P} p'
      ? [['through a function', source('return through(this.b, <<s|||p>>);', '', through)] as [string, string]]
      : []),
  ])('%s', async (_, code) => {
    const [wrong, right] = twins(code);
    const result = (text: string) => {
      const { H, D } = run(text, 'H', 'D');
      return Object.assign(new H(), { b: new D() }).f();
    };
    expect([result(wrong), result(right)]).toEqual([2, 1]);
    const bad = await check({ 'a.js': wrong });
    expect(bad.verified).not.toContain('H.f');
    expect(bad.messages.join('\n')).toMatch(
      /Cannot pass a @scratch or @fixed object to B\.m, which a subclass overrides/,
    );
    expect((await check({ 'a.js': right })).verified).toContain('H.f');
  });
});

describe('a private object of the module as an argument of a method that returns an object', () => {
  const source = (tag: string, arg: string, base: string, derived: string, code: string) => `class P {
  ${arg ? '/** @param {number} x */' : ''}
  constructor(${arg && 'x'}) {
    /** @type {number} */
    this.x = ${arg ? 'x' : '0'};
  }
}
/** @${tag} */
const s = new P(${arg});
class B {
  /** @ensures true
   * @param {P} p
   * @returns {P} */
  m(p) { ${base} }
}
class D extends B {
  /** @ensures true
   * @param {P} p
   * @returns {P} */
  m(p) { ${derived} }
}
class H {
  constructor() {
    /** @type {B} */
    this.b = new B();
  }
  /** @ensures result === 1
   * @returns {number} */
  f() { ${code} }
}
`;
  const rejected = /Cannot pass a @scratch or @fixed object to B\.m, which a subclass overrides/;
  test.each([
    [
      'which the override returns',
      (given: string) =>
        source(
          'scratch',
          '',
          'return new P();',
          'return p;',
          `s.x = 1; const p = new P(); const r = this.b.m(${given}); r.x = 2; return s.x;`,
        ),
    ],
    [
      'with fixed fields, which the caller changes through the result',
      (given: string) =>
        source(
          'fixed x',
          '1',
          'return new P(1);',
          'return p;',
          `const p = new P(1); const r = this.b.m(${given}); r.x = 2; return s.x;`,
        ),
    ],
  ])('%s', async (_, program) => {
    const result = (code: string) => {
      const { H, D } = run(code, 'H', 'D');
      return Object.assign(new H(), { b: new D() }).f();
    };
    expect(result(program('s'))).toBe(2);
    expect(result(program('p'))).toBe(1);
    const wrong = await check({ 'a.js': program('s') });
    expect(wrong.verified).toEqual(['B.m', 'D.m']);
    expect(wrong.messages.join('\n')).toMatch(rejected);
    expect((await check({ 'a.js': program('p') })).verified).toEqual(['B.m', 'D.m', 'H.f']);
  });
});

describe('a call that cannot rely on the contract is rejected', () => {
  test.each([
    [
      'in a constructor, where the fields of the subclass have no value yet',
      classes(area, '/** @ensures result >= 0 */\n  m(): number { return this.size === -5 ? 1 : 2; }', '') +
        'export class K {\n  y: number;\n  /** @ensures true */\n  constructor(b: B) { this.y = b.m(); }\n}\n',
      'A constructor cannot call B.m, which a subclass overrides',
    ],
    [
      'if it can lead back to the caller',
      classes(area, '/** @ensures result >= 0 */\n  m(): number { return this.o.m(); }\n  o: B = new B();', user),
      'Recursion through a method that a subclass overrides is unsupported, and a call in D.m can lead back to it',
    ],
    [
      'if it leaves out an argument, because the default can differ',
      classes(
        '/** @ensures result >= 0 */\n  m(a: number = 1): number { return 0; }',
        '/** @ensures result >= 0 */\n  m(a: number = -1): number { return a > 0 ? a : 0; }',
        user,
      ),
      'A subclass overrides B.m and can have another default. Write every argument',
    ],
    [
      'if the result is a number or null',
      classes(
        'y: number | null = null;\n  /** @ensures true */\n  m(): number | null { return this.y; }',
        '/** @ensures true */\n  m(): number | null { return this.y; }',
        '/** @ensures true */\n  f(): boolean { return this.b.m() === null; }',
      ),
      'This result type is unsupported in the contract of B.m, which a subclass overrides',
    ],
    [
      'if a method that it can run can throw',
      classes(
        area,
        '/** @ensures result >= 0 */\n  m(): number { if (this.size < 0) throw new Error(); return 1; }',
        user,
      ),
      'D.m can throw, so no call can rely on the contract of B.m, which a subclass overrides',
    ],
  ])('%s', async (_, source, message) => {
    const { verified, messages } = await check({ 'main.ts': source });
    expect(verified).toEqual(expect.not.arrayContaining(['H.f', 'K.constructor']));
    expect(messages).toContain(message);
  });
});

/** A getter with a contract. */
const getter = (ensures: string, code: string) => `/** @ensures ${ensures} */\n  get v(): number { ${code} }`;
const zero = getter('result >= 0', 'return 0;');
const reader = '/** @ensures result >= 0 */\n  f(): number { return this.b.v; }';

describe('the wrong twin with a getter is rejected', () => {
  test.each<[string, string, Holds, RegExp]>([
    [
      'a weaker @ensures',
      classes(zero, getter('result >= <<-5|||0>>', 'return <<this.size|||1>>;'), reader),
      keeps,
      /D\.v overrides B\.v, but does not keep its @ensures result >= 0/,
    ],
    [
      'more in @requires',
      classes(
        zero,
        `/** @requires <<this.size >= 0|||true>>\n   * @ensures result >= 0 */\n  get v(): number { return <<this.size|||1>>; }`,
        reader,
      ),
      keeps,
      /D\.v overrides B\.v, but needs more/,
    ],
    [
      'the value of the base getter',
      classes(
        zero,
        getter('result >= 0', 'return 3;'),
        reader.replace('result >= 0', '<<result === 0|||result >= 0>>'),
      ),
      ({ h }) => h.f() === 0,
      /Postcondition failed/,
    ],
    [
      'a getter without a contract',
      classes(zero, '<<|||/** @ensures result >= 0 */>>\n  get v(): number { return <<this.size|||1>>; }', reader),
      keeps,
      /B\.v is overridden in D, where it has no contract/,
    ],
    [
      'a getter of the subclass that writes',
      classes(
        zero,
        getter('result >= 0', '<<this.x = 9; |||>>return 1;'),
        '/** @requires this.b.x === 0\n   * @ensures this.b.x === 0 */\n  f(): number { return this.b.v; }',
      ),
      ({ h }) => (h.f(), h.b.x === 0),
      /D\.v overrides B\.v, but writes this\.x\. A getter that overrides another one cannot change a field/,
    ],
    [
      'a getter of the base class that writes',
      classes(
        getter('result >= 0', '<<this.x = 9; |||>>return 1;'),
        getter('result >= 0', 'return 1;'),
        '/** @requires this.b.x === 0\n   * @ensures this.b.x === 0 */\n  f(): number { return this.b.v; }',
      ),
      ({ h, D }) => ((h.b = new (Object.getPrototypeOf(D))()), h.f(), h.b.x === 0),
      /B\.v changes this\.x, and a subclass overrides it\. A getter that a subclass overrides cannot change a field/,
    ],
    [
      'a getter that throws',
      classes(
        zero,
        getter('result >= 0', '<<if (this.size < 0) throw new Error(); |||>>return 1;'),
        '/** @ensures result >= 0 */\n  f(): number { let r = <<-1|||0>>; try { r = this.b.v; } catch { return r; } return r; }',
      ),
      keeps,
      /./,
    ],
    [
      'only a setter in the subclass',
      classes(
        zero + '\n  set v(a: number) { this.x = a; }',
        '<<|||' + getter('result >= 0', 'return 1;') + '>>\n  set v(a: number) { this.x = a; }',
        reader,
      ),
      keeps,
      /B\.v is overridden in D, which has only a setter, so a read gives undefined/,
    ],
    [
      'a read of this in the base class',
      classes(
        zero + '\n  /** @ensures <<result === 0|||result >= 0>> */\n  t(): number { return this.v; }',
        getter('result >= 0', 'return 3;'),
        '/** @ensures <<result === 0|||result >= 0>> */\n  f(): number { return this.b.t(); }',
      ),
      ({ h }) => h.f() === 0,
      /Postcondition failed/,
    ],
  ])('%s', differs);

  test.each([
    ['in a contract', '/** @ensures this.b.v === 0 */\n  f(): number { return 0; }'],
    ['in old(...)', '/** @ensures old(this.b.v) === 0 */\n  f(): number { return 0; }'],
  ])('a read %s', async (_, use) => {
    const { verified, messages } = await check({
      'main.ts': classes(zero, getter('result >= 0', 'return 3;'), use),
    });
    expect(verified).not.toContain('H.f');
    expect(messages.join()).toMatch(/B\.v/);
  });

  test('a read of super.v in the subclass', async () => {
    const { verified, messages } = await check({
      'main.ts': classes(zero, getter('true', 'return super.v - 1;'), reader),
    });
    expect(verified).not.toContain('H.f');
    expect(messages.join()).toContain(
      'Reading super.v is unsupported. Move the code to a method, which super can call',
    );
  });
});

test('a getter can differ if no checked method reads the base getter through its class', async () => {
  const { verified, messages } = await check({ 'main.ts': classes(zero, getter('result < 0', 'return -1;'), '') });
  expect(messages).toEqual([]);
  expect(verified).toEqual(['B.get.v', 'D.get.v']);
});

test.each([
  ['a method', 'm(): number { return 0; }', 'm(): number { return 1; }', 'this.b.m()'],
  ['a getter', 'get m(): number { return 0; }', 'get m(): number { return 1; }', 'this.b.m'],
])(
  '%s without a contract that another file overrides stops only the code that uses it',
  async (_, base, derived, use) => {
    const [b, d] = classes(base, derived, '').split('export class D');
    const { verified, messages } = await check({
      'b.ts': b!,
      'd.ts': `import { B } from './b.js';\nexport class D${d!.split('export class H')[0]}`,
      'h.ts': `import { B } from './b.js';\nexport class H {\n  b: B = new B();\n  /** @ensures result === 1 */\n  one(): number { return 1; }\n  /** @ensures result === 0 */\n  f(): number { return ${use}; }\n}\n`,
    });
    expect(verified).toEqual(['H.one']);
    expect(messages).toContain('B.m is overridden in D, at d.ts:2');
  },
);

test('a call of a class without overriding subclasses, and one through super, still run the body', async () => {
  const source = classes(
    area,
    '/** @ensures result === 2 */\n  m(): number { return 2; }\n  /** @ensures result === 0 */\n  up(): number { return super.m(); }',
    'd: D = new D();\n  /** @ensures result === 2 */\n  f(): number { return this.d.m(); }',
  );
  expect(await check({ 'main.ts': source })).toEqual({ verified: ['B.m', 'D.m', 'D.up', 'H.f'], messages: [] });
});

test('an override can differ if no checked method calls the base method through its class', async () => {
  const source = (ensures: string, more = '') =>
    classes(area, `/** @ensures ${ensures} */\n  m(): number { return -1; }`, more);
  expect(await check({ 'main.ts': source('result === -1') })).toEqual({ verified: ['B.m', 'D.m'], messages: [] });
  const { verified, messages } = await check({ 'main.ts': source('result === -1', user) });
  expect(verified).toEqual(['B.m']);
  expect(messages).toEqual([
    'D.m overrides B.m, but does not keep its @ensures result >= 0',
    'Unverified callee B.m, because its override D.m is not verified',
  ]);
});

test('an override that cannot be compared stays verified by itself', async () => {
  const source = (more = '') =>
    classes(
      area,
      '/** @requires Object.is(b.x, 1)\n   * @ensures result === 1 */\n  m(b: B): number { return b.x; }',
      more,
    );
  expect((await check({ 'main.ts': source() })).verified).toEqual(['B.m', 'D.m']);
  const { verified, messages } = await check({ 'main.ts': source(user) });
  expect(verified).toEqual(['B.m']);
  expect(messages).toContain('D.m overrides B.m, but b is no parameter of B.m');
});

describe('an override in another file whose base class cannot be followed', () => {
  const base = classes(area, '', user).split('export class D')[0]!;
  const caller = `import { B } from './b.js';\n${classes('', '', user).slice(classes('', '', user).indexOf('export class H'))}`;
  const derived = (name: string) =>
    `export class D extends ${name} {\n  constructor() { super(); }\n  /** @ensures result >= -1 */\n  m(): number { return -1; }\n}\n`;
  const all = "import * as ns from './b.js';\n";
  test.each<[string, Record<string, string>]>([
    ['a member of a module', { 'd.ts': all + derived('ns.B') }],
    ['a constant', { 'd.ts': "import { B } from './b.js';\nconst X = B;\n" + derived('X') }],
    [
      'a constant in a third file',
      { 'c.ts': all + 'export const X = ns.B;\n', 'd.ts': "import { X } from './c.js';\n" + derived('X') },
    ],
    [
      'a class between them in a third file',
      {
        'c.ts': all + 'export class M extends ns.B { constructor() { super(); } }\n',
        'd.ts': "import { M } from './c.js';\n" + derived('M'),
      },
    ],
  ])('%s', async (_, files) => {
    const { verified, messages } = await check({ 'b.ts': base, ...files, 'h.ts': caller });
    expect(verified).not.toContain('H.f');
    expect(messages).toContain('B.m is overridden in D');
  });

  test('a path of the same package, with isolated', async () => {
    const js = shapes.split('export class Square');
    const square = `import { Shape } from '#shape';\nexport class Square${twins(js[1]!)[0]}`;
    const { verified, messages } = await check({ 'shape.js': js[0]! + holder, 'square.js': square }, true);
    expect(verified).not.toContain('Holder.shapeArea');
    expect(messages.join()).toContain('Cannot resolve Shape, the base class of Square');
  });
});

describe('each class that uses a method sees the overrides in all files', () => {
  const load = "import { B } from './b.js';\n";
  const b = `export class B {
  constructor() {}
  /** @ensures result >= 0 */
  v(): number { return 0; }
}
`;
  const derived = (name: string, ensures: string, value: number) => `export class ${name} extends B {
  constructor() { super(); }
  /** @ensures ${ensures} */
  v(): number { return ${value}; }
}
`;
  const caller = (name: string) => `export class ${name} {
  b: B = new B();
  constructor() {}
  /** @ensures result >= 0 */
  f(): number { return this.b.v(); }
}
`;
  const low = (right: boolean) => (right ? derived('D', 'result >= 0', 5) : derived('D', 'true', -5));
  const fine = derived('E', 'result >= 0', 3);
  // The order of the names is that of the files.
  const orders = <T>(all: T[]): T[][] =>
    all.length < 2 ? [all] : all.flatMap((one) => orders(all.filter((x) => x !== one)).map((rest) => [one, ...rest]));
  test.each<[string, string[], (right: boolean) => string[]]>([
    ['one user has no override in its file', ['Z.f', 'H.f'], (right) => [low(right) + caller('Z'), caller('H')]],
    ['two users with an override each', ['Z.f', 'H.f'], (right) => [low(right) + caller('Z'), fine + caller('H')]],
    ['an override without a user', ['Z.f', 'H.f'], (right) => [low(right) + caller('Z'), fine, caller('H')]],
    ['three users', ['Z.f', 'H.f', 'K.f'], (right) => [low(right) + caller('Z'), fine + caller('H'), caller('K')]],
  ])('%s', async (_, users, texts) => {
    const wrong = [b, low(false), caller('H')].join('');
    expect(run(wrong + 'export const h = new H();\nh.b = new D();\n', 'h')['h'].f()).toBe(-5);
    for (const right of [false, true])
      for (const order of orders(texts(right))) {
        const { verified } = await check({
          'b.ts': b,
          ...Object.fromEntries(order.map((text, i) => [`c${i}.ts`, load + text])),
        });
        expect(verified.filter((name) => users.includes(name))).toEqual(right ? users.toSorted() : []);
      }
  });
});

describe('an object of a subclass stands where the type names another subclass', () => {
  const b = `export class B {
  x: number = 0;
  constructor() {}
  /** @ensures result >= 0 */
  v(): number { return 0; }
}
`;
  const m = 'export class M extends B {\n  constructor() { super(); }\n}\n';
  const d = `export class D extends B {
  constructor() { super(); }
  /** @ensures <<true|||result >= 0>> */
  v(): number { return <<-5|||5>>; }
}
`;
  const h = `export class H {
  b: M;
  constructor(b: M) { this.b = b; }
  /** @ensures result >= 0 */
  f(): number { return this.b.v(); }
}
`;
  const store = 'export const h = new H(new D());\n';
  test('in one file', async () => {
    const [wrong, right] = twins(b + m + d + h + store);
    expect(run(wrong, 'h')['h'].f()).toBe(-5);
    expect((await check({ 'a.ts': wrong })).verified).not.toContain('H.f');
    expect((await check({ 'a.ts': right })).verified).toContain('H.f');
    const none = right.replace(
      '/** @ensures result >= 0 */\n  v(): number { return 5; }',
      'v(): number { return -5; }',
    );
    const rejected = await check({ 'a.ts': none });
    expect(rejected.verified).not.toContain('H.f');
    expect(rejected.messages.join('\n')).toContain('D is a sibling of M below B');
  });

  test.each([
    ['with both subclasses in files of their own', 'h.b = new D();\n'],
    ['through a variable of the base class', 'const other: B = new D();\nh.b = other;\n'],
  ])('%s', async (_, write) => {
    const files = (source: string) => ({
      'b.ts': b,
      'm.ts': "import { B } from './b.js';\n" + m,
      'd.ts': "import { B } from './b.js';\n" + source,
      'h.ts': "import { M } from './m.js';\n" + h,
      'k.ts': `import { B } from './b.js';\nimport { D } from './d.js';\nimport { H } from './h.js';\nexport const h = new H(new D());\n${write}`,
    });
    const [wrong, right] = twins(d);
    expect((await check(files(wrong))).verified).not.toContain('H.f');
    expect((await check(files(right))).verified).toContain('H.f');
  });

  // TypeScript accepts each object as an `M`, also where `D` lacks the field `z` of `M`.
  const mix = `/**
 * @template T, U
 * @param {T} a
 * @param {U} b
 * @returns {T & U}
 */
function mix(a, b) {
  for (const k in b) if (!(k in /** @type {any} */ (a))) /** @type {any} */ (a)[k] = b[k];
  return /** @type {any} */ (a);
}`;
  const own = 'class M extends B { z = 1; }';
  test.each([
    [
      'a subclass that inherits the override',
      `${own}\nclass D extends B { OVERRIDE }\nclass E extends D { z = 1; }`,
      'new E()',
    ],
    ['a field that Object.assign adds', `${own}\nclass D extends B { OVERRIDE }`, 'Object.assign(new D(), { z: 1 })'],
    ['a field that a function adds', `${own}\nclass D extends B { OVERRIDE }\n${mix}`, 'mix(new D(), new M())'],
    [
      'a field that a comment declares',
      `${own}\nclass D extends B { constructor() { super(); /** @type {number} */ this.z; } OVERRIDE }`,
      'new D()',
    ],
    [
      'a field of a class between',
      'class Mid extends B { z = 1; }\nclass M extends Mid {}\nclass D extends Mid { OVERRIDE }',
      'new D()',
    ],
  ])('%s', async (_, code, object) => {
    const method = (ensures: string, value: number) =>
      `/** @ensures ${ensures}\n   * @returns {number} */\n  v() { return ${value}; }`;
    const source = (override: string) => `class B {
  x = 0;
  ${method('result >= 0', 0)}
}
${code.replace('OVERRIDE', `\n  ${override}\n`)}
export class H {
  /** @ensures result >= 0
   * @param {M} b
   * @returns {number} */
  f(b) { return b.v(); }
}
export const f = () => new H().f(${object});
`;
    const wrong = source(method('true', -5));
    expect(run(wrong, 'f')['f']()).toBe(-5);
    for (const isolated of [false, true]) {
      const verified = async (text: string) => (await check({ 'a.js': text }, isolated)).verified;
      expect(await verified(wrong), String(isolated)).not.toContain('H.f');
      expect(await verified(source(method('result >= 0', 5))), String(isolated)).toContain('H.f');
    }
  });

  test('two objects that a spread merges', async () => {
    const wrong = `class B {
  x = 0;
  /** @ensures result >= 0
   * @returns {number} */
  v() { return 0; }
}
${own}
class D extends B { v = () => -5; }
export class H {
  /** @ensures result >= 0
   * @param {M} b
   * @returns {number} */
  f(b) { return b.v(); }
}
export const f = () => new H().f({ ...new M(), ...new D() });
`;
    expect(run(wrong, 'f')['f']()).toBe(-5);
    for (const isolated of [false, true])
      expect((await check({ 'a.js': wrong }, isolated)).verified, String(isolated)).not.toContain('H.f');
  });

  test('with an optional field of another type, through a variable', async () => {
    const wrong = `${b}${m.replace('{\n', '{\n  y?: number;\n  z: number = 1;\n')}class D extends B {
  y: string = 'text';
  z: number = 1;
  constructor() { super(); }
  v(): number { return -5; }
}
${h}const s: { x: number; z: number; v(): number } = new D();
export const o = new H(s);
`;
    expect(run(wrong, 'o')['o'].f()).toBe(-5);
    expect((await check({ 'a.ts': wrong })).verified).not.toContain('H.f');
  });

  test('with a getter, and with isolated', async () => {
    const js = (kind: string, ensures: string, value: string, use: string) => `export class B {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
  /**
   * @ensures Object.is(result, this.x)
   * @returns {number} */
  ${kind}v() { return this.x; }
}
export class M extends B {}
export class D extends B {
  /**
   * @ensures ${ensures}
   * @returns {number} */
  ${kind}v() { return ${value}; }
}
export class H {
  /** @param {M} b */
  constructor(b) {
    /** @type {M} */
    this.b = b;
  }
  /**
   * @requires this.b.x >= 0
   * @ensures result >= 0
   * @returns {number} */
  f() { return this.b.v${use}; }
}
`;
    for (const isolated of [false, true]) {
      expect((await check({ 'a.js': js('', 'true', '-5', '()') }, isolated)).verified).not.toContain('H.f');
      expect(
        (await check({ 'a.js': js('', 'Object.is(result, this.x)', 'this.x', '()') }, isolated)).verified,
      ).toContain('H.f');
      expect((await check({ 'a.js': js('get ', 'true', '-5', '') }, isolated)).verified).not.toContain('H.f');
    }
  });
});

test('a private method does not override another one', async () => {
  const source = classes(
    '/** @ensures result === 1 */\n  #m(): number { return 1; }\n  /** @ensures result === 1 */\n  t(): number { return this.#m(); }',
    '/** @ensures result === 2 */\n  #m(): number { return 2; }\n  /** @ensures result === 2 */\n  u(): number { return this.#m(); }',
    '/** @ensures result === 1 */\n  f(): number { return this.b.t(); }',
  );
  const { verified, messages } = await check({ 'main.ts': source });
  expect(messages).toEqual([]);
  expect(verified).toEqual(expect.arrayContaining(['B.#m', 'B.t', 'D.#m', 'D.u', 'H.f']));
});

// The value fits the types in each case, and only the last two have a subclass of `B`.
test.each([
  ['another class', 'export class Z { constructor() {} }', true],
  [
    'a class of a third file',
    "import * as b from './b.js';\nexport class Y { constructor() {} }\nexport class Z extends Y { constructor() { super(); } }\nexport const k = b;",
    true,
  ],
  ['the class', "export { B as Z } from './b.js';", false],
  ['a subclass', "import * as b from './b.js';\nexport class Z extends b.B { constructor() { super(); } }", false],
])('a class whose base is %s in a module can have a field of the same name: %#', async (_, code, verifies) => {
  const { verified } = await check({
    'b.ts':
      '/** @invariant this.x >= 0 */\nexport class B {\n  x: number;\n  constructor() { this.x = 0; }\n  /** @ensures result >= 0 */\n  m(): number { return this.x; }\n}\n',
    'z.ts': code,
    'e.ts': `import * as z from './z.js';\nexport class E extends z.Z {\n  ${verifies ? "x: string = 'a'" : 'x: number = -1'};\n  constructor() { super(); }\n  /** @ensures result === 1 */\n  k(): number { return 1; }\n}\n`,
  });
  expect(verified.includes('B.m')).toBe(verifies);
});

test('an assumption of a base method counts for its callers', async () => {
  const [, right] = twins(shapes + holder);
  const { verified, assumptions } = await verifyWithAssumptions(write({ 'shape.js': right }));
  expect(verified.toSorted()).toEqual(['Holder.shapeArea', 'Shape.area', 'Square.area']);
  expect(assumptions.map(({ name, callees }) => [name, callees])).toEqual(
    expect.arrayContaining([['Holder.shapeArea', ['Shape.area', 'Square.area']]]),
  );
});

// The type of a base class goes by shape, so it can name another class than the value.
describe('a base class that the type names wrongly', () => {
  const shape = `/** @invariant this.x >= 0 */
export class B {
  x: number = 0;
  constructor() {}
  /** @ensures result === 1 */
  v(): number { return 1; }
}
export class H {
  /** @ensures result === 1 */
  f(b: B): number { return b.v(); }
  /** @ensures result >= 0 */
  g(b: B): number { return b.x; }
}
`;
  const other = 'class Other { x: number = -1; constructor() {} v(): number { return -7; } }\n';
  const use = '\nexport const f = () => new H().f(new E());\nexport const g = () => new H().g(new E());\n';
  test.each([
    ['a constant', 'const X: typeof B = <<Other|||B>>;\nclass E extends X {}'],
    ['a constant with the type of the other class', 'const X: typeof Other = <<Other|||B>>;\nclass E extends X {}'],
    ['a cast', 'class E extends (<<Other|||B>> as typeof B) {}'],
    ['a class between', 'const X: typeof B = <<Other|||B>>;\nclass M extends X {}\nclass E extends M {}'],
    ['a conditional', 'const X: typeof B = Date.now() > 0 ? <<Other|||B>> : B;\nclass E extends X {}'],
    ['a mixin', 'const mix = (X: typeof B) => class extends X {};\nclass E extends mix(<<Other|||B>>) {}'],
    [
      'a mixin that names its class first',
      'function mix(X: typeof B) { class M extends X {} return M; }\nclass E extends mix(<<Other|||B>>) {}',
    ],
    [
      'an arm that is a class of the language',
      'const X = (Date.now() < 0 ? Date : <<Other|||B>>) as typeof B;\nclass E extends X {}',
      ' ',
    ],
    [
      'a mixin with a type for this',
      'function mix(this: void, X: typeof B, Y: typeof B) { return class extends X {}; }\nclass E extends mix(<<Other|||B>> as typeof B, B) {}',
      '. The code does not show which class mix(Other as typeof B, B) is, the base of E',
    ],
    [
      'a mixin of an object with the type of another one',
      'const all = { mix: (X: typeof B) => class extends X {} };\nconst o: typeof all = { mix: (() => class extends <<Other|||B>> {}) as any };\nclass E extends o.mix(B) {}',
      '. The code does not show which class o.mix(B) is, the base of E',
    ],
    [
      'a function that ignores its argument',
      'function mix(X: typeof B) { return class extends (<<Other|||X>> as typeof B) {}; }\nclass E extends mix(B) {}',
    ],
    [
      'a decorator',
      'const swap = (_: unknown, __: unknown): any => Other;\n<<@swap |||>>class E extends B {}',
      '. E has a decorator, which can replace the class',
    ],
    [
      'a result',
      'const id = (X: any): typeof B => X;\nclass E extends id(<<Other|||B>>) {}',
      '. The code does not show which class id(Other) is, the base of E',
    ],
    [
      'a property',
      'const o: { X: typeof B } = { X: <<Other|||B>> as any };\nclass E extends o.X {}',
      '. The code does not show which class o.X is, the base of E',
    ],
  ])('%s', async (_, code, unseen = '') => {
    const [wrong, right] = twins(shape + other + code + use);
    const node = run(wrong, 'f', 'g');
    expect([node['f'](), node['g']()]).toEqual([-7, -1]);
    const uses = (verified: string[]) => verified.filter((name) => name.startsWith('H.'));
    const { verified, messages } = await check({ 'a.ts': wrong });
    expect(uses(verified)).toEqual([]);
    expect(messages.join('\n')).toMatch(/must be (an object made with new, not a value of type E|.* not Other)/);
    expect(messages.join('\n')).toContain(unseen);
    if (!unseen.startsWith('. The') && unseen !== ' ')
      expect(uses((await check({ 'a.ts': right })).verified)).toEqual(['H.f', 'H.g']);
    const apart = { 'b.ts': `import { B, H } from './a.js';\n${twins(other + code + use)[0]}` };
    for (const files of [
      { 'a.ts': shape, ...apart },
      { ...apart, 'a.ts': shape },
    ])
      expect(uses((await check(files)).verified)).toEqual([]);
  });
});

// The same for the class after `new`.
describe('a new object of a class that the type names wrongly', () => {
  const classes = `/** @invariant this.x >= 0 */
export class B {
  x: number = 0;
  constructor() {}
  /** @ensures result === 1 */
  v(): number { return 1; }
}
export class H {
  /** @ensures result === 1 */
  f(b: B): number { return b.v(); }
  /** @ensures result >= 0 */
  g(b: B): number { return b.x; }
}
`;
  const other = 'class Other { x: number = -1; constructor() {} v(): number { return -7; } }\n';
  const refuses = async (_: string, code: string, made: string) => {
    const use = `\nexport const f = () => new H().f(${made});\nexport const g = () => new H().g(${made});\n`;
    const [wrong, right] = twins(other + code + use);
    const node = run(classes + wrong, 'f', 'g');
    expect([node['f'](), node['g']()]).toEqual([-7, -1]);
    const load = "import { B, H } from './a.js';\n";
    const uses = async (files: Record<string, string>) => {
      const { verified, messages } = await check(files);
      return { verified: verified.filter((name) => name.startsWith('H.')), messages: messages.join('\n') };
    };
    const refused: Record<string, string>[] = [
      { 'a.ts': classes + wrong },
      { 'a.ts': classes, 'b.ts': load + wrong },
      { 'b.ts': load + wrong, 'a.ts': classes },
    ];
    for (const files of refused)
      expect(await uses(files)).toEqual({
        verified: [],
        messages: expect.stringMatching(
          /must be (an object made with new|that class or one that extends it), not .*Other/,
        ),
      });
    expect((await uses({ 'a.ts': classes, 'b.ts': load + right })).verified).toEqual(['H.f', 'H.g']);
  };

  test.each([
    ['a constant', 'const E: typeof B = <<Other|||B>>;', 'new E()'],
    ['a constant with the type of a constructor', 'const E: new () => B = <<Other|||B>>;', 'new E()'],
    ['a constant of a subclass', 'class D extends B {}\nconst E: typeof D = <<Other|||D>>;', 'new E()'],
    ['a constant of a namespace', 'namespace S { export const E: typeof B = <<Other|||B>>; }', 'new S.E()'],
    ['a cast', 'const E = <<Other|||B>> as unknown as typeof B;', 'new E()'],
    ['a conditional', '', 'new (Date.now() > 0 ? <<Other|||B>> : B)()'],
    ['a variable', 'let E: typeof B = B;\nE = <<Other|||B>>;', 'new E()'],
    ['a parameter', 'const make = (E: typeof B): B => new E();', 'make(<<Other|||B>>)'],
    ['a property', 'const o: { E: typeof B } = { E: <<Other|||B>> };', 'new o.E()'],
    ['a result', 'const e = (): typeof B => <<Other|||B>>;', 'new (e())()'],
    ['a Map', "const m = new Map<string, typeof B>([['e', <<Other|||B>>]]);", "new (m.get('e')!)()"],
  ])('%s', refuses);

  const q = 'const q = { b: new <<Other|||B>>() };';
  test.each([
    ['a property', `${q}\nconst p: { b: B } = q;`, 'p.b'],
    ['a property of an argument', `${q}\nconst read = (p: { b: B }) => p.b;`, 'read(q)'],
    [
      'a property of a property',
      'const q = { a: { b: new <<Other|||B>>() } };\nconst p: { a: { b: B } } = q;',
      'p.a.b',
    ],
    [
      'a second property',
      `class Y { y = 1; m() {} }\nclass Z { y = 1; m() {} }
const q = { a: new Z(), b: new <<Other|||B>>() };\nconst p: { a: Y; b: B } = q;`,
      'p.b',
    ],
    [
      'a property of an object of another class',
      `class Y { b = new B(); y = 1; }
class Z { b = new <<Other|||B>>(); y = 1; }\nconst p: Y = new Z();`,
      'p.b',
    ],
    ['a union', `${q}\nconst p: { b: B } | { c: B } = q;`, '(p as { b: B }).b'],
    [
      'a second choice with another property',
      `const q = { b: new <<Other|||B>>(), c: 1 };
const p: { b: B } | { c?: number } = q;`,
      `'b' in p ? p.b : new B()`,
    ],
    [
      'a second choice with unknown',
      `const q = { b: new <<Other|||B>>() };
const p: { b: B } | { b: unknown } = q;`,
      `(p as { b: B }).b`,
    ],
    [
      'a second choice with object',
      `const q = { b: new <<Other|||B>>() };
const p: { b: B } | object = q;`,
      `(p as { b: B }).b`,
    ],
    [
      'Object.assign',
      `const q = { b: new B() };
Object.assign(q, { b: new <<Other|||B>>() });`,
      `q.b`,
    ],
    [
      'Object.defineProperty',
      `const q = { b: new B() };
Object.defineProperty(q, 'b', { value: new <<Other|||B>>() });`,
      `q.b`,
    ],
    [
      'a type predicate',
      `const isB = (u: unknown): u is B => typeof u === 'object';
const u: unknown = new <<Other|||B>>();`,
      `isB(u) ? u : new B()`,
    ],
    [
      'a caught value',
      `let b = new B();
try {
  throw new <<Other|||B>>();
} catch (e) {
  if (e && typeof e === 'object' && 'v' in e) b = e as B;
}`,
      `b`,
    ],
    [
      'a builder that drops one key at a time',
      `type Builder<T, Left extends string> = { [K in Left]: () => Builder<T, Exclude<Left, K>> } & {
  build: [Left] extends [never] ? () => T : null;
};
const step = (): unknown => ({ name: step, size: step, color: step, build: () => ({ b: new <<Other|||B>>() }) });
const q = step() as Builder<{ b: <<Other|||B>> }, 'name' | 'size' | 'color'>;
const p: Builder<{ b: B }, 'name' | 'size' | 'color'> = q;`,
      `p.name().size().color().build().b`,
    ],
    [
      'a state that gains one key at a time',
      `type Step<T, S> = {
  state: S;
  next: S extends { c: 1 } ? never : S extends { b: 1 } ? Step<T, S & { c: 1 }> : S extends { a: 1 } ? Step<T, S & { b: 1 }> : Step<T, S & { a: 1 }>;
  done: S extends { c: 1 } ? T : null;
};
const made = { b: new <<Other|||B>>() };
const step = (n: number): unknown => ({ state: {}, next: n > 0 ? step(n - 1) : undefined, done: n === 0 ? made : null });
const q = step(3) as Step<{ b: <<Other|||B>> }, {}>;
const p: Step<{ b: B }, {}> = q;`,
      `p.next.next.next.done.b`,
    ],
    [
      'a copied static factory',
      'class R extends B { static make(): B { return new this(); } }\nclass OtherFactory extends <<Other|||B>> { static make = R.make; }',
      'OtherFactory.make()',
    ],
    ['a dictionary', `${q}\nconst p: Record<string, B> = q;`, "p['b']!"],
    ['a spread', `${q}\nconst p: { b: B; n: number } = { n: 1, ...q };`, 'p.b'],
    [
      'a type that contains itself',
      `interface L { next: L | null; b: B }
interface M { next: M | null; b: <<Other|||B>> }
const q: M = { next: null, b: new <<Other|||B>>() };\nconst p: L = q;`,
      'p.b',
    ],
    ['a pattern', `${q}\nconst { b }: { b: B } = q;`, 'b'],
    ['an assigned pattern', `${q}\nlet b = new B();\n({ b } = q);`, 'b'],
    ['a loop', 'let b = new B();\nfor (b of [new <<Other|||B>>()]) {}', 'b'],
    ['a loop over a Set', 'let b = new B();\nfor (b of new Set([new <<Other|||B>>()])) {}', 'b'],
    ['a loop with a pattern', `${q}\nlet b = new B();\nfor ({ b } of [q]) {}`, 'b'],
    ['a function', 'const q = () => new <<Other|||B>>();\nconst p: () => B = q;', 'p()'],
    ['a function that returns a class', 'const q = () => <<Other|||B>>;\nconst p: () => typeof B = q;', 'new (p())()'],
    ['a callback', 'let b = new B();\n[new <<Other|||B>>()].forEach((x: B) => { b = x; });', 'b'],
    ['an iterable', 'const q = [new <<Other|||B>>()];\nconst p: Iterable<B> = q;', '[...p][0]!'],
    [
      'a type argument',
      `class X<T> { constructor(public v: T) {} }
const q = new X(new <<Other|||B>>());\nconst p: X<B> = q;`,
      'p.v',
    ],
    ['a class for a type parameter', 'const id = <T extends B>(b: T): B => b;', 'id(new <<Other|||B>>())'],
    ['an object for a type parameter', `const id = <T extends { b: B }>(o: T): B => o.b;\n${q}`, 'id(q)'],
    [
      'a type parameter of a class',
      `class X<T extends B> { v: T[] = []; get(): B { return this.v[0]!; } }
const x = new X< <<Other|||B>> >();\nx.v.push(new <<Other|||B>>());`,
      'x.get()',
    ],
    ['a spread argument', 'const mk = (b: B): B => b;', 'mk(...([new <<Other|||B>>()] as const))'],
    [
      'spread arguments',
      `const mk = (n: number, b: B): B => b;\nconst args = [1, new <<Other|||B>>()] as const;`,
      'mk(...args)',
    ],
    ['a list of classes', 'const E = [B, <<Other|||B>>][1]!;', 'new E()'],
    ['a list of objects', 'const q = [{ b: new B() }, { b: new <<Other|||B>>() }];', 'q[1]!.b'],
    [
      'a function without a result type',
      'const p = (n: number) => { if (n) return <<Other|||B>>; return B; };',
      'new (p(1))()',
    ],
    ['a generator', 'function* all() { yield B; yield <<Other|||B>>; }', 'new ([...all()][1]!)()'],
    [
      'a field that a subclass declares again',
      `class X { b: B = new B(); get(): B { return this.b; } }
class Y extends X { override b: <<Other|||B>> = new <<Other|||B>>(); }`,
      'new Y().get()',
    ],
    [
      'a static method of a subclass',
      `class X { static b(): B { return new B(); } static get(): B { return this.b(); } }
class Y extends X { static override b(): <<Other|||B>> { return new <<Other|||B>>(); } }`,
      'Y.get()',
    ],
    [
      'numeric keys',
      'const q: { [k: number]: <<Other|||B>> } = { 0: new <<Other|||B>>() };\nconst p: { [k: number]: B } = q;',
      'p[0]!',
    ],
    [
      'an object that is like an array',
      'const q = { 0: new <<Other|||B>>(), length: 1 };\nconst p: ArrayLike<B> = q;',
      'p[0]!',
    ],
    [
      'the keys of an enum',
      'enum K { a, b }\nconst q = { [K.a]: new <<Other|||B>>(), [K.b]: new B() };\nconst p: Record<K, B> = q;',
      'p[K.a]',
    ],
    [
      'an overload',
      `function load(a: string): B;
function load(a: number): <<Other|||B>>;
function load(a: string | number): B | Other { return typeof a === 'string' ? new B() : new <<Other|||B>>(); }
const p: (a: number) => B = load;`,
      'p(1)',
    ],
    ['call', 'const p = (b: B): B => b;', 'p.call(null, new <<Other|||B>>())'],
    [
      'call with a list of parameters',
      'const p = (...b: B[]): B => b[1]!;',
      'p.call(null, new B(), new <<Other|||B>>())',
    ],
    ['apply', 'const p = (b: B): B => b;', 'p.apply(null, [new <<Other|||B>>()])'],
    ['bind', 'const p = (b: B): B => b;', 'p.bind(null, new <<Other|||B>>())()'],
    [
      'a generic type in itself',
      `interface X<T> { v: T }\ninterface Y<T> { v: T }
const q: X<X<X<X< <<Other|||B>> >>>> = { v: { v: { v: { v: new <<Other|||B>>() } } } };
const p: Y<Y<Y<Y<B>>>> = q;`,
      'p.v.v.v.v',
    ],
    [
      'a generic type below other types',
      `interface X<T> { v: { t: T } }\ninterface Y<T> { v: { t: T } }
const x = <T>(t: T): X<T> => ({ v: { t } });
const q = x({ a: x({ a: x({ a: x(new <<Other|||B>>()) }) }) });
const p: Y<{ a: Y<{ a: Y<{ a: Y<B> }> }> }> = q;`,
      'p.v.t.a.v.t.a.v.t.a.v.t',
    ],
    ...[
      ['a Set', 'new Set([_])', 'ReadonlySet<_>', '[..._][0]!'],
      ['a Map', "new Map([['a', _]])", 'ReadonlyMap<string, _>', "_.get('a')!"],
      ['a list in a class', 'new Box([_])', 'Ref<readonly _[]>', '_.v[0]!'],
    ].map(([name, made, type, read]) => {
      const fill = (text: string | undefined, by: string) => text!.replace('_', () => by);
      const code = `class Box<T> { v: T; constructor(v: T) { this.v = v; } }
interface Ref<T> { readonly v: T }
class Group { all = ${fill(made, 'new <<Other|||B>>()')}; }
class Layer { all = ${fill(made, 'new Group()')}; }
class Scene { all = ${fill(made, 'new Layer()')}; }
interface GroupView { all: ${fill(type, 'B')} }
interface LayerView { all: ${fill(type, 'GroupView')} }
const p: { all: ${fill(type, 'LayerView')} } = new Scene();`;
      const last = [1, 2, 3].reduce((from) => fill(read, `${from}.all`), 'p');
      return [`three levels of classes in ${name}`, code, last] as [string, string, string];
    }),
    [
      'a type that is also deep inside a growing one',
      `interface X<T> { v: T; more?: X<T[]>; y: Y }
interface V<T> { v: T; more?: V<T[]>; y: W }
class Y { b = new <<Other|||B>>(); }
interface W { b: B }
const q: { x: X<number>; y: Y } = { x: { v: 1, y: new Y() }, y: new Y() };
const p: { x: V<number>; y: W } = q;`,
      'p.y.b',
    ],
    [
      'a type that is first found below three others',
      `class Box<T> { v: T; constructor(v: T) { this.v = v; } }
interface Ref<T> { readonly v: T }
class Order { b = new Box(new <<Other|||B>>()); }
class Customer { last = new Box(new Order()); }
class Shop { owner = new Box(new Customer()); first = new Order(); }
interface OrderView { b: Ref<B> }
interface CustomerView { last: Ref<OrderView> }
const p: { owner: Ref<CustomerView>; first: OrderView } = new Shop();`,
      'p.first.b.v',
    ],
    [
      'thirty levels',
      `const q = ${'{ a: '.repeat(30)}new <<Other|||B>>()${' }'.repeat(30)};
const p: ${'{ a: '.repeat(30)}B${' }'.repeat(30)} = q;`,
      `p${'.a'.repeat(30)}`,
    ],
  ])('%s with an object of another class', refuses);

  // Each step makes a new type, so without a limit the comparison does not end.
  const steps = (names: string, own: string) =>
    Array.from(names)
      .map((n, i) => `${n}: ${own}<${['T[]', '{ t: T }', 'Set<T>', '[T, T]', 'Map<string, T>'][i]}>;`)
      .join(' ');
  test.each(['abc', 'abcde'])(
    'a generic type that grows without end: %s',
    async (names) => {
      const code = (b: string) => `import { B } from './a.js';
class Other { x: number = -1; constructor() {} v(): number { return -7; } }
interface X<T> { v: T; ${steps(names, 'X')} }
interface Y<T> { v: T; ${steps(names, 'Y')} }
export const p = (q: X<${b}>): Y<B> => q;
`;
      expect((await check({ 'a.ts': classes, 'b.ts': code('B') })).verified).toContain('H.f');
      expect((await check({ 'a.ts': classes, 'b.ts': code('Other') })).verified).not.toContain('H.f');
    },
    30_000,
  );

  test('a type that adds a name in each step', async () => {
    const names = Array.from({ length: 60 }, (_, i) => `k${i}`);
    const code = (b: string) => `import { B } from './a.js';
class Other { x: number = -1; constructor() {} v(): number { return -7; } }
type Key = ${names.map((name) => `'${name}'`).join(' | ')};
type Style<T, V> = { css: T; b: V } & { [K in Key]: Style<T & Record<K, true>, V> };
const paint = (s: Style<{ k0: true }, B>): void => {};
export const main = (start: Style<{}, ${b}>): void => {
${names
  .slice(1, 10)
  .map((name) => `  paint(start.k0.${name});`)
  .join('\n')}
};
`;
    expect((await check({ 'a.ts': classes, 'b.ts': code('B') })).verified).toContain('H.f');
    expect((await check({ 'a.ts': classes, 'b.ts': code('Other') })).verified).not.toContain('H.f');
  }, 60_000);

  // The type of the whole list is the same for each item. TypeScript takes much longer to calculate it than the rest.
  test.each([
    ['objects', (i: number) => `{ a: ${i}, b: 'x${i}' }`, 2000],
    ['numbers', (i: number) => `${i / 8}`, 16_000],
  ])(
    'a long list of %s takes no longer for each item',
    async (_, item, size) => {
      const list = `const list = [${Array.from({ length: size }, (__, i) => item(i)).join(', ')}];\n`;
      const files = {
        'a.ts': classes,
        'b.ts': `import './a.js';\n${list}class Z { x = 0; }\nconst z = new Z();\nz.x = -9;\n`,
      };
      const start = process.cpuUsage();
      expect((await check(files)).verified).toEqual(expect.arrayContaining(['H.f', 'H.g']));
      expect(process.cpuUsage(start).user / 1000).toBeLessThan(15_000);
    },
    120_000,
  );

  const zero = '{ x: 0, v: () => 1 }';
  test.each([
    ['a function', `function make(): Z { return ${zero}; }\nconst z = make();`],
    ['an arrow function', `const make = (): Z => (${zero});\nconst z = make();`],
    [
      'a function with two results',
      `const make = (n: number): Z => { if (n) return ${zero}; return ${zero}; };\nconst z = make(1);`,
    ],
    ['a list', `const list: Z[] = [${zero}];\nconst z = list[0]!;`],
    ['a property', `const { z }: { z: Z } = { z: ${zero} };`],
    ['a conditional', `const z: Z = Date.now() > 0 ? ${zero} : ${zero};`],
    ['a map', `const list: Z[] = [1].map(() => (${zero}));\nconst z = list[0]!;`],
    ['an argument', `const first = (list: Z[]) => list[0]!;\nconst z = first([${zero}]);`],
  ])('a store in an object literal from %s', async (_, code) => {
    const store = `class Z { x: number = 0; constructor() {} v(): number { return 1; } }\n${code}\nz.x = -9;\n`;
    expect((await check({ 'a.ts': classes, 'b.ts': "import './a.js';\n" + store })).verified).toContain('H.g');
  });

  const shape = 'const s: { x: number; v(): number } = b;';
  test.each([
    ['a property', 'const q = { b };\nconst p: { b: Z } = q;', 'p.b'],
    ['a function', 'const q = () => b;\nconst p: () => Z = q;', 'p()'],
    ['a cast', 'const q = { b };\nconst p = q as { b: Z };', 'p.b'],
    ['a cast of an array', 'const p = [b] as unknown as Z[];', 'p[0]!'],
    ['a variable with its shape', 'let s = { x: 1, v: () => 1 };\ns = b;\nconst z: Z = s;', 'z'],
    ['a literal with its shape', `${shape}\nconst q = { z: s };\nconst p: { z: Z } = q;`, 'p.z'],
    ['a list with its shape', `${shape}\nconst q = [{ z: s }];\nconst p: { z: Z }[] = q;`, 'p[0]!.z'],
    ['a literal beside it', `${shape}\nconst p: Z[] = [s, { x: 0, v: () => 1 }];`, 'p[0]!'],
    ['a list without a type beside a literal', 'const q = [{ x: 0, v: () => 1 }, b];\nconst p: Z[] = q;', 'p[1]!'],
    ['a choice with a literal', 'const p: Z = Date.now() > 0 ? b : { x: 0, v: () => 1 };', 'p'],
    ['a map with a literal', 'const p: Z[] = [1, 2].map((n) => (n > 1 ? b : { x: 0, v: () => 1 }));', 'p[1]!'],
    ['a function with its shape', `${shape}\nconst q = { z: () => s };\nconst p: { z(): Z } = q;`, 'p.z()'],
    [
      'a new property with its shape',
      `${shape}\nconst q = { z: { x: 1, v: () => 1 } };\nq.z = s;\nconst p: { z: Z } = q;`,
      'p.z',
    ],
  ])('a store against an invariant through %s', async (_, code, place) => {
    const store = (b: string) => `import { B, H } from './a.js';
class Z { x: number = 0; constructor() {} v(): number { return 1; } }
const b = new ${b}();
${code}
${place}.x = -9;
export const g = () => new H().g(new B());
export const x = () => b.x;
`;
    expect(run(classes + store('B').replace(/^import.*/, ''), 'x')['x']()).toBe(-9);
    expect((await check({ 'a.ts': classes, 'b.ts': store('B') })).verified).not.toContain('H.g');
  });

  test('a store in an object of its own class', async () => {
    const store = `class Z { x: number = 0; constructor() {} v(): number { return 1; } }
const p: { z: Z } = { z: new Z() };
p.z.x = -9;
const list: Z[] = [new Z()];
list[0]!.x = -9;
`;
    expect((await check({ 'a.ts': classes, 'b.ts': "import './a.js';\n" + store })).verified).toContain('H.g');
  });

  const bad = `class Bad {
  /** @param {number} n */
  v(n) { return -7; }
}
`;
  const mixin = `const mix = (X) => class extends X {};\nclass E extends mix(<<Other|||B>>) {}`;
  const field = (type: string) => `class R {
  constructor() {
    /** @type {${type}} */
    this.b = new B();
  }
}
const r = new R();
r.b = new <<Other|||B>>();`;
  test.each([
    ['a constant', '/** @type {typeof B} */\nconst E = <<Other|||B>>;'],
    [
      'a mixin in a property',
      `${mixin}\nconst q = { b: new E() };
/** @type {{ b: B }} */
const p = q;`,
      `p.b`,
    ],
    [
      'a mixin below a union',
      `${mixin}\nconst q = { b: new E() };
/** @type {{ b: B } | { c: number }} */
const p = q;`,
      `p.b`,
    ],
    [
      'a mixin returned by a function',
      `${mixin}\nconst g = () => new E();
/** @type {() => B} */
const p = g;`,
      `p()`,
    ],
    [
      'a mixin constructor in a property',
      `${mixin}\nconst q = { C: E };
/** @type {{ C: typeof B }} */
const p = q;`,
      `new p.C()`,
    ],
    ['a mixin and a union with null', `${mixin}\n/** @type {B | null} */\nconst b = new E();`, '/** @type {B} */ (b)'],
    [
      'a mixin and a union with a string',
      `${mixin}\n/** @type {B | string} */\nconst b = new E();`,
      '/** @type {B} */ (b)',
    ],
    ['a mixin and an array', `${mixin}\n/** @type {(B | null)[]} */\nconst b = [new E()];`, '/** @type {B} */ (b[0])'],
    [
      'an assignment in a cast',
      `${bad}/** @type {typeof B} */\nlet E = B;\nconst any = /** @type {any} */ (E = <<Bad|||B>>);`,
    ],
    [
      'an array of a class that fits nowhere',
      `${bad}const all = [<<Bad|||B>>];\n/** @type {(typeof B)[]} */\nconst list = all;`,
      'new list[0]()',
    ],
    ['a store in a field', field('B'), 'r.b'],
    ['a store in a field that can be null', field('B | null'), '/** @type {B} */ (r.b)'],
    ['a constant without a type', 'const E = <<Other|||B>>;'],
    ['a mixin', 'const mix = (X) => class extends X {};\nclass E extends mix(<<Other|||B>>) {}'],
    [
      'a mixin with a type parameter',
      `/** @type {typeof B} */
const X = <<Other|||B>>;
/** @template {new (...rest: any[]) => B} T
 * @param {T} Base */
const mix = (Base) => class extends Base {};
class E extends mix(X) {}`,
    ],
  ])('%s in JavaScript', async (_, code, made = 'new E()') => {
    const source = `export class B {
  /** @returns {number}
   * @ensures result === 1 */
  v() { return 1; }
}
export class H {
  /** @param {B} b
   * @returns {number}
   * @ensures result === 1 */
  f(b) { return b.v(); }
}
class Other { v() { return -7; } }
${code}
export const f = () => new H().f(${made});
`;
    const [wrong, right] = twins(source);
    expect(run(wrong, 'f')['f']()).toBe(-7);
    for (const isolated of [false, true]) {
      expect((await check({ 'a.js': wrong }, isolated)).verified).not.toContain('H.f');
      expect((await check({ 'a.js': right }, isolated)).verified).toContain('H.f');
    }
  });

  test('a cast is trusted, also around a part', async () => {
    const files = {
      'a.ts': classes,
      'b.ts': `import { B, H } from './a.js';
class A { x: number = 0; }
export const f = (a: A, test: boolean) => new H().f((test ? a : new B()) as B);
export const g = (a: A) => new H().f(([a] as B[])[0]!);
`,
    };
    expect((await check(files)).verified).toContain('H.f');
  });

  test.each([
    ['an array assignment', 'let z = new Z(); const ks = [new <<K|||Z>>()]; [z] = ks;'],
    ['a nested object assignment', 'let z = new Z(); const ks = { data: [new <<K|||Z>>()] }; ({ data: [z] } = ks);'],
    ['a constant', 'const E: typeof Z = <<K|||Z>>;\nconst z = new E();'],
    ['a parameter', 'const make = (E: typeof Z): Z => new E();\nconst z = make(<<K|||Z>>);'],
    ['a conditional', 'const z = new (Date.now() > 0 ? <<K|||Z>> : Z)();'],
  ])('a store against an invariant through %s', async (_, code) => {
    const counter = `/** @invariant this.n >= 0 */
export class K {
  n = 0;
  m = 0;
  /** @ensures result >= 0 */
  get(): number { return this.n; }
}
`;
    const [wrong, right] = twins(
      `class Z { n = 1; m = 2; get() { return 0; } }\nexport function f() { ${code} z.n = -9; return z.get(); }\n`,
    );
    expect(run(counter + wrong, 'f')['f']()).toBe(-9);
    const load = "import { K } from './a.js';\n";
    expect((await check({ 'a.ts': counter, 'b.ts': load + wrong })).verified).not.toContain('K.get');
    expect((await check({ 'a.ts': counter, 'b.ts': load + right })).verified).toContain('K.get');
  });

  test.each([
    ['a value', 'K | Q', '', 'const put = (z: Z) => { z.n = -9; };', 'u'],
    ['an array', '(K | Q)[]', '[', 'const put = (z: Z[]) => { z[0]!.n = -9; };', 'u[0]!'],
    ['a Set', 'Set<K | Q>', 'new Set([', 'const put = (z: Set<Z>) => { for (const x of z) x.n = -9; };', '[...u][0]!'],
    [
      'a Map',
      'Map<number, K | Q>',
      'new Map([[0,',
      'const put = (z: Map<number, Z>) => { z.get(0)!.n = -9; };',
      'u.get(0)!',
    ],
  ])('a store through %s of one of two classes', async (_, type, open, put, item) => {
    const close = { '': '', '[': ']', 'new Set([': '])', 'new Map([[0,': ']])' }[open];
    const counter = (name: string) => `/** @invariant this.n >= 0 */
export class ${name} {
  n = 0;
  m = 0;
  /** @ensures result >= 0 */
  get(): number { return this.n; }
}
`;
    const code = `class Z { n = 0; m = 0; get(): number { return 1; } }
${put}
const both = (u: ${type}) => { put(u); return ${item}.get(); };
export const f = () => both(${open}new K()${close});
export const g = () => both(${open}new Q()${close});
`;
    const classes = counter('K') + counter('Q');
    const node = run(classes + code, 'f', 'g');
    expect([node['f'](), node['g']()]).toEqual([-9, -9]);
    const { verified } = await check({ 'a.ts': classes, 'b.ts': "import { K, Q } from './a.js';\n" + code });
    expect(verified).toEqual(['K.constructor', 'Q.constructor']);
  });
});

describe('a base class that another file names through an object', () => {
  const a = `export class B {
  constructor() {
    /** @type {number} */
    this.y = 1;
  }
  /** @returns {number}
   * @ensures result === 1 */
  v() { return 1; }
  get w() { return this.y; }
}
export class H {
  /** @param {B} b
   * @returns {number}
   * @ensures result === 1 */
  f(b) { return b.v(); }
  /** @param {B} b
   * @returns {number}
   * @ensures Object.is(result, b.y) */
  g(b) { return b.w; }
}
`;
  const own = '{ v() { return -7; } get w() { return -7; } }';
  const users = async (code: string, isolated: boolean, reverse = false) => {
    const files = Object.entries({ 'a.js': a, 'b.js': `import { B } from './a.js';\n${code}\n` });
    const { verified } = await check(Object.fromEntries(reverse ? files.toReversed() : files), isolated);
    return verified.filter((name) => name.startsWith('H.'));
  };
  test.each([
    ['a global', 'globalThis.GX = B;', 'GX'],
    ['a member of the global object', 'globalThis.GX = B;', 'globalThis.GX'],
    ['a member of a global that the files do not set', '', 'globalThis.lib.GX'],
    ['a member of a built-in object', 'Reflect.GX = B;', 'Reflect.GX'],
    ['a class of the browser that a file replaces', 'globalThis.HTMLElement = B;', 'HTMLElement'],
    ['the same through window', 'globalThis.window = globalThis;\nwindow.EventTarget = B;', 'EventTarget'],
    ['a member of a package', "import fs from 'node:fs';\nfs.GX = B;", 'fs.GX'],
  ])('%s', async (_, store, base) => {
    for (const isolated of [false, true])
      for (const reverse of [false, true])
        expect(await users(`${store}\nexport class E extends ${base} ${own}`, isolated, reverse)).toEqual([]);
  });

  test.each(['Map', 'globalThis.Map', 'Intl.Collator', 'EventTarget', 'HTMLElement'])(
    'but %s is a class of the language or the browser',
    async (base) => {
      expect(await users(`export class E extends ${base} ${own}`, true)).toEqual(['H.f', 'H.g']);
    },
  );

  test('and so is a class of a package', async () => {
    for (const load of ["import { EventEmitter } from 'node:events';", "import events from 'node:events';"])
      expect(
        await users(`${load}\nexport class E extends ${load.includes('{') ? '' : 'events.'}EventEmitter ${own}`, true),
      ).toEqual(['H.f', 'H.g']);
  });

  test('a class that --isolated imports by the name of a package', async () => {
    const folder = join(root, 'workspace');
    const save = (path: string, text: string) => {
      mkdirSync(join(folder, path, '..'), { recursive: true });
      writeFileSync(join(folder, path), text);
      return join(folder, path);
    };
    // The files of `exports` need not exist, as in a package that is not built.
    const manifest = (name: string) => JSON.stringify({ name, type: 'module', exports: './dist/a.js' });
    save('one/package.json', manifest('@x/one'));
    save('two/package.json', manifest('two'));
    save('two/node_modules/lib/package.json', manifest('lib'));
    symlinkSync(
      join(folder, 'one'),
      (mkdirSync(join(folder, 'two/node_modules/@x')), join(folder, 'two/node_modules/@x/one')),
    );
    const base = save('one/a.js', a);
    const check = async (path: string, from: string) => {
      const files = [base, save(path, `import { B } from '${from}';\nexport class E extends B ${own}\n`)];
      const { verified, diagnostics } = await verify(files, { isolated: true, numericMode: 'float64' });
      return { verified, messages: diagnostics.map((d) => d.message).join('\n') };
    };
    for (const from of ['@x/one', '@x/one/a.js']) {
      const { verified, messages } = await check('one/b.js', from);
      expect(verified).not.toContain('H.f');
      expect(verified).not.toContain('H.g');
      expect(messages).toContain(
        `E in b.js may be a subclass of B. Cannot import '${from}': this is the package being checked`,
      );
    }
    const linked = await check('two/b.js', '@x/one');
    expect(linked.verified).not.toContain('H.f');
    expect(linked.messages).toContain("Cannot import '@x/one' with --isolated: it is a link to");
    for (const from of ['lib', 'node:fs'])
      expect((await check('two/b.js', from)).verified).toEqual(expect.arrayContaining(['H.f', 'H.g']));
  });

  test('but not a class with a stand-in for a class of the language', async () => {
    const files = (none: string) => ({
      'a.js': a,
      'b.ts': `import { B } from './a.js';\nconst Base = typeof Error === 'undefined' ? (${none} as unknown as typeof Error) : Error;\nexport class E extends Base { v(): number { return -7; } }\n`,
    });
    expect((await check(files('class {}'))).verified).toContain('H.f');
    expect((await check(files('B'))).verified).not.toContain('H.f');
  });

  test('the message says which base is unknown', async () => {
    const { messages } = await check({
      'a.js': a,
      'b.js': `import { B } from './a.js';\nlet Q = B;\nexport class E extends Q ${own}\n`,
    });
    expect(messages).toContain(
      'B.v is overridden in E, at b.js:3. The code does not show which class Q is, the base of E',
    );
  });
});

test.each([false, true])(
  'isolated calls account for skipped overrides with checkedFrames=%s (#2508)',
  async (checkedFrames) => {
    const point = `export class Point {
  x=0;
  /** @reads none
   * @writes this.x
   * @ensures this.x===0 */
  clear(){ this.x=0; }
  /** @ensures this.x===0 */
  run(){ this.clear(); }
}`;
    const bad = `export class Bad extends Point { clear(){ this.x=1; } }`;
    const { Bad } = evaluate(point + '\n' + bad, 'Bad');
    const instance = new Bad();
    instance.run();
    expect(instance.x).toBe(1);

    const override = "import {Point} from './point.js';\n" + bad;
    const [file, other] = write({ 'point.js': point, 'other.js': override });
    const session = createVerificationSession();
    const check = () => session.verify([file!], { isolated: true, checkedFrames, otherFiles: [other!] });
    const rejected = async () => {
      const result = await check();
      expect(result.verified).toEqual(['Point.clear']);
      expect(result.diagnostics).toMatchObject([
        { message: expect.stringContaining('Point.clear is overridden in Bad') },
      ]);
    };
    await rejected();
    writeFileSync(other!, 'export class Unrelated { clear(){} }');
    expect((await check()).verified.toSorted()).toEqual(['Point.clear', 'Point.run']);
    expect((await check()).reused).toBe(2);
    writeFileSync(other!, override);
    await rejected();
  },
);
