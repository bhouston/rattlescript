import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-nested-reads-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
function check(source: string, inner = '', name = 'inner.js') {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const file = join(folder, 'm.js');
  writeFileSync(file, source);
  writeFileSync(join(folder, name), inner);
  return verify([file], { isolated: true, numericMode: 'float64' });
}

const stateful = 'get count() { this._n = this._n + 1; return this._n; }';
const inner = (member: string) => `class Inner {
  constructor() { this._n = 0; }
  ${member}
}
`;
const plain = 'export class Inner { constructor() { this.count = 0; } }';
const imported = "import { Inner } from './inner.js';\n";
const read = (path: string, body = `return ${path};`, ensures = `Object.is(result, ${path})`) => `
  /**
   * @returns {number}
   * @ensures ${ensures}
   */
  total() { ${body} }
}`;
const outer = (type: string, value = 'new Inner()', key = 'count') => `export class Outer {
  constructor(input) {
    ${type && `/** @type {${type}} */`}
    this.data = ${value};
  }${read('this.data.' + key)}`;
const param = (type: string, path = 'p.count') => `export class Outer {
  /**
   * @param {${type}} p
   * @returns {number}
   * @ensures Object.is(result, ${path})
   */
  total(p) { return ${path}; }
}`;

const notSingle = 'is not a single return of an expression over fields';
const unknown = 'Cannot tell whether count is a data field of ';

test.each([
  ['random getter', inner('get count() { return Math.random(); }'), notSingle],
  ['stateful getter', inner(stateful), notSingle],
  [
    'incrementing getter',
    inner('get count() { return ++this._n; }'),
    'Unsupported ++ as a value, except at the start of a while condition',
  ],
  [
    'postfix getter',
    inner('get count() { return this._n--; }'),
    'Unsupported -- as a value, except at the start of a while condition',
  ],
  ['assigning getter', inner('get count() { return (this._n = 1 - this._n); }'), 'Unsupported binary operator ='],
  ['method', inner('count() { return 1; }'), 'may be a method or a computed member of '],
])('rejects a nested read through a %s, declared or inherited', async (_, cls, message) => {
  for (const source of [cls, cls.replace('class Inner', 'class Base') + 'class Inner extends Base {}\n']) {
    const { verified, diagnostics } = await check(source + outer('Inner'));
    expect(verified).toEqual([]);
    expect(diagnostics[0]?.message).toContain(message);
  }
});

test('rejects a getter that only the body or only the contract reads', async () => {
  for (const method of [
    read('this.data.count', undefined, 'Object.is(result, result)'),
    read('this.data.count', 'return 1;', 'Object.is(this.data.count, this.data.count)'),
  ]) {
    const { verified, diagnostics } = await check(
      inner(stateful) + 'export class Outer {\n  /** @type {Inner} */\n  data = new Inner();\n' + method,
    );
    expect(verified).toEqual([]);
    expect(diagnostics[0]?.message).toContain('Getter Inner.count ' + notSingle);
  }
});

test('expands a pure nested getter and refutes a wrong claim about it', async () => {
  const source = inner('get count() { return this._n + 1; }') + outer('Inner');
  expect(await check(source)).toEqual({ verified: ['Outer.total'], diagnostics: [] });
  const wrong = await check(source.replace('Object.is(result, this.data.count)', 'Object.is(result, this.data._n)'));
  expect(wrong.diagnostics[0]?.message).toBe('Postcondition failed');
});

