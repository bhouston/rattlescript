import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// TypeScript does not attach a JSDoc comment that follows other code on its line.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-lost-types-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, isolated = true, ext = 'js') {
  const path = join(dir, ++index + '.' + ext);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], { isolated, numericMode: 'float64' });
  return { verified, messages: diagnostics.map((d) => d.message), lines: diagnostics.map((d) => d.line) };
}

const same = (body: string) =>
  `/** @param {float64} x\n * @returns {float64}\n * @ensures Object.is(result, x) */\nexport function same(x) ${body}\n`;
const method = (members: string, body: string, contract = 'Object.is(result, this.a) || Number.isNaN(this.a)') =>
  `export class A { ${members}\n  /** @returns {float64}\n   * @ensures ${contract} */\n  m() { ${body} }\n}\n`;
const onOwnLine = (name: string, tag = 'type') => `Put the @${tag} comment of ${name} on its own line`;
const general = 'Put the @type comment on its own line before the declaration';

describe.each([true, false])('isolated: %s', (isolated) => {
  test.each([
    ['after a brace', '{ /** @type {uint8} */ const y = x; return y; }', onOwnLine('y')],
    ['let', '{ /** @type {uint8} */ let y = x; return y; }', onOwnLine('y')],
    ['several lines', '{ /**\n * @type {uint8}\n */\n const y = x; return y; }', onOwnLine('y')],
    ['after text', '{ /** A byte. @type {uint8} */ const y = x; return y; }', onOwnLine('y')],
    ['after a statement', '{\n const z = x; /** @type {uint8} */ const y = z; return y; }', onOwnLine('y')],
    ['first of several', '{ /** @type {uint8} */ const y = x, z = x; return y; }', onOwnLine('y')],
    ['nested block', '{ if (x > 0) { /** @type {uint8} */ const y = x; return y; } return x; }', onOwnLine('y')],
    ['after the declaration', '{ const y = x; /** @type {uint8} */\n return y; }', general],
    ['before a closing brace', '{ if (x > 0) { const y = x; /** @type {uint8} */ } return x; }', general],
    [
      'for loop',
      '{ for (/** @type {uint8} */ let i = 0; i < 1000; i++) {} return x; }',
      'Put the @type comment of i directly before its name',
    ],
    [
      'for loop, own line',
      '{ for (\n /** @type {uint8} */\n let i = 0; i < 1000; i++) {} return x; }',
      'Put the @type comment of i directly before its name',
    ],
  ])('rejects a lost type on a local: %s', async (_, body, message) => {
    const { verified, messages, lines } = await check(same(body), isolated);
    expect(verified).toEqual([]);
    expect(messages).toEqual([message]);
    expect(lines[0]).toBeGreaterThanOrEqual(4);
  });

  test.each([
    ['own line', '{\n /** @type {uint8} */\n const y = x; return y; }'],
    ['before the name', '{ const /** @type {uint8} */ y = x; return y; }'],
    ['second declarator', '{ const z = x, /** @type {uint8} */ y = z; return y; }'],
  ])('enforces an attached type: %s', async (_, body) => {
    const { verified, messages } = await check(same(body), isolated);
    expect(verified).toEqual([]);
    expect(messages).toEqual(['Conversion to int requires a safe integer']);
  });

  test.each([
    ['own line', '{\n /** @type {float64} */\n const y = x; return y; }'],
    ['cast', '{ const y = /** @type {float64} */ (x); return y; }'],
    ['cast in return', '{ return /** @type {float64} */ (x); }'],
    ['loop variable', '{ for (let /** @type {uint8} */ i = 0; i < 9; i++) {} return x; }'],
    ['prose', '{ /** Has a @type tag, a `@type {uint8}` and a @typedef {uint8}. */ const y = x; return y; }'],
    ['ordinary comments', '{ /* @type {uint8} */ const y = x; // @type {uint8}\n return y; }'],
    ['strings', '{ const s = "; /** @type {uint8} */ "; const t = `{ /** @type {uint8} */ `; return x; }'],
  ])('accepts %s', async (_, body) => {
    expect(await check(same(body), isolated)).toMatchObject({ verified: ['same'], messages: [] });
  });
});

test('ignores a lost type in a function that is not checked', async () => {
  const other = 'export function other(x) { /** @type {uint8} */ const y = x; return y; }\n';
  expect(await check(same('{ return x; }') + other)).toMatchObject({ verified: ['same'], messages: [] });
});

