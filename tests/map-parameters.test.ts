import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-map-parameters-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
function write(source: string) {
  const file = join(dir, `maps${count++}.ts`);
  writeFileSync(file, source);
  return file;
}
const check = (source: string) => verify([write(source)]);
const execute = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));

const get = `/** @ensures map.has(k) ? Object.is(result, map.get(k)) : result === undefined */
export function get<K, V>(map: ReadonlyMap<K, V>, k: K): V | undefined { return map.get(k); }`;
const every = `/** @ensures result === [...map].every(([k, v]) => v !== k) */
export function every(map: ReadonlyMap<string, string>): boolean {
  for (const [key, value] of map) if (value === key) return false;
  return true;
}`;

test('for...of over a Map proves claims about its entries', async () => {
  const report = await check(`
/** @pure doesMatch
 * @ensures result === [...map].some(([k, v]) => doesMatch(v, k, map)) */
export function some<K, V>(map: Map<K, V>, doesMatch: (value: V, key: K, map: Map<K, V>) => boolean): boolean {
  for (const [key, value] of map) {
    if (doesMatch(value, key, map)) return true;
  }
  return false;
}
/** @pure doesMatch
 * @ensures none: implies(![...map].some(([k, v]) => doesMatch(v, k, map)), result === undefined)
 * @ensures one: result === undefined || (map.has(result) && doesMatch(map.get(result)!, result, map)) */
export function findKey<K, V>(map: Map<K, V>, doesMatch: (value: V, key: K, map: Map<K, V>) => boolean): K | undefined {
  let result: K | undefined = undefined;
  for (const [key, value] of map) {
    if (doesMatch(value, key, map)) {
      result = key;
      break;
    }
  }
  return result;
}
/** @ensures result === 0 */
export function reads(map: ReadonlyMap<string, bigint>): number {
  for (const [k, v] of map) if (map.get(k) !== v) return 1;
  return 0;
}
/** @ensures result === map.size */
export function size(map: ReadonlyMap<string, number>): number { const n = map.size; return n; }
/** @ensures result === map.size */
export function counted(map: ReadonlyMap<string, number>): number {
  let n = 0;
  /** @invariant n === i */
  for (const [i, [k]] of [...map].entries()) if (map.has(k)) n++;
  return n;
}
/** @ensures result.length === map.size */
export function keys<K, V>(map: ReadonlyMap<K, V>): K[] { return [...map].map(([k]) => k); }
/** @ensures result */
export function wrongEvery(map: ReadonlyMap<string, string>): boolean {
  for (const [key, value] of map) if (value === key) return false;
  return true;
}
/** @ensures result */
export function wrongZero(map: ReadonlyMap<number, number>): boolean {
  for (const [, v] of map) if (Object.is(v, -0)) return false;
  return true;
}`);
  expect(report.verified).toEqual(['some', 'findKey', 'reads', 'size', 'counted', 'keys']);
  expect(report.diagnostics.map((d) => d.counterexample?.map)).toEqual([
    '[{ key: "", value: "" }]',
    expect.stringContaining('value: -0'),
  ]);
});

test('the keys of a Map differ from each other, and its values do not', async () => {
  const report = await check(`
/** @ensures implies(map.size > 1, [...map][0]![0] !== [...map][1]![0]) */
export function keys(map: ReadonlyMap<string, string>): number { return 0; }
/** @ensures implies(map.size > 1, [...map][0]![1] !== [...map][1]![1]) */
export function wrongValues(map: ReadonlyMap<string, string>): number { return 0; }`);
  expect(report.verified).toEqual(['keys']);
});

