import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, createVerificationSession, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-imports-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function save(name: string, source: string) {
  const path = join(dir, name + '.vts');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
  return path;
}

const step = `export spec function zeroPrefix(a:readonly bigint[],end:int): boolean {
  return end <= a.length && forall(0,end,i => a[i] === 0n);
}
export lemma function extend(a:readonly bigint[],i:int):void
  requires 0 <= i && i < a.length;
  requires zeroPrefix(a,i) && a[i] === 0n;
  ensures zeroPrefix(a,i+1);
{}`;

test('an imported specification and prefix lemma are verified once and erased across both roots', async () => {
  const proofs = save('prefix', step);
  const caller = (name: string) =>
    save(
      name,
      `import {extend, zeroPrefix} from './prefix.vts';
    export function ${name}(a: readonly bigint[], i:int):int
    requires 0 <= i && i < a.length;
    requires zeroPrefix(a,i) && a[i] === 0n;
    ensures zeroPrefix(a,result);
    { extend(a,i); return i+1; }`,
    );
  const result = await compile([caller('advance'), caller('next')]);
  expect(result.diagnostics).toEqual([]);
  expect(result.verified.toSorted()).toEqual(['advance', 'extend', 'next', 'zeroPrefix']);
  expect(result.outputs).toHaveLength(2);
  const library = await compile([proofs]);
  expect(library.outputs[0].javascript + library.outputs[0].declarations).not.toMatch(/extend|import|zeroPrefix/);
  for (const { name, javascript, declarations } of result.outputs) {
    expect(javascript + declarations).not.toMatch(/extend|import|zeroPrefix/);
    const module = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript));
    expect(module[name]([0n, 0n], 1)).toBe(2);
  }
});

test('weakened and false imported guarantees invalidate the dependent proof', async () => {
  const source = (post: string) =>
    save(
      'growth',
      `export lemma function positive(x:bigint):void
  requires x>=0n; ensures ${post}; {}`,
    );
  const client = save(
    'client',
    `import {positive} from './growth.vts';
  function use(x:bigint):void { positive(x*x); assert x*x>=0n; }`,
  );
  const session = createVerificationSession();
  source('x>=0n');
  expect(await session.verify([client])).toMatchObject({ checked: 2, diagnostics: [] });
  expect(await session.verify([client])).toMatchObject({ reused: 2 });
  source('true');
  expect(await session.verify([client])).toMatchObject({ checked: 2, reused: 0 });
  const bad = source('x>0n');
  expect(await compile([client])).toMatchObject({
    outputs: [],
    diagnostics: [{ file: bad, message: 'Postcondition failed' }, { message: 'Unverified callee positive' }],
  });
});

test('a weakened imported specification invalidates a transitive client', async () => {
  const edit = (op: string) => save('condition', `export spec function allowed(n:bigint):boolean{return n ${op} 0n;}`);
  edit('>');
  save(
    'bridge',
    `import {allowed} from './condition.vts';
  export spec function positiveInput(n:bigint):boolean {return allowed(n);}`,
  );
  const path = save(
    'transitive',
    `import {positiveInput} from './bridge.vts';
  export function use(n:bigint):bigint requires positiveInput(n); ensures result > 0n; {return n;}`,
  );
  const session = createVerificationSession();
  expect(await session.verify([path])).toMatchObject({ checked: 3, diagnostics: [] });
  edit('>=');
  const r = await session.verify([path]);
  expect(r).toMatchObject({
    checked: 3,
    reused: 0,
    diagnostics: [{ file: path, message: 'Postcondition failed', counterexample: { n: '0' } }],
  });
  expect(r.diagnostics).toEqual((await verify([path])).diagnostics);
});

test('proof imports cannot be circular', async () => {
  const path = save('one', `import {two} from './two.vts'; export lemma function one():void ensures true; {two();}`);
  save('two', `import {one} from './one.vts'; export lemma function two():void ensures true; {one();}`);
  const r = await compile([path]);
  expect(r.outputs).toEqual([]);
  expect(r.diagnostics[0].message).toContain('Circular proof import');
});

test.each([
  "import {run} from './lib.vts';",
  "import {p} from './lib.vts'; function leak():boolean{return p();}",
  "import {p} from './lib.js';",
  "import {p} from './missing.vts';",
])('rejects unsupported imports or use in executable code %s', async (source) => {
  save('lib', 'export function run():bigint{return 1n;} export spec function p():boolean{return true;}');
  const r = await verify([save('unsupported', source)]);
  expect(r.diagnostics.length).toBeGreaterThan(0);
});

