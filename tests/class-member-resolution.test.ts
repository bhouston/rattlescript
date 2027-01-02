import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-members-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string, isolated: boolean, ext = 'js') {
  const path = join(dir, 'example' + id++ + '.' + ext);
  writeFileSync(path, text);
  return verify([path], { isolated, numericMode: 'float64' });
}

const example1720 = `export class Span {
  start;
  constructor(config: any) {
    this.start = config.start;
  }

  /**
   * @requires Number.isFinite(+this.start)
   * @ensures result === (this.start === other.start)
   */
  sameStart(other: Span): boolean {
    return +this.start === +other.start;
  }
}
`;
test.each([true, false])(
  'A field set from a property of an any value is taken as a number without a message (isolated %s)',
  async (isolated) => {
    const result = isolated
      ? await check(
          example1720
            .replace('constructor(config: any)', '/** @param {any} config */\n constructor(config)')
            .replace('other: Span): boolean', 'other)')
            .replace('@requires', '@param {Span} other\n * @returns {boolean}\n * @requires'),
          true,
        )
      : await check(example1720, false, 'ts');
    expect(result.diagnostics[0]?.message).toContain('config.start');
  },
);
const example1722 = `export class Shape {
  /**
   * @param {string} s
   * @returns {boolean}
   * @ensures result === (s === "square")
   */
  static isSquare(s) {
    return s === "square";
  }
}

/**
 * @param {string[]} keys
 * @returns {Record<string, number>}
 */
export function countKeys(keys) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const key of keys) counts[key] = 1;
  return counts;
}
`;
test.each([true])(
  'A write to a calculated key of another object stops every static method of the file (isolated %s)',
  async (isolated) => {
    const result = await check(example1722, isolated, 'js');
    expect(result.diagnostics).toEqual([]);
    expect(result.verified.length).toBeGreaterThan(0);
  },
);
const example1734 = `export class Span {
  /** @param {number} length */
  constructor(length) {
    /** @type {number} */
    this.length = length;
  }

  /**
   * @returns {number}
   * @ensures Object.is(result, this.length)
   */
  size() {
    return this.length;
  }

  [Symbol.for("nodejs.util.inspect.custom")]() {
    return "Span";
  }
}
`;
test.each([true, false])('Accept a class with a member that is named by a symbol (isolated %s)', async (isolated) => {
  const result = await check(example1734, isolated, 'js');
  expect(result.diagnostics).toEqual([]);
  expect(result.verified.length).toBeGreaterThan(0);
});

test.each(['let counts = {}', 'const counts = Shape'])(
  'a potential write through %s still blocks a static method',
  async (init) => {
    const result = await check(example1722.replace('const counts = {}', init), true);
    expect(result.diagnostics[0]?.message).toContain('computed write');
  },
);

test.each(['Symbol.for(key)', 'lookup("span")'])('reject a computed member named by %s', async (name) => {
  const result = await check(example1734.replace('Symbol.for("nodejs.util.inspect.custom")', name), true);
  expect(result.diagnostics[0]?.message).toContain('shadowed method');
});

test('a property of a typed numeric record can initialize a numeric field', async () => {
  const result = await check(example1720.replace('config: any', 'config: { start: number }'), false, 'ts');
  expect(result.diagnostics).toEqual([]);
});

test.each([
  ['this.y = k.z;', true],
  ['const t = k.z; this.y = t;', true],
  ["this.y = k['z'];", true],
  ['const { z } = k; this.y = z;', true],
  ["this.y = JSON.parse('{}').z;", true],
  ['const v: { z: number } = { z: 1 }; this.y = v.z;', false],
  // A getter can give a different value the second time.
  ["if (typeof k.z === 'number') this.y = k.z;", true],
  ["const t = k.z; if (typeof t === 'number') this.y = t;", false],
  ['this.y = Number(k.z);', false],
] as const)('checks a declared field set from a member of any: %s', async (body, unsafe) => {
  const result = await check(
    `export class P {
    y: number = 0;
    put(k: any): void { ${body} }
    /** @ensures result === true */
    ok(): boolean { return typeof this.y === 'number'; }
  }`,
    false,
    'ts',
  );
  if (unsafe) {
    expect(result.verified).toEqual([]);
    expect(result.diagnostics[0]?.message).toContain('member of a value of type any');
  } else {
    expect(result.diagnostics).toEqual([]);
    expect(result.verified).toHaveLength(1);
  }
});