test('get gives undefined for a missing key, and its keys follow SameValueZero', async () => {
  const report = await check(`
/** @ensures implies(!map.has(k), result === 1) */
export function nil(map: ReadonlyMap<string, number | null>, k: string): number {
  const v = map.get(k);
  return v === undefined ? 1 : v === null ? 2 : 3;
}
/** @ensures result === (map.get(k) ?? 0n) */
export function fallback(map: ReadonlyMap<string, bigint>, k: string): bigint { return map.get(k) ?? 0n; }
/** @requires map.has(k)
 * @ensures result === map.get(k) */
export function present(map: ReadonlyMap<string, bigint>, k: string): bigint { return map.get(k)!; }
/** @ensures result */
export function numbers(map: ReadonlyMap<number, string>): boolean {
  return map.get(0) === map.get(-0) && map.get(NaN) === map.get(0 / 0);
}
/** @ensures result === undefined || result === map.get(k) */
export function wrongNaN(map: ReadonlyMap<number, number>, k: number): number | undefined { return map.get(k); }
/** @ensures result === !map.has(k) */
export function wrongUndefined(map: ReadonlyMap<string, bigint | undefined>, k: string): boolean {
  return map.get(k) === undefined;
}
/** @ensures result === result */
export function wrongPresent(map: ReadonlyMap<string, bigint>, k: string): bigint { return map.get(k)!; }`);
  expect(report.verified).toEqual(['nil', 'fallback', 'present', 'numbers']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Postcondition failed',
    'Postcondition failed',
    'Map key may be missing',
  ]);
});

test('a function gets the entries that a local Map has at the call', async () => {
  const report = await check(`${get}
${every}
/** @ensures result === 1 */
export function changed(k: string): number {
  const m = new Map<string, number>();
  m.set(k, 1);
  const before = get(m, k);
  m.set(k, 5);
  return before === 1 && get(m, k) === 5 ? 1 : 0;
}
/** @ensures result === 'q' */
export function zero(): string { const m = new Map<number, string>(); m.set(0, 'q'); return get(m, -0) ?? ''; }
/** @ensures result */
export function all(): boolean {
  const m = new Map<string, string>();
  m.set('a', 'x');
  m.set('b', 'b');
  m.delete('b');
  return every(m);
}
/** @ensures implies(result, map.get('') !== '') */
export function passOn(map: ReadonlyMap<string, string>): boolean { return every(map); }
/** @ensures result */
export function wrongAll(): boolean { const m = new Map<string, string>(); m.set('b', 'b'); return every(m); }
/** @ensures result === 'x' */
export function wrongKey(): string { const m = new Map<string, string>(); m.set('a', 'x'); return get(m, 'b') ?? ''; }`);
  expect(report.verified).toEqual(['get', 'every', 'changed', 'zero', 'all', 'passOn']);
});

test('a @pure function gets a Map by the name of its parameter', async () => {
  const f = (body: string) => `/** @pure f
 * @ensures result */
export function g(a: Map<string, bigint>, b: Map<string, bigint>, f: (m: ReadonlyMap<string, bigint>) => boolean): boolean {
  ${body}
}`;
  expect((await check(f('return f(a) === f(a);'))).verified).toEqual(['g']);
  expect((await check(f('return f(a) === f(b);'))).diagnostics[0]!.message).toBe('Postcondition failed');
  for (const body of ['return f(new Map());', 'const m = new Map<string, bigint>(); return f(m);'])
    expect((await check(f(body))).diagnostics[0]!.message).toContain('Expected the name of a parameter that is a Map');
});

