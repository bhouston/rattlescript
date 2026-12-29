import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-iterate-collections-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
function write(source: string) {
  const file = join(dir, `visits${count++}.ts`);
  writeFileSync(file, source);
  return file;
}
const execute = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));

/** The functions that are proved, and what a run in Node returns for each function. */
async function check(source: string, args: Record<string, unknown[]> = {}) {
  const file = write(source);
  const report = await verify([file]);
  const code = await execute(ts.transpile(source, { target: ts.ScriptTarget.ESNext }));
  const results = Object.fromEntries(
    Object.keys(code).map((name) => [name, code[name](...(args[name] ?? []))]),
  ) as Record<string, unknown>;
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message), results };
}

test('for...of over a local Set visits each value once', async () => {
  const { verified, results } = await check(`
/** @ensures result === 0 */
export function present(): number {
  const s = new Set<number>(); s.add(1); s.add(2); s.add(1);
  for (const x of s) if (!s.has(x)) return 1;
  return 0;
}
/** @ensures result === 0 */
export function wrongValue(): number {
  const s = new Set<number>(); s.add(1); s.add(2);
  for (const x of s) if (x !== 1) return 1;
  return 0;
}
/** @ensures result === 2 */
export function counted(): number {
  const s = new Set<number>(); s.add(1); s.add(2); s.add(1);
  let n = 0;
  /** @invariant n === i */
  for (const [i, x] of [...s].entries()) n = n + 1;
  return n;
}
/** @ensures result === 3 */
export function wrongCount(): number {
  const s = new Set<number>(); s.add(1); s.add(2); s.add(1);
  let n = 0;
  /** @invariant n === i */
  for (const [i, x] of [...s].entries()) n = n + 1;
  return n;
}
/** @ensures result >= 0n */
export function sum(): bigint {
  const s = new Set<bigint>(); s.add(3n); s.add(4n);
  let total = 0n;
  /** @invariant total >= 0n */
  for (const x of s.values()) if (x > 0n) total = total + x;
  return total;
}
/** @ensures result === 0n */
export function wrongSum(): bigint {
  const s = new Set<bigint>(); s.add(3n); s.add(4n);
  let total = 0n;
  /** @invariant total >= 0n */
  for (const x of s.values()) if (x > 0n) total = total + x;
  return total;
}`);
  expect(results).toEqual({ present: 0, wrongValue: 1, counted: 2, wrongCount: 2, sum: 7n, wrongSum: 7n });
  expect(verified).toEqual(['present', 'counted', 'sum']);
}, 120_000);

test('for...of over a local Map visits its entries, keys and values', async () => {
  const fill = "const m = new Map<string, bigint>(); m.set('a', 1n); m.set('b', 2n); m.set('a', 5n);";
  const { verified, results } = await check(`
/** @ensures result === 0 */
export function entries(): number {
  ${fill}
  for (const [k, v] of m) if (m.get(k) !== v) return 1;
  return 0;
}
/** @ensures result === 0 */
export function wrongEntries(): number {
  ${fill}
  for (const [k, v] of m.entries()) if (v === 5n) return 1;
  return 0;
}
/** @ensures result === 0 */
export function keys(): number {
  ${fill}
  for (const k of m.keys()) if (k !== 'a' && k !== 'b') return 1;
  return 0;
}
/** @ensures result === 0 */
export function wrongKeys(): number {
  ${fill}
  for (const k of m.keys()) if (k !== 'a') return 1;
  return 0;
}
/** @ensures result === 0 */
export function values(): number {
  ${fill}
  for (const v of m.values()) if (v < 2n) return 1;
  return 0;
}
/** @ensures result === 0 */
export function wrongValues(): number {
  ${fill}
  for (const v of m.values()) if (v < 3n) return 1;
  return 0;
}`);
  expect(results).toEqual({ entries: 0, wrongEntries: 1, keys: 0, wrongKeys: 1, values: 0, wrongValues: 1 });
  expect(verified).toEqual(['entries', 'keys', 'values']);
}, 120_000);

