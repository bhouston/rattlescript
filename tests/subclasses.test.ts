// Classes with a base class in the default mode (#505). Each wrong program must fail or be rejected, and a run in Node
// shows that it really breaks its contract.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-subclasses-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
/** Check the first of the files. */
async function check(source: string, ext = 'ts', others: Record<string, string> = {}) {
  const folder = join(root, String(count++));
  mkdirSync(folder);
  const files = { ['main.' + ext]: source, ...others };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  const { verified, diagnostics } = await verify([join(folder, 'main.' + ext)]);
  return { verified: verified.toSorted(), messages: diagnostics.map((d) => d.message) };
}
/** The classes of a source, as Node runs them. */
const run = (source: string, ...names: string[]) =>
  evaluate(
    ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
      .outputText,
    ...names,
  );
const unsupported = /Unsupported top-level class/;

test('an abstract call in the terminal branch of a scalar method', async () => {
  const source = `export abstract class Parser {
  protected abstract parse(text: string): number;

  /** @ensures implies(text === '', result === 0) */
  run(text: string): number {
    return text === '' ? 0 : this.parse(text);
  }
}`;
  expect(await check(source)).toEqual({ verified: ['Parser.run'], messages: [] });
  expect((await check(source.replace('result === 0', 'result === 1'))).messages[0]).toContain('ostcondition');
  for (const other of [
    source.replace("text === '',", "text !== '',"),
    source.replace('this.parse(text)', 'this.parse(text) + 1'),
    source.replace('result === 0', 'this === this'),
  ])
    expect((await check(other)).verified).toEqual([]);
});

describe('a class with a base class', () => {
  const source = (stored: string) => `export class Base {
  x: number = 0;
  /** @ensures Object.is(this.x, k) */
  setX(k: number): void { this.x = k; }
}
export class Derived extends Base {
  y: number = 1;
  /** @ensures Object.is(this.y, k) */
  setY(k: number): void { this.y = ${stored}; }
  /** @ensures Object.is(this.x, k) */
  inherited(k: number): void { this.setX(k); }
  /** @ensures Object.is(this.x, k) */
  above(k: number): void { super.setX(k); }
}
`;
  test('is checked', async () => {
    expect(await check(source('k'))).toEqual({
      verified: ['Base.setX', 'Derived.above', 'Derived.inherited', 'Derived.setY'],
      messages: [],
    });
    const report = await check(source('k + 1'));
    expect(report.verified).toEqual(['Base.setX', 'Derived.above', 'Derived.inherited']);
    expect(report.messages).toEqual(['Postcondition failed']);
    const object = new (run(source('k + 1'), 'Derived').Derived)();
    object.setY(1);
    expect(object.y).toBe(2);
  });

  test('is checked in JavaScript', async () => {
    const js = (stored: string) => `export class Base {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
}
export class Derived extends Base {
  constructor() {
    super();
    /** @type {number} */
    this.y = 1;
  }
  /** @param {number} k
   * @ensures Object.is(this.y, k + this.x) */
  setY(k) { this.y = ${stored}; }
}`;
    expect(await check(js('k + this.x'), 'js')).toEqual({ verified: ['Derived.setY'], messages: [] });
    const report = await check(js('k'), 'js');
    expect(report.messages).toEqual(['Postcondition failed']);
    expect(report.messages.join()).not.toMatch(unsupported);
  });

  test('can have type arguments, implements and a base class in another file', async () => {
    const base = `export class Box<T> {
  n: number = 0;
}
`;
    const main = (stored: string) => `import { Box } from './box.js';
interface Named { name: string }
export class NumberBox extends Box<number> implements Named {
  name: string = 'box';
  /** @ensures Object.is(this.n, k) */
  set(k: number): void { this.n = ${stored}; }
}
`;
    expect(await check(main('k'), 'ts', { 'box.ts': base })).toEqual({ verified: ['NumberBox.set'], messages: [] });
    expect((await check(main('-k'), 'ts', { 'box.ts': base })).messages).toEqual(['Postcondition failed']);
  });

  test('can have an abstract base class, whose abstract methods no method can call', async () => {
    const report = await check(`export abstract class Shape {
  abstract area(): number;
  /** @ensures result >= 0 */
  twice(): number { return this.area() * 2; }
}
export class Square extends Shape {
  side: number = 1;
  /** @ensures Object.is(result, this.side) */
  area(): number { return this.side; }
}
`);
    expect(report.verified).toEqual(['Square.area']);
    expect(report.messages).toEqual(['Expected a unique instance method Shape.area']);
  });

  test.each([
    [
      'an unsupported built-in class',
      'class Failure extends Array<number> {',
      /Cannot resolve Array, the base class of Failure/,
    ],
    [
      'a class that an expression gives',
      'const mix = (b: typeof Object) => b;\nclass Failure extends mix(Object) {',
      /Cannot resolve mix\(Object\), the base class of Failure/,
    ],
  ])('is rejected with %s as its base class', async (_, head, message) => {
    const report = await check(`export ${head}
  code: number = 0;
  /** @ensures Object.is(result, this.code) */
  get(): number { return this.code; }
}
`);
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toMatch(message);
  });
});