test('a static TypeScript method sees numeric constants of its module', async () => {
  const source = `const SECOND = 1000;
    export class Span {
      /** @ensures result === (time >= 1000) */
      static isLong(time: number): boolean { return time >= SECOND; }
    }`;
  const run = (s: string) => check(s, false, 'ts');
  expect(await run(source)).toMatchObject({ verified: ['Span.isLong'], diagnostics: [] });
  expect(await run(source.replace('SECOND = 1000', 'SECOND: number = (5 * 200)'))).toMatchObject({ diagnostics: [] });
  const bad = await run(source.replace('time >= 1000', 'time > 1000'));
  expect(bad.diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    line: 3,
    counterexample: expect.anything(),
  });
  expect((await run(source.replace('const', 'let') + '\nSECOND = 0;')).verified).toEqual([]);
});

test('a computed field can be named by a literal constant', async () => {
  const source = `const key = 'json';
  export class Registry {
    size = 1;
    [key] = new Map<string,string>();
    /** @ensures same: Object.is(result,this.size) */
    getSize(): number { return this.size; }
  }`;
  const run = (code: string) => check(code, false, 'ts');
  expect(await run(source)).toMatchObject({ verified: ['Registry.getSize'], diagnostics: [] });
  expect((await run(source.replace('Object.is', '!Object.is'))).diagnostics).toMatchObject([
    { clause: 'same', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  for (const bad of ["'size'", "'getSize'", "'constructor'", "'json'.trim()"])
    expect((await run(source.replace("'json'", bad))).verified).toEqual([]);
});
test('a constant symbol method and its ordinary sibling can both be checked', async () => {
  const source = `const start: unique symbol = Symbol('start');
  export class Service {
    private open: boolean = false;
    /** @ensures this.open */
    [start](): void { this.open = true; }
    /** @ensures result === this.open */
    isOpen(): boolean { return this.open; }
  }`;
  const result = await check(source, false, 'ts');
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toHaveLength(2);
  expect((await check(source.replace('= true;', '= false;'), false, 'ts')).diagnostics.length).toBeGreaterThan(0);
  expect(
    (await check(source.replace('const start: unique symbol', 'let start'), false, 'ts')).diagnostics.length,
  ).toBeGreaterThan(0);
});

test.each([1, 2])(
  'isolated JavaScript constructor functions do not crash the verifier (claim %s)',
  async (expected) => {
    const result = await check(
      `class Base {
      fire() { return 1; }
      /** @ensures result === ${expected} */
      ok() { return this.fire(); }
    }
    /** @param {typeof Base} value */
    function register(value) {}
    function create() {
      const ctor = function () { this.arg = null; };
      ctor.prototype = Object.create(Base.prototype);
      ctor.prototype.constructor = ctor;
      Object.setPrototypeOf(ctor, Base);
      register(ctor);
      return ctor;
    }`,
      true,
    );
    expect(result.verified).toEqual([]);
    expect(result.diagnostics.some((diagnostic) => diagnostic.message.includes('must be that class'))).toBe(true);
    expect(result.diagnostics.some((diagnostic) => diagnostic.message.includes('not declared as a class'))).toBe(true);
  },
);

test('a genuine inherited class retains its proof and false postconditions still fail', async () => {
  const source = `class Base {
    fire() { return 1; }
    /** @ensures result === 1 */
    ok() { return this.fire(); }
  }
  class Derived extends Base {}`;
  expect(await check(source, true)).toMatchObject({ verified: ['Base.ok'], diagnostics: [] });
  const bad = await check(source.replace('result === 1', 'result === 2'), true);
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics.some((diagnostic) => diagnostic.message === 'Postcondition failed')).toBe(true);
});