// Type check a TypeScript file that uses the outputs as a package.
function consumer(outputs: { name: string; javascript: string; declarations: string }[], text: string) {
  const app = mkdtempSync(join(dir, 'consumer-'));
  const built = join(app, 'node_modules/built');
  mkdirSync(built, { recursive: true });
  writeFileSync(join(app, 'package.json'), '{"type":"module"}');
  writeFileSync(join(built, 'package.json'), '{"type":"module"}');
  for (const { name, javascript, declarations } of outputs) {
    writeFileSync(join(built, name + '.js'), javascript);
    writeFileSync(join(built, name + '.d.ts'), declarations);
  }
  const main = join(app, 'main.ts');
  writeFileSync(main, text);
  const messages = [ts.ModuleKind.NodeNext, ts.ModuleKind.Preserve].map((module) => {
    const program = ts.createProgram([main], { module, strict: true, noEmit: true, types: [] });
    return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '));
  });
  expect(messages[1]).toEqual(messages[0]);
  return { built, main, messages: messages[0] };
}

const point = `import type { Unit } from './deep/unit.vts';
export type Point = { readonly x: int; readonly unit: Unit };
export spec function low(x: int): boolean { return x < 9; }
export function origin(): int ensures result === 0; { return 0; }`;
const unit = "export type Unit = 'm' | 'ft';";

test.each([
  ['a type import', "import type { Point } from '../types/point.vts';", 'Point'],
  ['an inline type import', "import { type Point } from '../types/point.vts';", 'Point'],
  ['a renamed import', "import type { Point as P } from '../types/point.vts';", 'P'],
  ['an import with a specification', "import { low, type Point as P } from '../types/point.vts';", 'P'],
])('builds %s from another folder', async (_, statement, type) => {
  save('types/deep/unit', unit);
  const types = save('types/point', point);
  const proof = statement.includes('low') ? 'assert low(p.x); ' : '';
  const use = save(
    'app/use',
    `${statement}
export type Line = { readonly from: ${type}; readonly size: int };
export function next(p: ${type}): int
  requires p.x < 9;
  ensures result === p.x + 1;
{ ${proof}return p.x + 1; }
export function size(line: Line): int ensures result === line.size; { return line.size; }`,
  );
  const report = await compile([use]);
  expect(report.diagnostics).toEqual([]);
  // The modules of the types are written too, so that the import in the declarations resolves.
  expect(report.outputs.map(({ name }) => name)).toEqual(['use', 'point', 'unit']);
  const [{ javascript, declarations }] = report.outputs;
  expect(javascript).not.toMatch(/import|low/);
  expect(declarations).toContain(` } from './point.js';`);
  expect(declarations).toContain("@param {{ readonly x: int; readonly unit: 'm' | 'ft' }} p");
  expect(declarations).not.toMatch(/low|\.vts/);

  const call = (value: string) => `import { next, type Line } from 'built/use.js';
import { origin, type Point } from 'built/point.js';
const p: Point = { x: origin(), unit: 'm' };
export const line: Line = { from: p, size: 1 };
export const n: number = next(${value});`;
  const { built, messages } = consumer(report.outputs, call('p'));
  expect(messages).toEqual([]);
  expect(consumer(report.outputs, call("{ x: 1, unit: 'kg' }")).messages).toEqual([
    `Type '"kg"' is not assignable to type 'Unit'.`,
  ]);
  const module = await import(/* @vite-ignore */ join(built, 'use.js'));
  expect(module.next({ x: 1, unit: 'm' })).toBe(2);
  expect(module.size({ from: { x: 1, unit: 'm' }, size: 3 })).toBe(3);

  // Naming both modules still writes each of them once.
  expect((await compile([types, use])).outputs.map(({ name }) => name)).toEqual(['point', 'use', 'unit']);
  const guarded = await compile([use], { checkedExports: true });
  expect(guarded.diagnostics).toEqual([]);
  const checked = await import(/* @vite-ignore */ join(consumer(guarded.outputs, '').built, 'use.js'));
  expect(checked.next({ x: 1, unit: 'm' })).toBe(2);
  expect(() => checked.next({ x: 9, unit: 'm' })).toThrow();
  expect(() => checked.next({ x: 0.5, unit: 'm' })).toThrow(TypeError);
});