describe('an overridden method', () => {
  test('is rejected where a method of the base class calls it', async () => {
    const source = `export class Base {
  val(): number { return 1; }
  /** @ensures result === 1 */
  get(): number { return this.val(); }
}
export class Derived extends Base {
  val(): number { return 2; }
  /** @ensures result === 2 */
  two(): number { return 2; }
}
`;
    const report = await check(source);
    expect(report.verified).toEqual(['Derived.two']);
    expect(report.messages).toEqual(['Base.val is overridden in Derived']);
    expect(new (run(source, 'Derived').Derived)().get()).toBe(2);
  });

  test('is rejected where a call goes through the type of the base class', async () => {
    const source = `export class Base {
  val(): number { return 1; }
}
export class Derived extends Base {
  val(): number { return 2; }
}
export class User {
  /** @ensures result === 1 */
  get(b: Base): number { return b.val(); }
}
`;
    const report = await check(source);
    expect(report.verified).toEqual([]);
    expect(report.messages).toContain('Base.val is overridden in Derived');
    const { User, Derived } = run(source, 'User', 'Derived');
    expect(new User().get(new Derived())).toBe(2);
  });

  test('is rejected where the subclass is in another file of the run', async () => {
    const report = await check(
      `export class Base {
  val(): number { return 1; }
  /** @ensures result === 1 */
  get(): number { return this.val(); }
}
`,
      'ts',
      {
        'derived.ts': `import { Base } from './main.js';
export class Derived extends Base {
  val(): number { return 2; }
  /** @ensures result === 2 */
  two(): number { return 2; }
}
`,
      },
    );
    // The check of main.ts alone does not read derived.ts.
    expect(report).toEqual({ verified: ['Base.get'], messages: [] });
  });
});

const base = `/** @invariant this.x >= 0 */
export class Base {
  x: number;
  /** @requires x >= 0 */
  constructor(x: number) { this.x = x; }
  /** @ensures result >= 0 */
  get(): number { return this.x; }
}
`;
const checkedBase = ['Base.constructor', 'Base.get'];

