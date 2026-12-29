import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-entry-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(code: string, extension = '.js') {
  const path = join(dir, 'case' + ++id + extension);
  writeFileSync(path, code);
  return path;
}

// Earcut in Three.js, which assigns its parameters.
const zOrder = (clauses: string[], last = 'x | (y << 1)') => `/**
 * @param {float64} x
 * @param {float64} y
 * @param {float64} minX
 * @param {float64} minY
 * @param {float64} invSize
 * @return {float64}
${clauses.map((clause) => ' * @ensures ' + clause).join('\n')}
 */
function zOrder(x, y, minX, minY, invSize) {
  x = (x - minX) * invSize | 0;
  y = (y - minY) * invSize | 0;

  x = (x | (x << 8)) & 0x00FF00FF;
  x = (x | (x << 4)) & 0x0F0F0F0F;
  x = (x | (x << 2)) & 0x33333333;
  x = (x | (x << 1)) & 0x55555555;

  y = (y | (y << 8)) & 0x00FF00FF;
  y = (y | (y << 4)) & 0x0F0F0F0F;
  y = (y | (y << 2)) & 0x33333333;
  y = (y | (y << 1)) & 0x55555555;

  return ${last};
}
export { zOrder };
`;
const xBit = '(result & 1) === (((old(x) - minX) * invSize) & 1)';
const yBit = '(result & 2) === ((((old(y) - minY) * invSize) & 1) << 1)';

describe('old() of a scalar parameter in a synchronous function', () => {
  test.each([{}, { isolated: true }])(
    'reads the value at entry of a parameter that the body assigns %j',
    async (mode) => {
      const path = fixture(zOrder([xBit, yBit]));
      expect(await verify([path], { ...mode, numericMode: 'float64' })).toMatchObject({
        verified: ['zOrder'],
        diagnostics: [],
      });
      // With the last value of x, which is 1, the first clause would give 0 for the low bit.
      const module = await import(path);
      expect(module.zOrder(2, 1, 1, 0, 1)).toBe(3);
    },
  );

  test('finds the shift that is missing', async () => {
    const path = fixture(zOrder([yBit], 'x | y'));
    expect((await verify([path], { numericMode: 'float64' })).diagnostics).toMatchObject([
      { line: 8, message: 'Postcondition failed' },
    ]);
  });

  test('means the same as the plain name', () =>
    expectProofPair({
      source: `/**
 * @ensures old(x) === x && old(x - 1n) === x - 1n
 * @ensures target: result === old(x) + 1n
 */
export function subject(x: bigint): bigint { x += 1n; return x; }
`,
      property: 'result === old(x) + 1n',
      replacement: 'result === old(x) + 1n && x !== 0n',
      witness: { x: '0' },
    }));

  test.each([{}, { isolated: true }])('gives the caller the value of the argument %j', async (mode) => {
    const code = (claim: string) => `/** @param {bigint} x
 * @returns {bigint}
 * @ensures result === old(x) + 1n
 */
export function next(x) { x += 1n; return x; }
/** @param {bigint} n
 * @returns {bigint}
 * @ensures result === ${claim}
 */
export function twice(n) { n = next(n); return next(n); }
`;
    expect((await verify([fixture(code('old(n) + 2n'))], mode)).diagnostics).toEqual([]);
    expect((await verify([fixture(code('old(n) + 1n'))], mode)).diagnostics).toMatchObject([
      { line: 8, message: 'Postcondition failed' },
    ]);
  });

  test('works in a const arrow function and a .vts file', async () => {
    const arrow =
      '/** @ensures result === old(x) + 1n */\nexport const f = (x: bigint): bigint => { x += 1n; return x; };\n';
    expect((await verify([fixture(arrow, '.ts')])).verified).toEqual(['f']);
    const native = 'export function f(x: bigint): bigint\n  ensures result === old(x) + 1n;\n{ return x + 1n; }\n';
    expect((await verify([fixture(native, '.vts')])).diagnostics).toEqual([]);
  });

  const scalars = 'old() can read only scalar parameters here';
  test.each([
    ['an array', 'xs: readonly bigint[]', 'old(xs.length) === 0', scalars],
    ['an element', 'xs: readonly bigint[]', 'xs.length === 0 || old(xs[0]) === 0n', scalars],
    ['an object', 'o: { readonly a: bigint }', 'old(o.a) === 0n', scalars],
    ['a map', 'm: ReadonlyMap<string, bigint>', 'old(m.size) === 0', scalars],
    ['the result', 'x: bigint', 'old(result) === result', scalars],
    ['a variable of the clause', 'x: bigint', 'forall(0, 1, (i) => old(i) === i)', scalars],
  ])('rejects %s', async (_, parameter, clause, message) => {
    const path = fixture(`/** @ensures ${clause} */\nexport function f(${parameter}): bigint { return 0n; }\n`, '.ts');
    const { verified, diagnostics } = await verify([path]);
    expect(verified).toEqual([]);
    expect(diagnostics).toMatchObject([{ line: 1, message: expect.stringContaining(message) }]);
  });

  test.each([
    ['a precondition', '@requires old(x) > 0n', 'return x;'],
    ['a loop', '@ensures true', '/** @invariant old(x) === x */\n  while (x > 0n) x--;\n  return x;'],
    ['an assertion', '@ensures true', '/** @assert old(x) === x */\n  return x;'],
    ['the body', '@ensures true', 'return old(x);'],
  ])('rejects %s', async (_, tag, body) => {
    const code = `/** @param {bigint} x\n * @returns {bigint}\n * ${tag} */\nexport function f(x) {\n  ${body}\n}\n`;
    for (const mode of [{}, { isolated: true }]) {
      const { verified, diagnostics } = await verify([fixture(code)], mode);
      expect(verified).toEqual([]);
      expect(diagnostics.map((d) => d.message)).toContain('old() is available only in @ensures');
    }
  });

  test('a function of the program with the name old is not the value at entry', async () => {
    const own = 'function old(x) { return 0n; }\n';
    const code = `${own}/** @param {bigint} x\n * @returns {bigint}\n * @ensures result === old(x) */\nexport function f(x) { return x; }\n`;
    for (const mode of [{}, { isolated: true }]) expect((await verify([fixture(code)], mode)).verified).toEqual([]);
  });
});

