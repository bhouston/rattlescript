import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-nullable-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let number = 0;
async function check(text: string, isolated = true) {
  const path = join(dir, ++number + (isolated ? '.js' : '.ts'));
  writeFileSync(path, text);
  return verify([path], { isolated, numericMode: 'float64' });
}
async function failure(text: string) {
  return (await check(text)).diagnostics[0]?.message;
}

// Reduced from Curve.copy in three.js.
const curve = `class Curve {
  constructor() {
    /** @type {number} */
    this.arcLengthDivisions = 200;
    /** @type {?Array<number>} */
    this.cacheArcLengths = null;
  }
  /** @param {Curve} source
   * @return {Curve}
   * @ensures this.cacheArcLengths === null
   * @ensures this.cacheArcLengths !== undefined
   * @ensures Object.is(this.arcLengthDivisions, source.arcLengthDivisions)
   */
  copy(source) {
    this.arcLengthDivisions = source.arcLengthDivisions;
    this.cacheArcLengths = null;
    return this;
  }
}`;
test('a copy clears a cache declared nullable', async () => {
  expect(await check(curve)).toEqual({ verified: ['Curve.copy'], diagnostics: [] });
});
test.each([
  ['this.cacheArcLengths === null', 'this.cacheArcLengths === undefined'],
  ['this.cacheArcLengths === null', 'this.cacheArcLengths !== null'],
  ['this.cacheArcLengths !== undefined', 'null === undefined || this.cacheArcLengths !== null'],
  ['Divisions;\n    this.cacheArcLengths = null;', 'Divisions;'],
])('a cleared cache is exactly null: %s -> %s', async (from, to) => {
  expect(await failure(curve.replace(from, to))).toBe('Postcondition failed');
});

// Reduced from GPUTexelCopyBufferLayout in three.js.
const layout = (methods: string) => `class Layout {
  constructor() {
    this.offset = 0;
    /** @type {number|undefined} */
    this.bytesPerRow = undefined;
    /** @type {number|null} */
    this.rows = null;
  }
${methods}
}`;
const reset = layout(`/** @return {void}
   * @ensures this.offset === 0
   * @ensures this.bytesPerRow === undefined
   * @ensures this.bytesPerRow !== null && this.bytesPerRow !== 0 && !Object.is(this.bytesPerRow, NaN)
   * @ensures Object.is(this.rows, old(this.rows))
   */
  reset() {
    this.offset = 0;
    this.bytesPerRow = undefined;
  }`);
test('a reset stores undefined and preserves the other fields', async () => {
  expect(await check(reset)).toEqual({ verified: ['Layout.reset'], diagnostics: [] });
});
test.each([
  // null and undefined swapped.
  ['this.bytesPerRow === undefined', 'this.bytesPerRow === null'],
  ['this.bytesPerRow === undefined', 'Object.is(this.bytesPerRow, null)'],
  // The field no longer has its entry value, which may have been a number.
  ['this.bytesPerRow === undefined', 'Object.is(this.bytesPerRow, old(this.bytesPerRow))'],
  // undefined equals no number.
  ['this.bytesPerRow === undefined', 'this.bytesPerRow === 0'],
  ['this.bytesPerRow === undefined', 'Object.is(this.bytesPerRow, NaN)'],
  // The untouched field is not known to be null.
  ['Object.is(this.rows, old(this.rows))', 'this.rows === null'],
  ['Object.is(this.rows, old(this.rows))', 'this.rows !== null'],
])('a reset counterexample: %s -> %s', async (from, to) => {
  expect(await failure(reset.replace(from, to))).toBe('Postcondition failed');
});

test('a number stored in a nullable field is present and keeps its value', async () => {
  const set = layout(`/** @param {number} n
   * @return {void}
   * @ensures Object.is(this.rows, n)
   * @ensures this.rows !== null && this.rows !== undefined
   */
  set(n) { this.rows = n; }`);
  expect(await check(set)).toEqual({ verified: ['Layout.set'], diagnostics: [] });
  expect(await failure(set.replace('this.rows !== null &&', 'this.rows === 0 &&'))).toBe('Postcondition failed');
  // NaN is present but never strictly equal to itself.
  expect(await failure(set.replace('Object.is(this.rows, n)', 'this.rows === n'))).toBe('Postcondition failed');
});

