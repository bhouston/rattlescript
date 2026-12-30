import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-nullable-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fixture(name: string, source: string) {
  const path = join(dir, name);
  writeFileSync(path, source);
  return path;
}

const pack = fixture(
  'tree.d.ts',
  `interface Tree {
  readonly kind: NonNegativeInteger;
  readonly parent: Tree | null;
  readonly root: Tree;
  readonly text: string | null;
  readonly size: FiniteNumber | null;
  readonly on: boolean | null;
  /** @range 1 5 */
  readonly rank: uint8 | null;
  readonly length: NonNegativeInteger;
  readonly [i: number]: uint8;
  /**
   * @requires n <= this.kind
   * @requires step === undefined || step > 0
   * @ensures result <= n
   * @ensures step !== undefined || result === n
   */
  take(n: NonNegativeInteger, step?: uint32): NonNegativeInteger;
  /** @requires true */
  poke(n?: int): void;
  /** @ensures result >= least */
  careless(least?: int): int;
}`,
);

// Each function of the source, with its messages. A function without messages is verified.
async function outcomes(name: string, source: string) {
  const file = fixture(name, source);
  const report = await verify([pack, file]);
  const lines = source.split('\n');
  const found = lines.flatMap((line, i) => {
    const fn = /function (\w+)/.exec(line)?.[1];
    if (!fn) return [];
    const messages = report.diagnostics.filter((d) => d.line === i + 1).map((d) => d.message);
    expect(report.verified.includes(fn), fn + ': ' + messages.join()).toBe(!messages.length);
    return [[fn, messages.join('; ')]];
  });
  return Object.fromEntries(found) as Record<string, string>;
}

test('a value that can be null is usable after a comparison with null', async () => {
  const found = await outcomes(
    'good.vts',
    `
export function test(t: Tree): int ensures t.parent === null || result === t.parent.kind; { return t.parent === null ? 0 : t.parent.kind; }
export function alias(t: Tree): int ensures result >= 0; { const p = t.parent; if (p === null) return 0; const q = p.parent; if (q === null) return p.kind; return q.kind; }
export function known(t: Tree): int requires t.parent !== null; ensures result === t.parent!.length; { return t.parent!.length; }
export function fallback(t: Tree): string ensures t.text !== null || result === ""; { return t.text ?? ""; }
export function text(t: Tree): int { const s = t.text; if (s === null) return 0; return s.length; }
export function size(t: Tree): float64 ensures Number.isFinite(result); { const s = t.size; if (s !== null) { return s; } return 0.5; }
export function rank(t: Tree): int ensures result <= 5; { const s = t.rank; return s === null ? 0 : s; }
export function chain(t: Tree): boolean ensures !result || t.parent !== null; { return t.parent !== null && t.parent.parent === null; }
export function flipped(t: Tree): int { if (null === t.parent) return 0; return t.parent.kind; }
export function element(t: Tree): int { if (t.parent !== null && t.parent.length > 2) return t.parent[1]; return 0; }
export function call(t: Tree): int ensures result <= t.kind; { if (t.parent === null || t.parent.kind > t.kind) return 0; return t.parent.take(t.parent.kind); }
export function truthy(t: Tree): boolean ensures result === (t.parent !== null); { return t.parent ? true : false; }
export function flag(t: Tree): boolean ensures result; { return t.on === null || t.on === true || t.on === false; }
export function shadow(t: Tree): int ensures result === 1; { const s = t.text; if (s === null) return 1; { const s = 1; return s; } }
`,
  );
  expect(Object.values(found).filter(Boolean)).toEqual([]);
  expect(Object.keys(found)).toHaveLength(14);
});