const map = 'map: ReadonlyMap<string, number>';
test.each([
  ['map: Map<string, number>', "map.set('a', 1); return map.size;", 'It cannot be changed or aliased'],
  ['map: Map<string, number>', 'map.clear(); return map.size;', 'It cannot be changed or aliased'],
  ['map: Map<string, number>', "return map.delete('a') ? 1 : 0;", 'It cannot be changed or aliased'],
  [map, 'const m = map; return m.size;', 'It cannot be changed or aliased'],
  [map, 'map.forEach((v) => v); return 0;', 'supports only size, has, get'],
  [map, 'for (const e of map) if (e[1] === 1) return 1; return 0;', '[key, value]'],
  [map, 'return [...map].filter(([, v]) => v > 5).map(([, v]) => v).length;', 'An entry of a Map has no name'],
  [
    map,
    'const a = [...map].slice(); const b = [...map].slice(); return Number(a[0] === b[0]);',
    'An entry of a Map has no name',
  ],
  ['map: ReadonlyMap<number[], string>', 'return 0;', 'Object keys are unsupported'],
  ['map: ReadonlyMap<string, number[]>', 'return 0;', 'must be bigint, number, boolean or string'],
  ['map?: ReadonlyMap<string, number>', "return map?.get('a')!;", 'Expected map.get(key)'],
])('refuses %s with %s', async (parameter, body, message) => {
  const report = await check(`/** @ensures result >= 0 */\nexport function f(${parameter}): number { ${body} }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]!.message).toContain(message);
});

test('refuses to read a Map by an index that the program declares', async () => {
  for (const read of ['map[0]', '(map)[0]', 'map![0]', 'map?.[0]', '[...map].concat(map as never)[0]']) {
    const report = await check(`declare global { interface ReadonlyMap<K, V> { readonly [i: number]: readonly [K, V] } }
/** @ensures result === 0 */
export function f(map: ReadonlyMap<string, number>): number { return map.size > 0 && ${read} === undefined ? 1 : 0; }`);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics).toHaveLength(1);
  }
});

test('a function inside a function reads a Map, and a call passes one', async () => {
  const report = await check(`
/** @pure doesMatch
 * @ensures result === [...map].every(([, v]) => doesMatch(v)) */
export function every(map: ReadonlyMap<string, number>, doesMatch: (value: number) => boolean): boolean {
  for (const [, value] of map) if (!doesMatch(value)) return false;
  return true;
}
/** @pure doesMatch
 * @ensures result === [...map].some(([k, v]) => doesMatch(v, k, map)) */
export function some<K, V>(map: Map<K, V>, doesMatch: (value: V, key: K, map: Map<K, V>) => boolean): boolean {
  for (const [key, value] of map) if (doesMatch(value, key, map)) return true;
  return false;
}
/** @ensures result === map.has('b') */
export function inner(map: ReadonlyMap<string, number>): boolean { let k = 'a'; const has = () => map.has(k); k = 'b'; return has(); }
/** @ensures result === [...map].every(([, v]) => v > n) */
export function passes(map: ReadonlyMap<string, number>, n: number): boolean { return every(map, (v) => v > n); }
/** @ensures result === map.has('b') */
export function wrongInner(map: ReadonlyMap<string, number>): boolean { const has = (k: string) => map.has(k); return has('a'); }
/** @ensures result === [...map].every(([, v]) => v > n) */
export function wrongPasses(map: ReadonlyMap<string, number>, n: number): boolean { return every(map, (v) => v >= n); }
/** @pure doesMatch
 * @ensures result === result */
export function passesOn<K, V>(map: Map<K, V>, doesMatch: (value: V, key: K, map: Map<K, V>) => boolean): boolean { return some(map, doesMatch); }`);
  expect(report.verified).toEqual(['every', 'some', 'inner', 'passes']);
  expect(report.diagnostics.map((d) => d.message.split('.')[0])).toEqual([
    'A call cannot pass a function for doesMatch, because its type takes an array, a Set or a Map, or returns nothing',
    'Postcondition failed',
    'Postcondition failed',
  ]);
});

test('a lemma can be about a Map', async () => {
  const lemma = (claim: string) => `/** @lemma
 * @requires map.size > 1
 * @ensures ${claim} */
function lemma(map: ReadonlyMap<string, number>): void {}
/** @requires map.size > 1
 * @ensures result */
export function f(map: ReadonlyMap<string, number>): boolean {
  /** @lemma lemma(map) */
  return ${claim};
}`;
  expect((await check(lemma('[...map][0]![0] !== [...map][1]![0]'))).verified).toEqual(['lemma', 'f']);
  expect((await check(lemma('[...map][0]![1] !== [...map][1]![1]'))).verified).toEqual([]);
});

test('refuses the methods of an array that the program declares for a Map', async () => {
  const body = (read: string) => `declare global { interface ReadonlyMap<K, V> {
  slice(a?: number, b?: number): [K, V][]; filter(f: (e: [K, V]) => boolean): [K, V][]; map<U>(f: (e: [K, V]) => U): U[];
} }
/** @ensures result === 0 */
export function f(map: ReadonlyMap<number, number>): number { ${read} }`;
  for (const read of [
    'map.slice(0)',
    'map.filter(([k]) => k > 0)',
    'map.map(([k]) => k)',
    '(map).slice(0)',
    'map!.map(([, v]) => v)',
    'map.slice(0).filter(([k]) => k > 0)',
  ])
    for (const use of [`return ${read}.length >= 0 ? 0 : 1;`, `const xs = ${read}; return xs.length >= 0 ? 0 : 1;`]) {
      const report = await check(body(use));
      expect(report.verified).toEqual([]);
      expect(report.diagnostics).toHaveLength(1);
    }
  const { diagnostics } = await check(body('return map.slice(0).length >= 0 ? 0 : 1;'));
  expect(diagnostics[0]!.message).toContain('supports only size, has, get');
});

// Each spread makes new arrays for the entries.
test.each([
  'const a = [...map][0]!; const b = [...map][0]!; return a === b;',
  "const a = [...map].find(([k]) => k === 'a'); return a === [...map].find(([k]) => k === 'a');",
  "let a = [...map].find(([k]) => k === 'a'); return a === undefined;",
  'return [...map].includes([...map][0]!);',
  'return [...map][0] === [...map][0];',
])('has no identity for an entry: %s', async (body) => {
  const report = await check(`/** @requires map.size > 0
 * @ensures result */
export function f(map: ReadonlyMap<string, number>): boolean { ${body} }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]!.message).toMatch(/Name the key and the value|gives a new array/);
});