test('a later method observes the null written by a callee', async () => {
  const text = layout(`/** @return {Layout}
   * @ensures this.rows === null
   */
  clear() { this.rows = null; return this; }
  /** @param {number} n
   * @return {Layout}
   * @ensures this.rows === null && Object.is(this.bytesPerRow, n)
   */
  restart(n) { this.rows = 1; this.bytesPerRow = n > 0 ? n : 0; this.clear(); this.bytesPerRow = n; return this; }
  /** @return {boolean}
   * @ensures result === (this.rows === null)
   */
  isClear() { return this.rows === null; }
  /** @requires this.rows === null && this.bytesPerRow === undefined
   * @return {boolean}
   * @ensures result === false
   */
  same() { return this.rows === this.bytesPerRow || this.rows === undefined; }`);
  expect(await check(text)).toEqual({
    verified: ['Layout.clear', 'Layout.restart', 'Layout.isClear', 'Layout.same'],
    diagnostics: [],
  });
  expect(
    await failure(text.replace('this.clear(); this.bytesPerRow = n;', 'this.bytesPerRow = n; this.rows = 2;')),
  ).toBe('Postcondition failed');
  expect(await failure(text.replace('result === (this.rows === null)', 'result === (this.rows === undefined)'))).toBe(
    'Postcondition failed',
  );
});

test('a conditional write and an aliased write keep both outcomes', async () => {
  const text = layout(`/** @param {number} n
   * @return {Layout}
   * @ensures n > 0 ? this.rows === null : Object.is(this.rows, old(this.rows))
   */
  maybe(n) { if (n > 0) { this.rows = null; } return this; }
  /** @param {Layout} other
   * @return {void}
   * @writes this.rows, other.rows
   * @ensures other.rows === null && (this === other || this.rows === 3)
   */
  pair(other) { this.rows = 3; other.rows = null; }`);
  expect(await check(text)).toEqual({ verified: ['Layout.maybe', 'Layout.pair'], diagnostics: [] });
  expect(await failure(text.replace('n > 0 ? this.rows === null :', 'this.rows === null &&'))).toBe(
    'Postcondition failed',
  );
  // The two receivers may be the same object.
  expect(await failure(text.replace('(this === other || this.rows === 3)', 'this.rows === 3'))).toBe(
    'Postcondition failed',
  );
});

test.each([
  [
    'an undeclared field',
    '/** @return {void}\n * @ensures true */\n reset() { this.offset = null; }',
    'Field offset holds null, which is not a number. Declare its type',
  ],
  [
    'undefined in an undeclared field',
    '/** @return {void}\n * @ensures true */\n reset() { this.offset = undefined; }',
    'Field offset holds undefined, which is not a number. Declare its type',
  ],
  [
    'a value outside the declared domain',
    '/** @return {void}\n * @ensures true */\n reset() { this.rows = undefined; }',
    'Field rows is declared as number|null but holds undefined, which has another type. Declare one type',
  ],
  [
    'arithmetic on a possibly null field',
    '/** @return {number}\n * @ensures true */\n next() { return this.rows + 1; }',
    'Expected values for +, got float64|null and float64. Compare it with null or undefined first',
  ],
  [
    'a compound update of a possibly null field',
    '/** @return {Layout}\n * @ensures true */\n next() { this.rows += 1; return this; }',
    'A nullable field is not a number: compare it with === null or === undefined',
  ],
  [
    'an ordering comparison with null',
    '/** @return {boolean}\n * @ensures true */\n next() { return this.rows > 0; }',
    'Expected values for >, got float64|null and float64. Compare it with null or undefined first',
  ],
  [
    'null compared with an undeclared field',
    '/** @return {Layout}\n * @ensures this.offset !== null */\n next() { this.offset = 1; return this; }',
    'Expected float64, got object',
  ],
])('rejects %s', async (_, method, message) => {
  expect(await failure(layout(method))).toBe(message);
});

const text = (method: string) =>
  curve.replace(/\/\*\* @param[^]*return this;\n {2}\}/, () => '/** @return {void}\n * @ensures true */\n ' + method);
test('a nullable object field holds no number', async () => {
  expect(await failure(text('set() { this.cacheArcLengths = this.arcLengthDivisions; }'))).toBe(
    'Field cacheArcLengths is declared as ?Array<number> but holds this.arcLengthDivisions, which has another type. Declare one type',
  );
  expect(
    await failure(
      text('set() { this.cacheArcLengths = null; }').replace('@ensures true', '@ensures this.cacheArcLengths !== 0'),
    ),
  ).toBe('Expected object, got float64');
});

