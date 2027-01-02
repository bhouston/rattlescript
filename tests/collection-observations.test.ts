import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';

const check = checker('vs-collection-observations-');

const record = `interface Screen { pixelWidth: number; }
function bad(screen: Screen): void { screen.pixelWidth = 'bad'; }
export class Registry {
  private readonly screens: Map<number, {pixelWidth: number}> = new Map();
  set(id: number, screen: Screen): void { this.screens.set(id, {pixelWidth: screen.pixelWidth}); }
  /** @ensures Object.is(result, this.screens.size) */
  get size(): number { return this.screens.size; }
}`;

test('copying an invalid member into a Map cannot change the type of its size', async () => {
  const result = await check(record, {}, 'ts');
  expect(result.verified).toContain('Registry.get.size');
  expect(result.diagnostics.some((d) => d.message.includes("Type 'string'"))).toBe(true);
  const wrong = await check(record.replace('return this.screens.size;', 'return 0;'), {}, 'ts');
  expect(wrong.verified).not.toContain('Registry.get.size');
});

const localMap = `interface Box { left: number }
class Key { name: string | undefined = 'x'; }
function clear(k: Key): void { k.name = undefined; }
function fill(b: Box, k: Key): void {
  const m = new Map<string, number>();
  if (!k.name) return;
  clear(k);
  m.set(k.name, 1);
  b.left = m.get('x') ?? 0;
}
/** @ensures Object.is(result, b.left) */
export function left(b: Box): number { return b.left; }`;

test('a key of a local Map used only for lookups never supplies a copied value', async () => {
  const result = await check(localMap, {}, 'ts');
  expect(result.verified, JSON.stringify(result.diagnostics)).toContain('left');
});

test.each([
  ['escape', 'const alias = m;'],
  ['iteration', 'for (const key of m.keys()) { void key; }'],
  ['chained result', "const alias = m.set('b', 2);"],
  ['replaced method', 'Map.prototype.set = function(){ return this; };'],
  ['shorthand', 'const alias = { m };'],
  ['computed prototype write', "const name = 'set'; Map.prototype[name] = function(){ return this; };"],
])('retain the key check for %s', async (_, use) => {
  const result = await check(localMap.replace('b.left =', use + ' b.left ='), {}, 'ts');
  expect(result.verified, JSON.stringify(result.diagnostics)).not.toContain('left');
});

test('a bad Map value still reaches the field through get', async () => {
  const source = localMap.replace('m.set(k.name, 1)', "m.set('x', 'bad' as unknown as number)");
  expect((await check(source, {}, 'ts')).verified).not.toContain('left');
});

const js = { numericMode: 'float64' } as const;
test.each(['add', 'set'])('a class method called %s does not insert its argument into a collection', async (method) => {
  const source = `class Vector {
  constructor(){ this.x = 1; }
  /** @param {number} n */
  ${method}(n) {}
}
class Box {
  v = new Vector();
  /** @param {number} value */
  f(value) { this.v.${method}(value); }
  bad(){ this.f(null); }
  /** @ensures Object.is(this.v.x, result) */
  get value(){ return this.v.x; }
}`;
  expect((await check(source, js)).verified).toContain('Box.get.value');
  const stores = source.replace('(n) {}', '(n) { this.x = n; }');
  expect((await check(stores, js)).verified).not.toContain('Box.get.value');
});

test('calling a method on an indexed object does not run a setter', async () => {
  const source = `class Vec { add(x){} }
class Box {
  /** @type {number} */ x = 1;
  /** @param {number} v */
  set anchor(v){ this.x = v; }
  /** @param {Vec[]} corners */
  bad(corners){ let i = 0; const v = this.a(); corners[i].add(v); }
  /** @returns {number} */
  a(){ return undefined; }
  /** @ensures Object.is(result, this.x) */
  get value(){return this.x;}
}`;
  expect((await check(source, js)).verified).toContain('Box.get.value');
  const assignment = source.replace('corners[i].add(v)', 'this.anchor = v');
  expect((await check(assignment, js)).verified).not.toContain('Box.get.value');
});

const set = `class Box {
  /** @type {Set<string>} */
  failed = new Set();
  /** @param {string} url */
  f(url){ this.failed.add(url); }
  bad(){ this.f(null); }
  /** @param {string} url
   * @ensures implies(this.failed.size === 0, !result)
   * @ensures implies(this.failed.has(url), result)
   */
  has(url){ return this.failed.has(url); }
}`;
test('a Set membership query observes presence without extracting a typed value', async () => {
  expect((await check(set, js)).verified).toContain('Box.has');
  const wrong = set.replace('return this.failed.has(url)', 'return false');
  expect((await check(wrong, js)).verified).not.toContain('Box.has');
});
test('a stateless base contributes no entries to the Set', async () => {
  const source = 'class Base { load(){} }\n' + set.replace('class Box {', 'class Box extends Base {');
  const result = await check(source, js);
  expect(result.verified, JSON.stringify(result.diagnostics)).toContain('Box.has');
  expect((await check(source.replace('load(){}', 'count = 0;'), js)).verified).not.toContain('Box.has');
});
test('size and clear do not read Set entries', async () => {
  const source =
    set.slice(0, set.indexOf('  /** @param {string} url\n   * @ensures')) +
    `
  /** @ensures implies(this.failed.size === 0, !result) */
  get any(){ return this.failed.size > 0; }
  /** @ensures this.failed.size === 0 */
  reset(){ this.failed.clear(); }
}`;
  expect((await check(source, js)).verified).toEqual(['Box.get.any', 'Box.reset']);
});
test.each([
  ['alias', set.replace('this.failed.add(url)', 'const s = this.failed; s.add(url)')],
  [
    'overridden add',
    set.replace('new Set()', 'new Derived()') + '\nclass Derived extends Set { add(url){return this;} }',
  ],
  ['replaced add', set + '\nSet.prototype.add = function(){return this;};'],
])('check a Set with an %s conservatively', async (_, source) => {
  const result = await check(source, js);
  expect(result.verified, JSON.stringify(result.diagnostics)).not.toContain('Box.has');
});
