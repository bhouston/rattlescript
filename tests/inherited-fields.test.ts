import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-inherited-fields-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
function check(files: Record<string, string>) {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return verify([join(folder, Object.keys(files)[0]!)], { isolated: true, numericMode: 'float64' });
}

const base = (type: string, value: string) => `export class Base {
  constructor() {
    /** @type {${type}} */
    this.f = ${value};
  }
}
`;
const assign = (value: string, type = '') => `
  constructor(input) {
    super();
    ${type && `/** @type {${type}} */`}
    this.f = ${value};
  }`;
type Method = { param?: string; returns?: string; ensures: string; body: string };
const child = ({ param, returns = 'void', ensures, body }: Method, members = '', parent = 'Base') => `
export class Child extends ${parent} {${members}
  /**${param ? `\n   * @param {${param}} value` : ''}
   * @returns {${returns}}
   * @ensures ${ensures}
   */
  m(${param ? 'value' : ''}) { ${body} }
}`;
const imported = "import { Base } from './base.js';\n";
const middle = 'export class Middle extends Base {}\n';

const store = (type: string, ensures = 'this.f === value') => ({ param: type, ensures, body: 'this.f = value;' });
const asNumber = { returns: 'float64', ensures: 'Object.is(result, this.f)', body: 'return this.f;' };
// Each claim holds only because of the declared type. The wrong one would
// verify, or fail for another reason, if the field were a plain number.
const sorts: { type: string; value: string; body: Method; contract: Method; write: Method; wrong: Method }[] = [
  {
    type: 'int',
    value: '0',
    body: { returns: 'float64', ensures: 'Number.isInteger(result)', body: 'return this.f;' },
    contract: { returns: 'boolean', ensures: 'result === Number.isInteger(this.f)', body: 'return true;' },
    write: store('int', 'Number.isInteger(this.f)'),
    wrong: store('float64', 'Object.is(this.f, value)'),
  },
  {
    type: 'boolean',
    value: 'false',
    body: { returns: 'boolean', ensures: 'result === this.f', body: 'return this.f;' },
    contract: { returns: 'boolean', ensures: 'result === (this.f || !this.f)', body: 'return true;' },
    write: store('boolean'),
    wrong: asNumber,
  },
  {
    type: 'string',
    value: "''",
    body: { returns: 'boolean', ensures: "result === (this.f === 'a')", body: "return this.f === 'a';" },
    contract: { returns: 'boolean', ensures: "result === (this.f === 'a' || this.f !== 'a')", body: 'return true;' },
    write: store('string'),
    wrong: asNumber,
  },
  {
    type: "('a'|'b')",
    value: "'a'",
    body: { returns: 'boolean', ensures: "result === (this.f === 'b')", body: "return this.f !== 'a';" },
    contract: { returns: 'boolean', ensures: "result === (this.f === 'a' || this.f === 'b')", body: 'return true;' },
    write: { ensures: "this.f === 'b'", body: "this.f = 'b';" },
    wrong: store('string'),
  },
  {
    type: 'number|null',
    value: 'null',
    body: { returns: 'boolean', ensures: 'result === (this.f === null)', body: 'return this.f === null;' },
    contract: { returns: 'boolean', ensures: 'result === (this.f === null || this.f !== null)', body: 'return true;' },
    write: { ensures: 'this.f === null', body: 'this.f = null;' },
    wrong: asNumber,
  },
];