test('a null precondition still specializes a declared nullable collaborator', async () => {
  const timer = `class Timer {
  constructor() {
    /** @type {?Object} */
    this.listener = null;
    this.value = 0;
  }
  /** @param {number} time
   * @requires this.listener === null
   * @ensures Object.is(this.value, time)
   */
  tick(time) {
    if (this.listener !== null && this.listener.hidden) { this.value = 0; }
    else { this.value = time; }
    this.listener = null;
    return this;
  }
}`;
  expect(await check(timer)).toEqual({ verified: ['Timer.tick'], diagnostics: [] });
  expect(await failure(timer.replace('this.value = time;', 'this.value = 1;'))).toBe('Postcondition failed');
});

const values = (doc: string, method: string) => `class Cell {
  constructor() {
    /** @type {number|null} */
    this.value = null;
    /** @type {int|null} */
    this.index = null;
    this.size = 0;
  }
  get current() { return this.value; }
  /** @param {Cell} other
   * @param {int} i
   * @ensures ${doc} */
  run(other, i) { ${method} }
}`;
test.each([
  [
    'a getter of a nullable field',
    'result === (this.value === null)',
    'result === (this.value !== null)',
    'return this.current === null;',
  ],
  ['a nullable integer', 'this.index === i', 'this.index !== i', 'this.index = i; return this;'],
  [
    'two nullable fields',
    'result === (this.value === other.value)',
    'result === (this.value === null)',
    'return this.value === other.value;',
  ],
])('%s', async (_, right, wrong, body) => {
  expect(await check(values(right, body))).toEqual({ verified: ['Cell.run'], diagnostics: [] });
  expect(await failure(values(wrong, body))).toBe('Postcondition failed');
});
test.each([
  [
    'in a quantifier',
    'forall(0, 2, (k) => this.value === null)',
    'this.value = null; return this;',
    'Fields are unsupported in a quantifier or a callback',
  ],
  [
    'copied from another nullable field',
    'true',
    'this.value = other.value; return this;',
    'A nullable field is not a number: compare it with === null or === undefined',
  ],
])('rejects a nullable field %s', async (_, claim, body, message) => {
  expect(await failure(values(claim, body))).toBe(message);
});

test('a class field starts as null', async () => {
  const cell = (claim: string) =>
    `class Cell {\n  /** @type {number|null} */\n  value = null;\n  /** @ensures this.value === ${claim} */\n  constructor() {}\n}`;
  expect(await check(cell('null'))).toEqual({ verified: ['Cell.constructor'], diagnostics: [] });
  expect(await failure(cell('undefined'))).toBe('Postcondition failed');
});

const holder = (
  contract: string,
  method: string,
  own = (type: string) => `/** @type {${type}} */\n    this.box = null;`,
) =>
  ['?Box', 'Box|null', '(?(Box))'].map(
    (type) => `export class Box {
  constructor() {
    /** @type {number} */
    this.size = 1;
  }
}
class Small extends Box {}
export class Holder {
  constructor(p) {
    ${own(type)}
    /** @type {${type}} */
    this.other = null;
    /** @type {?Array<number>} */
    this.list = null;
    /** @type {?Texture} */
    this.map = null;
    /** @type {?Texture} */
    this.env = null;
  }
  clear() { this.box = null; }
  /**
   * ${contract.replaceAll('\n', '\n   * ')} */
  ${method}
}`,
  );
const size = '@returns {number}\n@ensures this.box === null || Object.is(result, this.box.size)';