describe('the invariant of a base class', () => {
  const derived = (members: string) => `${base}export class Derived extends Base {
  ${members}
}
`;
  const one = '/** @ensures result === 1 */\n  one(): number { return 1; }';

  test('holds for an object of a subclass, whose constructor and methods are all checked', async () => {
    const source = derived(`y: number = 7;
  /** @requires 0 <= x && x <= 7 */
  constructor(x: number) { super(x); }
  /** @ensures result >= 0 */
  getX(): number { return this.x; }
  reset(): void { this.x = 0; }`);
    expect(await check(source)).toEqual({
      verified: [...checkedBase, 'Derived.constructor', 'Derived.getX', 'Derived.reset'],
      messages: [],
    });
  });

  test.each([
    ['an argument of super', `constructor() { super(-5); }\n  ${one}`, 'Precondition failed calling Base.constructor'],
    [
      'a store after super',
      `constructor() { super(0); this.x = -5; }\n  ${one}`,
      'The constructor of Derived does not establish the class invariant',
    ],
    [
      'a field of the same name',
      `x: number = -5;\n  constructor() { super(0); }\n  ${one}`,
      'The constructor of Derived does not establish the class invariant',
    ],
  ])('must hold after the constructor of the subclass: %s', async (_, members, message) => {
    const source = derived(members);
    const report = await check(source);
    expect(report.verified).toEqual([...checkedBase, 'Derived.one']);
    expect(report.messages).toEqual([message]);
    expect(new (run(source, 'Derived').Derived)().get()).toBe(-5);
  });

  test('must hold after a method of the subclass without a contract', async () => {
    const source = derived(`constructor() { super(0); }\n  ${one}\n  poke(): void { this.x = -5; }`);
    const report = await check(source);
    expect(report.verified).toEqual([...checkedBase, 'Derived.constructor', 'Derived.one']);
    expect(report.messages).toHaveLength(1);
    expect(report.messages[0]).toMatch(/^This can break the invariant of another Base/);
    const object = new (run(source, 'Derived').Derived)();
    object.poke();
    expect(object.get()).toBe(-5);
  });

  test.each([
    ['a class expression', (body: string) => `export const Derived = class extends Base {\n  ${body}\n};\n`],
    [
      'a class in a function',
      (body: string) =>
        `function make() {\n  class Local extends Base {\n  ${body}\n  }\n  return Local;\n}\nexport const Derived = make();\n`,
    ],
  ])('cannot be used if %s extends the class, because nothing checks its members', async (_, subclass) => {
    const poke = 'constructor() { super(0); }\n  /** @ensures true */\n  poke(): void { this.x = -5; }';
    const source = base + subclass(poke);
    const report = await check(source);
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toMatch(
      // The store in such a class is found first.
      /Cannot use the invariant of Base, because field x is changed in line \d+ of main\.ts by code that is not checked/,
    );
    const object = new (run(source, 'Derived').Derived)();
    object.poke();
    expect(object.get()).toBe(-5);
    // The same members in a class at the top level are checked. A store that keeps the invariant verifies.
    const declared = (stored: string) => derived(poke.replace('-5', stored));
    expect(await check(declared('5'))).toEqual({
      verified: [...checkedBase, 'Derived.constructor', 'Derived.poke'],
      messages: [],
    });
    expect((await check(declared('-5'))).messages).toHaveLength(1);
  });

  // The comment makes Derived a class with contracts, but nothing checks a member of a class whose base is not found.
  test.each([
    ['a constant', 'const Alias = Base;\n', 'Alias'],
    ['parentheses', '', '(Base)'],
  ])('cannot be used if a subclass names it through %s and stores in its field', async (_, before, name) => {
    const source = (stored: string) =>
      `${base}${before}// Keeps the @invariant of Base.\nexport class Derived extends ${name} {\n  poke(): void { this.x = ${stored}; }\n}\n`;
    const report = await check(source('-5'));
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toMatch(
      /Cannot use the invariant of Base, because field x is changed in line 1[12] of main\.ts by code that is not checked/,
    );
    const object = new (run(source('-5'), 'Derived').Derived)(0);
    object.poke();
    expect(object.get()).toBe(-5);
  });

  test('can be used beside a class expression that extends another class or has no members', async () => {
    const other = `export class Other {\n  y: number = 0;\n}\nexport const Low = class extends Other {\n  poke(): void { this.y = -5; }\n};\nexport const Same = class extends Base {};\n`;
    expect((await check(base + other)).verified).toEqual(checkedBase);
  });

  test('cannot be used in JavaScript if a class expression extends the class', async () => {
    const source = `/** @invariant this.x >= 0 */
export class Base {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
  /** @returns {number}
   * @ensures result >= 0 */
  get() { return this.x; }
}
export const Derived = class extends Base {
  poke() { this.x = -5; }
};
`;
    const report = await check(source, 'js');
    expect(report.verified).not.toContain('Base.get');
    expect(report.messages.join('\n')).toMatch(
      /Cannot use the invariant of Base, because field x is changed in line 12/,
    );
    const object = new (run(source, 'Derived').Derived)();
    object.poke();
    expect(object.get()).toBe(-5);
  });

  test('must hold where a method of the subclass calls a method of the base class', async () => {
    const source = (first: string) =>
      derived(`constructor() { super(0); }
  /** @ensures result >= 0 */
  read(): number { this.x = ${first}; const r = this.get(); this.x = 0; return r; }`);
    expect((await check(source('5'))).messages).toEqual([]);
    expect((await check(source('-5'))).messages).toEqual(['Precondition failed calling Derived invariant at call']);
    expect(new (run(source('-5'), 'Derived').Derived)().read()).toBe(-5);
  });

  test('holds for a subclass in another file', async () => {
    const far = (argument: string) => `import { Base } from './base.js';
export class Far extends Base {
  /** @requires k >= 1 */
  constructor(k: number) { super(${argument}); }
  /** @ensures result >= 0 */
  getX(): number { return this.x; }
  /** @ensures result.x === 4 */
  make(): Far { return new Far(5); }
}
`;
    expect((await check(far('k - 1'), 'ts', { 'base.ts': base })).messages).toEqual([]);
    const report = await check(far('k - 2'), 'ts', { 'base.ts': base });
    expect(report.messages).toContain('Precondition failed calling Base.constructor');
    expect(report.verified).not.toContain('Far.constructor');
  });

  test('is checked in JavaScript', async () => {
    const js = (argument: string) => `/** @invariant this.x >= 0 */
export class Base {
  /** @param {number} x
   * @requires x >= 0 */
  constructor(x) {
    /** @type {number} */
    this.x = x;
  }
  /** @returns {number}
   * @ensures result >= 0 */
  get() { return this.x; }
}
export class Derived extends Base {
  constructor() { super(${argument}); }
  /** @returns {number}
   * @ensures result >= 0 */
  getX() { return this.x; }
}`;
    expect(await check(js('3'), 'js')).toEqual({
      verified: [...checkedBase, 'Derived.constructor', 'Derived.getX'],
      messages: [],
    });
    expect((await check(js('-3'), 'js')).messages).toEqual(['Precondition failed calling Base.constructor']);
    expect(new (run(js('-3'), 'Derived').Derived)().get()).toBe(-3);
  });
});

