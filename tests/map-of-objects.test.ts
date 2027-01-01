import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { compile, verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-map-of-objects-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function save(source: string, extension = '.ts') {
  const file = join(root, `m${count++}${extension}`);
  writeFileSync(file, source);
  return file;
}

const types = `interface Term { id: number; count: number; label?: string; other: { z: number } }
interface Terms { byName: Map<string, Term>; total: number }
/** @ensures Object.is(result, t.count) */
export function read(t: Term): number { return t.count; }
/** @ensures Object.is(result, m.get(k)?.count ?? 0) */
export function look(m: ReadonlyMap<number, Term>, k: number): number { return m.get(k)?.count ?? 0; }
/** @ensures Object.is(t.count, 7) */
export function bump(t: { count: number }): void { t.count = 7; }
`;
const source = (param: string, result: string, body: string, post: string) =>
  `${types}/** @ensures ${post} */\nexport function f(${param}): ${result} { ${body} }`;
const one = async (text: string, extension?: string, isolated = false) => {
  const { verified, diagnostics } = await verify([save(text, extension)], { isolated });
  return { ok: verified.includes('f'), messages: diagnostics.map((d) => d.message) };
};

const term = (n: number, label?: string) => ({ id: 1, count: n, other: { z: n }, ...(label && { label }) });
const shared = term(2, 'both');
const names = [
  new Map(),
  new Map([['a', term(NaN)]]),
  new Map([
    ['a', shared],
    ['b', shared],
    ['', term(-0)],
  ]),
];
const counts = [
  new Map(),
  new Map([[NaN, term(3)]]),
  new Map([
    [0, term(-0)],
    [1, term(1)],
  ]),
];
/** Values for a parameter with this type. */
const samples: Record<string, unknown[]> = {
  'terms: Terms': names.map((byName) => ({ byName, total: 1 })),
  'name: string': ['', 'a', 'b', 'c'],
  'm: ReadonlyMap<number, Term>': counts,
  'k: number': [0, -0, 1, NaN, 5],
};

const T = 'terms: Terms, name: string';
const M = 'm: ReadonlyMap<number, Term>, k: number';
test.each([
  // The program from the issue.
  [
    T,
    'number',
    'const term = terms.byName.get(name); return term === undefined ? 0 : term.count;',
    'terms.byName.has(name) || result === 0',
  ],
  [
    T,
    'number',
    'const t = terms.byName.get(name); return t ? t.count : 0;',
    'Object.is(result, terms.byName.get(name)?.count ?? 0)',
  ],
  [T, 'boolean', 'return terms.byName.get(name) !== undefined;', 'result === terms.byName.has(name)'],
  [T, 'number', 'return terms.byName.get(name)?.other.z ?? -1;', 'terms.byName.has(name) || result === -1'],
  [
    T,
    'number',
    'if (!terms.byName.has(name)) return 0; return terms.byName.get(name)!.count;',
    'terms.byName.has(name) || result === 0',
  ],
  [T, 'string | undefined', 'return terms.byName.get(name)?.label;', 'terms.byName.has(name) || result === undefined'],
  [T, 'number', 'const t = terms.byName.get(name); return t ? read(t) : 0;', 'terms.byName.has(name) || result === 0'],
  [M, 'number', 'return m.get(k)?.count ?? 0;', 'Object.is(result, m.get(k)?.count ?? 0)'],
  [M, 'number', 'return look(m, k);', 'm.has(k) || result === 0'],
  // NaN and -0 are found as keys.
  ['m: ReadonlyMap<number, Term>', 'boolean', 'return m.get(NaN) !== undefined;', 'result === m.has(NaN)'],
  ['m: ReadonlyMap<number, Term>', 'boolean', 'return m.get(-0) !== undefined;', 'result === m.has(0)'],
  ['m: ReadonlyMap<number, Term>', 'boolean', 'return [...m].every(([k, t]) => t.count > 0);', 'm.size > 0 || result'],
])('f(%s): %s { %s }', async (param, result, body, post) => {
  // Node gives what the postcondition says.
  const file = save(
    `${source(param, result, body, post)}\nexport const holds = (result: ${result}, ${param}): boolean => ${post};`,
  );
  const { f, holds } = await import(file);
  const inputs = param
    .split(/, (?=\w+:)/)
    .reduce<unknown[][]>((all, p) => all.flatMap((given) => samples[p]!.map((value) => [...given, value])), [[]]);
  for (const input of inputs) expect(holds(f(...input), ...input)).toBe(true);
  expect(await one(source(param, result, body, post))).toEqual({ ok: true, messages: [] });
  expect(await one(source(param, result, body, `!(${post})`))).toEqual({
    ok: false,
    messages: ['Postcondition failed'],
  });
});

const R = 'm: ReadonlyMap<string, Term>, k: string';
test.each([
  // A key that can be missing.
  [R, 'number', 'return m.get(k)!.count;', 'Map key may be missing'],
  [R, 'number', 'const { count } = m.get(k)!; return count;', 'Map key may be missing'],
  [R, 'Term', 'return { ...m.get(k)! };', ''],
  // An object has no value, and two keys can have the same one.
  [R, 'boolean', 'return m.get(k)! === undefined;', 'compared by identity'],
  [R + ', j: string', 'boolean', 'const a = m.get(k); const b = m.get(j); return a === b;', 'compared by identity'],
  // A write to an object, also by another name, changes what the Map gives.
  [R + ', t: Term', 'number', 't.count = 1; return m.get(k)?.count ?? 0;', ''],
  [R + ', t: Term', 'number', 'bump(t); return m.get(k)?.count ?? 0;', ''],
  [R, 'number', 'const t = m.get(k); if (!t) return 0; t.count = 4; return t.count;', 'can only read it'],
  [R, 'number', 'const t = m.get(k); if (!t) return 0; bump(t); return t.count;', ''],
  ['terms: Terms, t: Term, k: string', 'number', 'bump(t); return terms.byName.get(k)?.count ?? 0;', ''],
  ['terms: Terms, k: string', 'number', 'terms.byName.delete(k); return terms.total;', 'cannot be changed'],
  // Other uses and other types.
  [R, 'number', 'return [...m.values()].length;', 'for (const [key, value] of map)'],
  [R, 'Term | undefined', 'return m.get(k);', 'has no name here'],
  ['m: ReadonlyMap<string, Term | null>, k: string', 'number', 'return m.get(k)?.count ?? 0;', 'Map values must be'],
  ['m: ReadonlyMap<string, number[]>, k: string', 'number', 'return m.get(k)?.length ?? 0;', 'Map values must be'],
  ['m: ReadonlyMap<string, any>, k: string', 'number', 'return m.get(k).x;', 'of type any are unsupported'],
])('refuses f(%s): %s { %s }', async (param, result, body, message) => {
  const { ok, messages } = await one(source(param, result, body, 'true'));
  expect(ok).toBe(false);
  expect(messages.join('\n')).toContain(message);
  expect(messages).not.toEqual([]);
});

// Other code can change the Map and its objects while the function waits.
test.each([
  ['await null; return m.get(k)?.count ?? 0;', false],
  ['const n = m.get(k)?.count ?? 0; await null; return n;', true],
  ['const t = m.get(k); await null; return t?.count ?? 0;', false],
])('async { %s }', async (body, ok) => {
  const text = `${types}/** @ensures Object.is(result, old(m.get(k)?.count ?? 0)) */
export async function f(${R}): Promise<number> { ${body} }`;
  expect((await one(text)).ok).toBe(ok);
});

test.each([false, true])('JSDoc types, with --isolated: %s', async (isolated) => {
  const text = (post: string) => `/** @typedef {{ id: number, count: number }} Term */
/** @typedef {{ byName: Map<string, Term> }} Terms */
/**
 * @param {Terms} terms
 * @param {string} name
 * @returns {number}
 * @ensures ${post}
 */
export function f(terms, name) {
  const term = terms.byName.get(name);
  return term === undefined ? 0 : term.count;
}`;
  const claim = 'terms.byName.has(name) || result === 0';
  expect(await one(text(claim), '.js', isolated)).toEqual({ ok: true, messages: [] });
  expect(await one(text('result >= 0'), '.js', isolated)).toEqual({ ok: false, messages: ['Postcondition failed'] });
});

test('a checked export tests the objects in a Map', async () => {
  const file = save(`/** @requires m.get(k)?.count !== 5
 * @ensures m.has(k) || result === 0 */
export function f(m: ReadonlyMap<string, { readonly count: number }>, k: string): number { return m.get(k)?.count ?? 0; }`);
  const { outputs, diagnostics } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { f } = await import(save(outputs[0]!.javascript, '.mjs'));
  expect(f(new Map([['a', { count: 3 }]]), 'a')).toBe(3);
  expect(f(new Map(), 'a')).toBe(0);
  expect(() => f(new Map([['a', { count: 5 }]]), 'a')).toThrow('precondition failed');
  expect(() => f(new Map([['a', { count: 'x' }]]), 'a')).toThrow('invalid argument m');
  expect(() => f(new Map([['a', null]]), 'a')).toThrow('invalid argument m');
});

test('an entry callback can read the key and an object value by index', async () => {
  const source = `interface Interval { readonly low: number; readonly high: number }
  /** @ensures empty: ranges.size > 0 || result */
  export const isWithinRanges = (ranges: ReadonlyMap<string, Interval>, wider: ReadonlyMap<string, Interval>) =>
    [...ranges].every((entry) => {
      const range = wider.get(entry[0]);
      return range !== undefined && range.low <= entry[1].low && entry[1].high <= range.high;
    });`;
  const good = await verify([save(source)]);
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toEqual(['isWithinRanges']);
  expect((await verify([save(source.replace('|| result', '|| !result'))])).diagnostics).toMatchObject([
    { line: 2, clause: 'empty', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  const unguarded = source.replace('range !== undefined && ', '').replaceAll('range.', 'range!.');
  expect((await verify([save(unguarded)])).diagnostics[0]?.message).toMatch(/undefined|bounds/);
  const compared = source.replace('return range', 'return entry === entry && range');
  expect((await verify([save(compared)])).diagnostics[0]?.message).toContain('Name the key and the value');
});
const membership = [
  {
    name: 'place',
    source: `/** @ensures target: result === true */
export function place(id: string): boolean {
  const boxes = new Map<string, { x: number; y: number }>()
  boxes.set(id, { x: 0, y: 0 })
  return boxes.has(id)
}`,
    property: 'result === true',
    replacement: 'result === false',
  },
  {
    name: 'hasBounds',
    source: `type Node = { readonly kind: 'node'; readonly width: number }
type Group = { readonly kind: 'group'; readonly label: string }

/** @ensures target: result === bounds.has(id) */
export function hasBounds(bounds: ReadonlyMap<string, Node | Group>, id: string): boolean {
  return bounds.has(id)
}`,
    property: 'result === bounds.has(id)',
    replacement: 'result !== bounds.has(id)',
  },
  {
    name: 'hasState',
    source: `type State = { readonly id: string; readonly width: number }

/** @ensures target: states.length > 0 || !result */
export function hasState(states: readonly State[], id: string): boolean {
  const byId = new Map<string, State>(states.map((state) => [state.id, state]))
  return byId.has(id)
}`,
    property: 'states.length > 0 || !result',
    replacement: 'states.length > 0 || result',
  },
];
test.each(membership)('prove membership without reading object values in $name', async (pair) => {
  await expectProofPair({ ...pair, witness: {} });
});

test('an observed value or an evaluated initializer prevents erasing stores', async () => {
  const { source, name } = membership[0]!;
  for (const changed of [
    source.replace('return boxes.has(id)', 'return boxes.get(id)!.x === 0'),
    source.replace('x: 0', 'x: Number(id)'),
  ]) {
    const report = await verify([save(changed)]);
    expect(report.verified).not.toContain(name);
    expect(report.diagnostics[0]?.message).toContain('Map values');
  }
});