test('rejects a lost type on a helper, an arrow function and a module constant', async () => {
  const use = (value: string) =>
    `/** @returns {float64}\n * @ensures result === 300 */\nexport function f() { return ${value}; }\n`;
  for (const [code, message] of [
    ['const a = 1; /** @returns {uint8} */ function g() { return 300; }\n' + use('g()'), onOwnLine('g', 'returns')],
    ['const a = 1; /** @returns {uint8} */ const g = () => 300;\n' + use('g()'), onOwnLine('g', 'returns')],
    ['const a = 1; /** @type {uint8} */ const K = 300;\n' + use('K'), onOwnLine('K')],
  ] as const) {
    const { verified, messages } = await check(code, false);
    expect(verified).toEqual([]);
    expect(messages).toContain(message);
  }
});

// `new A([1, 2]).m()` is NaN, and neither the array nor its field is NaN.
test.each([
  ['array', 'constructor(a) { /** @type {Array<number>} */ this.a = a; }', onOwnLine('this.a')],
  ['array brackets', 'constructor(a) { /** @type {number[]} */ this.a = a; }', onOwnLine('this.a')],
  ['property', '/** @type {Array<number>} */ a = K;', onOwnLine('a')],
  ['after the field', 'a = 300; /** @type {uint8} */', onOwnLine('a')],
  [
    'descriptor',
    'constructor(a) { Object.defineProperties(this, { /** @type {Array<number>} */ a: { value: a } }); }',
    onOwnLine('a'),
  ],
  [
    'parameter',
    'n = 0; /** @param {string} a */ constructor(a) { this.a = a; }',
    onOwnLine('the constructor', 'param'),
  ],
])('does not read a field with a lost type as a number: %s', async (_, members, message) => {
  expect(await check(method(members, 'return this.a * 1;'))).toMatchObject({ verified: [], messages: [message] });
});

test('does not read an inherited field with a lost type as a number', async () => {
  const base = 'class B { constructor(a) { /** @type {Array<number>} */ this.a = a; } }\n';
  const code = base + method('', 'return this.a * 1;').replace('class A', 'class A extends B');
  expect(await check(code)).toMatchObject({ verified: [], messages: [onOwnLine('this.a')] });
});

test('rejects a lost type in a method, a callee and a getter', async () => {
  const field = '\n /** @type {float64} */\n a = 300;';
  for (const [members, body, message] of [
    ['', '/** @type {uint8} */ const y = this.a; return y;', onOwnLine('y')],
    ['', '/** @type {uint8} */ const y = this.a; this.a = y; return y;', onOwnLine('y')],
    ['n = 0; /** @returns {uint8} */ g() { return 300; }', 'this.a = 1; return this.g();', onOwnLine('g', 'returns')],
    ['n = 0; /** @returns {uint8} */ get g() { return this.a; }', 'return this.g;', onOwnLine('g', 'returns')],
  ] as const)
    expect(await check(method(field + members, body, 'true'))).toMatchObject({ verified: [], messages: [message] });
});

test('a TypeScript class reports a lost type', async () => {
  const code = (comment: string) =>
    `export class A {\n  v: number = 0;\n  /** @ensures Object.is(result, x) */\n  m(x: number): number { ${comment} const y = x; this.v = y; return y; }\n}\n`;
  expect(await check(code('/** @type {uint8} */'), false, 'ts')).toMatchObject({ messages: [onOwnLine('y')] });
  expect(await check(code(''), false, 'ts')).toMatchObject({ verified: ['A.m'], messages: [] });
});

const claim = (name: string, what = 'A cast to') =>
  `${what} ${name} is not checked. In a function, give the value to a const with that @type instead`;
const last = (tag: string) => `Only the last JSDoc comment before a declaration is read. Put the @${tag} in that one`;

