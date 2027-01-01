import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-static-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function check(source: string, others: Record<string, string> = {}, ext = 'ts') {
  const folder = mkdtempSync(join(dir, `case${count++}-`));
  const files = Object.entries({ ...others, [`a.${ext}`]: source }).map(([name, text]) => {
    writeFileSync(join(folder, name), text);
    return join(folder, name);
  });
  const report = await verify(files);
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
}

const cell = (member: string, ensures = 'Object.is(result, this.n)', body = 'return this.n;') => `export class T {
  ${member}
  n: number = 0;
  /** @ensures ${ensures} */
  get(): number { ${body} }
}
`;

describe('a class with a static field that has a value', () => {
  test.each([
    'static readonly max: number = 60;',
    "private static name2 = 'a' as const;",
    'static readonly table: Record<string, number> = { a: 1, b: -2 };',
    'static make = (n: number): T => { const t = new T(); return t; };',
    'static shared: T = new T();',
    'static readonly keys = new Map<string, number>([["a", 1]]);',
    '/** Not a contract. */ static n = 5;',
    'static #count = 0;',
  ])('%s', async (member) => {
    expect(await check(cell(member))).toEqual({ verified: ['T.get'], messages: [] });
    const { verified, messages } = await check(cell(member, 'Object.is(result, this.n + 1)'));
    expect(verified).toEqual([]);
    expect(messages).toEqual(['Postcondition failed']);
  });

  test.each(['static get = 5', 'static set = 5', 'static get: number = 5', 'static set: number', 'set!: number'])(
    '%s without a semicolon before a method',
    async (member) => {
      const code = (ensures: string) => `export class T {
  n: number = 0;
  ${member}
  /** @ensures ${ensures} */
  value(x: number): number { return x; }
}
`;
      const right = await check(code('Object.is(result, x)'));
      expect(right).toEqual({ verified: ['T.value'], messages: [] });
      const wrong = await check(code('Object.is(result, x + 1)'));
      expect(wrong).toEqual({ verified: [], messages: ['Postcondition failed'] });
    },
  );

  test('in JavaScript', async () => {
    const code = `export class T {
  static max = 60;
  constructor() { this.n = 0; }
  /** @ensures Object.is(result, this.n) */
  get() { return this.n; }
}
`;
    expect(await check(code, {}, 'js')).toEqual({ verified: ['T.get'], messages: [] });
    const wrong = await check(code.replace('return this.n;', 'return this.n + 1;'), {}, 'js');
    expect(wrong).toEqual({ verified: [], messages: ['Postcondition failed'] });
  });

  test.each([
    ['a method', 'static q = (T.prototype.get = () => 5);', /T\.get may be replaced/],
    ['a method through this', 'static q = (this.prototype.get = () => 5);', /T\.get may be replaced/],
    ['a method in a call', 'static q = Object.assign(T.prototype, { get: () => 5 });', /T\.get may be replaced/],
    [
      'a field by an accessor',
      "static q = Object.defineProperty(T.prototype, 'n', { get: () => 5 });",
      /n may be|T\.n|accessor/,
    ],
  ])('whose value replaces %s', async (_, member, message) => {
    const { verified, messages } = await check(cell(member));
    expect(verified).toEqual([]);
    expect(messages).toContainEqual(expect.stringMatching(message));
  });

  test('whose value replaces a built-in', async () => {
    const code = cell('static q = (Math.abs = () => -7);', 'result >= 0', 'return Math.abs(1);');
    const { verified, messages } = await check(code);
    expect(verified).toEqual([]);
    expect(messages).toContainEqual(expect.stringMatching(/Math/));
    expect((await check(code.replace('(Math.abs = () => -7)', 'Math.abs(-7)'))).verified).toEqual(['T.get']);
  });

  test('whose value replaces a method of another file', async () => {
    const user = `import { T } from './a.js';\nexport class U {\n  static q = (T.prototype.get = () => 5);\n  m: number = 0;\n  /** @ensures Object.is(result, this.m) */\n  own(): number { return this.m; }\n}\n`;
    const { verified, messages } = await check(cell('static max = 60;'), { 'b.ts': user });
    expect(verified).toEqual(['U.own']);
    expect(messages).toEqual(['The method get may be replaced by code in b.ts']);
  });

  test('whose value has a class derived from it', async () => {
    const code = cell('static q = class extends T { override get() { return 5; } };');
    const caller = code.replace(
      'n: number = 0;',
      'n: number = 0;\n  /** @ensures Object.is(result, this.n) */\n  twice(): number { return this.get(); }',
    );
    const { verified } = await check(caller);
    expect(verified).not.toContain('T.twice');
  });

  test('that a method reads', async () => {
    const code = (field: string, value: number) =>
      cell(`${field}: number = 60;`, `result === ${value}`, 'return T.max;');
    expect(await check(code('static readonly max', 60))).toEqual({ verified: ['T.get'], messages: [] });
    expect((await check(code('static readonly max', 61))).verified).toEqual([]);
    expect(await check(code('static max', 60))).toEqual({
      verified: [],
      messages: [
        'The value of T.max is unknown here, because code in another file can change it. Declare it as `static readonly`',
      ],
    });
  });

  test('with a contract inside its value', async () => {
    const message = 'Contracts are unsupported in the value of a static field';
    const code = cell('static f = /** @ensures result === 1 */ (): number => 2;');
    expect(await check(code)).toEqual({ verified: [], messages: [message] });
  });

  test('that a method of another class uses', async () => {
    const user = (ensures: string) =>
      cell('static max = 60;') +
      `export class U {\n  m: number = 0;\n  /** @ensures ${ensures} */\n  read(t: T): number { return t.get(); }\n}\n`;
    expect((await check(user('Object.is(result, t.n)'))).verified).toEqual(['T.get', 'U.read']);
    expect((await check(user('Object.is(result, this.m)'))).verified).toEqual(['T.get']);
  });

  test('that a method uses without a contract of its own', async () => {
    const user = (ensures: string, value: string) =>
      `class Point {\n  static origin = ${value};\n  x: number = 0;\n}\nexport class U {\n  m: number = 0;\n  /** @ensures ${ensures} */\n  read(p: Point): number { return p.x; }\n}\n`;
    expect((await check(user('Object.is(result, p.x)', 'new Point()'))).verified).toEqual(['U.read']);
    expect((await check(user('Object.is(result, this.m)', 'new Point()'))).verified).toEqual([]);
    const getter = "Object.defineProperty(Point.prototype, 'x', { get: () => Math.random() })";
    expect((await check(user('Object.is(result, p.x)', getter))).verified).toEqual([]);
  });
});