test.each([
  ['a guarded read', size, 'm() { return this.box !== null ? this.box.size : 0; }'],
  ['a test without a comparison', size, 'm() { return this.box ? this.box.size : 0; }'],
  ['a negated test', size, 'm() { if (!this.box) return 0; return this.box.size; }'],
  [
    'a guard with &&',
    size,
    'm() { if (this.box && this.box.size > 0) return this.box.size; return this.box ? this.box.size : 0; }',
  ],
  ['a constant', size, 'm() { const b = this.box; if (b === null) return 0; return b.size; }'],
  ['a precondition', `@requires this.box !== null\n${size}`, 'm() { return this.box.size; }'],
  ['!!', '@returns {boolean}\n@ensures result === (this.box !== null)', 'm() { return !!this.box; }'],
  [
    'undefined',
    '@returns {boolean}\n@ensures result',
    'm() { return this.box !== undefined && this.box !== null || this.box === null; }',
  ],
  ['null', '@ensures this.box === null && this.box !== undefined', 'm() { this.box = null; }'],
  ['an object', '@param {Box} b\n@ensures this.box === b && this.box !== null', 'm(b) { this.box = b; }'],
  [
    'an object of a subclass',
    '@param {Small} b\n@ensures this.box === b && this.box !== null',
    'm(b) { this.box = b; }',
  ],
  [
    'another field',
    '@ensures this.box === old(this.other) && this.other === old(this.box)',
    'm() { const b = this.box; this.box = this.other; this.other = b; }',
  ],
  ['a new object', '@ensures this.box !== null && this.box.size === 1', 'm() { this.box = new Box(); }'],
  ['a call that stores null', size, 'm() { const b = this.box; this.clear(); return b ? b.size : 0; }'],
  [
    'an array',
    '@returns {number}\n@ensures this.list === null || result === this.list.length',
    'm() { return this.list ? this.list.length : 0; }',
  ],
  [
    'an array that is cleared',
    '@ensures this.list === null && this.box === null',
    'm() { this.list = null; this.box = null; }',
  ],
  [
    'an unknown type and null',
    '@returns {boolean}\n@ensures result === (this.map === null)',
    'm() { return this.map === null; }',
  ],
  [
    'a copy of an unknown type',
    '@param {Holder} h\n@ensures (this.map === null) === (h.map === null)',
    'm(h) { this.map = h.map; }',
  ],
])('a field that can be null: %s', async (_, contract, method) => {
  for (const source of holder(contract, method))
    expect(await check(source)).toEqual({ verified: ['Holder.m'], diagnostics: [] });
});

const canBeNull = 'The object can be null';
test.each([
  ['a read without a guard', '@returns {number}\n@ensures true', 'm() { return this.box.size; }', canBeNull],
  ['the wrong branch', '@returns {number}\n@ensures true', 'm() { return this.box ? 0 : this.box.size; }', canBeNull],
  [
    'a guard of another field',
    '@returns {number}\n@ensures true',
    'm() { return this.box || this.other ? this.box.size : 0; }',
    canBeNull,
  ],
  [
    'null after a guard',
    '@returns {number}\n@ensures true',
    'm() { if (this.box) { this.clear(); return this.box.size; } return 0; }',
    canBeNull,
  ],
  [
    'null in another object',
    '@param {Holder} h\n@returns {number}\n@ensures true',
    'm(h) { if (this.box) { h.box = null; return this.box.size; } return 0; }',
    canBeNull,
  ],
  [
    'a field that is never null',
    '@returns {number}\n@ensures result === 1',
    'm() { return this.box ? 1 : 0; }',
    'Postcondition failed',
  ],
  [
    'a field that is always null',
    '@returns {number}\n@ensures result === 0',
    'm() { return this.box ? 1 : 0; }',
    'Postcondition failed',
  ],
  [
    'a shared object',
    '@requires this.box !== null && this.other !== null\n@ensures this.other.size === old(this.other.size)',
    'm() { this.box.size = 5; }',
    'Postcondition failed',
  ],
  [
    'a copy of another field',
    '@param {Holder} h\n@ensures Object.is(this.map, h.map)',
    'm(h) { this.map = h.env; }',
    undefined,
  ],
  [
    'that a copy of an unknown type is null',
    '@param {Holder} h\n@ensures this.map === null',
    'm(h) { this.map = h.map; }',
    'Postcondition failed',
  ],
  ['two fields of an unknown type that differ', '@ensures !Object.is(this.map, this.env)', 'm() {}', undefined],
  [
    'an unknown type that is never null',
    '@returns {boolean}\n@ensures result',
    'm() { return this.map !== null; }',
    'Postcondition failed',
  ],
  [
    'an unknown type that is always null',
    '@returns {boolean}\n@ensures result',
    'm() { return this.map === null; }',
    'Postcondition failed',
  ],
  ['a test of an unknown type', '@returns {number}\n@ensures true', 'm() { return this.map ? 1 : 0; }', undefined],
  [
    'undefined and an unknown type',
    '@returns {boolean}\n@ensures result',
    'm() { return this.map !== undefined; }',
    undefined,
  ],
  [
    'a read through an unknown type',
    '@returns {number}\n@ensures true',
    'm() { return this.map !== null ? this.map.id : 0; }',
    undefined,
  ],
])('a field that can be null does not prove %s', async (_, contract, method, message) => {
  for (const source of holder(contract, method)) {
    const { verified, diagnostics } = await check(source);
    expect(verified).toEqual([]);
    expect(diagnostics[0]?.message).toEqual(message ?? expect.any(String));
  }
});

