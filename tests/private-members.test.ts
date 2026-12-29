// Private fields and methods of a class in the default mode (#505). Each wrong program must fail, and a run in Node
// shows that it really breaks its contract. A method `peek` without a contract reads the private field for that run.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import { methodContracts } from '../packages/core/src/jsdoc.js';
import { verify } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-private-members-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
async function check(source: string, ext = 'ts') {
  const folder = join(root, String(count++));
  mkdirSync(folder);
  const path = join(folder, 'main.' + ext);
  writeFileSync(path, source);
  const { verified, diagnostics } = await verify([path]);
  return { verified: verified.toSorted(), messages: diagnostics.map((d) => d.message), diagnostics };
}
/** The classes of a source, as Node runs them. */
const run = (source: string, ...names: string[]) =>
  evaluate(
    ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
      .outputText,
    ...names,
  );

const counter = (store: string) => `export class Counter {
  #n: bigint;
  constructor() {
    this.#n = 0n;
  }
  /** @ensures this.#n === k */
  set(k: bigint): void {
    this.#n = ${store};
  }
  peek(): bigint { return this.#n; }
}
`;

describe('a private field', () => {
  test('verifies the class of the issue, and fails a wrong store', async () => {
    expect(await check(counter('k'))).toMatchObject({ verified: ['Counter.set'], messages: [] });
    const wrong = counter('k + 1n');
    const report = await check(wrong);
    expect(report).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
    const k = BigInt(report.diagnostics[0]!.counterexample!.k!);
    const object = new (run(wrong, 'Counter').Counter)();
    object.set(k);
    expect(object.peek()).not.toBe(k);
  });

  test('verifies the same class in JavaScript', async () => {
    const source = (store: string) => `export class Counter {
  /** @type {bigint} */
  #n = 0n;
  /** @param {bigint} k
   * @ensures this.#n === k */
  set(k) { this.#n = ${store}; }
  peek() { return this.#n; }
}`;
    expect(await check(source('k'), 'js')).toMatchObject({ verified: ['Counter.set'], messages: [] });
    expect((await check(source('k - 1n'), 'js')).messages).toEqual(['Postcondition failed']);
    const object = new (run(source('k - 1n'), 'Counter').Counter)();
    object.set(3n);
    expect(object.peek()).toBe(2n);
  });

  const pair = (requires: string) => `export class Cell {
  #n: number = 0;
  /**${requires}
   * @ensures Object.is(other.#n, old(other.#n)) */
  reset(other: Cell): void { this.#n = 5; }
  /** @ensures Object.is(this.#n, old(other.#n) + 1) */
  after(other: Cell): void { this.#n = other.#n + 1; }
  peek(): number { return this.#n; }
}
`;
  test('can be the field of another object of the class, which can be this one', async () => {
    const report = await check(pair(''));
    expect(report.verified).toEqual(['Cell.after']);
    expect(report.messages).toEqual(['Postcondition failed']);
    expect(report.diagnostics[0]!.counterexample).toMatchObject({ 'alias.this.other': 'true' });
    const cell = new (run(pair(''), 'Cell').Cell)();
    cell.reset(cell);
    expect(cell.peek()).toBe(5);
    expect((await check(pair(' @requires other !== this'))).verified).toEqual(['Cell.after', 'Cell.reset']);
  });

  const limited = (first: string, body = 'this.#n = k;') => `/** @invariant this.#n >= 1 */
export class Level {
  #n: number = ${first};
  /** @ensures result >= 1 */
  get(): number { return this.#n; }
  /** @requires k >= 1 */
  set(k: number): void { ${body} }
}
`;
  test('is checked against the class invariant from its first value on', async () => {
    expect(await check(limited('1'))).toMatchObject({
      verified: ['Level.constructor', 'Level.get', 'Level.set'],
      messages: [],
    });
    expect((await check(limited('0'))).messages).toEqual(['Field initializers do not establish the class invariant']);
    expect(new (run(limited('0'), 'Level').Level)().get()).toBe(0);
    const wrong = limited('1', 'this.#n = k - 1;');
    expect((await check(wrong)).messages).toEqual(['Precondition failed calling Level invariant at exit']);
    const level = new (run(wrong, 'Level').Level)();
    level.set(1);
    expect(level.get()).toBe(0);
  });

  test('of another object keeps the invariant of that object in a method with a loop', async () => {
    const spoiled = (invariant: string, first: string, type: string, stored: string) => `/** @invariant ${invariant} */
export class P {
  #x: ${type};
  next: P;
  constructor() { this.#x = ${first}; this.next = this; }
  /** @ensures true */
  spoil(n: bigint): void {
    const old = this.next;
    for (let i = 0n; i < n; i++) { this.next = this.next.next; }
    const p = this.next;
    if (p !== this && p !== old) p.#x = ${stored};
  }
  /** @ensures true */
  own(n: bigint): void {
    for (let i = 0n; i < n; i++) { this.next = this.next.next; }
  }
  /** @ensures result */
  holds(): boolean { return ${invariant}; }
  link(p: P): void { this.next = p; }
}
`;
    for (const source of [
      spoiled('this.#x <= 1', '0', 'number', '100'),
      spoiled('this.#x !== null', '0', 'number | null', 'null'),
    ])
      for (const text of [source, source.replaceAll('#x', 'x')]) {
        expect(await check(text)).toMatchObject({
          verified: ['P.constructor', 'P.holds', 'P.link', 'P.own'],
          messages: [
            'A write that can break the invariant of another object is unsupported in a method with a loop or an await',
          ],
        });
        const { P } = run(text, 'P');
        const [a, b, c] = [new P(), new P(), new P()];
        a.link(b);
        b.link(c);
        a.spoil(1n);
        expect(c.holds()).toBe(false);
      }
  });

  test('of the object itself can change in a method with a loop', async () => {
    const source = `/** @invariant this.#low <= this.#high */
export class Range {
  #low: number;
  #high: number;
  constructor() { this.#low = 0; this.#high = 1; }
  /** @requires x <= 1
   * @ensures this.#low === x */
  lower(x: number, n: bigint): void {
    let count = 0n;
    for (let i = 0n; i < n; i++) { count += 1n; }
    this.#high = 1;
    this.#low = x;
  }
}
`;
    expect(await check(source)).toMatchObject({ verified: ['Range.constructor', 'Range.lower'], messages: [] });
    expect((await check(source.replace('this.#high = 1;\n', 'this.#high = x - 1;\n'))).verified).not.toContain(
      'Range.lower',
    );
  });

  test('gets its first value before a constructor that is checked', async () => {
    const source = (limit: string) => `/** @invariant this.#low <= this.#high */
export class Range {
  #low: number = 0;
  #high: number;
  /** @requires ${limit} */
  constructor(high: number) { this.#high = high; }
  /** @ensures result === true */
  ordered(): boolean { return this.#low <= this.#high; }
}
`;
    expect((await check(source('high >= 0'))).verified).toEqual(['Range.constructor', 'Range.ordered']);
    const report = await check(source('high >= -1'));
    expect(report.messages).toEqual(['The constructor of Range does not establish the class invariant']);
    expect(new (run(source('high >= -1'), 'Range').Range)(-1).ordered()).toBe(false);
  });
});