test('the contract of an imported refined type stays in the output', async () => {
  save('nat', 'spec function isNat(x: bigint): boolean { return x >= 0n; }\nexport type Nat = bigint where isNat;');
  const use = save(
    'root',
    `import type { Nat } from './nat.vts';
export function same(x: Nat): bigint ensures result >= 0n; { return x; }`,
  );
  const { outputs, diagnostics } = await compile([use]);
  expect(diagnostics).toEqual([]);
  for (const text of [outputs[0].javascript, outputs[0].declarations]) expect(text).toContain('@requires (x >= 0n)');
  const call = (n: string) =>
    `import { same } from 'built/root.js';\nexport function f(): bigint { return same(${n}); }`;
  expect((await verify([consumer(outputs, call('1n')).main])).diagnostics).toEqual([]);
  expect((await verify([consumer(outputs, call('-1n')).main])).diagnostics).toHaveLength(1);
});

test('a type that a build cannot write is reported where it is', async () => {
  save('list', '// A list.\nexport interface List { readonly v: int; readonly next: List | null }');
  const use = save(
    'head',
    `import type { List } from './list.vts';
export function head(l: List): int ensures result === l.v; { return l.v; }`,
  );
  expect(await compile([use])).toMatchObject({
    outputs: [],
    diagnostics: [{ file: join(dir, 'list.vts'), line: 2, message: 'A recursive type has no JSDoc form' }],
  });
});

test.each([
  ["import type { Point } from './point.ts';", 'Expected an import from a package or a relative .vts file'],
  ["import type { Point } from './point';", 'Expected an import from a package or a relative .vts file'],
  ["import type * as m from './types/point.vts';", 'Only named value imports are supported'],
  ["import { type Point, origin } from './types/point.vts';", 'Native imports require a specification or lemma'],
  ["export type { Point } from './types/point.vts';", 'Unsupported top-level statement: ExportDeclaration'],
])('reports %s at its place', async (statement, message) => {
  save('types/deep/unit', unit);
  save('types/point', point);
  // A clause above the import moves the text that TypeScript reads.
  const head = 'export function one(): int\n  ensures result === 1;\n{ return 1; }\n';
  for (const [before, offset] of [
    ['', 0],
    [head, 3],
  ] as const) {
    const file = save('refused', before + statement);
    const report = await compile([file]);
    expect(report.outputs).toEqual([]);
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({ file, line: 1 + offset, message: expect.stringContaining(message) }),
    );
  }
});

test.each(['ts', 'js'])('a %s module uses native proof imports only in comments', async (ext) => {
  save(
    'facts' + ext,
    `export spec function same(x:bigint,y:bigint):boolean { return x === y; }
export lemma function right(x:bigint):void ensures same(x,x); {}`,
  );
  const path = join(dir, 'caller.' + ext);
  const text = `/** @import { same, right as prove } from './facts${ext}.vts' */
/** @param {bigint} x
 * @returns {bigint}
 * @ensures same(result,x)
 */
export function f(x${ext === 'ts' ? ':bigint' : ''}) {
  /** @lemma prove(x) */
  return x;
}`;
  writeFileSync(path, text);
  const proof = await verify([path]);
  expect(proof.diagnostics).toEqual([]);
  expect(proof.verified).toContain('f');
  writeFileSync(path, text.replace('same(result,x)', 'result === x'));
  const report = await compile([path], { checkedExports: true });
  expect(report.diagnostics).toEqual([]);
  expect(report.outputs).toHaveLength(1);
  const js = ts.createSourceFile('output.js', report.outputs[0]!.javascript, ts.ScriptTarget.Latest);
  expect(js.statements.some(ts.isImportDeclaration)).toBe(false);
  writeFileSync(path, text.replace('return x;', 'return x+1n;'));
  expect((await verify([path])).verified).not.toContain('f');
  writeFileSync(path, text.replace('return x;', 'prove(x); return x;'));
  expect((await verify([path])).verified).not.toContain('f');
  writeFileSync(path, text);
  save(
    'facts' + ext,
    `export spec function same(x:bigint,y:bigint):boolean { return x === y; }
export lemma function right(x:bigint):void ensures same(x,x+1n); {}`,
  );
  expect((await verify([path])).verified).not.toContain('f');
});