test('a callback can read a Map', async () => {
  const report = await check(`
/** @ensures [...map].every(([k, v]) => map.has(k) && Object.is(map.get(k), v)) */
export function own(map: ReadonlyMap<string, number>): number { return 0; }
/** @ensures result === [...a].every(([k, v]) => b.get(k) === v) */
export function within<K>(a: ReadonlyMap<K, string>, b: ReadonlyMap<K, string>): boolean {
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}
/** @ensures forall(0, ids.length, (i) => result[i] === (prices.get(ids[i]) ?? 0n)) */
export function look(ids: readonly string[], prices: ReadonlyMap<string, bigint>): bigint[] {
  return ids.map((id) => prices.get(id) ?? 0n);
}
/** @requires ids.every((id) => prices.has(id)) */
export function sure(ids: readonly string[], prices: ReadonlyMap<string, bigint>): bigint[] {
  return ids.map((id) => prices.get(id)!);
}
/** @ensures [...map].every(([k, v]) => map.get(k) === v) */
export function wrongNaN(map: ReadonlyMap<string, number>): number { return 0; }
/** @ensures result === [...a].every(([k, v]) => b.get(k) === v) */
export function wrongWithin(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  for (const [k] of a) if (!b.has(k)) return false;
  return true;
}
export function wrongSure(ids: readonly string[], prices: ReadonlyMap<string, bigint>): bigint[] {
  return ids.map((id) => prices.get(id)!);
}`);
  expect(report.verified).toEqual(['own', 'within', 'look', 'sure']);
  expect(report.diagnostics.map((d) => d.message.split('.')[0])).toEqual([
    'Postcondition failed',
    'Postcondition failed',
    'Map key may be missing',
  ]);
});

test('without arrays a Map parameter has size, has and get', async () => {
  const file = write(`/** @ensures result === map.has(k) */
export function f(map: ReadonlyMap<string, string>, k: string): boolean { return map.get(k) !== undefined; }
${every}`);
  const report = await verify([file], { numericMode: 'float64' });
  expect(report.verified).toEqual(['f']);
});

test('checked exports read a Map as the array of its entries', async () => {
  const file = write(`/** @requires [...map].every(([k, v]) => v > 0 && k !== '')
 * @ensures result === map.has(k) */
export function has(map: ReadonlyMap<string, number>, k: string): boolean { return map.has(k); }
/** @requires map.has(k)
 * @ensures result === map.get(k)! */
export function get(map: ReadonlyMap<string, bigint>, k: string): bigint { return map.get(k)!; }`);
  const { outputs, diagnostics } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { has, get } = await execute(outputs[0]!.javascript);
  expect(has(new Map([['a', 1]]), 'a')).toBe(true);
  expect(get(new Map([['a', 1n]]), 'a')).toBe(1n);
  expect(() => get(new Map(), 'a')).toThrow('precondition failed');
  expect(() => has(new Map([['a', -1]]), 'a')).toThrow('precondition failed');
  expect(() => has(new Map([['a', 'b']]), 'a')).toThrow('invalid argument map');
  expect(() => has(new Map([[1, 1]]), 'a')).toThrow('invalid argument map');
  expect(() => has(new Set(['a']), 'a')).toThrow('invalid argument map');
});

