import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, expect, test } from 'vitest';
import { boundedSequence, validCapacity, writableRanges } from '../packages/core/src/annotations.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-queue-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const queue = readFileSync('examples/isolated/queue.js', 'utf8');
let id = 0;
function check(text: string) {
  const path = join(dir, 'queue' + id++ + '.js');
  writeFileSync(path, text);
  return verify([path], { isolated: true, numericMode: 'float64' });
}

test('checks the invariant from creation across append, shift and clear', async () => {
  expect(await check(queue)).toEqual({
    verified: ['Queue.constructor', 'Queue.addPair', 'Queue.remove', 'Queue.clear'],
    diagnostics: [],
  });
  const bad = await check(queue.replace('this.capacity = capacity', 'this.capacity = -1'));
  expect(bad.diagnostics[0]).toMatchObject({
    message: 'The constructor of Queue does not establish the class invariant',
    line: 7,
  });
  expect(bad.verified).not.toContain('Queue.constructor');
});

test.each([
  ['length + 2', 'length + 1', 'Type invariant failed: uint32'],
  ['this.items.length + 2', 'this.items.length + 0', 'Type invariant failed: uint32'],
  ['this.items.length + 2 <= this.capacity', 'true', 'Type invariant failed: uint32'],
  ['this.items.push({ value: b });', '', 'Postcondition failed'],
  ['push({ value: b })', 'push({ value: a })', 'Postcondition failed'],
  ['push({ value: a })', 'push({ other: a })', 'Postcondition failed'],
])('rejects broken append %s -> %s', async (before, after, message) => {
  const bad = await check(queue.replace(before, after));
  expect(bad.verified).not.toContain('Queue.addPair');
  expect(bad.diagnostics[0]).toMatchObject({ message, counterexample: expect.any(Object) });
});

test.each([
  ['this.items.push({ value: b });', 'const ref=this.items; ref[0]=a; this.items.push({value:b});'],
  ['this.items.shift();', 'this.items.pop();'],
  ['clear() {', 'bypass() { this.capacity = -1; } clear() {'],
  ['this.items = [];', 'this.items = [1];'],
  ['this.items.push({ value: a });', 'this.items.push({ __proto__:a });'],
  ['@requires this.items.length + 2', '@requires this.items.length + 1 2'],
  ['this.items.push({ value: b });', 'this.items.push?.({value:b});'],
  ['class Queue', 'class Queue extends Other'],
])('rejects unmodeled or aliased mutations %s', async (before, after) => {
  expect((await check(queue.replace(before, after))).diagnostics.length).toBeGreaterThan(0);
});

test.each([
  ['a new array', 'this.items.length = 0;', 'this.items = [];'],
  ['a constructor that reads its fields', 'this.capacity = capacity;', 'this.capacity = this.items.length;'],
  [
    'a constructor with an object as argument',
    'constructor(capacity) {\n    this.items = [];\n    this.capacity = capacity;',
    'constructor(capacity, /** @type {Queue} */ other) {\n    this.items = [];\n    this.capacity = other.capacity;',
  ],
])('checks %s', async (_, before, after) => {
  expect(queue).toContain(before);
  expect(await check(queue.replace(before, after))).toEqual({
    verified: ['Queue.constructor', 'Queue.addPair', 'Queue.remove', 'Queue.clear'],
    diagnostics: [],
  });
});

