import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, expect } from 'vitest';
import { compile } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-refined-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const types = `
 spec function valid(n: bigint): boolean { return n>=0n && n<=7n; }
 type Small = bigint where valid;
`;
function check(source: string) {
  const file = join(dir, 'input.vts');
  writeFileSync(file, types + source);
  return compile([file]);
}

test('refinements are proved at boundaries and erased in the emitted program', async () => {
  const report = await compile(['examples/native/byte.vts']);
  expect(report.diagnostics).toEqual([]);
  const { javascript, declarations } = report.outputs[0];
  expect(declarations).toContain('export type Byte = number');
  expect(javascript + declarations).not.toMatch(/isByte|where/);
  const mod = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript));
  for (let x = 0; x < 256; x++) expect(mod.brighten(x)).toBe(Math.min(x + 16, 255));
});

test('the Byte refinement excludes fractional callers under binary64 defaults', async () => {
  const source = readFileSync('examples/native/byte.vts', 'utf8');
  const report = await check(source + '\nfunction fractional(): number { return brighten(0.5); }');
  expect(report.outputs).toEqual([]);
  expect(report.diagnostics).toMatchObject([{ message: 'Conversion to int requires a safe integer' }]);
});

test.each([
  ['function f(): Small {return -1n;}', /Return type invariant failed/],
  ['function f(): bigint {const bad:Small=8n;return 0n;}', /Type invariant failed/],
  ['function f(): bigint {let x: Small=2n; x=-1n; return 0n;}', /Type invariant failed/],
  ['function f(x:Small):bigint{return x;} function g():bigint{return f(8n);}', /Precondition failed calling f/],
  ['function f(x:Small):Small {return x+1n;}', /Return type invariant failed/],
  ['spec function f(x: Small):boolean {return true;}', /unrefined/],
  ['type Bogus = number where valid;', /unary boolean/],
  ['type Bogus = number where missing;', /unary boolean/],
  ['function f(x:Small | bigint):bigint{return 1n;}', /refinement directly/],
] as const)('rejects invalid use in %s', async (source, message) => {
  const report = await check(source);
  expect(report.outputs).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(message);
});

test('checks refinements after assignment in both branches', async () => {
  const result = await check('function f(x: Small): Small { let y:Small=0n; if(x<7n) y=x+1n; else y=x; return y; }');
  expect(result.diagnostics).toEqual([]);
});

const use = (imported: string, type: string) => `${imported}
export function via(n: ${type}): bigint | null
  ensures result === n;
{
  return n;
}
export function good(): bigint | null
  ensures result === 5n;
{
  return via(5n);
}
export function bad(): bigint | null
  ensures true;
{
  return via(-5n);
}
`;
async function checkFiles(files: Record<string, string>) {
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
  const { verified, diagnostics } = await compile([join(dir, 'use.vts')]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const base = `spec function isNat(x: bigint): boolean { return x >= 0n; }
export type Nat = bigint where isNat;
export type Plain = bigint;
`;
const direct = 'Use a refinement directly on a parameter, return or local';

test.each(['Nat', 'Nat | null', '(Nat) | undefined | null'])(
  'an imported refinement is checked in %s',
  async (type) => {
    const source = use("import type { Nat } from './base.vts';", type).replaceAll(
      'bigint | null',
      'bigint | null | undefined',
    );
    const { verified, messages } = await checkFiles({ 'base.vts': base, 'use.vts': source });
    expect(verified).toEqual(expect.arrayContaining(['via', 'good']));
    expect(verified).not.toContain('bad');
    expect(messages).toEqual(['Precondition failed calling via']);
  },
);

test.each([
  ["import type { Second } from './second.vts';", 'Second'],
  ["import type { Nat } from './base.vts';\ntype Mine = Nat;", 'Mine'],
  ["import type { Nat as N } from './base.vts';\ntype Mine = N | null;", 'Mine'],
  ["import type { Nat } from './base.vts';", 'Nat | bigint'],
])('an imported refinement is not lost: %s', async (imported, type) => {
  const second = "import type { Nat } from './base.vts';\nexport type Second = Nat;\n";
  const { verified, messages } = await checkFiles({
    'base.vts': base,
    'second.vts': second,
    'use.vts': use(imported, type),
  });
  expect(verified).toEqual([]);
  expect(messages).toContain(direct);
});

test('a type with the same name as a refinement of another file is not one', async () => {
  const imported = "import type { Plain } from './base.vts';\ntype Nat = Plain;\ntype Mine = Nat;";
  const { verified, messages } = await checkFiles({ 'base.vts': base, 'use.vts': use(imported, 'Mine') });
  expect(verified).toEqual(expect.arrayContaining(['via', 'good', 'bad']));
  expect(messages).toEqual([]);
});

test('an import type cannot hide a refinement', async () => {
  const { verified, messages } = await checkFiles({ 'base.vts': base, 'use.vts': use('', "import('./base.vts').Nat") });
  expect(verified).not.toContain('via');
  expect(messages).toEqual([expect.stringContaining('Import the type at the top of the file')]);
});

const make = (declared: string, type: string, result = 'x') => `${declared}
export function make(x: bigint): ${type}
  ensures result === ${result};
{
  return x;
}
`;

test.each([
  ['type Big = bigint;', 'Big'],
  ['type Big = bigint;', 'Big | null'],
  ["import type { Plain } from './base.vts';", 'Plain'],
])('a contract can follow a named return type: %s %s', async (declared, type) => {
  const right = await checkFiles({ 'base.vts': base, 'use.vts': make(declared, type) });
  expect(right.messages).toEqual([]);
  expect(right.verified).toContain('make');
  const wrong = await checkFiles({ 'base.vts': base, 'use.vts': make(declared, type, '1n') });
  expect(wrong.messages).toEqual(['Postcondition failed']);
});

test('an imported refinement is proved for a result with a contract', async () => {
  const source = make("import type { Nat } from './base.vts';", 'Nat');
  expect((await checkFiles({ 'base.vts': base, 'use.vts': source })).messages).toEqual([
    'Return type invariant failed: Nat',
  ]);
});

test.each(['type P = { readonly x: bigint };', 'interface P { readonly x: bigint }'])(
  'a named return type can be that of an object: %s',
  async (declared) => {
    const file = (value: string) => ({
      'use.vts': make(declared, 'P', value).replace('result ===', 'result.x ===').replace('return x', 'return { x }'),
    });
    expect(await checkFiles(file('x'))).toMatchObject({ verified: ['make'], messages: [] });
    expect(await checkFiles(file('1n'))).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  },
);

test('the checker says that a named return type is missing', async () => {
  const { verified, messages } = await checkFiles({ 'use.vts': make('', 'Missing') });
  expect(verified).toEqual([]);
  expect(messages).toContainEqual(expect.stringContaining("Cannot find name 'Missing'"));
});