test('a Set parameter shares no facts with a local Map, whatever its name is', async () => {
  // The verifier numbers the names that it makes, and one of these was the name of the keys of `m`.
  const names = Array.from({ length: 10 }, (_, i) => `at${i}`);
  const report = await check(`
/** @ensures result === m.get(k) */
export function get(m: ReadonlyMap<string, string>, k: string): string | undefined { return m.get(k); }
${names
  .map(
    (name) => `/** @requires ${name}.has('b')
 * @ensures result === 1 */
export function wrong_${name}(${name}: ReadonlySet<string>): number {
  const m = new Map<string, string>();
  const v = get(m, 'b');
  return 2;
}`,
  )
  .join('\n')}`);
  expect(report.diagnostics.map((d) => d.message)).toEqual(
    names.map(() => expect.stringContaining('Postcondition failed')),
  );
}, 60_000);

test.each(['mixed', 'float64'] as const)('Map reads share missing-key behavior in %s mode', async (numericMode) => {
  const file = write(`/** @requires k !== ''
 * @ensures result === k */
export function key(k: string): string { return k; }
/** @requires k !== ''
 * @requires m.has(k)
 * @ensures result === m.get(k)! */
export function present(m: ReadonlyMap<string, bigint>, k: string): bigint {
  return m.get(key(k)) ?? (1n / 0n);
}
/** @requires !m.has(k)
 * @ensures result === 7n */
export function absent(m: ReadonlyMap<string, bigint>, k: string): bigint {
  return m.get(k) ?? 7n;
}
/** @ensures result */
export function local(k: string): boolean {
  const m = new Map<string, bigint | null>();
  m.set(k, null);
  return m.has(k) && m.get(k) === null && (m.get(k) ?? 7n) === 7n;
}
/** @requires !m.has(k) */
export function missing(m: ReadonlyMap<string, bigint>, k: string): bigint {
  return m.get(k)!;
}`);
  const goals = new Set<number>();
  const report = await verify([file], {
    numericMode,
    onQuery: ({ functionName, message, goal }) => {
      if (functionName === 'present' && message === 'Precondition failed calling key') goals.add(goal);
    },
  });
  expect(goals.size).toBe(1);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Map key may be missing']);
  expect(report.verified).toEqual(['key', 'present', 'absent', 'local']);
});