test('checks the fork’s real push twice and rejects a reordered suffix', async () => {
  const source = readFileSync('submodules/three.js/src/core/InterleavedBuffer.js', 'utf8');
  const start = source.indexOf('addUpdateRange( start, count ) {');
  const body = source.slice(start, source.indexOf('}', source.indexOf(';', start)) + 1);
  expect(body).toContain('this.updateRanges.push');
  const paired = body.replace(
    'start, count ) {',
    'start, count ) { this.updateRanges.push({start:count,count:start});',
  );
  const fixture = `class Buffer {
    /** @param {number} start
     * @param {number} count
     * @requires writableRanges(this.updateRanges)
     * @requires this.updateRanges.length + 2 <= Uint32.MAX_VALUE
     * @ensures appended(this.updateRanges, {start:count,count:start}, {start,count})
     */
     ${paired}
  }`;
  expect((await check(fixture)).verified).toEqual(['Buffer.addUpdateRange']);
  expect(
    (await check(fixture.replace('push({start:count,count:start})', 'push({start,count})'))).diagnostics[0].message,
  ).toBe('Postcondition failed');
});

test.each([
  ['this.items, this.capacity', 'this.items, this.items', 'Expected number, got object'],
  ['@requires validCapacity(capacity)', '@requires true', 'Conversion to int requires a safe integer'],
  ['this.items = [];', 'this.init();', 'method Queue.init'],
  ['@requires true', '@numeric int\n   * @requires true', 'method Queue.clear'],
  ['clear() {', 'remove() {', 'Duplicate or potentially shadowed method'],
  ['appended(this.items, {value:a}, {value:b})', 'appended(this.items)', 'Unexpected arguments of appended'],
  ['push({ value: a })', 'push(a)', 'record literal'],
  ['push({ value: a })', 'push({value(){return a;}})', 'unique field'],
])('rejects unsupported queue contracts and operations %s -> %s', async (before, after, reason) => {
  const report = await check(queue.replace(before, after));
  expect(report.diagnostics[0]?.message).toContain(reason);
});

test('a strict length bound permits a single push but not two', async () => {
  const guarded = queue.replace('this.items.length + 2 <= this.capacity', 'this.items.length < this.capacity');
  expect((await check(guarded)).diagnostics[0]?.message).toBe('Type invariant failed: uint32');
  const one = guarded.replace(', {value:b}', '').replace('this.items.push({ value: b });', '');
  expect((await check(one)).verified).toContain('Queue.addPair');
});

test('requires a constructor to establish the invariant', async () => {
  const report = await check(queue.slice(0, queue.indexOf('/**', 4)) + '}');
  expect(report.diagnostics[0]?.message).toContain('needs a constructor');
});

test('the fields can have declared types', async () => {
  const typed = queue
    .replace('this.items = []', '/** @type {Array<Object>} */\n    this.items = []')
    .replace('this.capacity = capacity', '/** @type {number} */\n    this.capacity = capacity');
  expect((await check(typed)).diagnostics).toEqual([]);
  const words = await check(typed.replace('{number} */', '{string} */'));
  expect(words.verified).toEqual([]);
});

test('requires single-line clauses', async () => {
  const report = await check(queue.replace('@requires true', '@requires\n * true'));
  expect(report.diagnostics[0]?.message).toBe('Expected one contract argument');
});

test('rejects a string capacity', async () => {
  const capacity = queue.replace('{number} capacity', '{string} capacity');
  expect((await check(capacity)).diagnostics[0]?.message).toContain(
    'Field capacity holds capacity, which is not a number',
  );
});

const marked = (text: string) => "import { invariant } from '@rattlescript/core';\n" + text;
/** A class with two unrelated arrays, and a method with these tags and this body. */
const lists = (tags: string[], signature: string, body: string, members = '') => `class Lists {
  constructor() { this.xs = []; this.ys = []; }
  /**
${tags.map((tag) => '   * ' + tag + '\n').join('')}   */
  ${signature} { ${body} }
${members}
}
`;
const room = ['@requires writableRanges(this.xs)', '@requires this.xs.length < 9'];
const both = [...room, '@requires writableRanges(this.ys)', '@requires this.ys.length < 9'];
const add = `
  /** @requires writableRanges(this.xs)
   * @requires this.xs.length < 9
   * @ensures appended(this.xs, {v:1}) */
  add() { this.xs.push({ v: 1 }); }`;