// The getter is out of sight here, so each of these reads could run it.
test.each([
  ['no type', imported + outer(''), unknown + 'new Inner()'],
  ['no type and a namespace', "import * as ns from './inner.js';\n" + outer('', 'new ns.Inner()'), unknown],
  ['an import type', outer("import('./inner.js').Inner", 'input'), unknown + "data: import('./inner.js').Inner"],
  ['a qualified name', "import * as ns from './inner.js';\n" + outer('ns.Inner', 'new ns.Inner()'), unknown],
  ['a non-null type', imported + outer('!Inner'), unknown + 'data: !Inner'],
  ['a parenthesized type', imported + outer('(Inner)'), notSingle],
  ['a nullable type', imported + outer('Inner|null'), notSingle],
  ['any type', imported + outer('*'), unknown],
  ['a wrapper type', imported + outer('Readonly<Inner>', 'input'), 'Cannot resolve Readonly'],
  ['the type Object', imported + outer('Object'), unknown + 'new Inner()'],
  ['a record type', imported + outer('{count: number}'), unknown + 'new Inner()'],
  ['a typedef', imported + '/** @typedef {Inner} Alias */\n' + outer('Alias', 'input'), 'Cannot resolve Alias'],
  [
    'a class expression',
    `const Inner = ${inner(stateful).replace('Inner', '')};\n` + outer('Inner'),
    'Cannot resolve Inner',
  ],
  ['a missing class', outer('', 'new Missing()'), 'Cannot resolve Missing, so count may be an accessor. Import'],
  [
    'a declared class that is missing',
    outer('Missing', 'null'),
    'Cannot resolve Missing, so count may be an accessor. Import',
  ],
  ['an unknown value', outer('', 'input'), unknown + 'input'],
  ['a call', outer('', 'make()'), unknown + 'make()'],
  ['a conditional value', imported + outer('', 'input ? null : new Inner()'), unknown + 'new Inner()'],
  [
    'the type Object and a namespace',
    "import * as ns from './inner.js';\n" + outer('Object', 'new ns.Inner()'),
    unknown,
  ],
  ['an undeclared copy', outer('', 'new input.constructor()'), unknown],
  ['a literal getter', outer('', '{ get count() { return Math.random(); } }'), unknown],
  ['a literal method', outer('Object', '{ count() { return 1; } }'), unknown],
  ['a literal function', outer('', '{ count: () => 1 }'), unknown],
  ['a literal prototype', imported + outer('', '{ __proto__: new Inner() }'), unknown],
  ['a computed literal getter', outer('', "{ get ['cou' + 'nt']() { return 1; } }"), unknown],
  [
    'a typed constructor parameter',
    imported + outer('', 'input').replace('constructor', '/** @param {Inner} input */\n  constructor'),
    unknown + 'input',
  ],
  [
    'an unmodeled constructor parameter',
    outer('', 'input').replace('constructor', "/** @param {import('./inner.js').Inner} input */\n  constructor"),
    unknown + 'input',
  ],
  [
    'a wrapped method parameter',
    imported + param('Readonly<Inner>'),
    'Expected a parameter with a supported JSDoc type',
  ],
  [
    'a field of a union parameter',
    imported +
      'class A { constructor() { this.d = new Inner(); } }\nclass B { constructor() { this.d = new Inner(); } }\n' +
      param('A|B', 'p.d.count'),
    'Field d holds new Inner(), which is not a number',
  ],
  [
    'an inherited field',
    imported +
      'class Base { constructor() { this.data = new Inner(); } }\nexport class Outer extends Base {' +
      read('this.data.count'),
    unknown + 'new Inner()',
  ],
])('rejects a nested read from a field with %s', async (_, source, message) => {
  const { verified, diagnostics } = await check(source, 'export ' + inner(stateful));
  expect(verified).toEqual([]);
  expect(diagnostics[0]?.message).toContain(message);
});

test('does not take a class expression for the class of a sibling module', async () => {
  // The type names the local class, whose getter is stateful, not Box.js.
  const source = `const Box = ${inner(stateful).replace('Inner', '')};\n` + outer('Box', 'new Box()');
  const { verified, diagnostics } = await check(source, plain.replace('Inner', 'Box'), 'Box.js');
  expect(verified).toEqual([]);
  expect(diagnostics[0]?.message).toContain('Cannot resolve Box');
});

