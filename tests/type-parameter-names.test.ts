// A type parameter, or a type of an inner scope, can have the name of a class of the file.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-type-parameter-names-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
/** The verified methods and the messages for the first file. */
async function check(files: Record<string, string>) {
  const dir = join(root, String(count++));
  mkdirSync(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const { verified, diagnostics } = await verify([join(dir, Object.keys(files)[0]!)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const inner = 'P is a type parameter or a type of an inner scope here, so x may be an accessor';
const unsupported = 'Arrays of P are unsupported here';
const point = 'export class P { x: number = 1; }\nclass Q { x: number = 2; }\n';
const pointJs = `export class P { constructor() { /** @type {number} */ this.x = 1; } }
class Q { constructor() { /** @type {number} */ this.x = 2; } }
`;
const parameter = '<P extends { x: number }>';

/** Without the type parameter, the name is that of the class and the method verifies. */
async function compare(source: (type: string) => string, message: string, file = 'a.ts', type = parameter) {
  const plain = await check({ [file]: source('') });
  expect(plain).toEqual({ verified: ['K.a'], messages: [] });
  const { verified, messages } = await check({ [file]: source(type) });
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining(message)]);
}

describe.each([
  ['P', '', 'p', inner],
  ['(P)', '', 'p', inner],
  ['P | Q', '', 'p', inner],
  ['Array<P>', '@requires p.length === 1', 'p[0]', unsupported],
])('a parameter of type %s', (type, requires, value, message) => {
  const doc = `${requires}\n * @ensures result === 7`;
  const body = `${value}.x = 7; return ${value}.x;`;
  test('of the class', () =>
    compare((T) => `${point}export class K${T} {\n/** ${doc} */\na(p: ${type}): number { ${body} } }`, message));
  test('of the method', () =>
    compare((T) => `${point}export class K {\n/** ${doc} */\na${T}(p: ${type}): number { ${body} } }`, message));
  const tags = `@param {${type}} p\n * @returns {number}\n * ${doc}`;
  const template = '@template {{ x: number }} P\n * ';
  test('@template of the class', () =>
    compare(
      (T) => `${pointJs}/** ${T}The class. */\nexport class K {\n/** ${tags} */\na(p) { ${body} } }`,
      message,
      'a.js',
      template,
    ));
  test('@template of the method', () =>
    compare((T) => `${pointJs}export class K {\n/** ${T}${tags} */\na(p) { ${body} } }`, message, 'a.js', template));
});

describe('other types', () => {
  const contract = '/** @ensures result === 7 */';
  test.each([
    [
      'a field',
      (T: string) => `export class K${T} { q: P; constructor(q: P) { this.q = q; }
${contract}\na(): number { this.q.x = 7; return this.q.x; } }`,
      inner,
    ],
    [
      'a field with an array',
      (T: string) => `export class K${T} { q: Array<P> = [];
/** @requires this.q.length === 1\n * @ensures result === 7 */\na(): number { this.q[0].x = 7; return this.q[0].x; } }`,
      'Unsupported type of the field q',
    ],
    [
      'a result',
      (T: string) => `export class K${T} { q: P; constructor(q: P) { this.q = q; }
get(): P { return this.q; }\n${contract}\na(): number { const r = this.get(); r.x = 7; return r.x; } }`,
      inner,
    ],
    [
      'an argument',
      (T: string) => `export class K {\nread(p: P): number { return p.x; }
${contract}\na${T}(p: P): number { p.x = 7; return this.read(p); } }`,
      inner,
    ],
  ])('%s', (_, source, message) => compare((T) => point + source(T), message));

  test('a numeric type', async () => {
    const source = (T: string) =>
      `export class K {\n/** @ensures result <= 255 */\na${T}(n: uint8): number { return n; } }`;
    const imported = "import type { uint8 } from '@rattlescript/core';\n";
    expect(await check({ 'a.ts': imported + source('') })).toEqual({ verified: ['K.a'], messages: [] });
    const { verified, messages } = await check({ 'a.ts': source('<uint8 extends number>') });
    expect(verified).toEqual([]);
    expect(messages).toEqual([expect.stringContaining('Shadowed numeric type uint8')]);
  });

  test('a @template in a comment of its own', () =>
    compare(
      (template) => `${pointJs}export class K {
${template}
/** @param {P} p
 * @returns {number}
 * @ensures result === 7 */
a(p) { p.x = 7; return p.x; } }`,
      inner,
      'a.js',
      '/** @template {{ x: number }} P */',
    ));

  test('a typedef in the constructor', () =>
    compare(
      (typedef) => `${pointJs}export class K {
  constructor(/** @type {any} */ q) {
    ${typedef}
    /** @type {P} */
    this.q = q;
  }
  /** @returns {number}
   * @ensures result === 7 */
  a() { this.q.x = 7; return this.q.x; }
}`,
      'Cannot tell whether x is a data field of q',
      'a.js',
      '/** @typedef {{ x: number }} P */',
    ));

  test('an interface in a namespace', async () => {
    const { verified, messages } = await check({
      'a.ts': `import type { I } from './b.js';
${point}export declare namespace N {
  interface P { get x(): number; set x(value: number); }
  interface I { q: P }
}
export class K {\n${contract}\na(i: I): number { i.q.x = 7; return i.q.x; } }`,
      'b.d.ts': "import { N } from './a.js';\nexport import I = N.I;\n",
    });
    expect(verified).toEqual([]);
    expect(messages).toEqual([expect.stringContaining('Cannot resolve I, so q may be an accessor')]);
  });
});

test('a method can store a value of a type parameter', async () => {
  const source = (post: string) => `export class K<T> { v: T; constructor(v: T) { this.v = v; }
/** @ensures ${post} */\na(v: T): number { this.v = v; return 1; } }`;
  expect(await check({ 'a.ts': source('result === 1') })).toEqual({ verified: ['K.a'], messages: [] });
  expect(await check({ 'a.ts': source('result === 2') })).toEqual({ verified: [], messages: ['Postcondition failed'] });
});