const loop = `const n = this.xs.length;
    for (let i = 0; i < 2; i++) {
      invariant(i >= 0 && i <= 2 && this.xs.length === n + i);
      this.xs.push({ v: 1 });
    }`;

test.each([
  ['several records in one push', [...room, '@ensures appended(this.xs, {v:1}, {v:2})'], 'this.xs.push({v:1}, {v:2});'],
  ['the order of the fields', [...room, '@ensures appended(this.xs, {a:1,b:2})'], 'this.xs.push({b:2, a:1});'],
  ['NaN in a record', [...room, '@ensures appended(this.xs, {v:NaN})'], 'this.xs.push({v:0/0});'],
  ['-0 as a length', [...room, '@ensures Object.is(this.xs.length, 0)'], 'this.xs.length = -0;'],
  ['a shift of an empty array', [...room, '@ensures this.xs.length <= old(this.xs.length)'], 'this.xs.shift();'],
  [
    'two arrays that differ',
    [...both, '@requires this.xs !== this.ys', '@ensures this.ys.length === old(this.ys.length)'],
    'this.xs.push({v:1});',
  ],
  ['a call', [...room, '@ensures appended(this.xs, {v:1})'], 'this.add();'],
  ['a loop', [...room, '@ensures this.xs.length === old(this.xs.length) + 2'], loop],
  [
    'two new arrays that differ',
    [...both, '@ensures this.xs !== this.ys && this.ys.length === 0'],
    'this.xs = []; this.ys = []; this.xs.push({v:1});',
  ],
  [
    'a parenthesized precondition',
    ['@requires (writableRanges(this.xs))', '@ensures this.xs.length === 0'],
    'this.xs.length = 0;',
  ],
  [
    'a conjunction',
    ['@requires true && writableRanges(this.xs)', '@ensures this.xs.length === 0'],
    'this.xs.length = 0;',
  ],
])('checks %s', async (_, tags, body) => {
  const report = await check(marked(lists(tags, 'run()', body, add)));
  expect(report).toEqual({ verified: ['Lists.run', 'Lists.add'], diagnostics: [] });
});

const failed = 'Postcondition failed';
const broken = 'The constructor of Queue does not establish the class invariant';
const called = 'Precondition failed calling Lists.add';
const uint32 = 'Type invariant failed: uint32';
const ordinary = 'Type invariant failed: writableRanges';
test.each([
  [
    'an array that can be the other one',
    [...both, '@ensures this.ys.length === old(this.ys.length)'],
    'this.xs.push({v:1});',
    failed,
  ],
  ['-0 for 0', [...room, '@ensures appended(this.xs, {v:0})'], 'this.xs.push({v:-0});', failed],
  ['swapped fields', [...room, '@ensures appended(this.xs, {a:1,b:2})'], 'this.xs.push({a:2,b:1});', failed],
  ['a wrong count', [...room, '@ensures this.xs.length === old(this.xs.length) + 2'], 'this.xs.push({v:1});', failed],
  ['a shift of an empty array', [...room, '@ensures shifted(this.xs)'], 'this.xs.shift();', failed],
  ['a shift before the push', [...room, '@ensures appended(this.xs, {v:1})'], 'this.xs.shift(); this.add();', failed],
  ['a loop', [...room, '@ensures appended(this.xs, {v:1})'], loop, failed],
  ['no room', ['@requires writableRanges(this.xs)', '@ensures true'], 'this.xs.push({v:1});', uint32],
  ['a negative length', [...room, '@ensures true'], 'this.xs.length = -1;', uint32],
  ['a push after holes', [...room, '@ensures true'], 'this.xs.length = 20; this.xs.push({v:1});', ordinary],
  ['holes', [...room, '@ensures writableRanges(this.xs)'], 'this.xs.length = 20;', failed],
  ['a call without room', ['@requires writableRanges(this.xs)', '@ensures true'], 'this.add();', called],
  ['a new array for the same one', [...room, '@ensures this.xs === old(this.xs)'], 'this.xs = [];', failed],
  ['a record in a new array', [...room, '@ensures this.xs.length === 1'], 'this.xs = [];', failed],
  [
    'a new array that had nothing at entry',
    [...room, '@ensures appended(this.xs, {v:1})'],
    'this.xs = []; this.xs.push({v:1});',
    'The field #array contents can have no value at entry',
  ],
  ['holes in a new array', [...room, '@ensures true'], 'this.xs = []; this.xs.length = 1; this.add();', called],
  ['an array that is not declared', ['@ensures true'], 'this.xs.push({v:1});', 'Expected an object with a known class'],
])('finds the error with %s', async (_, tags, body, message) => {
  const report = await check(marked(lists(tags, 'run()', body, add)));
  expect(report.verified).not.toContain('Lists.run');
  expect(report.diagnostics[0]?.message).toBe(message);
});