test.each<[string, string, string?]>([
  ['declared class', imported + outer('Inner')],
  ['stored class', imported + outer('')],
  ['null or stored class', imported + outer('', 'input ? undefined : new Inner()')],
  ['object literal', outer('', "{ ...input, other: () => 1, count: 1, 'x y': 2 }")],
  ['record', outer('{count: number}', '{ count: 1 }')],
  ['record of unknown origin', outer('{count: number}', 'input')],
  [
    'class imported by a typedef',
    "/** @typedef {import('./Inner.js').Inner} Inner */\n" + outer('Inner', 'input'),
    'Inner.js',
  ],
  ['described object', '/** @typedef {Object} Options\n * @property {number} count */\n' + outer('Options', 'input')],
  ['field that the class never mentions', 'export class Outer {' + read('this.data.count')],
  ['copy of a declared view', outer('TypedArray', 'new input.constructor(input)', 'length')],
  ['stored set size', outer('', 'new Set()', 'size')],
  ['declared map size', outer('Map<string, number>', 'new Map()', 'size')],
  ['stored array length', outer('', '[]', 'length')],
  ['declared array length', outer('number[]', '[]', 'length')],
])('verifies a nested read of plain data: %s', async (_, source, name) => {
  expect(await check(source, plain, name)).toEqual({ verified: ['Outer.total'], diagnostics: [] });
});

const nullOnly = (after: string) => imported + outer('', 'null') + '\n' + after;
const make = (store: string) => nullOnly(`export function make(o, input) { ${store} return o; }`);

test.each([
  ['a store', make('o.data = new Inner();'), 'of new Inner()'],
  ['a store under a quoted name', make("o['data'] = new Inner();"), 'of new Inner()'],
  ['a logical store', make('o.data ??= new Inner();'), 'of new Inner()'],
  ['an unknown value', make('o.data = input;'), 'of input'],
  [
    'a store in a subclass',
    nullOnly('class Sub extends Outer { set() { this.data = new Inner(); } }'),
    'of new Inner()',
  ],
  ['Object.assign', make('Object.assign(o, { data: new Inner() });'), 'of new Inner()'],
  ['Object.assign of a shorthand', make('const data = new Inner(); Object.assign(o, { data });'), 'also stores'],
  ['a descriptor', make("Object.defineProperty(o, 'data', { value: new Inner() });"), 'of new Inner()'],
  ['a descriptor without a value', make("Object.defineProperty(o, 'data', { writable: true });"), 'also stores'],
  ['Reflect.set', make("Reflect.set(o, 'data', new Inner());"), 'also stores'],
  ['an object pattern', make('({ x: o.data } = input);'), 'also stores'],
  ['an object pattern with a default', make('({ x: o.data = 1 } = input);'), 'also stores'],
  ['an object rest pattern', make('({ ...o.data } = input);'), 'also stores'],
  ['an array pattern', make('[o.data] = input;'), 'also stores'],
  ['an array rest pattern', make('[...o.data] = input;'), 'also stores'],
  ['a loop', make('for (o.data of input);'), 'also stores'],
])('rejects a nested read when the module replaces the object with %s', async (_, source, message) => {
  const { verified, diagnostics } = await check(source, 'export ' + inner(stateful));
  expect(verified).toEqual([]);
  expect(diagnostics[0]?.message).toContain('Cannot tell whether count is a data field of ');
  expect(diagnostics[0]?.message).toContain(message);
});

// `this.node.gain.value` reads `gain` from a browser object, whose class is not at hand.
const node = (cls: string) =>
  `import { Inner } from './inner.js';
export class Outer {
  constructor() {
    /** @type {GainNode} */
    this.node = null;
  }${read('this.node.gain.count')}
${cls}`;
const store = '{ set() { this.gain = new Inner(); } }';