test.each([
  ['x? = 1;', 'Declare the type of this optional member'],
  ['constructor(public x: number) {}', 'Parameter properties are unsupported in checked classes'],
  [
    'static f = /** @ensures result === 1 */ (): number => 2;',
    'Contracts are unsupported in the value of a static field',
  ],
])('a class with %s does not suppress checks of an unrelated class', async (field, reason) => {
  const bad = `export class Unsupported {
    ${field}
    /** @ensures true */
    value(): number { return 1; }
  }\n`;
  const good = cell('static readonly max: number = 60;');
  expect(await check(bad + good)).toEqual({ verified: ['T.get'], messages: [expect.stringContaining(reason)] });
  const wrong = await check(good.replace('return this.n;', 'return 0;') + bad);
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages).toContain('Postcondition failed');
});

test('the omitted class is unavailable to other classes even when its method has a contract', async () => {
  const result = await check(
    cell('x? = 1;') +
      `
export class Uses {
  /** @ensures Object.is(result, t.n) */
  read(t: T): number { return t.get(); }
}`,
  );
  expect(result.verified).toEqual([]);
  expect(result.messages).toContain('Declare the type of this optional member');
  expect(result.messages.length).toBeGreaterThan(1);
});

test('a Set copy of the values in a static registry has an unknown array length', async () => {
  const source = `export class Space {
  /** @type {Record<string, Space>} */
  static registry = {};

  /** @param {string} id */
  constructor(id) {
    /** @type {string} */
    this.id = id;
  }

  /**
   * @returns {Array<Space>}
   * @ensures result.length >= 0
   */
  static all() {
    return [...new Set(Object.values(Space.registry))];
  }
}`;
  const run = (s: string) => check(s, {}, 'js');
  expect(await run(source)).toEqual({ verified: ['Space.all'], messages: [] });
  for (const wrong of ['< 0', '=== 0', '> 0']) {
    expect((await run(source.replace('>= 0', wrong))).messages).toEqual(['Postcondition failed']);
  }
  for (const changed of [
    source.replace('static all()', 'static all(Set)'),
    source.replace('static registry = {};', 'static get registry() { return {}; }'),
    source.replace('Space.registry', 'Object.assign({},Space.registry)'),
  ]) {
    expect((await run(changed)).verified).not.toContain('Space.all');
  }
});

test('an entry write in an opaque static registry cannot replace the method (#2908)', async () => {
  const source = `export class Space {
    /** @type {Record<string, Space>} */
    static registry = {};
    /** @param {string} id */
    constructor(id) { this.id = id; }
    /** @param {string} id
     * @param {Space} space
     * @returns {string}
     * @ensures target: result === id */
    static register(id, space) {
      this.registry[id] = space;
      return id;
    }
  }`;
  const path = join(dir, 'registry.js');
  const run = async (code: string) => {
    writeFileSync(path, code);
    return verify([path]);
  };
  const ok = await run(source);
  expect(ok.verified).toEqual(['Space.register']);
  expect(ok.diagnostics).toEqual([]);
  const wrong = await run(source.replace('result === id', 'result !== id'));
  expect(wrong.diagnostics).toMatchObject([
    { message: 'Postcondition failed', line: 9, clause: 'target', counterexample: expect.any(Object) },
  ]);
  for (const other of [
    source.replace('registry = {};', 'registry = Space;'),
    source.replace('this.registry[id]', 'Space[id]'),
    source + '\nSpace.registry = Space;',
    source + '\nclass Other extends Space { static registry = Space; }',
  ])
    expect((await run(other)).verified).not.toContain('Space.register');
});

test('a static method and an instance method of one name have independent proofs', async () => {
  const source = `export class Headers {
    size = 0;
    /** @param {number} more
     * @returns {number}
     * @ensures Object.is(result, this.size + more) */
    concat(more) { return this.size + more; }

    /** @param {number} first
     * @param {number} second
     * @returns {number}
     * @ensures Object.is(result, first + second) */
    static concat(first, second) { return first + second; }
  }`;
  const run = (s: string) => check(s, {}, 'js');
  expect(await run(source)).toEqual({ verified: ['Headers.prototype.concat', 'Headers.concat'], messages: [] });
  for (const [expression, other] of [
    ['this.size + more', 'Headers.concat'],
    ['first + second', 'Headers.prototype.concat'],
  ] as const) {
    const failed = await run(source.replace('Object.is(result, ' + expression, '!Object.is(result, ' + expression));
    expect(failed.verified).toEqual([other]);
    expect(failed.messages).toEqual(['Postcondition failed']);
  }
});