test.each([
  [
    ['@requires writableRanges(this.xs) || true', '@ensures true'],
    '',
    'Expected an array that a precondition or an invariant declares',
  ],
  [[...room, '@requires shifted(this.xs)', '@ensures true'], '', 'shifted needs a postcondition'],
  [[...room, '@ensures old(shifted(this.xs))'], '', 'shifted needs a postcondition'],
  [[...room, '@ensures validCapacity()'], '', 'Expected validCapacity(value)'],
  [[...room, '@ensures writableRanges()'], '', 'Unexpected arguments of writableRanges'],
  [[...room, '@ensures boundedSequence(this.xs)'], '', 'Unexpected arguments of boundedSequence'],
  [[...room, '@return {boolean}', '@ensures true'], 'return writableRanges(this.xs);', 'writableRanges is proof-only'],
  [
    [...room, '@return {number}', '@ensures true'],
    'return this.xs[0];',
    'The elements of an array of records are unsupported',
  ],
  [[...room, '@ensures true'], 'this.xs = this.xs;', 'Expected [] as the new value of an array field'],
  [[...room, '@ensures true'], 'this.xs.push();', 'Expected push(...records), shift() or an assignment to the length'],
  [[...room, '@ensures true'], 'this.xs.push({v: this.one()});', 'Expected a unique field with a number'],
  [
    [...room, '@ensures true'],
    'this.xs.length = this.one();',
    'Method calls in the new length of an array are unsupported',
  ],
  [[...room, '@ensures true'], 'this.sum(this.xs);', 'Expected float64[], got object'],
  [[...room, '@ensures true'], 'this.fill(this.xs);', 'Expected the declared class'],
  [
    [...room, '@requires this.zs.length === 1', '@ensures this.zs[0] === old(this.zs[0])'],
    'this.xs.length = 0;',
    'Array elements in a method that changes the length of an array are unsupported',
  ],
])('explains what is unsupported: %s %s', async (tags, body, message) => {
  const members = `
  /** @return {number} */
  one() { return 1; }
  /** @param {number[]} values */
  sum(values) { this.x = 1; }
  /** @param {Array<number>} values */
  fill(values) { this.x = 1; }`;
  const text = lists(tags, 'run()', body, members).replace('this.ys = [];', '/** @type {number[]} */\n this.zs = [];');
  expect((await check(text)).diagnostics[0]?.message).toBe(message);
});

test('a readonly array can be the array that a method changes', async () => {
  const text = lists(
    [...room, '@param {readonly number[]} other', '@ensures true'],
    'run(other)',
    'this.xs.length = 0;',
  );
  expect((await check(text)).diagnostics[0]?.message).toContain('unsupported in a method with a readonly array');
});