test.each([
  ['of that name', `class Sub extends GainNode ${store}`],
  ['derived from one of that name', `class Mid extends GainNode {}\nclass Sub extends Mid ${store}`],
  ['with another base that cannot be found', `class Sub extends Other ${store}`],
  ['with a computed base', `class Sub extends mixin(Inner) ${store}`],
  ['with a circular base', `class A extends B ${store}\nclass B extends A {}`],
])('counts a store in a class that may be the unknown class: %s', async (_, cls) => {
  const { verified, diagnostics } = await check(node(cls), 'export ' + inner(stateful));
  expect(verified).toEqual([]);
  expect(diagnostics[0]?.message).toContain('Cannot tell whether count is a data field of new Inner()');
});

test('ignores a store that a class makes to its own field of the same name', async () => {
  for (const cls of [`class Cache ${store}`, `class Parent {}\nclass Cache extends Parent ${store}`])
    expect(await check(node(cls), 'export ' + inner(stateful))).toEqual({ verified: ['Outer.total'], diagnostics: [] });
});

test('counts stores to a field that the class never mentions, or declares with a type that cannot be found', async () => {
  const store = '\nexport function make(o, input) { o.data = new Inner(); [o.data] = input; return o; }';
  for (const cls of ['export class Outer {' + read('this.data.count'), outer('Unknown', 'null')]) {
    const { verified, diagnostics } = await check(imported + cls + store, 'export ' + inner(stateful));
    expect(verified).toEqual([]);
    expect(diagnostics[0]?.message).toContain('Cannot tell whether count is a data field of ');
  }
});

test.each([
  ['stored null', outer('', 'null')],
  ['stored undefined', outer('', 'input ? undefined : null')],
  ['initial undefined', 'export class Outer {\n  data = undefined;' + read('this.data.count')],
])('rejects a nested read from a field with no object at hand: %s', async (_, source) => {
  const { verified, diagnostics } = await check(source);
  expect(verified).toEqual([]);
  expect(diagnostics[0]?.message).toContain(
    'Cannot tell whether count is a data field of data, which only holds null or undefined. Declare the field',
  );
});

test.each([
  ['a plain object', make('o.data = new Inner();')],
  ['a plain literal', make('o.data = { count: 1 };')],
  [
    'the field of an unrelated class',
    make('o.data = new Inner();') + '\nclass Cache { data = 1; set() { this.data = new Map(); } }',
  ],
  ['a deletion', make('o.data = new Inner(); delete o.data;')],
  [
    'a declared browser type',
    imported +
      outer('GainNode', 'null', 'channelCount') +
      '\nexport function make(o, input) { [o.data] = input; return o; }',
  ],
])('verifies a nested read when the module stores %s', async (_, source) => {
  expect(await check(source, plain)).toEqual({ verified: ['Outer.total'], diagnostics: [] });
});

test('a getter can select a numeric value by a field test', async () => {
  const source = `export class Type {
  /** @param {string} type */
  constructor(type) {
    this.type = type;
  }

  get scale() {
    if (this.type === 'percentage') {
      return 100;
    }
    return 1;
  }

  /**
   * @returns {number}
   * @ensures result >= 1
   */
  double() {
    return this.scale * 2;
  }
}
`;
  const right = await check(source);
  expect(right.diagnostics).toEqual([]);
  expect(right.verified).toContain('Type.double');
  for (const wrong of ['result === 2', 'result === 200']) {
    const failed = await check(source.replace('result >= 1', wrong));
    expect(failed.diagnostics[0]?.message).toMatch(/Postcondition failed/);
    expect(failed.diagnostics[0]?.counterexample).toBeDefined();
    expect(failed.verified).not.toContain('Type.double');
  }
});

test('a conditional getter with a write cannot be treated as a pure read', async () => {
  const { diagnostics, verified } = await check(
    inner('get count() { if (this._n === 2) { this._n = 1; return 2; } return 0; }') + outer('Inner'),
  );
  expect(verified).toEqual([]);
  expect(diagnostics[0]?.message).toContain(notSingle);
});