describe.each(sorts)('a field declared $type in a base class', ({ type, value, wrong, ...claims }) => {
  const parent = base(type, value);
  const places: [string, (method: Method) => Record<string, string>][] = [
    ['the same file', (m) => ({ 'm.js': parent + child(m) })],
    ['a class field', (m) => ({ 'm.js': `class Base {\n  /** @type {${type}} */\n  f = ${value};\n}` + child(m) })],
    ['another file', (m) => ({ 'm.js': imported + child(m), 'base.js': parent })],
    ['two levels up', (m) => ({ 'm.js': parent + middle + child(m, '', 'Middle') })],
    [
      'two files up',
      (m) => ({
        'm.js': "import { Middle } from './middle.js';\n" + child(m, '', 'Middle'),
        'middle.js': imported + middle,
        'base.js': parent,
      }),
    ],
    ['a base class of a class that assigns it', (m) => ({ 'm.js': parent + child(m, assign(value)) })],
    ['a base class of a class with a bare field', (m) => ({ 'm.js': parent + child(m, `\n  f = ${value};`) })],
    ['a base class of a class that repeats the type', (m) => ({ 'm.js': parent + child(m, assign(value, type)) })],
  ];
  test.each(places)('keeps its type in %s', async (_, files) => {
    for (const claim of Object.values(claims))
      expect(await check(files(claim))).toEqual({ verified: ['Child.m'], diagnostics: [] });
    expect((await check(files(wrong))).verified).toEqual([]);
  });

  test('is rejected when a class redeclares it with another type', async () => {
    for (const other of [...sorts, { type: 'float64', value: '0.5' }]) {
      if (other.type === type) continue;
      for (const claim of [claims.body, claims.write, 'body' in other ? other.body : asNumber]) {
        const { verified, diagnostics } = await check({
          'm.js': parent + child(claim, assign(other.value, other.type)),
        });
        expect(verified).toEqual([]);
        expect(diagnostics[0]?.message).toBe(
          `Field f is declared as ${other.type} in Child and as ${type} in a base class. Declare one type`,
        );
      }
    }
  });

  test('is rejected when the base class cannot be resolved', async () => {
    for (const [source, name] of [
      ["import { Base } from 'package';\n" + child(claims.body), 'Child'],
      ["import { Base } from 'package';\n" + child(claims.write), 'Child'],
      ["import { Base } from 'package';\n" + middle + child(claims.contract, '', 'Middle'), 'Middle'],
    ] as const) {
      const { verified, diagnostics } = await check({ 'm.js': source });
      expect(verified).toEqual([]);
      expect(diagnostics[0]?.message).toContain(`Cannot resolve Base, the base class of ${name}`);
    }
  });
});

test('object types agree when they name the same class', async () => {
  const point = 'export class Point { constructor() { this.x = 0; } }\n';
  const read = { returns: 'float64', ensures: 'Object.is(result, this.f.x)', body: 'return this.f.x;' };
  const files = (type: string) => ({
    'm.js':
      `import { Point as P } from './point.js';\n${imported}export class Other { constructor() { this.x = 0; } }\n` +
      child(read, assign('new P()', type)),
    'base.js': "import { Point } from './point.js';\n" + base('Point', 'new Point()'),
    'point.js': point,
  });
  expect(await check(files('P'))).toEqual({ verified: ['Child.m'], diagnostics: [] });
  expect((await check(files('Other'))).diagnostics[0]?.message).toContain('Field f is declared as Other in Child');
});

test('array types are compared with their element types', async () => {
  const read = { returns: 'float64', ensures: 'Object.is(result, this.f[0])', body: 'return this.f[0];' };
  const source = (type: string) =>
    base('Array<number>', '[]') + child({ ...read, ensures: 'true' }, assign('[]', type));
  expect((await check({ 'm.js': source('Array<string>') })).diagnostics[0]?.message).toContain(
    'Field f is declared as Array<string> in Child and as Array<number> in a base class',
  );
});

test('super() in a new object can call the empty implicit constructor of an imported class', async () => {
  const create = (claim: string, members = 'self() { return this; }') =>
    check({
      'item.js':
        imported +
        child(
          { returns: 'Child', ensures: claim, body: 'return new Child();' },
          'constructor() { super(); this.size = 0; }',
        ),
      'base.js': `export class Base { ${members} }`,
    });
  const result = await create('result.size === 0');
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toContain('Child.m');
  expect((await create('result.size === 1')).diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  expect((await create('result.size === 0', 'field = 7;')).diagnostics).toMatchObject([
    { message: expect.stringContaining('Expected a constructor in Base') },
  ]);
});

test('a derived constructor adjusts its arguments before super', async () => {
  const create = (claim: string, value = '0') =>
    check({
      'derived.js': `class Parent {
      /** @param {float64} n */
      constructor(n) { this.count = n; }
    }
    export class Derived extends Parent {
      /** @param {float64} size */
      constructor(size) {
        if (size < 0) size = ${value};
        super(size);
        this.size = size;
      }
      /** @return {Derived} @ensures ${claim} */
      clone() { return new Derived(-2); }
    }`,
    });
  const result = await create('result.count === 0 && result.size === 0');
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toContain('Derived.clone');
  expect((await create('result.count === -2')).diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  expect((await create('true', 'this.count')).diagnostics[0]?.message).toContain(
    'is read before the constructor sets it',
  );
});