test.each([
  ['set in one branch', (type: string) => `if (p) {\n      /** @type {${type}} */\n      this.box = null;\n    }`],
  ['read before it is set', (type: string) => `this.m();\n    /** @type {${type}} */\n    this.box = null;`],
])('a field that is %s can be undefined', async (_, own) => {
  const contract = '@returns {boolean}\n@ensures result';
  for (const source of holder(contract, 'm() { return this.box !== undefined; }', own))
    expect((await check(source)).verified).toEqual([]);
});

const results = (method: string) => `class Box {
  constructor() {
    /** @type {number} */
    this.size = 1;
  }
  /** @returns {boolean} */
  yes() { return true; }
}
class Holder {
  constructor() {
    /** @type {?Box} */
    this.box = null;
    /** @type {Box} */
    this.spare = new Box();
    /** @type {?Texture} */
    this.map = null;
    /** @type {number|undefined} */
    this.rows = undefined;
    /** @type {?number} */
    this.columns = null;
  }
  /** @returns {?Box} */
  get() { return this.box; }
  /** @returns {?Box} */
  none() { return null; }
  /** @returns {?Texture} */
  texture() { return this.map; }
  ${method}
}`;
const contract = (type: string, claim: string) => `/** @param {boolean} f\n@returns {${type}}\n@ensures ${claim} */`;
test.each([
  ['a field that can be null', '?Box', 'result === this.box', 'result !== null', 'return this.box;'],
  [
    'null or an object',
    'Box | null',
    '(result === null) === f',
    'result !== null',
    'if (f) return null; return this.spare;',
  ],
  [
    'a checked object',
    '?Box',
    'result === null || Object.is(result.size, this.box.size)',
    'result === null || result.size > 0',
    'const box = this.box; return box;',
  ],
  [
    'a type that is not found',
    '?Texture',
    '(result === null) === (this.map === null)',
    'result === null',
    'return this.map;',
  ],
  ['undefined', 'Texture | undefined', 'result === undefined', 'result !== undefined', ''],
  ['undefined on one path', 'Texture | undefined', 'result === undefined', 'result === null', 'if (f) return;'],
  [
    'a number or undefined',
    'number | undefined',
    '(result === undefined) === (this.rows === undefined)',
    'result !== undefined',
    'return this.rows;',
  ],
  ['null for a number', '?number', 'result === null', 'result !== null', 'return null;'],
  ['a number', '?number', 'result === 1', 'result === null', 'return 1;'],
])('a result that can be %s', async (_, type, right, wrong, body) => {
  const method = (claim: string) => results(`${contract(type, claim)}\nrun(f) { ${body} }`);
  expect(await check(method(right))).toEqual({ verified: ['Holder.run'], diagnostics: [] });
  expect(await failure(method(wrong))).toBe('Postcondition failed');
});

test.each([
  ['a call', 'return this.get().yes();', 'const box = this.get(); return box === null || box.yes();'],
  ['a call on a literal null', 'return this.none().yes();', 'return this.none() === null;'],
  ['a read', 'return this.get().size === 1 || true;', 'const box = this.get(); return !box || box.size === 1 || true;'],
])('%s on a result that can be null needs a check', async (_, wrong, right) => {
  const method = (body: string) => results(`${contract('boolean', 'result')}\nrun(f) { ${body} }`);
  expect(await check(method(right))).toEqual({ verified: ['Holder.run'], diagnostics: [] });
  expect(await failure(method(wrong))).toBe(canBeNull);
});

const unknownResult =
  'The value of a result that can be null or undefined is known only for an object of a class that is found';