describe.each([true, false])('types that no check covers, isolated: %s', (isolated) => {
  test.each([
    ['cast', '{ return /** @type {uint8} */ (x); }', claim('uint8')],
    ['cast in a local', '{ const y = /** @type {int} */ (x); return y; }', claim('int')],
    ['imported', "{ return /** @type {import('@rattlescript/core').uint8} */ (x); }", claim('uint8')],
    ['satisfies', '{ return /** @satisfies {float32} */ (x); }', claim('float32', '@satisfies with')],
    [
      'satisfies on a local',
      '{\n /** @satisfies {uint8} */\n const y = x; return y; }',
      claim('uint8', '@satisfies with'),
    ],
    ['array', '{ const a = /** @type {uint8[]} */ ([x]); return a[0]; }', claim('uint8')],
    ['earlier comment', '{\n /** @type {uint8} */\n /** Note. */\n const y = x; return y; }', last('type')],
  ])('rejects %s', async (_, body, message) => {
    const { verified, messages } = await check(same(body), isolated);
    expect(verified).toEqual([]);
    expect(messages).toContain(message);
  });

  test('checks the constant that the message suggests', async () => {
    const body = '{\n /** @type {uint8} */\n const y = 300; return x; }';
    expect((await check(same(body), isolated)).verified).toEqual([]);
    expect((await check(same(body.replace('300', '30')), isolated)).verified).toEqual(['same']);
  });

  test('rejects a type in an earlier comment of a function', async () => {
    const code = same('{ return x; }');
    const defines = '/** @callback F\n * @param {uint8} v\n * @returns {uint8} */\n';
    const lost = '/** @returns {uint8} */\n' + code.replace(' * @returns {float64}\n', '');
    expect(await check(lost, isolated)).toMatchObject({ verified: [], messages: [last('returns')] });
    // The last comment can replace the type.
    const replaced = '/** @param {uint8} x\n * @returns {uint8} */\n' + code;
    expect(await check(replaced, isolated)).toMatchObject({ verified: ['same'], messages: [] });
    expect(await check(defines + code, isolated)).toMatchObject({ verified: ['same'], messages: [] });
  });

  test('rejects a typedef of such a type, and accepts a cast to an object type', async () => {
    const typedef = '/** @typedef {uint8} Byte */\n/** @typedef {{ a: uint8 }} Pixel */\n';
    const cast = await check(typedef + same('{ return /** @type {Byte} */ (x); }'), isolated);
    expect(cast).toMatchObject({ verified: [], messages: [claim('uint8')] });
    const code = `/** @param {Pixel} p\n * @returns {number}\n * @ensures Object.is(result, p.a) */\nexport function f(p) { return (/** @type {Pixel} */ (p)).a; }\n`;
    expect(await check(typedef + code, isolated)).toMatchObject({ verified: ['f'], messages: [] });
  });

  test('rejects a module constant with a type that its value does not have', async () => {
    const code = (constant: string) =>
      `/** @typedef {uint8} Byte */\n${constant};\n/** @returns {float64}\n * @ensures result === 300 */\nexport function f() { return K; }\n`;
    for (const constant of [
      '/** @type {uint8} */\nconst K = 300',
      '/** @type {Byte} */\nconst K = 300',
      '/** @satisfies {uint8} */\nconst K = 300',
      'const K = /** @type {uint8} */ (300)',
    ])
      expect((await check(code(constant), isolated)).verified).toEqual([]);
    expect(await check(code('/** @type {number} */\nconst K = 300'), isolated)).toMatchObject({ verified: ['f'] });
  });

  test('checks the value of an imported constant against its type', async () => {
    const from = (type: string, value: string) => {
      const name = `k${++index}.js`;
      writeFileSync(join(dir, name), `const L = ${value};\n/** @type {${type}} */\nexport const K = L;\n`);
      const field = '\n /** @type {float64} */\n a = 300;';
      return check(`import { K } from './${name}';\n` + method(field, 'return K;', `result === ${value}`), isolated);
    };
    for (const [type, value, shown = value] of [
      ['uint8', '300'],
      ['uint8', '-1'],
      ['int', '0.5'],
      ['uint32', '(1 << 31)', '-2147483648'],
      ['NonNegativeInteger', '9007199254740992'],
      ['float32', '0.1'],
      ['NormalizedFloat', '(3 / 2)', '1.5'],
      ['FiniteNumber', '(1 / 0)', 'Infinity'],
    ])
      expect(await from(type!, value!)).toMatchObject({
        verified: [],
        messages: [`K is ${shown}, which is not a value of ${type}`],
      });
    for (const [type, value] of [
      ['uint8', '255'],
      ['int', '-300'],
      ['uint32', '4294967295'],
      ['float32', '0.5'],
      ['NormalizedFloat', '1'],
      ['FiniteNumber', '(2 * 0.1 - 1)'],
    ])
      expect(await from(type!, value!)).toMatchObject({ verified: ['A.m'], messages: [] });
  });

  test('rejects a read of a getter whose result type is not checked', async () => {
    const code = (type: string, returns: string, contract = '') =>
      method(
        `\n /** @type {${type}} */\n a = 3;\n /** @returns {${returns}}${contract} */\n get g() { return this.a; }`,
        'return this.g;',
        'Object.is(result, this.a)',
      );
    const { verified, messages } = await check(code('float64', 'uint8'), isolated);
    expect(verified).toEqual([]);
    expect(messages).toEqual([
      'The result type uint8 of getter A.g is not checked, because the getter has no contract. Add one, such as @ensures true, or use number',
    ]);
    for (const type of ['uint8', 'float64'])
      expect(await check(code(type, type), isolated)).toMatchObject({ verified: ['A.m'], messages: [] });
    const contract = '\n * @ensures true';
    expect((await check(code('float64', 'uint8', contract), isolated)).messages).toEqual([
      'Conversion to int requires a safe integer',
    ]);
  });
});

test('an isolated check accepts a module constant whose value has its type', async () => {
  const code = `/** @type {int} */\nconst K = 300;\n/** @returns {float64}\n * @ensures result === 300 */\nexport function f() { return K; }\n`;
  expect(await check(code)).toMatchObject({ verified: ['f'], messages: [] });
});