describe('a private method', () => {
  const source = (claim: string) => `export class Pair {
  #a: number = 1;
  #b: number = 2;
  #sum(): number { return this.#a + this.#b; }
  /** @ensures Object.is(result, ${claim}) */
  total(): number { return this.#sum(); }
}
`;
  test('runs where it is called', async () => {
    expect(await check(source('this.#a + this.#b'))).toMatchObject({ verified: ['Pair.total'], messages: [] });
    expect((await check(source('this.#a'))).messages).toEqual(['Postcondition failed']);
    expect(new (run(source(''), 'Pair').Pair)().total()).not.toBe(1);
  });
});

describe('stays rejected', () => {
  const member = (line: string, before = '') => `${before}export class C {
  #n: number = 0;
  ${line}
}
`;
  test.each([
    [
      'a test with in',
      member('/** @ensures result === true */\n  has(o: C): boolean { return #n in o; }'),
      /The operator in is supported only for a lookup table/,
    ],
    [
      'a static private field',
      member('static #count = 0;\n  /** @ensures result === 0 */\n  count(): number { return C.#count; }'),
      /C\.#count is a static member of a class/,
    ],
    [
      'a private accessor that is written',
      member('set #w(x: number) { this.#n = x; }\n  /** @ensures this.#n === 3 */\n  put(): void { this.#w = 3; }'),
      /C\.#w is an accessor/,
    ],
  ])('%s', async (_, source, message) => {
    const report = await check(source);
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toMatch(message);
  });

  test('a private name that a base class and a subclass both declare', async () => {
    const source = `export class Base {
  /** @type {number} */
  #n = 1;
  /** @param {number} k
   * @ensures Object.is(this.#n, k) */
  setBase(k) { this.#n = k; }
}
export class Derived extends Base {
  /** @type {number} */
  #n = 2;
  /** @returns {number}
   * @ensures result === 7 */
  both() { this.#n = 5; super.setBase(7); return this.#n; }
}`;
    const report = await check(source, 'js');
    expect(report.verified).toEqual([]);
    expect(report.messages).toContain(
      '#n is a private field of Derived and of Base, and an object can have both. Give one of them another name',
    );
    // One field `#n` for both classes would make the result 7.
    expect(new (run(source, 'Derived').Derived)().both()).toBe(5);
  });

  test('a counterexample has the value of a private field', async () => {
    const source = (value: string) => `export class G {
  #v: number;
  constructor() { this.#v = 0; }
  /** @ensures Object.is(result, ${value}) */
  get(): number { return this.#v; }
}`;
    expect(await check(source('this.#v'))).toMatchObject({ verified: ['G.get'], messages: [] });
    const { messages, diagnostics } = await check(source('0'));
    expect(messages).toEqual(['Postcondition failed']);
    const { counterexample } = diagnostics[0]!;
    expect(counterexample).toHaveProperty(['this.#v'], counterexample!.$result);
  });

  // The names that the lowering once gave to the elements of a view and to the contents of an array.
  test.each(['#cells', '#start', '#contents', '#ordinary', '#map'])(
    '%s is no name that the check uses itself',
    async (name) => {
      const source = (value: number) => `class Vertex {
  /** @type {number} */ ${name} = 0;
  /** @type {Vertex} */ next = this;
  /** @param {number} i
   * @param {number} x
   * @requires float64View(this.data)
   * @requires this.data.length === 4
   * @requires i === 1
   * @ensures this.${name} === ${value}
   * @ensures Object.is(this.data[1],x)
   */
  set(i,x) { this.${name} = 7; this.data[i]=x; }
  /** @param {number} i
   * @param {number} x
   * @requires float64View(this.data)
   * @requires this.data.length === 4
   * @requires i === 1
   * @ensures Object.is(this.data[1],x)
   */
  other(i,x) { this.data[i]=x; this.next.${name} = 7; }
}`;
      const path = join(root, `hidden${count++}.js`);
      const isolated = async (value: number) => {
        writeFileSync(path, source(value));
        const { verified, diagnostics } = await verify([path], { isolated: true });
        return { verified: verified.toSorted(), messages: diagnostics.map((d) => d.message) };
      };
      expect(await isolated(7)).toEqual({ verified: ['Vertex.other', 'Vertex.set'], messages: [] });
      expect(await isolated(8)).toEqual({ verified: ['Vertex.other'], messages: ['Postcondition failed'] });
    },
  );

  test('no private field has the name of the index of a clause about every element', async () => {
    const source = (name: string, value = 7) => `class Vertex {
  /** @type {number} */ ${name} = 0;
  /** @param {number} x
   * @requires float64View(this.data)
   * @requires this.data.length === 4
   * @ensures this.${name} === ${value}
   * @ensures unchangedRange(this.data, 2, 4)
   */
  set(x) { this.${name} = 7; this.data[1] = x; }
}`;
    // The index has the position of the clause in the text with the contracts in the body.
    const parsed = ts.createSourceFile('main.js', source('#index000'), ts.ScriptTarget.ES2022, true);
    const at = methodContracts(parsed).text.lastIndexOf('this.data, 2');
    expect(String(at)).toHaveLength(3);
    const path = join(root, `hidden${count++}.js`);
    for (const [value, verified] of [
      [7, ['Vertex.set']],
      [8, []],
    ] as const) {
      writeFileSync(path, source('#index' + at, value));
      const report = await verify([path], { isolated: true });
      expect(report.verified).toEqual(verified);
      expect(report.diagnostics.map((d) => d.message)).toEqual(verified.length ? [] : ['Postcondition failed']);
    }
  });
});