test.each([
  ['null without a type for it', 'Box', 'true', 'return this.box;', 'The result can be null'],
  ['a result stored in a field', 'boolean', 'result', 'this.spare = this.get(); return true;', 'The value can be null'],
  ['the wrong empty value', '?Texture', 'true', 'return undefined;', 'The result is not declared to hold undefined'],
  ['a missing return', '?Texture', 'true', '', 'Missing return'],
  [
    'a field with another type',
    'number | undefined',
    'true',
    'return this.map;',
    'Expected null, undefined or a field',
  ],
  [
    'another empty value of a field',
    'number | undefined',
    'true',
    'return this.columns;',
    'A nullable field is not a number',
  ],
  [
    'a contract that uses the number',
    'number | undefined',
    'result > 1',
    'return this.rows;',
    'Compare it with null or undefined first',
  ],
  [
    'a contract that reads an unknown object',
    '?Texture',
    'result === null || result.id === 1',
    'return this.map;',
    unknownResult,
  ],
  ['a test for truth', '?Texture', '!result', 'return this.map;', unknownResult],
  ['the kind of a result', 'number | undefined', 'result === 2n', 'return this.rows;', 'Expected float64, got bigint'],
  ['a caller that uses an unknown object', 'boolean', 'result', 'return this.texture() === null;', unknownResult],
])('rejects %s', async (_, type, claim, body, message) => {
  const method = results(`${contract(type, claim)}\nrun(f) { ${body} }`);
  expect(await failure(method)).toContain(message);
});

test('a call can ignore a result of an unknown type', async () => {
  const method = results(`${contract('boolean', 'result')}\nrun(f) { this.texture(); return true; }`);
  expect(await check(method)).toEqual({ verified: ['Holder.run'], diagnostics: [] });
});

test.each(['?AudioNode', 'TypedArray', 'AudioNode'])(
  'explains the limitation comparing the value of a %s field',
  async (type) => {
    const message = await failure(`class Output {
      constructor() {
        /** @type {${type}} */
        this.mode = null;
      }
      /** @return {${type}}
       * @ensures result === this.mode */
      getMode() { return this.mode; }
    }`);
    expect(message).toContain(
      type.startsWith('?') ? 'only tracks whether result is null or undefined' : 'cannot establish that ' + type,
    );
  },
);

const output = (type: string, condition: string, setter = false) => `class Output {
  constructor() {
    /** @type {${type}} */
    this.mode = null;
  }
  /** ${setter ? '@param {' + type + '} mode' : '@return {' + type + '}'}
   * @ensures ${condition} */
  ${setter ? 'setMode(mode) { this.mode = mode; }' : 'getMode() { return this.mode; }'}
}`;

test.each(['?int', '?string', "?('x'|'y')", '?float64'])('tracks the value in a %s getter and setter', async (type) => {
  const equal = (name: string) => (type === '?float64' ? `Object.is(${name}, this.mode)` : `${name} === this.mode`);
  expect(await check(output(type, equal('result')))).toEqual({ verified: ['Output.getMode'], diagnostics: [] });
  expect(await check(output(type, equal('mode'), true))).toEqual({ verified: ['Output.setMode'], diagnostics: [] });
  expect(await failure(output(type, 'this.mode !== result'))).toBeDefined();
});

test('a nullable float can be NaN', async () => {
  expect(await failure(output('?float64', 'result === this.mode'))).toContain('Postcondition');
});

test('the getter must return the same present value', async () => {
  const source = output('?int', 'result === this.mode')
    .replace('this.mode = null;', 'this.mode = null;\n/** @type {?int} */\nthis.other = null;')
    .replace('return this.mode;', 'return this.other;')
    .replace('@ensures', '@requires this.mode !== null && this.other !== null\n * @ensures');
  expect(await failure(source)).toBe('Postcondition failed');
});

test('a setter preserves both null and undefined', async () => {
  const source = output('string | null | undefined', 'this.mode === mode', true);
  expect(await check(source)).toEqual({ verified: ['Output.setMode'], diagnostics: [] });
  expect(await failure(source.replace('= mode;', '= null;'))).toBe('Postcondition failed');
});

const identity = (type: string, alias = '', claim = 'result === this.mode') => `${alias}
class Output {
  /** @param {${type}} mode */
  constructor(mode) {
    /** @type {${type}} */
    this.mode = mode;
  }
  /** @return {${type}}
   * @ensures ${claim} */
  getMode() { return this.mode; }
}`;

test.each([
  ['AudioNode', '/// <reference lib="dom" />'],
  ['?AudioNode', '/// <reference lib="dom" />'],
  ['TypedArray', '/** @typedef {Float32Array | Uint8Array} TypedArray */'],
  ['?TypedArray', '/** @typedef {Float32Array | Uint8Array} TypedArray */'],
])('object identity for a resolved %s', async (type, alias) => {
  expect(await check(identity(type, alias))).toEqual({ verified: ['Output.getMode'], diagnostics: [] });
  expect(await failure(identity(type, alias, 'result !== this.mode'))).toBe('Postcondition failed');
});