describe('the constructor of a subclass', () => {
  const fields = `/** @invariant this.x >= 0 */
export class Base {
  x: number = 0;
  /** @ensures result >= 0 */
  get(): number { return this.x; }
}
`;
  const made = (claim: string) => `${fields}export class Derived extends Base {
  y: number = 2;
  w: number;
  constructor() { super(); this.w = this.y + this.x; }
  /** @ensures result.w === ${claim} */
  make(): Derived { return new Derived(); }
}
`;
  test('runs the fields of the base class, then its own fields, then its body', async () => {
    expect(await check(made('2'))).toEqual({
      verified: ['Base.constructor', 'Base.get', 'Derived.constructor', 'Derived.make'],
      messages: [],
    });
    expect((await check(made('3'))).messages).toEqual(['Postcondition failed']);
    expect(new (run(made('3'), 'Derived').Derived)().make().w).toBe(2);
  });

  test.each([
    [
      'without super as its first statement',
      'constructor(k: number) { const t = k; super(); this.y = t; }',
      'Cannot check the constructor. Expected super(...) as the first statement of the constructor of Derived',
    ],
    [
      'with two calls of super',
      'constructor(k: number) { super(); if (k > 0) super(); }',
      'Cannot check the constructor. Expected one call of super(...) in the constructor of Derived',
    ],
    [
      'that is not written out',
      '',
      'Cannot check the constructor. Expected a constructor in Derived, which has a base class. Write it out, as in `constructor() { super(); }`',
    ],
  ])('is rejected %s', async (_, constructor, message) => {
    const report = await check(`${fields}export class Derived extends Base {
  y: number = 1;
  ${constructor}
  /** @ensures result === 1 */
  one(): number { return 1; }
}
`);
    expect(report.messages).toEqual([message]);
    expect(report.verified).not.toContain('Derived.constructor');
  });

  test('cannot read a field in the arguments of super', async () => {
    const source = `export class Base {
  /** @param {number} x */
  constructor(x) {
    /** @type {number} */
    this.x = x;
  }
}
/** @invariant this.y === 1 */
export class Derived extends Base {
  /** @type {number} */
  y = 1;
  constructor() { super(this.y); }
  /** @returns {number}
   * @ensures result === 1 */
  one() { return this.y; }
}`;
    const report = await check(source, 'js');
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toMatch(/`y` is read before the constructor sets it/);
    expect(() => new (run(source, 'Derived').Derived)()).toThrow(ReferenceError);
  });

  test('is rejected if the constructor of the base class calls a method that the subclass overrides', async () => {
    const source = (overriding: string) => `/** @invariant this.x >= 0 */
export class Base {
  x: number;
  constructor() { this.x = this.first(); }
  first(): number { return 0; }
  /** @ensures result >= 0 */
  get(): number { return this.x; }
}
export class Derived extends Base {
  y: number = 1;
  constructor() { super(); }
  first(): number { return ${overriding}; }
}
`;
    const changed = await check(source('-1'));
    expect(changed.verified).not.toContain('Base.constructor');
    expect(changed.verified).not.toContain('Derived.constructor');
    expect(changed.messages).toContain('Cannot check the constructor. Base.first is overridden in Derived');
    expect(new (run(source('-1'), 'Derived').Derived)().get()).toBe(-1);
    // The override runs before the subclass has given its field a value.
    const early = await check(source('this.y'));
    expect(early.verified).toEqual([]);
    expect(early.messages.join('\n')).toMatch(/`y` is read before the constructor sets it/);
    expect(new (run(source('this.y'), 'Derived').Derived)().get()).toBe(undefined);
  });
});