// RoundedRectangle in PixiJS.
const corner = (clause: string, inner = ['dx', 'dy', 'distance']) => `/**
 * @requires Number.isFinite(pX) && Number.isFinite(pY) && Number.isFinite(cornerX) && Number.isFinite(cornerY)
 * @snapshot dx = pX - cornerX
 * @snapshot dy = pY - cornerY
 * @snapshot distance = Math.sqrt(dx * dx + dy * dy)
 * @ensures target: ${clause}
 */
export const subject = (
  pX: number, pY: number, cornerX: number, cornerY: number,
  radius: number, strokeWidthInner: number, strokeWidthOuter: number
) => {
  const ${inner[0]} = pX - cornerX;
  const ${inner[1]} = pY - cornerY;
  const ${inner[2]} = Math.sqrt(${inner[0]} * ${inner[0]} + ${inner[1]} * ${inner[1]});
  return ${inner[2]} >= radius - strokeWidthInner && ${inner[2]} <= radius + strokeWidthOuter;
};
export class Box {
  x: number = 0;
  /** @ensures Object.is(this.x, v) */
  set(v: number): void { this.x = v; }
}
`;
const within = 'result === (distance >= radius - strokeWidthInner && distance <= radius + strokeWidthOuter)';

describe('@snapshot in the contract of a function', () => {
  test.each([[['dx', 'dy', 'distance']], [['a', 'b', 'c']]])('with the locals %j in the body', async (inner) => {
    expect(await verify([fixture(corner(within, inner), '.ts')])).toMatchObject({
      verified: expect.arrayContaining(['subject', 'Box.set']),
      diagnostics: [],
    });
  });

  test('a wrong bound fails alone', async () => {
    // One distance, so that the solver only has to find the widths.
    const fixed = '@requires pX === 3 && pY === 4 && cornerX === 0 && cornerY === 0 && radius === 4';
    const code = corner(within.replace(' + strokeWidthOuter', '')).replace(/@requires .*/, fixed);
    const { verified, diagnostics } = await verify([fixture(code, '.ts')]);
    expect(verified).toEqual(['Box.set']);
    expect(diagnostics).toMatchObject([
      { line: 6, clause: 'target', message: expect.stringMatching(/^Postcondition/) },
    ]);
  });

  test('an undeclared name fails alone', async () => {
    const code = corner(within).replace(' * @snapshot dy = pY - cornerY\n', '');
    const { verified, diagnostics } = await verify([fixture(code, '.ts')]);
    expect(verified).toEqual(['Box.set']);
    const missing = { line: 4, message: "TS2304 Cannot find name 'dy'." };
    expect(diagnostics).toMatchObject([missing, missing]);
  });

  const chain = (tags: string, body = 'x += 1n; const a = 7n; return x + a - a;', types = 'x: bigint') =>
    `/**\n${tags
      .split('; ')
      .map((tag) => ' * ' + tag)
      .join('\n')}\n */\nexport function subject(${types}): bigint { ${body} }\n`;

  test('names values at entry in the order of the tags, also after an @ensures', () =>
    expectProofPair({
      source: chain('@ensures target: result === b; @snapshot a = x; @snapshot b = a + 1n'),
      property: 'result === b',
      replacement: 'result === b && a !== 0n',
      witness: { x: '0' },
    }));

  test('leaves the name to a function in the body', async () => {
    const body = 'return n() + x; function n(): bigint { return 1n; }';
    const code = (claim: string) => chain(`@snapshot n = x; @ensures result === ${claim}`, body);
    expect((await verify([fixture(code('n + 1n'), '.ts')])).verified).toEqual(['subject']);
    expect((await verify([fixture(code('n'), '.ts')])).verified).toEqual([]);
  });

  test('gives a caller the values at the call', async () => {
    const code = (claim: string) =>
      `${chain('@snapshot n = x; @ensures result === n + 1n').replace('subject', 'next')}/** @ensures result === ${claim} */\nexport function twice(n: bigint): bigint { const x = next(n); return next(x); }\n`;
    expect((await verify([fixture(code('n + 2n'), '.ts')])).verified).toEqual(['next', 'twice']);
    expect((await verify([fixture(code('n + 1n'), '.ts')])).verified).toEqual(['next']);
  });

  test('works in an isolated check, an async function and a function that changes an object', async () => {
    const isolated = `/** @param {bigint} x\n * @returns {bigint}\n * @snapshot a = x\n * @ensures result === a + 1n\n */\nexport function f(x) { x += 1n; const a = x; return a; }\n`;
    expect(await verify([fixture(isolated)], { isolated: true })).toMatchObject({ verified: ['f'], diagnostics: [] });
    const wrong = fixture(isolated.replace('a + 1n\n', 'a\n'));
    expect((await verify([wrong], { isolated: true })).diagnostics).toMatchObject([
      { line: 4, message: 'Postcondition failed' },
    ]);
    const waits = `/** @snapshot n = xs.length\n * @ensures result === n */\nexport async function f(xs: readonly bigint[]): Promise<number> { return xs.length; }\n`;
    expect((await verify([fixture(waits, '.ts')])).diagnostics).toEqual([]);
  });

  const changes = (value: string, body = 'const before = 3n; a.v += before - 2n;', more = '') =>
    `type A = { v: bigint; b: { v: bigint } };
const limit = 5n;
/**
 * @requires a.v > 0n
 * @snapshot before = a.v${more}
 * @ensures a.v === ${value}
 */
export function f(a: A): void { ${body} }
/** @requires a.v > 0n
 * @ensures a.v === old(a.v) + 2n */
export function g(a: A): void { f(a); f(a); }
`;
  test('names a field at entry in a function that changes an object', async () => {
    expect(await verify([fixture(changes('before + 1n'), '.ts')])).toEqual({ verified: ['f', 'g'], diagnostics: [] });
    expect((await verify([fixture(changes('before'), '.ts')])).diagnostics).toMatchObject([
      { line: 6, message: 'Postcondition failed' },
    ]);
    // A call checks a precondition with the values at that call.
    const small = (most: string) => changes('before + 1n', 'a.v += 1n;', `\n * @requires before < ${most}`);
    const bounded = small('9n').replace('/** @requires a.v > 0n', '/** @requires a.v > 0n && a.v < 8n');
    expect((await verify([fixture(bounded, '.ts')])).diagnostics).toEqual([]);
    const late = bounded.replace('a.v < 8n', 'a.v < 9n');
    expect((await verify([fixture(late, '.ts')])).verified).toEqual(['f']);
  });

  test.each([
    ['its use in the body', changes('before + 1n', 'a.v = before + 1n;')],
    ['a name of the module', changes('limit + 1n', 'a.v = limit + 1n;', '\n * @snapshot limit = a.v')],
    ['an object', changes('1n', 'a.v = 1n;', '\n * @snapshot inner = a.b')],
  ])('rejects %s in a function that changes an object', async (_, code) => {
    const { verified, diagnostics } = await verify([fixture(code, '.ts')]);
    expect(verified).not.toContain('f');
    expect(diagnostics.length).toBeGreaterThan(0);
  });

  const only = 'which only @ensures and later snapshots of a function can read';
  test.each([
    ['a precondition', '@snapshot a = x; @requires a > 0n; @ensures true', 'return x;', only],
    ['the body', '@snapshot b = x; @ensures true', 'return b;', only],
    ['an assertion', '@snapshot b = x; @ensures true', '\n  /** @assert b === x */\n  return x;', only],
    ['a callback', '@snapshot b = x; @ensures true', 'return [x].map((y) => y + b)[0]!;', only],
    ['itself', '@snapshot a = a; @ensures true', 'return x;', 'TS'],
    ['a later snapshot', '@snapshot a = b; @snapshot b = x; @ensures true', 'return x;', 'TS2448'],
    ['two values', '@snapshot a = x; @snapshot a = 1n; @ensures true', 'return x;', 'TS2451'],
    ['the name of a parameter', '@snapshot x = 1n; @ensures true', 'return x;', 'TS'],
    ['the name of a var', '@snapshot a = x; @ensures true', 'var a = x; return a;', 'TS2451'],
    ['no name', '@snapshot x + 1n; @ensures true', 'return x;', 'Expected a name and one expression'],
  ])('rejects %s', async (_, tags, body, message) => {
    const { verified, diagnostics } = await verify([fixture(chain(tags, body), '.ts')]);
    expect(verified).toEqual([]);
    expect(diagnostics[0]!.message).toContain(message);
  });

  test('a constant of the module keeps its meaning in the body', async () => {
    const code = 'const limit = 5n;\n' + chain('@snapshot limit = x; @ensures result === limit', 'return limit;');
    const { verified, diagnostics } = await verify([fixture(code, '.ts')]);
    expect(verified).toEqual([]);
    expect(diagnostics).toMatchObject([{ line: 6, message: expect.stringContaining(only) }]);
  });

  test.each([
    ['xs: readonly bigint[]', 'xs.length', 'can read only its scalar parameters'],
    ['o: { readonly a: bigint }', 'o.a', 'can read only its scalar parameters'],
    ['x: bigint', '[x]', 'must be a number, bigint, boolean or string'],
  ])('rejects a snapshot of %s as %s', async (types, value, message) => {
    const { verified, diagnostics } = await verify([
      fixture(chain(`@snapshot a = ${value}; @ensures result === 0n`, 'return 0n;', types), '.ts'),
    ]);
    expect(verified).toEqual([]);
    expect(diagnostics).toMatchObject([{ line: 2 }]);
    expect(diagnostics[0]!.message).toMatch(new RegExp(message + '|Unsupported|Array'));
  });
});