test('a copy keeps the values from before a change', async () => {
  const { verified, results } = await check(`
/** @ensures result === 0 */
export function emptied(): number {
  const s = new Set<string>(); s.add('a'); s.add('b');
  const copy = [...s];
  for (const x of copy) s.delete(x);
  return s.has('a') ? 0 : 0;
}
/** @ensures result === 2 */
export function before(): number {
  const s = new Set<string>(); s.add('a'); s.add('b');
  const copy = [...s];
  s.clear();
  return copy.length;
}
/** @ensures result === 0 */
export function wrongBefore(): number {
  const s = new Set<string>(); s.add('a'); s.add('b');
  const copy = [...s];
  s.clear();
  return copy.length;
}
/** @ensures result === true */
export function twice(): boolean {
  const s = new Set<string>(); s.add('a'); s.add('b');
  const one = [...s];
  const two = [...s];
  return one[0] === two[0];
}
/** @ensures result === true */
export function wrongOrder(): boolean {
  const s = new Set<string>(); s.add('a'); s.add('b');
  const one = [...s];
  s.delete('a');
  s.add('a');
  const two = [...s];
  return one[0] === two[0];
}
/** @ensures result === 'a' */
export function unknownOrder(): string {
  const m = new Map<string, bigint>(); m.set('a', 1n); m.set('b', 2n);
  const ks = [...m.keys()];
  return ks[0]!;
}`);
  expect(results).toEqual({
    emptied: 0,
    before: 2,
    wrongBefore: 2,
    twice: true,
    wrongOrder: false,
    unknownOrder: 'a',
  });
  expect(verified).toEqual(['emptied', 'before', 'twice']);
}, 120_000);

test('keys, values and entries of a parameter follow the order of the parameter', async () => {
  const m = new Map([
    ['a', 1n],
    ['b', 1n],
  ]);
  const { verified, results } = await check(
    `
/** @ensures result === [...m.values()].some((v) => v === 2n) */
export function some(m: ReadonlyMap<string, bigint>): boolean {
  for (const v of m.values()) if (v === 2n) return true;
  return false;
}
/** @ensures result === [...m.values()].some((v) => v === 2n) */
export function wrongSome(m: ReadonlyMap<string, bigint>): boolean {
  for (const v of m.values()) if (v === 1n) return true;
  return false;
}
/** @ensures result.length === m.size
 * @ensures result.every((k) => m.has(k)) */
export function keys(m: ReadonlyMap<string, bigint>): string[] { return [...m.keys()]; }
/** @ensures result === 0 */
export function entries(m: ReadonlyMap<string, bigint>): number {
  for (const [k, v] of m.entries()) if (m.get(k) !== v) return 1;
  return 0;
}
/** @ensures result === 0 */
export function wrongEntries(m: ReadonlyMap<string, bigint>): number {
  for (const [k, v] of m.entries()) if (k === 'b') return 1;
  return 0;
}
/** @ensures result === [...s].includes('a') */
export function includes(s: ReadonlySet<string>): boolean {
  for (const x of s.values()) if (x === 'a') return true;
  return false;
}
/** @ensures result === [...s].includes('a') */
export function wrongIncludes(s: ReadonlySet<string>): boolean {
  for (const x of s.keys()) if (x === 'b') return true;
  return false;
}`,
    {
      some: [m],
      wrongSome: [m],
      keys: [m],
      entries: [m],
      wrongEntries: [m],
      includes: [new Set(['b'])],
      wrongIncludes: [new Set(['b'])],
    },
  );
  expect(results).toEqual({
    some: false,
    wrongSome: true,
    keys: ['a', 'b'],
    entries: 0,
    wrongEntries: 1,
    includes: false,
    wrongIncludes: true,
  });
  expect(verified).toEqual(['some', 'keys', 'entries', 'includes']);
}, 120_000);