test.each(['number', 'number | Uint8Array', 'any', 'unknown', 'Uint8Array | undefined', 'Uint8Array | null'])(
  'does not assume object identity for a shadowed platform type containing %s',
  async (type) => {
    const source = identity('AudioNode', `/** @typedef {${type}} AudioNode */`);
    expect((await check(source)).verified).toEqual([]);
  },
);

test('an imported union of typed arrays can be compared by identity', async () => {
  writeFileSync(join(dir, 'arrays.js'), '/** @typedef {Uint8Array | Float32Array} TypedArray */\nexport {};');
  const alias = "/** @import { TypedArray } from './arrays.js' */";
  expect(await check(identity('TypedArray', alias))).toEqual({ verified: ['Output.getMode'], diagnostics: [] });
});

test('an empty interface such as WebGLBuffer admits numbers in TypeScript', async () => {
  const source = identity('WebGLBuffer', '/// <reference lib="dom" />');
  expect(await failure(source)).toContain('cannot establish that WebGLBuffer is an object type');
});

test.each(['', '/** @type {string} */'])(
  'string field methods use the current value with field declaration %s',
  async (declaration) => {
    const source = `export class Label {
  /** @param {string} name */
  constructor(name) {
    ${declaration}
    this.name = name; }
  /** @returns {string}
   * @ensures result === this.name.trim() */
  short() { return this.name.trim(); }
  /** @returns {string}
   * @ensures result === this.name.slice(0, 1) */
  initial() { return this.name.slice(0, 1); }
  /** @returns {boolean}
   * @ensures result */
  reset() {
    const before = this.name.trim();
    this.name = ' OK ';
    return this.name.trim() === 'OK';
  }
}`;
    expect(await check(source)).toEqual({ verified: ['Label.short', 'Label.initial', 'Label.reset'], diagnostics: [] });
    expect(
      await failure(source.replace("return this.name.trim() === 'OK';", 'return this.name.trim() === before;')),
    ).toBe('Postcondition failed');
  },
);

test('a condition on an optional dictionary reads its presence, not its keys (#2718)', async () => {
  const source = `export class Router {
    #handlers?: Record<string, string[]>;
    constructor() { this.#handlers = {}; }
    /** @ensures target: result === (this.#handlers === undefined) */
    isBuilt(): boolean { return !this.#handlers; }
  }`;
  expect(await check(source, false)).toEqual({ verified: ['Router.isBuilt'], diagnostics: [] });
  const bad = await check(source.replace('result ===', 'result !=='), false);
  expect(bad.diagnostics).toMatchObject([
    { message: 'Postcondition failed', line: 4, clause: 'target', counterexample: expect.any(Object) },
  ]);
  const mixed = await check(source.replace('Record<string, string[]>', 'Record<string, string[]> | string'), false);
  expect(mixed.diagnostics).toMatchObject([{ message: expect.stringContaining('Only plain string fields') }]);
});

test('a structural alias also admitting the empty string is not necessarily truthy', async () => {
  const source = identity('TextLike', '/** @typedef {{length: number}} TextLike */', '!!result');
  expect((await check(source)).verified).toEqual([]);
});