test.each<[string, string, string]>([
  ['type Counts = ReadonlyMap<string, number>;', 'Counts', 'counts.get(name) ?? 0'],
  ['type Own = (ReadonlyMap<string, number>);\ntype Counts = Own;', 'Counts', 'counts.get(name) ?? 0'],
  ['type Counts = Map<string, number>;', 'Counts', 'counts.get(name) ?? 0'],
  ['type Counts = ReadonlyMap<string, number>;', '{ readonly by: Counts }', 'counts.by.get(name) ?? 0'],
  ['type Counts = ReadonlyMap<string, number>;', 'Counts | undefined', 'counts?.get(name) ?? 0'],
  ['type Names = ReadonlySet<string>;', 'Names', 'counts.has(name) ? 1 : 0'],
])('an alias names a Map or a Set: %s %s', async (alias, type, value) => {
  const has = type.startsWith('{')
    ? 'counts.by.has(name)'
    : type.includes('|')
      ? '(counts !== undefined && counts.has(name))'
      : 'counts.has(name)';
  const source = (claim: string) =>
    `${alias}\n/** @ensures ${claim} */\nexport function countOf(counts: ${type}, name: string): number { return ${value}; }`;
  const good = await check(source(`${has} || result === 0`));
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toEqual(['countOf']);
  const wrong = await check(source(`!${has} || result === 0`));
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

test('an alias of a Map hides neither a change nor the range of the values', async () => {
  const report = await check(`import type { int, uint8 } from '@verifyscript/core';
type Counts = Map<string, number>;
type Bytes = ReadonlyMap<string, uint8>;
/** @trusted
 * @ensures true */
export function fill(counts: Counts): void { counts.set('a', 1); }
/** @ensures result <= 255 */
export function byte(bytes: Bytes, name: string): number { return bytes.get(name) ?? 0; }
/** @ensures true */
export function wide(counts: ReadonlyMap<string, int>): number { return byte(counts, 'a'); }`);
  expect(report.verified).toEqual(['byte']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringContaining('it can change the Map counts'),
    expect.stringContaining('Precondition failed calling byte'),
  ]);
});

test('lookup and membership of a readonly set in a map', async () => {
  const code = `/** @ensures missing: tables.has(key) || !result
 * @ensures result === (tables.get(key)?.has(name) === true) */
export const hasName = (tables: ReadonlyMap<string, ReadonlySet<string>>, key: string, name: string) =>
  tables.get(key)?.has(name) === true;`;
  expect(await check(code)).toMatchObject({ verified: ['hasName'], diagnostics: [] });
  for (const wrong of ['tables.has(key) || result', '!tables.has(key) || result', '!result']) {
    expect((await check(code.replace('tables.has(key) || !result', wrong))).diagnostics).toMatchObject([
      { clause: 'missing', message: 'Postcondition failed', counterexample: expect.any(Object) },
    ]);
  }
});
test('a sole mutable map parameter has its updated entries at exit', async () => {
  const code = `/** @ensures set: map.has(key) */
export const addCount = (map: Map<string, number>, key: string) => {
  map.set(key, (map.get(key) ?? 0) + 1);
};`;
  expect(await check(code)).toMatchObject({ verified: ['addCount'], diagnostics: [] });
  for (const wrong of [
    code.replace('set: map.has', 'set: !map.has'),
    code.replace('  map.set', '  if(!key) return; map.set'),
  ]) {
    expect((await check(wrong)).diagnostics).toMatchObject([
      { clause: 'set', message: 'Postcondition failed', counterexample: expect.any(Object) },
    ]);
  }
  const caller =
    code +
    `
/** @ensures result === 0 */
export function caller(key:string):number {
  const values = new Map<string,number>();
  addCount(values,key);
  return values.size;
}`;
  expect((await check(caller)).diagnostics[0]?.message).toContain('change a Map parameter');
  const aliased = code.replace('key: string', 'key: string, other: ReadonlyMap<string, number>');
  expect((await check(aliased)).diagnostics[0]?.message).toContain('cannot be changed or aliased');
});
test.each(['Map', 'ReadonlyMap'])('%s with a union of string values keeps its return invariant', async (kind) => {
  const source = `type Color = 'red' | 'green';
/** @ensures missing: implies(!colors.has(id), result === undefined) */
export function colorOf(colors: ${kind}<string, Color>, id: string): Color | undefined {
  const color = colors.get(id);
  if (color !== undefined) return color;
  return undefined;
}`;
  expect(await check(source)).toMatchObject({ verified: ['colorOf'], diagnostics: [] });
  expect((await check(source.replace('result === undefined', 'result !== undefined'))).diagnostics).toMatchObject([
    { line: 2, clause: 'missing', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  const wider = `${source}
  /** @ensures true */
  export function read(id: string): string | undefined {
    const colors = new Map<string, Color>();
    colors.set(id, 'blue' as Color);
    return colorOf(colors, id);
  }`;
  expect((await check(wider)).diagnostics[0]?.message).toContain(
    'The value can be something other than "green" or "red"',
  );
  expect((await check(wider.replace("'blue' as Color", "'red'"))).diagnostics).toEqual([]);
});
test.each([
  [
    '<T>(values: ReadonlySet<T>): Set<T>',
    'const out = new Set<T>(); for(const key of values) out.add(key); return out;',
  ],
  [
    '<K>(values: ReadonlyMap<K, number>): Map<K, number>',
    'const out = new Map<K, number>(); for (const [k, v] of values) out.set(k, v); return out;',
  ],
])('copy unconstrained keys %s', async (signature, body) => {
  const code = `/** @ensures empty: values.size > 0 || result.size === 0 */
export function copy${signature} { ${body} }`;
  expect(await check(code)).toMatchObject({ verified: ['copy'], diagnostics: [] });
  expect((await check(code.replace('===', '!=='))).diagnostics).toMatchObject([
    { clause: 'empty', message: expect.stringMatching(/^Postcondition failed/), counterexample: expect.any(Object) },
  ]);
});

test('a readonly map with any keys and values still has a size', async () => {
  const code = `/** @ensures length: result === values.size */
export function size(values: ReadonlyMap<any, any>): number { return values.size; }`;
  expect(await check(code)).toMatchObject({ verified: ['size'], diagnostics: [] });
  expect((await check(code.replace('===', '!=='))).diagnostics).toMatchObject([
    { clause: 'length', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});