test('a readonly array can be the array whose length a method changes in TypeScript', async () => {
  const path = join(dir, 'length.ts');
  const method = (name: string, body: string, params = 'names: readonly string[]') => `
  /** @requires names.length > 0
   * @ensures result > 0 */
  ${name}(${params}): number { ${body} return names.length; }`;
  writeFileSync(
    path,
    `interface Sized { length: number }
class Own { length: number = 0; }
export class List {
  names: string[] = [];
  one: Sized = { length: 0 };
  own: Own = new Own();
  clear(): void { this.names.length = 0; }${[
    method('field', 'this.names.length = 0;'),
    method('callee', 'this.clear();'),
    method('alias', 'const me = this; me.names.length = 0;'),
    method('other', 'list.names.length = 0;', 'list: List, names: readonly string[]'),
    method('sized', 'this.one.length = 0;'),
    method('parameter', 'one.length = 0;', 'one: Sized, names: string[]'),
    method('right', 'this.own.length = 0;'),
  ].join('')}
}`,
  );
  const { verified, diagnostics } = await verify([path], { contractsOnly: true });
  expect(verified).toEqual(['List.right']);
  expect(new Set(diagnostics.map(({ message }) => message))).toEqual(
    new Set(['A write to an array is unsupported in a method with a readonly array']),
  );
  expect(diagnostics).toHaveLength(6);
  const { List } = await import(pathToFileURL(path).href);
  const list = new List();
  list.names = ['a'];
  expect(list.field(list.names)).toBe(0);
  list.one = ['a'];
  expect(list.sized(list.one)).toBe(0);
});

test.each([
  ['this.capacity = capacity;', '', 'The field capacity can have no value here'],
  [
    'this.capacity = capacity;',
    'if (capacity > 0) this.capacity = capacity;',
    'Cannot check the constructor. capacity can be undefined in a new Queue. Give it an initializer, assign it with a statement such as this.capacity = … on every path through the constructor, or add undefined to its type',
  ],
  [
    'class Queue',
    'class Queue extends Base',
    'Cannot check the constructor. Expected super(...) as the first statement of the constructor of Queue',
  ],
  ['this.capacity = capacity;', 'this.capacity = 0.5;', 'Conversion to int requires a safe integer'],
  ['this.capacity = capacity;', 'this.capacity = 4294967296;', broken],
  [
    'clear() {',
    'clear() {} bypass() {',
    'An invariant about an array of records needs a constructor and a contract on every member',
  ],
  ['@invariant boundedSequence', '@ensures boundedSequence', 'Expected a class invariant'],
])('checks the constructor and the members: %s -> %s', async (before, after, message) => {
  const text = queue.replace(before, after);
  expect((await check(text + '\nclass Base {}')).diagnostics[0]?.message).toBe(message);
});

test('a loop cannot break the invariant of another object', async () => {
  const text = marked(`/** @invariant writableRanges(this.xs) */
class List {
  /** @requires true */
  constructor() { this.xs = []; }
  /** @param {List} other
   * @ensures true */
  run(other) {
    let list = this;
    for (let i = 0; i < 3; i++) {
      invariant(i >= 0 && i <= 3);
      list.xs.length = 100;
      list = other;
    }
  }
}`);
  expect((await check(text)).diagnostics[0]?.message).toContain('invariant of another object is unsupported');
});

test('the contract functions run', () => {
  const holes = Array.from({ length: 1 });
  // oxlint-disable-next-line typescript/no-array-delete -- the test needs a hole
  delete holes[0];
  const replaced = Object.assign([], { push: () => 0 });
  const inputs = [[], [{ v: 1 }], holes, replaced, Object.freeze([1]), Object.preventExtensions([])];
  expect(inputs.map((values) => writableRanges(values))).toEqual([true, true, false, false, false, false]);
  expect([0, 4294967295, 4294967296, 0.5].map((value) => validCapacity(value))).toEqual([true, true, false, false]);
  expect([boundedSequence([1], 1), boundedSequence([1], 0), boundedSequence([], NaN)]).toEqual([true, false, false]);
});