test('a local Set and the keys of a local Map hold 0 for -0, and a value of a Map can be -0', async () => {
  const f = (name: string, code: string) => `/** @ensures result === 0 */
export function ${name}(): number { ${code} return 0; }
`;
  const set = 'const s = new Set<number>(); s.add(-0); s.add(2);';
  const map = 'const m = new Map<number, number>(); m.set(-0, -0);';
  const { verified, results } = await check(
    f('loop', `${set} for (const x of s) if (Object.is(x, -0)) return 1;`) +
      f('wrongLoop', `${set} for (const x of s) if (Object.is(x, 0)) return 1;`) +
      f('copy', `${set} const copy = [...s]; for (const x of copy) if (Object.is(x, -0)) return 1;`) +
      f('keys', `${map} for (const k of m.keys()) if (Object.is(k, -0)) return 1;`) +
      f('wrongValues', `${map} for (const v of m.values()) if (Object.is(v, -0)) return 1;`),
  );
  expect(results).toEqual({ loop: 0, wrongLoop: 1, copy: 0, keys: 0, wrongValues: 1 });
  expect(verified).toEqual(['loop', 'copy', 'keys']);
}, 60_000);

test('break leaves values that were not visited', async () => {
  const { verified, results } = await check(`
/** @ensures result === 2 */
export function wrongAll(): number {
  const s = new Set<number>(); s.add(1); s.add(2);
  let n = 0;
  /** @invariant n === i */
  for (const [i, x] of [...s].entries()) { if (n === 1) break; n = n + 1; }
  return n;
}
/** @ensures result <= 2 */
export function some(): number {
  const s = new Set<number>(); s.add(1); s.add(2);
  let n = 0;
  /** @invariant n === i */
  for (const [i, x] of [...s].entries()) { if (n === 1) break; n = n + 1; }
  return n;
}`);
  expect(results).toEqual({ wrongAll: 1, some: 1 });
  expect(verified).toEqual(['some']);
}, 120_000);

const set = 'const s = new Set<number>(); s.add(1);';
const map = "const m = new Map<string, number>(); m.set('a', 1);";
const changes = 'while it visits it. Visit a copy, as in const copy = ';
test.each([
  [`${set} for (const x of s) s.add(x + 1); return 0;`, `The loop changes s ${changes}[...s]`],
  [`${set} for (const x of s) s.delete(x); return 0;`, `The loop changes s ${changes}[...s]`],
  [`${set} for (const x of s.values()) { if (x === 1) s.clear(); } return 0;`, `The loop changes s ${changes}[...s]`],
  [
    `${set} for (const x of s) for (const y of [1, 2].map((z) => z)) s.add(y); return 0;`,
    `The loop changes s ${changes}[...s]`,
  ],
  [`${map} for (const [k, v] of m) m.set(k, v); return 0;`, `The loop changes m ${changes}[...m.keys()]`],
  [`${set} const t = s; for (const x of s) t.add(x); return 0;`, 'It cannot be aliased'],
  [`${set} s.forEach((x) => x); return 0;`, 'Visit a local Set with for (const x of set)'],
  [`${map} m.forEach((v) => v); return 0;`, 'Visit a local Map with for (const [key, value] of map)'],
  [`${map} const es = [...m]; return es.length;`, 'An entry of a Map has no name'],
  [`${map} for (const e of m) if (e[1] === 1) return 1; return 0;`, '[key, value]'],
])('refuses %s', async (body, message) => {
  const report = await verify([write(`/** @ensures result >= 0 */\nexport function f(): number { ${body} }`)]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test('a loop over a parameter cannot wait, and one over a local can', async () => {
  const report = await verify([
    write(`
/** @ensures result === 0 */
export async function local(p: Promise<number>): Promise<number> {
  const s = new Set<number>(); s.add(1);
  for (const x of s) { await p; if (!s.has(x)) return 1; }
  return 0;
}
/** @ensures result === 0 */
export async function parameter(s: ReadonlySet<number>, p: Promise<number>): Promise<number> {
  for (const x of s) { await p; if (!s.has(x)) return 1; }
  return 0;
}`),
  ]);
  expect(report.verified).toEqual(['local']);
  expect(report.diagnostics[0]!.message).toContain('Other code can change s while this loop waits');
}, 60_000);