test('a value that can be null is rejected without a test', async () => {
  const post = 'Postcondition failed';
  const parent = 't.parent can be null';
  const whole = 'Whole library objects cannot be used as values';
  const cases: [source: string, message: string][] = [
    ['(t: Tree): boolean ensures result; { return t.parent === null; }', post],
    ['(t: Tree): boolean ensures result; { return t.parent !== null; }', post],
    // Two objects have independent fields, also if they are the same object.
    ['(a: Tree, b: Tree): boolean ensures result; { return (a.parent === null) === (b.parent === null); }', post],
    ['(a: Tree, b: Tree): boolean ensures result; { return (a.text === null) !== (b.text === null); }', post],
    ['(t: Tree): int { return t.parent!.kind; }', parent],
    ['(t: Tree): int { const q = t.parent!.root; return 0; }', parent],
    ['(t: Tree): int { const q = t.parent!.text; return 0; }', parent],
    ['(t: Tree): int { return t.parent![0]; }', parent],
    ['(t: Tree): int { t.parent!.poke(); return 0; }', parent],
    ['(t: Tree): boolean { return t.parent!.parent === null; }', parent],
    ['(t: Tree): boolean { return t.parent!.text === null; }', parent],
    ['(t: Tree): string { return t.parent!.text ?? ""; }', parent],
    ['(t: Tree): int ensures t.parent!.kind >= 0; { return 0; }', parent],
    ['(t: Tree): int { return t.text!.length; }', 't.text can be null'],
    ['(t: Tree): float64 { return t.size!; }', 't.size can be null'],
    ['(t: Tree): int { const s = t.text!; return s.length; }', 't.text can be null'],
    ['(t: Tree): boolean { return t.parent === t.root; }', whole + '. Compare this one with null'],
    ['(t: Tree): boolean ensures result; { return t.parent ? true : false; }', post],
    ['(t: Tree): boolean { const p = t.root; return p === t.root; }', whole],
  ];
  const found = await outcomes('bad.vts', cases.map(([code], i) => `function f${i}${code}`).join('\n'));
  expect(Object.values(found)).toEqual(cases.map(([, message]) => message));
});

test('an argument can be omitted only if it is optional, and its clauses say so', async () => {
  const found = await outcomes(
    'optional.vts',
    `
export function without(t: Tree): int ensures result === t.kind; { return t.take(t.kind); }
export function given(t: Tree): int ensures result <= t.kind; { t.poke(); t.poke(3); return t.take(t.kind, 2); }
function equal(t: Tree): int ensures result === t.kind; { return t.take(t.kind, 2); }
function zero(t: Tree): int { return t.take(t.kind, 0); }
function negative(t: Tree): int { return t.take(t.kind, -1); }
export function least(t: Tree): int ensures result >= 4; { return t.careless(4); }
`,
  );
  expect(found).toEqual({
    without: '',
    given: '',
    equal: 'Postcondition failed',
    zero: 'Precondition failed calling Tree.take',
    negative: 'Precondition failed calling Tree.take',
    least: '',
  });
  // The clause itself is wrong, so the error is in the pack.
  const careless = fixture('careless.vts', 'function f(t: Tree): int { return t.careless(); }');
  expect(await verify([pack, careless])).toMatchObject({
    verified: [],
    diagnostics: [{ file: pack, message: 'least can be undefined' }],
  });
  for (const code of ['t.take()', 't.take(1, 1, 1)', 't.take(1, undefined)']) {
    const file = fixture('arity.vts', `function f(t: Tree): int { return ${code}; }`);
    const { verified, diagnostics } = await verify([pack, file]);
    expect(verified).toEqual([]);
    expect(diagnostics.length, code).toBeGreaterThan(0);
  }
});

test('the emitted code reads the real values', async () => {
  const file = fixture(
    'run.vts',
    `export function depth(t: Tree): int
      ensures 0 <= result && result <= 2;
    { const p = t.parent; if (p === null) return 0; const q = p.parent; return q === null ? 1 : 2; }
    export function label(t: Tree): string { const s = t.text; return s ?? "none"; }`,
  );
  const { outputs, diagnostics } = await compile([pack, file], {});
  expect(diagnostics).toEqual([]);
  const { depth, label } = await import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  const root = { parent: null };
  expect([root, { parent: root }, { parent: { parent: root } }].map(depth)).toEqual([0, 1, 2]);
  expect([{ text: null }, { text: '' }].map(label)).toEqual(['none', '']);
});