const slot = (members: string) => `export class Slot {
  y: number | undefined;
  z: number | null = null;
  n = 0;
  constructor() { this.y = undefined; }
  clear(): void { this.y = undefined; }
  ${members}
}`;
const members = async (method: string) => {
  const { verified, diagnostics } = await check(slot(method), false);
  return { verified: verified.length, messages: diagnostics.map((d) => d.message) };
};
test.each([
  [
    'old(this.y) === undefined ? result === 0 : Object.is(result, this.y! + 1)',
    'number',
    'if (this.y !== undefined) return this.y + 1; return 0;',
  ],
  [
    'this.y === undefined ? result === 0 : Object.is(result, this.y)',
    'number',
    'return this.y === undefined ? 0 : this.y;',
  ],
  ['this.y !== undefined || result === 0', 'number', 'return this.y ?? 0;'],
  ['this.z !== null || result === 0', 'number', 'return this.z ? this.z * 2 : 0;'],
  ['this.z !== null || result === -1', 'number', 'const z = this.z; if (z === null) return -1; return z;'],
  ['this.z !== null || !result', 'boolean', 'return this.z !== null && this.z > 3;'],
  ['old(this.z) !== null || this.z === 1', 'void', 'this.z = this.z === null ? 1 : this.z + 1;'],
])('a nullable number field has a value after a test: %s', async (claim, type, body) => {
  const method = (ensures: string) => `/** @ensures ${ensures} */\n  m(): ${type} { ${body} }`;
  // `clear` has no contract, so only `m` counts.
  expect(await members(method(claim))).toEqual({ verified: 1, messages: [] });
  expect(await members(method(`!(${claim})`))).toEqual({ verified: 0, messages: ['Postcondition failed'] });
});
test('a class next to a function with a contract keeps the ! of a number', async () => {
  const text = (claim: string) =>
    slot(`/** @ensures ${claim} */
  m(a: number): boolean { return this.y !== undefined && a < this.y!; }
  other(a: number, b?: number): boolean { return a < b!; }`) +
    '\n/** @ensures result === a */\nexport function same(a: string): string { return a; }';
  const right = await check(text('result === (this.y !== undefined && a < this.y)'), false);
  expect(right).toMatchObject({ verified: ['same', 'Slot.m'], diagnostics: [] });
  const wrong = await check(text('result'), false);
  expect(wrong.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});
test('a precondition gives a nullable number field its value', async () => {
  const read = (requires: string) =>
    `/** @requires ${requires}\n * @ensures Object.is(result, now - this.y!) */\n  m(now: number): number { return now - this.y!; }`;
  expect(await members(read('this.y !== undefined'))).toEqual({ verified: 1, messages: [] });
  expect((await members(read('now > 0'))).messages.join()).toContain('can be undefined');
});
test.each([
  // A call or a store through another name ends what a test shows, although TypeScript keeps the type.
  ['', 'if (this.y !== undefined) { this.clear(); return this.y + 1; } return 0;'],
  ['o: Slot', 'if (this.y !== undefined) { o.y = undefined; return this.y + 1; } return 0;'],
  ['', 'return this.y!;'],
])('a nullable number field can lose its value: %s %s', async (params, body) => {
  const { verified, messages } = await members(`/** @ensures true */\n  m(${params}): number { ${body} }`);
  expect(verified).toBe(0);
  expect(messages.join()).toContain('can be undefined');
});

test('reads the string payload on the non-null branch', async () => {
  const source = `export class Node {
  constructor() {
    /** @type {?string} */
    this.name = null;
  }
  /** @return {string}
   * @ensures target: implies(this.name === null, result === 'node') */
  getName() { return this.name === null ? 'node' : this.name; }
}`;
  expect(await check(source)).toMatchObject({ verified: ['Node.getName'], diagnostics: [] });
  expect((await check(source.replace("result === 'node'", "result !== 'node'"))).diagnostics).toMatchObject([
    {
      clause: 'target',
      line: 7,
      message: 'Postcondition failed',
      counterexample: expect.any(Object),
    },
  ]);
});

test('a stored boolean includes its value as well as its presence', async () => {
  const source = `export class Message {
  constructor() {
    /** @type {boolean | undefined} */
    this.stopped = undefined;
  }
  /** @ensures target: this.stopped === true */
  stop() { this.stopped = true; }
}`;
  expect(await check(source)).toMatchObject({ verified: ['Message.stop'], diagnostics: [] });
  expect((await check(source.replace('=== true', '=== false'))).diagnostics).toMatchObject([
    {
      clause: 'target',
      line: 6,
      message: 'Postcondition failed',
      counterexample: expect.any(Object),
    },
  ]);
});

test('an optional property of a method parameter keeps each text alternative', async () => {
  const source = `interface Slot { name: string; type?: 'a' | 'b'; optional?: boolean }
export class Writer {
  /** @ensures result.endsWith(slot.name) */
  separator(slot: Slot): string { return (slot.optional ? '::' : ':') + slot.name; }
  /** @ensures target: slot.type !== undefined || result === slot.name */
  typed(slot: Slot): string { return slot.type === 'a' ? 'A' + slot.name : slot.name; }
}`;
  expect(await check(source, false)).toMatchObject({ verified: ['Writer.separator', 'Writer.typed'], diagnostics: [] });
  expect((await check(source.replace('!== undefined', "!== 'a'"), false)).diagnostics).toMatchObject([
    {
      clause: 'target',
      line: 5,
      message: 'Postcondition failed',
      counterexample: expect.any(Object),
    },
  ]);
});