test('implicit constructors forward arguments and defaults through a chain of subclasses', async () => {
  const source = `class Base {
    x: number;
    /** @requires n > 0 */
    constructor(n: number = 7) { this.x = n; }
  }
  class Middle extends Base {}
  export class Derived extends Middle {
    /** @ensures result.x === 3 */
    make(): Derived { return new Derived(3); }
    /** @ensures result.x === 7 */
    defaults(): Derived { return new Derived(); }
  }
  export class Last extends Derived {
    y: number = 2;
    constructor() { super(4); }
    /** @ensures result.x === 4 && result.y === 2 */
    another(): Last { return new Last(); }
  }`;
  expect(await check(source)).toEqual({
    verified: ['Base.constructor', 'Derived.defaults', 'Derived.make', 'Last.another'],
    messages: [],
  });
  const wrong = source.replace('new Derived(3)', 'new Derived(4)');
  expect((await check(wrong)).messages).toEqual(['Postcondition failed']);
  expect(new (run(wrong, 'Derived').Derived)().make().x).toBe(4);
  const bad = await check(source.replace('new Derived(3)', 'new Derived(0)'));
  expect(bad.messages.join()).toContain('Precondition failed calling Base.constructor');
});

test.each(['Error', 'EventTarget'])('own state on %s', async (base) => {
  const source = (claim: string, extra = '') => `/// <reference lib="dom" />
export class HttpError extends ${base} {
  readonly status: number;
  constructor(status: number) { super(); this.status = status; }
  ${extra}
  /** @ensures ${claim} */
  get failed(): boolean { return this.status >= 500; }
}`;
  expect(await check(source('result === (this.status >= 500)'))).toEqual({
    verified: ['HttpError.get.failed'],
    messages: [],
  });
  expect((await check(source('result'))).messages.join()).toMatch(/Postcondition/);
  if (base === 'Error') {
    expect((await check(source('result', 'message = "m";'))).messages.join()).toMatch(/override/);
    expect((await check(source('result').replace('this.status >= 500', 'this.message.length >= 0'))).verified).toEqual(
      [],
    );
    expect(
      (await check('const Error = class { get status(){return 1;} };\n' + source('result === (this.status >= 500)')))
        .verified,
    ).toEqual([]);
  }
});

test('an EventTarget subclass can forward listener registration while checking its own fields', async () => {
  const source = `/// <reference lib="dom" />
  export class Source extends EventTarget {
    private closed = false;
    /** @ensures this.closed */
    close(): void { this.closed = true; }
    override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
      if (listener !== null) super.addEventListener(type, listener);
    }
  }`;
  expect(await check(source)).toEqual({ verified: ['Source.close'], messages: [] });
  expect((await check(source.replace('@ensures this.closed', '@ensures !this.closed'))).messages).toEqual([
    'Postcondition failed',
  ]);
  expect((await check(source.replace('if (listener', 'this.closed = false; if (listener'))).messages.join()).toContain(
    'Cannot override',
  );
});
test('a local mixin that only adds literal fields', async () => {
  const source = `class Base { size = 1; }
    type Constructor<T = object> = new (...args: any[]) => T;
    const withName = <T extends Constructor>(Parent: T) =>
      class extends Parent { title = 'a'; };
    export class Shape extends withName(Base) {
      width = 1;
      /** @ensures same: Object.is(result, this.width) */
      getWidth(): number { return this.width; }
    }`;
  expect(await check(source)).toEqual({ verified: ['Shape.getWidth'], messages: [] });
  expect((await check(source.replace('return this.width;', 'return 5;'))).messages[0]).toContain('ostcondition');
  for (const edit of ["width = 'x';", "get title() { return 'a'; }", 'title = String(1);']) {
    expect((await check(source.replace("title = 'a';", edit))).verified).toEqual([]);
  }
});
