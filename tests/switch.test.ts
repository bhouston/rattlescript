import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-switch-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function fixture(text: string) {
  const file = join(dir, `case${count++}.ts`);
  writeFileSync(file, text);
  return file;
}
async function check(text: string) {
  const { verified, diagnostics } = await verify([fixture(text)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const types = `
type Dir = 'up' | 'down' | 'left';
const LEFT = 'left';
`;

test.each([
  // An exhaustive switch needs no return after it.
  [
    '(d: Dir): number',
    "switch (d) { case 'up': return 1; case 'down': return 2; case LEFT: return 3; }",
    "d === 'up' ? 1 : d === 'down' ? 2 : 3",
  ],
  [
    '(n: number): number',
    'let r = 0; switch (n) { case 1: case 2: r = 10; break; case 3: r = 30; } return r;',
    'n === 1 || n === 2 ? 10 : n === 3 ? 30 : 0',
  ],
  // The default can be anywhere, and a clause without a break goes on to the next.
  [
    '(n: number): number',
    'let r = 0; switch (n) { case 1: r += 100; default: r += 10; case 3: r += 1; } return r;',
    'n === 1 ? 111 : n === 3 ? 1 : 11',
  ],
  // The comparison is ===.
  [
    '(n: number): number',
    'switch (n) { case NaN: return 9; case 0: return 1; default: return 2; }',
    'Object.is(n, 0) || Object.is(n, -0) ? 1 : 2',
  ],
  [
    '(n: bigint): number',
    'switch (n) { case -1n: return 1; case 2n * 4n: return 2; } return 3;',
    'n === -1n ? 1 : n === 8n ? 2 : 3',
  ],
  ['(n: bigint): number', 'switch (n > 0n) { case true: return 1; case false: return 2; }', 'n > 0n ? 1 : 2'],
  [
    '(d?: Dir | null): number',
    "switch (d) { case null: case undefined: return 0; case 'up': return 1; default: return 2; }",
    "d == null ? 0 : d === 'up' ? 1 : 2",
  ],
  [
    '(x: unknown): number',
    "switch (x) { case 'a': return x.length; case 1: return x + 1; default: return 0; }",
    "x === 'a' ? 1 : x === 1 ? 2 : 0",
  ],
  [
    '(x: unknown): number',
    "switch (typeof x) { case 'number': return Number.isNaN(x) ? 1 : 2; case 'string': return 3; default: return 0; }",
    "typeof x === 'number' ? (Number.isNaN(x) ? 1 : 2) : typeof x === 'string' ? 3 : 0",
  ],
  // The first of two equal cases counts.
  ['(n: number): number', 'switch (n) { case 5: return 2; case 5: return 9; } return 3;', 'n === 5 ? 2 : 3'],
  // The value is the one before the clauses.
  [
    '(n: number): number',
    'switch (n) { case 1: n = 2; break; case 2: n = 3; } return n;',
    'n === 1 ? 2 : n === 2 ? 3 : n',
  ],
  ['(n: number): number', 'let k = n; switch (k) { case 1: { const n = 5; k = n; } } return k;', 'n === 1 ? 5 : n'],
  // The ways out of a clause.
  [
    '(n: number): number',
    'let r = 0; try { switch (n) { case 1: throw new Error("x"); default: r = 2; } } catch { r = 1; } return r;',
    'n === 1 ? 1 : 2',
  ],
  [
    '(n: number): number',
    'let r = 0; switch (n) { case 1: try { break; } finally { r = 3; } default: r = 2; } return r;',
    'n === 1 ? 3 : 2',
  ],
  [
    '(n: number): number',
    'let r = 0; switch (n) { case 1: switch (r) { case 0: r = 1; break; } r += 5; break; case 2: r = 9; } return r;',
    'n === 1 ? 6 : n === 2 ? 9 : 0',
  ],
  ['(n: number): number', 'switch (n) { default: } return n; switch (n) {}', 'n'],
])('the clauses of f%s { %s }', async (signature, body, value) => {
  const name = /\w+/.exec(signature)![0];
  const parameter = `${name}${signature.includes('?') ? '?' : ''}`;
  const text = (given: string) => `${types}
/** @ensures ${given} */
export function f${signature} { ${body} }`;
  expect(parameter).toContain(name);
  expect(await check(text(`Object.is(result, ${value})`))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(text(`!Object.is(result, ${value})`))).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
});

test('jumps in a loop', async () => {
  // `break` leaves the switch, and `continue` goes on with the loop.
  const loop = (condition: string) => `
/** @ensures ${condition} */
export function f(xs: readonly number[]): number {
  let seen = 0;
  /** @invariant i >= 0 && i <= xs.length && seen >= 0 && seen <= 1 */
  for (let i = 0; i < xs.length; i++) {
    switch (xs[i]) {
      case 1: continue;
      case 2: break;
      case 3: for (let k = 0; k < 2; k++) { if (k === 0) break; } return -1;
      default: return -2;
    }
    seen = 1;
  }
  return seen;
}`;
  expect(await check(loop('result >= -2 && result <= 1'))).toEqual({
    verified: ['f'],
    messages: [],
  });
  const zero = await check(loop('result >= -2 && result <= 0'));
  expect(zero.verified).toEqual([]);
  expect(zero.messages.join()).toContain('Postcondition failed');
  // Every element is visited, because neither jump ends the loop.
  const every = (jump: string) => `
/** @ensures result === xs.every((x) => x !== 3) */
export function f(xs: readonly number[]): boolean {
  for (let i = 0; i < xs.length; i++) { switch (xs[i]) { case 3: return false; case 1: ${jump} } }
  return true;
}`;
  for (const jump of ['break;', 'continue;']) expect((await check(every(jump))).verified).toEqual(['f']);
});

const cast = 'The checker cannot prove that the value has this type';
const constant = 'A case needs a constant, such as a literal. Use if and else for other conditions';
test.each([
  ['(n: number, m: number): number', 'switch (n) { case m: return 1; default: return 0; }', constant],
  ['(n: number): number', 'switch (true) { case n > 0: return 1; default: return 0; }', constant],
  ['(n: number): number', 'switch (n) { case 1: var y = 2; return y; } return 0;', 'Put it directly in a block'],
  // The clauses share one scope, so this write is an error in JavaScript, and does not reach the outer variable.
  [
    '(n: number): number',
    'let y = 0; switch (n) { case 1: let y = 1; break; case 2: y = 2; } return y;',
    'Assignment only supported for let locals and parameters',
  ],
  // The type says that nothing else is possible, but the proof does not rely on it.
  [
    '(m: ReadonlyMap<string, 0 | 1>): number',
    "switch (m.get('a') ?? 0) { case 0: return 1; case 1: return 2; }",
    'return',
  ],
  [
    '(d: string): number',
    "if (isDir(d)) { switch (d) { case 'up': return 1; case 'down': return 2; } } return 3;",
    cast,
  ],
])('rejects f%s { %s }', async (signature, body, message) => {
  const { verified, messages } = await check(`${types}
function isDir(x: string): x is 'up' | 'down' { return true; }
export function f${signature} { ${body} }`);
  expect(verified).not.toContain('f');
  expect(messages.join()).toContain(message);
});

// Random switches. The contract lists the result that JavaScript gives for each input, so every rule of a switch counts.
function generate(seed: number) {
  let state = seed;
  const next = (n: number) => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    return Math.floor(((state ^ (state >>> 13)) >>> 0) % n);
  };
  const [type, labels, inputs] = [
    ['number', ['0', '1', '-0', 'NaN', '2.5'], [0, -0, 1, NaN, 2.5, 7]] as const,
    ['string', ["'a'", "'b'", "''"], ['a', 'b', '', 'c']] as const,
    ['bigint', ['0n', '1n', '-1n', '2n'], [0n, 1n, -1n, 2n, 5n]] as const,
    ['boolean', ['true', 'false'], [true, false]] as const,
  ][next(4)]!;
  let bit = 1n;
  const add = () => `r += ${(bit *= 2n)}n;`;
  const statement = (depth: number): string =>
    [
      add,
      add,
      add,
      () => 'break;',
      () => `if (b) { ${add()} break; }`,
      () => `if (!b) return r + 1n;`,
      () => `try { ${add()} if (b) break; } finally { ${add()} }`,
      () => (depth ? inner(depth - 1) : add()),
    ][next(8)]!();
  // Each inner switch reads a copy, because TypeScript rejects a case that it has narrowed away.
  let copies = '';
  const inner = (depth: number): string => {
    let value = 'x';
    if (!depth) {
      value = `x${copies.length}`;
      copies += `const ${value} = x; `;
    }
    const clauses = Array.from({ length: 1 + next(4) }, () => `case ${labels[next(labels.length)]}:`);
    if (next(3)) clauses.splice(next(clauses.length + 1), 0, 'default:');
    const bodies = clauses.map(
      (clause) => `${clause} ${Array.from({ length: next(3) }, () => statement(depth)).join(' ')}`,
    );
    return `switch (${value}) { ${bodies.join(' ')} }`;
  };
  const outer = inner(1);
  return { type, inputs, body: `let r = 0n; ${copies}${outer} ${add()} return r;` };
}

// SWITCH_PROGRAMS=2000 checks more of them.
const programs = Number(process.env.SWITCH_PROGRAMS ?? 60);
test(`agrees with JavaScript on ${programs} random switches`, { timeout: 60_000 + programs * 500 }, async () => {
  const text = Array.from({ length: programs }, (_, i) => {
    const { type, inputs, body } = generate(i + 1);
    // oxlint-disable-next-line no-new-func
    const f = new Function('x', 'b', body) as (x: unknown, b: boolean) => bigint;
    const literal = (x: unknown) =>
      typeof x === 'string' ? `'${x}'` : Object.is(x, -0) ? '-0' : `${String(x)}${type === 'bigint' ? 'n' : ''}`;
    const table = (wrong: number) =>
      inputs
        .flatMap((x) => [true, false].map((b) => [x, b] as const))
        .map(
          ([x, b], at) =>
            `(!(${type === 'number' ? `Object.is(x, ${literal(x)})` : `x === ${literal(x)}`} && b === ${b}) || result === ${f(x, b) + (at === wrong ? 1n : 0n)}n)`,
        )
        .join(' && ');
    const signature = `(x: ${type}, b: boolean): bigint { ${body} }`;
    return `/** @ensures ${table(-1)} */\nexport function f${i}${signature}
/** @ensures ${table(i % (inputs.length * 2))} */\nexport function wrong${i}${signature}`;
  });
  const { verified, diagnostics } = await verify([fixture(text.join('\n'))]);
  expect(diagnostics.filter((d) => d.message !== 'Postcondition failed').slice(0, 9)).toEqual([]);
  expect(verified).toEqual(Array.from({ length: programs }, (_, i) => `f${i}`));
  expect(new Set(diagnostics.map((d) => d.message))).toEqual(new Set(['Postcondition failed']));
});
