import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { createVerificationSession, verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-map-fields-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
async function check(text: string) {
  const path = join(directory, `f${++count}.js`);
  writeFileSync(path, text);
  const { verified, diagnostics } = await verify([path], { isolated: true, numericMode: 'float64' });
  return { verified, messages: diagnostics.map(({ message }) => message) };
}

const fields = {
  ids: 'Map<string, number>',
  more: 'Map<string, number>',
  byNumber: 'Map<number, string>',
  nodes: 'Map<Node, Node>',
  names: 'Set<string>',
  numbers: 'Set<number>',
  big: 'Map<bigint, bigint>',
  data: 'WeakMap<Node, Node>',
  seen: 'WeakSet<Node>',
  texts: 'Map<string, string>',
  maybe: '?Map<string, number>',
};
const params = { k: 'string', j: 'string', n: 'number', a: 'Node', b: 'Node', other: 'Cache', c: 'boolean' };
/** A class with a map of each kind, and a method `m` with this contract and body. */
const cache = (contract: string, body: string, { members = '', before = '' } = {}) => `
export class Node { constructor() { this.x = 0; } }
${before}
export class Cache {
  constructor() {
${Object.entries(fields)
  .map(
    ([name, type]) =>
      `    /** @type {${type}} */\n    this.${name} = ${type[0] === '?' ? 'null' : `new ${/^\w+/.exec(type)![0]}()`};`,
  )
  .join('\n')}
    /** @type {Node} */
    this.node = new Node();
    this.count = 0;
  }
  /**
${Object.entries(params)
  .map(([name, type]) => `   * @param {${type}} ${name}\n`)
  .join('')}${contract
  .split('\n')
  .map((line) => `   * ${line.trim()}\n`)
  .join('')}   */
  m(${Object.keys(params).join(', ')}) { ${body} }${members}
}
`;

const verified: [string, string, string][] = [
  ['a condition', '@ensures this.maybe === null || this.maybe.has(k)', 'if (this.maybe) this.maybe.set(k, n);'],
  ['optional access', '@ensures this.maybe === null || this.maybe.has(k)', 'this.maybe?.set(k, n);'],
  ['set, has and get', '@ensures this.ids.has(k) && this.ids.get(k) === n || n !== n', 'this.ids.set(k, n);'],
  ['another key', '@requires k !== j\n@ensures this.ids.has(j) === old(this.ids.has(j))', 'this.ids.set(k, n);'],
  ['delete', '@ensures !this.ids.has(k)', 'this.ids.delete(k);'],
  ['delete of another key', '@requires this.ids.has(j) && k !== j\n@ensures this.ids.has(j)', 'this.ids.delete(k);'],
  ['clear', '@ensures !this.ids.has(k) && this.ids.size === 0', 'this.ids.clear();'],
  [
    'size of a new key',
    '@requires !this.ids.has(k)\n@ensures this.ids.size === old(this.ids.size) + 1',
    'this.ids.set(k, n);',
  ],
  [
    'size of an old key',
    '@requires this.ids.has(k)\n@ensures this.ids.size === old(this.ids.size)',
    'this.ids.set(k, n);',
  ],
  [
    'size after delete',
    '@ensures old(this.ids.has(k)) ? this.ids.size === old(this.ids.size) - 1 : this.ids.size === old(this.ids.size)',
    'this.ids.delete(k);',
  ],
  ['size of a map with a key', '@requires this.names.has(k)\n@ensures this.names.size >= 1', ''],
  ['a set', '@ensures this.names.has(k) && this.names.has(j)', 'this.names.add(k); this.names.add(j);'],
  ['a test', '@ensures this.names.has(k)', 'if (!this.names.has(k)) this.names.add(k);'],
  ['a new map', '@ensures this.ids.size === 0 && !this.ids.has(k)', 'this.ids = new Map();'],
  [
    'a new map with a key',
    '@ensures this.ids.size === 1 && this.ids.get(k) === 5',
    'this.ids = new Map(); this.ids.set(k, 5);',
  ],
  ['NaN is one key', '@ensures this.numbers.has(0 / 0)', 'this.numbers.add(0 / 0);'],
  ['0 and -0 are one key', '@ensures this.byNumber.has(-0) && this.byNumber.get(-0) === k', 'this.byNumber.set(0, k);'],
  [
    'objects by identity',
    '@requires a !== b\n@ensures this.nodes.get(a) === b && this.nodes.has(b) === old(this.nodes.has(b))',
    'this.nodes.set(a, b);',
  ],
  ['bigints', '@ensures this.big.get(1n) === 2n && !this.big.has(3n)', 'this.big.clear(); this.big.set(1n, 2n);'],
  ['a weak map', '@ensures this.data.get(a) === b', 'this.data.set(a, b);'],
  ['a weak map without a key', '@ensures !this.data.has(a)', 'this.data.delete(a);'],
  ['a weak set', '@ensures this.seen.has(a)', 'this.seen.add(a);'],
  ['two methods', '@ensures this.names.has(k)', 'this.put(k);'],
  ['another object', '@ensures other.names.has(k)', 'other.names.add(k);'],
  [
    'the map of another object',
    '@requires this.names !== other.names && this.names.has(k)\n@ensures this.names.has(k)',
    'other.names.delete(k);',
  ],
  [
    'a map that is null',
    '@ensures this.maybe === null || this.maybe.has(k)',
    'if (this.maybe !== null) this.maybe.set(k, n);',
  ],
  [
    'a map for a null field',
    '@ensures this.maybe !== null && this.maybe.size === 1',
    'this.maybe = new Map(); this.maybe.set(k, n);',
  ],
  ['old of the map', '@ensures old(this.ids) === this.ids && old(this.ids).has(k)', 'this.ids.set(k, n);'],
  // A result of get is undefined for a key that is not there.
  ['a missing key is not equal', '@ensures this.ids.get(k) !== n', 'this.ids.delete(k);'],
  ['the negation', '@ensures !(this.ids.get(k) === n)', 'this.ids.delete(k);'],
  ['an implication', '@ensures implies(this.ids.get(k) === n, this.ids.has(k))', ''],
  [
    'old of get',
    '@requires k !== j\n@ensures implies(old(this.ids.get(j)) === 5, this.ids.get(j) === 5)',
    'this.ids.set(k, n);',
  ],
  [
    'old of a comparison',
    '@ensures implies(old(this.ids.get(j) === 5) && k !== j, this.ids.get(j) === 5)',
    'this.ids.set(k, n);',
  ],
  ['a missing key gives undefined', '@ensures (this.ids.get(k) === undefined) === !this.ids.has(k)', ''],
  ['get and get', '@ensures implies(k === j, this.big.get(1n) === old(this.big.get(1n)))', 'this.ids.set(k, n);'],
  ['get and get of a missing key', '@ensures this.ids.get(k) === this.ids.get(j)', 'this.ids.clear();'],
  [
    'get in code',
    '@ensures implies(old(this.ids.get(k)) === 1, this.count === 1)',
    'this.count = this.ids.get(k) ?? 0;',
  ],
  [
    'a test of get',
    '@requires this.ids.get(k) === 2\n@ensures this.count === 1',
    'if (this.ids.get(k) === 2) this.count = 1;',
  ],
  [
    'a local for get',
    '@requires this.ids.has(k)\n@ensures this.count === 1',
    'const v = this.ids.get(k); if (v !== undefined) this.count = 1;',
  ],
  [
    'a result of delete',
    '@ensures (this.count === 1) === old(this.ids.has(k))',
    'this.count = 0; if (this.ids.delete(k)) this.count = 1;',
  ],
  [
    'a delete before a test',
    '@ensures this.count === 1',
    'this.count = !this.ids.delete(k) || !this.ids.has(k) ? 1 : 0;',
  ],
  [
    'a delete in a local',
    '@ensures (this.count === 1) === old(this.ids.has(k)) && !this.ids.has(k)',
    'const had = this.ids.delete(k); this.count = had ? 1 : 0;',
  ],
  ['null as a value', '@requires this.nodes.get(a) === null\n@ensures this.nodes.has(a)', ''],
  [
    'a loop with an invariant',
    '@ensures this.names.has(k)',
    'this.names.add(k);\n/** @invariant i >= 0 && i <= 3 && this.names.has(k)\n @decreases 3 - i */\nfor (let i = 0; i < 3; i++) { this.names.add(j); }',
  ],
  [
    'an order of effects',
    '@ensures this.byNumber.has(old(this.count)) && this.byNumber.has(old(this.count) + 1) || this.count !== this.count || old(this.count) + 1 !== this.count',
    'this.byNumber.set(this.count, k); this.count = this.count + 1; this.byNumber.set(this.count, k);',
  ],
];
const wrong: [string, string, string][] = [
  ['a condition on a map that can be null', '@ensures this.maybe !== null', 'if (this.maybe) this.maybe.set(k, n);'],
  ['optional access to a map that can be null', '@ensures this.maybe !== null', 'this.maybe?.set(k, n);'],
  ['a missing set', '@ensures this.ids.has(k)', ''],
  ['another value', '@ensures this.ids.get(k) === 6', 'this.ids.set(k, 5);'],
  ['NaN as a value', '@ensures this.ids.get(k) === n', 'this.ids.set(k, n);'],
  ['a key that can be the same', '@ensures this.ids.has(j) === old(this.ids.has(j))', 'this.ids.set(k, n);'],
  [
    'a delete that can be of the same key',
    '@requires this.ids.has(j)\n@ensures this.ids.has(j)',
    'this.ids.delete(k);',
  ],
  ['size of a key that can be there', '@ensures this.ids.size === old(this.ids.size) + 1', 'this.ids.set(k, n);'],
  ['size after a delete of a missing key', '@ensures this.ids.size === old(this.ids.size) - 1', 'this.ids.delete(k);'],
  ['two fields with one map', '@requires !this.more.has(k)\n@ensures !this.more.has(k)', 'this.ids.set(k, n);'],
  ['two fields with one map, clear', '@requires this.more.has(k)\n@ensures this.more.has(k)', 'this.ids.clear();'],
  [
    'two fields with one map and other values',
    "@requires this.texts.get(k) === 'x'\n@ensures this.texts.get(k) === 'x'",
    'this.ids.set(k, 1);',
  ],
  [
    'two fields with one map and other keys',
    '@requires this.numbers.has(n)\n@ensures this.numbers.has(n)',
    'this.names.clear();',
  ],
  ['the size through another type', '@ensures this.numbers.size === old(this.numbers.size)', 'this.names.add(k);'],
  ['another object with the map', '@requires !other.names.has(k)\n@ensures !other.names.has(k)', 'this.names.add(k);'],
  ['two objects that can be one', '@requires !this.nodes.has(b)\n@ensures !this.nodes.has(b)', 'this.nodes.set(a, a);'],
  [
    'a new map with a key that can be the same',
    '@ensures !this.ids.has(j)',
    'this.ids = new Map(); this.ids.set(k, n);',
  ],
  [
    'a new map with an object that can be the same',
    '@ensures !this.nodes.has(b)',
    'this.nodes = new Map(); this.nodes.set(a, a);',
  ],
  [
    'a new key in two maps',
    '@ensures !other.nodes.has(this.node)',
    'this.node = new Node(); this.nodes.set(this.node, a);',
  ],
  ['a call that changes the map', '@ensures !this.names.has(k)', 'this.names.delete(k); this.put(j);'],
  ['an empty map', '@ensures this.ids.size === 0', ''],
  ['a missing key is not equal', '@requires !this.ids.has(k)\n@ensures this.ids.get(k) === n', ''],
  ['get gives a value for a missing key', '@ensures this.ids.get(k) !== undefined', ''],
  ['get and get of two keys', '@ensures this.ids.get(k) === this.ids.get(j)', ''],
  ['NaN from get', '@ensures this.ids.get(k) === this.ids.get(k)', ''],
  ['a default of get', '@ensures this.count === 0', 'this.count = this.ids.get(k) ?? 0;'],
  [
    'a local for get before a change',
    '@requires this.ids.get(k) === 1\n@ensures this.count === 2',
    'const v = this.ids.get(k); this.ids.set(k, 2); this.count = v ?? 0;',
  ],
  ['a result of delete', '@ensures this.count === 1', 'this.count = this.ids.delete(k) ? 1 : 0;'],
  [
    'a second delete',
    '@requires this.ids.has(k)\n@ensures this.count === 1',
    'this.ids.delete(k); this.count = this.ids.delete(k) ? 1 : 0;',
  ],
  [
    'a key after its delete',
    '@requires this.ids.has(k)\n@ensures this.count === 1',
    'this.count = this.ids.delete(k) && this.ids.has(k) ? 1 : 0;',
  ],
  ['an inequality is no key', '@ensures implies(this.ids.get(k) !== n, this.ids.has(k))', ''],
  ['the state after a new map', '@ensures old(this.ids).size === 0', 'this.ids = new Map();'],
  // Nothing says that every value or key has the declared type.
  ['the keys of a finite type', '@ensures this.names.size === 0 || this.names.has("a") || this.names.has("b")', ''],
  ['a map that is empty without a key', '@requires !this.names.has(k)\n@ensures this.names.size === 0', ''],
  [
    'the end of a map',
    '@requires this.names.size === 1 && this.names.has(k)\n@ensures this.names.has(j) || k !== j && this.names.size === 0',
    '',
  ],
  [
    'a loop',
    '@ensures !this.names.has(k)',
    'this.names.delete(k);\n/** @invariant i >= 0 && i <= 3\n @decreases 3 - i */\nfor (let i = 0; i < 3; i++) { this.names.add(j); }',
  ],
];
const put = `
  /**
   * @param {string} k
   * @ensures this.names.has(k)
   */
  put(k) { this.names.add(k); }`;

describe('a map in a field', () => {
  test.each(verified)('verifies %s', async (_, contract, body) => {
    const { verified, messages } = await check(cache(contract, body, { members: put }));
    expect(messages).toEqual([]);
    expect(verified).toContain('Cache.m');
  });
  test.each(wrong)('does not verify %s', async (_, contract, body) => {
    const { verified, messages } = await check(cache(contract, body, { members: put }));
    expect(verified).not.toContain('Cache.m');
    expect(messages).toEqual(['Postcondition failed']);
  });

  const use = 'can only be used where it is';
  const statement = 'only as a statement';
  test.each<[string, string, string, string]>([
    ['a result', '@ensures true', 'return this.ids;', use],
    ['a local', '@ensures true', 'const m = this.ids; m.set(k, n);', use],
    ['an argument', '@ensures true', 'this.put(this.ids);', use],
    ['another map of the object', '@ensures true', 'this.ids = this.more;', 'Expected new Map()'],
    ['entries', '@ensures true', 'this.ids = new Map([[k, n]]);', 'Expected new Map()'],
    [
      'one map for two fields',
      '@ensures true',
      'this.ids = this.more = new Map();',
      'Expected a new Map for each field',
    ],
    ['a delete that may not run', '@ensures true', 'if (c && this.ids.delete(k)) this.count = 1;', statement],
    ['a delete after a read', '@ensures true', 'this.count = this.ids.size + (this.ids.delete(k) ? 1 : 0);', statement],
    ['a delete in a loop condition', '@ensures true', 'while (this.ids.delete(k)) this.count = 1;', statement],
    ['a delete in a contract', '@ensures this.ids.delete(k)', '', statement],
    ['a chain', '@ensures true', 'this.ids.set(k, n).set(j, n);', statement],
    ['get without a comparison', '@ensures this.ids.get(k) > 1', '', 'undefined'],
    ['get of objects', '@ensures true', 'if (this.nodes.get(a) === b) this.count = 1;', 'its type is a class here'],
    ['get of objects and undefined', '@ensures this.nodes.get(a) === undefined', '', 'Use has to say'],
    [
      'get and get of objects',
      '@ensures this.nodes.get(a) === old(this.nodes.get(a))',
      '',
      'Compare each result of get with a value',
    ],
    ['an iteration', '@ensures true', 'this.ids.forEach(() => {});', 'Unsupported call of forEach'],
    ['a write of the size', '@ensures true', 'this.ids.size = 0;', 'Unsupported use of size of a Map'],
    ['the size of a weak map', '@ensures this.data.size === 0', '', 'Unsupported use of size of a WeakMap'],
    ['clear of a weak map', '@ensures true', 'this.data.clear();', 'Unsupported call of clear of a WeakMap'],
    [
      'null in a weak map',
      '@ensures true',
      'this.data.set(null, a);',
      "Argument of type 'null' is not assignable to parameter of type 'Node'",
    ],
    ['a map that can be null', '@ensures true', 'this.maybe.set(k, n);', 'The object can be null'],
    [
      'a wrong key',
      '@ensures true',
      'this.ids.set(n, n);',
      "Argument of type 'number' is not assignable to parameter of type 'string'",
    ],
  ])('rejects %s', async (_, contract, body, message) => {
    const { verified, messages } = await check(cache(contract, body, { members: put }));
    expect(verified).not.toContain('Cache.m');
    expect(messages).toContainEqual(expect.stringContaining(message));
  });

  test.each([
    ['a key', 'this.seen.add(shared);'],
    ['a value', 'this.nodes.set(a, shared);'],
  ])('rejects a scratch object as %s', async (_, body) => {
    const before = '/** @scratch */\nconst shared = new Node();';
    const { verified, messages } = await check(cache('@ensures true', body, { before }));
    expect(verified).not.toContain('Cache.m');
    expect(messages).toEqual(['Cannot store a scratch object in a field']);
  });

  test.each([
    ['a key', 'registry.all.add(this);'],
    ['a value', "registry.named.set('a', this);"],
  ])('rejects an unfinished object as %s', async (_, body) => {
    const text = `
export class Item {
  /**
   * @param {Registry} registry
   * @param {number} n
   */
  constructor(registry, n) { this.n = n; ${body} if (n > 1) throw new Error('n'); }
}
export class Registry {
  constructor() {
    /** @type {Set<Item>} */
    this.all = new Set();
    /** @type {Map<string, Item>} */
    this.named = new Map();
    this.count = 0;
  }
  /**
   * @param {number} n
   * @ensures this.count === 1 || this.count === 2
   */
  make(n) {
    try { const item = new Item(this, n); this.count = 1; } catch { this.count = 2; }
  }
}
`;
    const { messages } = await check(text);
    expect(messages).toEqual(['The constructor can throw after this gives another object a reference to the new one']);
    expect((await check(text.replace(body, ''))).verified).toContain('Registry.make');
  });

  /** A class with one map, whose method `add` stores a key. */
  const one = (type: string, { value = 'new Map()', before = '', invariant = '', add = 'this.m.set(k, 1);' } = {}) => `
${before}
export class Node { constructor() { this.x = 0; } }
${invariant}
export class Cache {
  constructor() {
    /** @type {${type}} */
    this.m = ${value};
    this.count = 0;
    /** @type {?Node} */
    this.node = null;
  }
  /**
   * @param {string} k
   * @ensures this.m.has(k)
   */
  add(k) { ${add} }
}
`;
  const map = 'Map<string, number>';
  const values = (type: string) =>
    `The values of this Map have the type ${type}. Only number, bigint, string and a class`;
  // `has(true) || has(false) || size === 0` lists every key only if all code is checked, and so for a value.
  test.each<[string, string, string]>([
    ['a Boolean value', one('Map<string, boolean>', { add: 'this.m.set(k, true);' }), values('boolean')],
    ['a value of a numeric type', one('Map<string, uint8>'), values('uint8')],
    ['a value of a literal union', one("Map<string, 'a' | 'b'>", { add: "this.m.set(k, 'a');" }), values("'a' | 'b'")],
    ['a value that can be null', one('Map<string, ?Node>', { add: 'this.m.set(k, this.node);' }), values('?Node')],
    [
      'a map of maps',
      one('Map<string, Map<string, number>>', { add: 'this.m.set(k, new Map());' }),
      values('Map<string, number>'),
    ],
    ['a Boolean key', one('Set<boolean>', { value: 'new Set()' }), 'The keys of this Set have the type boolean'],
    ['a readonly map', one(`Readonly${map}`), 'Unsupported call of set of a ReadonlyMap'],
    [
      'an invariant',
      one(map, { invariant: '/** @invariant this.m.size >= 0 */' }),
      'A Map is unsupported in an invariant',
    ],
    [
      'a weak key that can be null',
      one('WeakMap<Node, number>', { value: 'new WeakMap()', add: 'this.m.set(this.node, 1);' }).replace(
        'has(k)',
        'has(this.node)',
      ),
      "Argument of type 'Node | null' is not assignable to parameter of type 'Node'",
    ],
    [
      'a class that extends Map',
      one(map, { before: 'class Own extends Map { set() { return this; } }' }),
      'extends Map',
    ],
    [
      'a class that extends an alias',
      one(map, { before: 'const Base = Map; class Own extends Base {}' }),
      'extends Map',
    ],
    [
      'a class that extends a renamed Map',
      one(map, { before: 'const { Map: Base } = globalThis; class Own extends Base {}' }),
      'extends Map',
    ],
    [
      'a value of such a class',
      one(map, { value: 'new Own()', before: 'class Own extends Map {}' }),
      'holds new Own()',
    ],
    ['another container', one(map, { value: 'new WeakMap()' }), 'holds new WeakMap()'],
    ['a class with the name', one(map, { before: 'class Map { set() {} }' }), 'Shadowed intrinsics'],
    [
      'a type with the name',
      one(map, { before: '/** @template K, V @typedef {{ set(k: K, v: V): void }} Map */' }),
      'Shadowed intrinsics',
    ],
    ['a replaced method', one(map, { before: 'export function f(m) { m.set = () => {}; }' }), 'may be replaced'],
    [
      'a map as a parameter',
      one(map)
        .replace('* @param {string} k', '* @param {string} k\n   * @param {ReadonlyMap<string, number>} p')
        .replace('add(k)', 'add(k, p)'),
      'with a Map or a Set as a parameter',
    ],
  ])('rejects %s', async (_, text, message) => {
    const { verified, messages } = await check(text);
    expect(verified).not.toContain('Cache.add');
    expect(messages).toContainEqual(expect.stringContaining(message));
  });

  test('reads the size of a map with values that are unsupported', async () => {
    const path = join(directory, `f${++count}.ts`);
    const text = (claim: string) => `
export class Registry {
  private readonly _sizes: Map<number, { width: number }> = new Map();
  /** @ensures ${claim} */
  public get size(): number { return this._sizes.size; }
  public add(id: number, width: number): void { this._sizes.set(id, { width }); }
}
`;
    for (const [claim, names] of [
      ['Object.is(result, this._sizes.size)', ['Registry.get.size']],
      ['result === this._sizes.size + 1', []],
    ] as const) {
      writeFileSync(path, text(claim));
      expect((await verify([path], { contractsOnly: true })).verified).toEqual(names);
    }
  });

  const same = '@ensures this.m.size === old(this.m.size)';
  test.each<[string, string, string, string, string?]>([
    ['clear', 'Map<string, boolean>', '@ensures this.m.size === 0', 'this.m.clear();'],
    ['a new map', 'Map<boolean, number>', '@ensures this.m.size === 0', 'this.m = new Map();'],
    ['has', 'Map<string, boolean>', '@requires this.m.has(k)\n@ensures this.m.size > 0', ''],
    [
      'delete',
      'Map<string, boolean>',
      '@requires this.m.has(k)\n@ensures !this.m.has(k) && this.m.size === old(this.m.size) - 1',
      'this.m.delete(k);',
    ],
    [
      'clear of another map',
      'Set<boolean>',
      '@requires this.m !== this.other\n@ensures this.other.size === old(this.other.size)',
      'this.m.clear();',
    ],
    [
      'the size of a field without a type',
      'Set<boolean>',
      '@returns {number}\n@ensures Object.is(result, this.m.size + this.raw.size)',
      'return this.m.size + this.raw.size;',
    ],
    ['clear and the old size', 'Set<boolean>', same, 'this.m.clear();', 'Postcondition failed'],
    ['set of a value', 'Map<string, boolean>', same, 'this.m.set(k, true);', 'The values of this Map have the type'],
    ['add of a key', 'Set<boolean>', same, 'this.m.add(true);', 'The keys of this Set have the type boolean'],
    ['has of a key', 'Set<boolean>', '@ensures this.m.has(true)', '', 'The keys of this Set have the type boolean'],
    ['get', 'Map<string, boolean>', '@ensures this.m.get(k) === true', '', 'The values of this Map have the type'],
    [
      'a method that stores a value',
      'Map<string, boolean>',
      same,
      'this.put(k);',
      'The values of this Map have the type',
    ],
    [
      'two fields with one map',
      'Set<boolean>',
      '@ensures this.other.size === old(this.other.size)',
      'this.m.clear();',
      'Postcondition failed',
    ],
    [
      'a field without a type that can hold the same map',
      'Set<boolean>',
      '@ensures this.raw.size === old(this.raw.size)',
      'this.m.clear();',
      'this.raw.size can be the size of a map in a field',
    ],
  ])('with unsupported keys or values, checks %s', async (_, type, contract, body, message) => {
    const { verified, messages } = await check(`
export class Cache {
  constructor() {
    /** @type {${type}} */
    this.m = new ${type.slice(0, 3)}();
    /** @type {${type}} */
    this.other = this.m;
    this.raw = new Set();
  }
  /** @param {string} k */
  put(k) { ${type === 'Map<boolean, number>' ? 'this.m.set(true, 1);' : 'this.m.set(k, true);'} }
  /**
   * @param {string} k
   * ${contract.replace('\n', '\n   * ')}
   */
  f(k) { ${body} }
}
`);
    expect(verified).toEqual(message ? [] : ['Cache.f']);
    expect(messages).toEqual(message ? [expect.stringContaining(message)] : []);
  });

  test.each([map, 'Map<string, boolean>'])('compares a field for a %s in an invariant', async (type) => {
    const text = (body: string) => `
/** @invariant this.m === null */
export class Cache {
  constructor() {
    /** @type {?${type}} */
    this.m = null;
  }
  /** @ensures this.m === null */
  f() { ${body} }
}
`;
    expect((await check(text(''))).verified).toContain('Cache.f');
    expect((await check(text('this.m = new Map();'))).verified).not.toContain('Cache.f');
  });

  test('verifies a class with an invariant that does not use the map', async () => {
    const add = 'this.count = 1; this.m.set(k, 1);';
    const text = one(map, { invariant: '/** @invariant this.count >= 0 */', add });
    expect(await check(text)).toMatchObject({ messages: [], verified: expect.arrayContaining(['Cache.add']) });
    const wrong = await check(text.replace('this.count = 1', 'this.count = -1'));
    expect(wrong.verified).not.toContain('Cache.add');
  });

  test('reads a private map beside a private field with the name of a method', async () => {
    const text = `
export class C {
  /** @type {Set<string>} */
  #names = new Set();
  #size = 0;
  /**
   * @param {string} k
   * @requires !this.#names.has(k)
   * @ensures this.#names.has(k) && this.#names.size === old(this.#names.size) + 1 && Object.is(this.#size, old(this.#size))
   */
  add(k) { this.#names.add(k); }
}
`;
    expect(await check(text)).toEqual({ verified: ['C.add'], messages: [] });
    expect((await check(text.replace('old(this.#size)', 'old(this.#size) + 1'))).verified).toEqual([]);
  });

  test('uses the map of a base class', async () => {
    const text = `
export class Base {
  constructor() {
    /** @type {Set<string>} */
    this.names = new Set();
  }
}
export class C extends Base {
  /** @ensures this.names.size === 1 && this.names.has('a') */
  constructor() { super(); this.names.add('a'); }
  /**
   * @param {string} k
   * @ensures !this.names.has(k)
   */
  remove(k) { this.names.delete(k); }
}
`;
    expect(await check(text)).toEqual({ verified: ['C.constructor', 'C.remove'], messages: [] });
    expect((await check(text.replace('size === 1', 'size === 0'))).verified).toEqual(['C.remove']);
  });

  test('rejects a read of a map that the constructor does not set first', async () => {
    const text = (before: string, after: string) => `
export class C {
  /** @type {Map<string, number>} */
  m;
  /** @ensures true */
  constructor() { ${before} this.count = 0; ${after} }
  /**
   * @param {string} k
   * @ensures this.m.has(k)
   */
  add(k) { this.m.set(k, 1); }
}
`;
    const make = 'this.m = new Map();';
    expect((await check(text('', make))).verified).toEqual(['C.constructor', 'C.add']);
    expect((await check(text('', ''))).messages).toContainEqual(
      expect.stringContaining('m can be undefined in a new C'),
    );
    const early = await check(text("this.m.set('a', 1);", make));
    expect(early.verified).not.toContain('C.constructor');
  });

  test('knows a new map in a constructor', async () => {
    const text = (size: number) =>
      one(map).replace(
        '  constructor() {',
        `  /** @ensures this.m.size === ${size} && !this.m.has('a') */\n  constructor() {`,
      );
    expect((await check(text(0))).verified).toContain('Cache.constructor');
    expect((await check(text(1))).verified).not.toContain('Cache.constructor');
  });

  test('checks the permissions of a map', async () => {
    const text = (tag: string) => one(map).replace('* @ensures', `* @writes ${tag}\n   * @ensures`);
    expect((await check(text('this.m'))).verified).toContain('Cache.add');
    expect((await check(text('this.count'))).messages).toEqual(['Undeclared write of this.m in add']);
  });

  // Without --isolated, TypeScript knows what can be in the field.
  const base = 'export const Base = Map<string, number>;';
  const own = '{ override set(k: string, v: number): this { return this; } }';
  test.each<[string, Record<string, string>, string, string?]>([
    ['a map', { other: 'export class A extends Set<string> {}' }, 'new Map<string, number>()'],
    [
      'the original map constructor through a namespace',
      { other: 'export const Numeric = Map<string, number>;' },
      'new other.Numeric()',
    ],
    [
      'a class with some of the methods',
      { other: 'export class A { has(k: string) { return !k; } set() {} }' },
      'new Map<string, number>()',
    ],
    [
      'a class that extends an import',
      { base, other: `import { Base as B } from './base.js'; export class Own extends B ${own}` },
      'new other.Own()',
      'can stand for a Map',
    ],
    [
      'a member',
      { other: `const o = { b: Map<string, number> }; export class Own extends o.b ${own}` },
      'new other.Own()',
      'can stand for a Map',
    ],
    [
      'a function',
      { other: `const f = () => Map<string, number>; export class Own extends f() ${own}` },
      'new other.Own()',
      'can stand for a Map',
    ],
    [
      'an object literal',
      {
        other:
          'const m = new Map<string, number>(); export const own: Map<string, number> = { size: 0, clear() {}, delete: () => false, forEach() {}, get: () => 1, has: () => false, set() { return this; }, entries: () => m.entries(), keys: () => m.keys(), values: () => m.values(), [Symbol.iterator]: () => m.entries(), [Symbol.toStringTag]: "" };',
      },
      'other.own',
      'can stand for a Map',
    ],
    [
      'an unknown base class',
      { other: 'const A: any = Map; export class Own extends A {}' },
      'new Map<string, number>()',
      'The class in line 1 of other.ts can extend a Map',
    ],
    ...[
      'm.set = () => m;',
      "m['set'] = () => m;",
      '(m as { set: unknown }).set = () => m;',
      'Object.assign(m, { set: () => m });',
      "Object.defineProperty(m, 'set', { value: () => m });",
      'Object.defineProperties(m, { set: { value: () => m } });',
      "Reflect.set(m, 'set', () => m);",
    ].map((code): [string, Record<string, string>, string, string] => [
      code,
      { other: `const m = new Map<string, number>(); export const own = m; ${code}` },
      'other.own',
      'The code in line 1 of other.ts can replace a method of a Map',
    ]),
    ...[
      'export function size<T>(x: T) { return x instanceof Map ? x.size : 0; }',
      'export function same<T extends Map<string, number>>(x: T): T { return x; }',
      "const m: Map<string, number> & { label?: string } = new Map(); m.label = 'a'; Object.assign(m, { label: 'b' });",
      'const o: Record<string, any> = {}; for (const key of ["a", "b"]) o[key] = 1; const s = { size: 1 }; s.size = 2;',
      'export function f(o: { values: any }) { const { values } = o; values[0] = 1; o.values[1] = 2; }',
      'interface Map<E> { e: E } export const own: Map<number> = { e: 1 };',
    ].map((code): [string, Record<string, string>, string] => [
      code,
      { other: `${code} export {};` },
      'new Map<string, number>()',
    ]),
  ])('finds what another file can store: %s', async (_, files, value, message) => {
    const folder = mkdtempSync(join(directory, 'run-'));
    const all: Record<string, string> = {
      ...files,
      cache: `export class Cache {
  ids: Map<string, number>;
  constructor() { this.ids = new Map(); }
  /** @ensures this.ids.has(k) */
  add(k: string): void { this.ids.set(k, 1); }
}`,
      main: `import * as other from './other.js'; import { Cache } from './cache.js'; export { other }; new Cache().ids = ${value};`,
    };
    for (const [name, text] of Object.entries(all)) writeFileSync(join(folder, name + '.ts'), text);
    const { verified, diagnostics } = await verify(
      Object.keys(all).map((name) => join(folder, name + '.ts')),
      { contractsOnly: true },
    );
    expect(verified).toEqual(message ? [] : ['Cache.add']);
    if (message) expect(diagnostics.map((d) => d.message).join()).toContain(message);
    else expect(diagnostics).toEqual([]);
  });

  test.each<[string, boolean]>([
    ['export function put(x) { x.ids.set = () => x.ids; }', false],
    ["export function put({ ids }) { Object.defineProperty(ids, 'has', { value: () => false }); }", false],
    ["export function put({ ids }) { Object.defineProperty(ids, 'size', { value: 0 }); }", false],
    ['class Own extends Map { set() { return this; } } export function put(x) { x.ids = new Own(); }', false],
    ['const o = { a: 1 }; o.set = () => o; export const f = (x) => { x.size = 1; };', true],
    ['function Own() {} Own.prototype.set = () => 1; class A { constructor() { this.clear = 1; } }', true],
  ])('reads a file that no import connects with the class: %s', async (code, verifies) => {
    const folder = mkdtempSync(join(directory, 'apart-'));
    const [cache, other] = [join(folder, 'cache.js'), join(folder, 'other.js')];
    writeFileSync(cache, one(map));
    writeFileSync(other, code);
    const { verified, diagnostics } = await verify([cache, other], { contractsOnly: true });
    expect(verified.includes('Cache.add')).toBe(verifies);
    if (!verifies)
      expect(diagnostics.map((d) => d.message).join()).toContain('its methods can run instead of those of Map');
  });

  // The parameter and the field can be the same Set, and a Set that leaves the field can change later.
  const alias = 'with a Map or a Set as a parameter, because both can be the same object';
  const place = 'The Set in items can only be used where it is, as in this.items.has(key)';
  const result = 'found ReadonlySet. Map and Set results are unsupported';
  const spread = 'Only a Set parameter of a function can be spread';
  const modes = [{ isolated: true }, {}, { contractsOnly: true }] as const;
  test.each<[string, string, string]>([
    [
      'a method that changes the field',
      '@requires !other.has(k)\n@ensures !result\nthis.items.add(k); return other.has(k);',
      alias,
    ],
    [
      'a change of the size',
      '@ensures !result\nconst n = other.size; this.items.add(k); return other.size > n;',
      alias,
    ],
    [
      'a change in another method',
      '@requires !other.has(k)\n@ensures !result\nthis.put(k); return other.has(k);',
      alias,
    ],
    ['a change in another object', '@requires !other.has(k)\n@ensures !result\no.put(k); return other.has(k);', alias],
    [
      'a field as an argument of a function',
      '@ensures !result\nthis.items.add(k); return hasIt(this.items, k);',
      place,
    ],
    [
      'a field as an argument of a method',
      '@ensures !result\nthis.items.add(k); return this.has(this.items, k);',
      place,
    ],
    [
      'a field that a method returns',
      '@ensures !result\nconst s = this.all(); this.items.add(k); return s.has(k);',
      result,
    ],
    ['the values of a field', '@ensures !result\nthis.items.add(k); return [...this.items].length > 0;', spread],
    ['the values of a parameter', '@ensures !result\nreturn [...other].length > 0;', spread],
    [
      'a loop over a field',
      '@ensures !result\nfor (const v of this.items) return true; return false;',
      'a Map or Set that is a local or a parameter of a function',
    ],
  ])('refuses %s beside a Set parameter', async (_, code, message) => {
    const at = code.lastIndexOf('\n');
    const path = join(directory, `f${++count}.js`);
    writeFileSync(
      path,
      `
/**
 * @param {ReadonlySet<number>} s
 * @param {number} k
 * @returns {boolean}
 * @ensures result === s.has(k)
 */
export function hasIt(s, k) { return s.has(k); }
export class Cache {
  constructor() {
    /** @type {Set<number>} */
    this.items = new Set();
  }
  /** @param {number} k */
  put(k) { this.items.add(k); }
  /** @returns {ReadonlySet<number>} */
  all() { return this.items; }
  /**
   * @param {ReadonlySet<number>} s
   * @param {number} k
   * @returns {boolean}
   */
  has(s, k) { return s.has(k); }
  /**
   * @param {ReadonlySet<number>} other
   * @param {Cache} o
   * @param {number} k
   * @returns {boolean}
${code
  .slice(0, at)
  .split('\n')
  .map((line) => `   * ${line}\n`)
  .join('')}   */
  add(other, o, k) { ${code.slice(at + 1)} }
}
`,
    );
    for (const options of modes) {
      const { verified, diagnostics } = await verify([path], options);
      expect(verified).not.toContain('Cache.add');
      expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining(message));
    }
  });

  test.each<[string, string, string, string]>([
    ['a field without a type', 'Cache', 'this.raw.size', 'this.raw.size can be the size of a map in a field'],
    ['a record', 'Sized', 'o.size', 'o.size can be the size of a map in a field'],
    ['a class', 'Page', 'o.size', 'this must be an object made with new, not a value of type Set<number>'],
  ])('refuses the size of %s that can be the map of a field', async (_, type, size, message) => {
    const path = join(directory, `f${++count}.js`);
    const code = (use: string) => `
/** @typedef {{ size: number }} Sized */
export class Page { constructor() { this.size = 1; } }
export class Cache {
  constructor() {
    /** @type {Set<number>} */
    this.items = new Set();
    this.raw = new Set();
  }
  /**
   * @param {${type}} o
   * @returns {number}
   * @requires ${size} > 0
   * @ensures result > 0
   */
  add(o) { ${use} return ${size}; }
}
/** @param {Cache} c @returns {number} */
export function run(c) { return c.add(${type === 'Cache' ? 'c' : 'c.items'}); }
`;
    for (const options of modes) {
      writeFileSync(path, code('this.items.clear();'));
      const { verified, diagnostics } = await verify([path], options);
      expect(verified).not.toContain('Cache.add');
      expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining(message));
      if (type === 'Page') continue;
      // Without a map in the method, nothing can change the size.
      writeFileSync(path, code(''));
      expect((await verify([path], options)).verified).toContain('Cache.add');
    }
  });

  test('checks the postcondition when passing a Set field as an argument', async () => {
    const path = join(directory, `f${++count}.ts`);
    writeFileSync(
      path,
      `
/** @ensures result === s.size */
export function sizeOf(s: ReadonlySet<number>): number { return s.size; }
/** @ensures result === 0 */
export function f(c: { readonly items: ReadonlySet<number> }): number { return sizeOf(c.items); }
`,
    );
    const { verified, diagnostics } = await verify([path]);
    expect(verified).toEqual(['sizeOf']);
    expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  });

  test('a function inside a method reads the map as it is at the call', async () => {
    const text = (body: string, result: string) => `
export class Cache {
  constructor() {
    /** @type {Map<string, number>} */
    this.m = new Map();
  }
  /**
   * @param {string} k
   * @returns {boolean}
   * @requires !this.m.has(k)
   * @ensures result === ${result}
   */
  add(k) { const has = () => this.m.has(k); ${body} }
}
`;
    const later = 'this.m.set(k, 1); return has();';
    const before = 'const old = has(); this.m.set(k, 1); return old;';
    expect((await check(text(later, 'true'))).verified).toContain('Cache.add');
    expect((await check(text(later, 'false'))).messages).toEqual(['Postcondition failed']);
    expect((await check(text(before, 'false'))).verified).toContain('Cache.add');
    expect((await check(text(before, 'true'))).messages).toEqual(['Postcondition failed']);
    const store = await check(text('const put = () => this.m.set(k, 1); put(); return false;', 'this.m.has(k)'));
    expect(store.messages).toEqual(['Call set of a Map only as a statement']);
    const block = await check(text('const put = () => { this.m.set(k, 1); }; put(); return has();', 'true'));
    expect(block.verified).not.toContain('Cache.add');
  });

  test('checks a method again when a class extends Map in another file', async () => {
    const [main, other] = ['main.js', 'other.js'].map((name) => join(directory, name)) as [string, string];
    writeFileSync(main, one(map));
    writeFileSync(other, 'export const x = 1;');
    const session = createVerificationSession();
    const options = { isolated: true, numericMode: 'float64' } as const;
    expect((await session.verify([main, other], options)).verified).toContain('Cache.add');
    writeFileSync(other, 'export class Own extends Map { set() { return this; } }');
    expect((await session.verify([main, other], options)).verified).not.toContain('Cache.add');
    // Without --isolated, also through a variable of a third file.
    const base = join(directory, 'base.js');
    writeFileSync(base, 'export const Base = Set;');
    writeFileSync(other, "import { Base } from './base.js'; export class Own extends Base {}");
    const files = [main, other, base];
    expect((await session.verify(files)).verified).toContain('Cache.add');
    writeFileSync(base, 'export const Base = Map;');
    expect((await session.verify(files)).verified).not.toContain('Cache.add');
  });
});
