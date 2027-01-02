import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import {
  compile,
  suggestProperties,
  verify,
  verifyWithEvidence,
  verifyWithTests,
  reviewContracts,
  generateLinearProof,
  replayLinearProof,
} from '../packages/core/src/verify.js';

const tsPath = (path: string) => (process.platform === 'win32' ? path.replaceAll('\\', '/') : path);
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-inputs-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));

test('rejects invalid options before attempting to read sources', async () => {
  await expect(verify([])).rejects.toThrow('Provide at least one source file');
  // @ts-expect-error JavaScript callers can pass unknown modes.
  await expect(verify(['input.js'], { numericMode: 'decimal' })).rejects.toThrow('Invalid numeric mode');
  await expect(verify(['input.tsx'], { isolated: true })).rejects.toThrow(
    'Isolated verification requires JavaScript or erasable TypeScript inputs',
  );
  await expect(suggestProperties('input.ts')).rejects.toThrow('Property suggestions require JavaScript');
});

test('rejects non-native builds and case-insensitive output collisions', async () => {
  await expect(compile(['input.js'])).rejects.toThrow('Build expects .vts source files');
  await expect(compile(['a/Input.vts', 'b/input.vts'])).rejects.toThrow(
    'Duplicate output file names: a/Input.vts and b/input.vts both compile to input.js',
  );
});

test('distinguishes missing declaration files from syntax errors in declarations', async () => {
  const source = join(dir, 'input.ts');
  const pack = join(dir, 'bad.d.ts');
  writeFileSync(source, 'export function one(){return 1}');
  const problem = async () => (await verify([source, pack])).diagnostics;
  expect(await problem()).toMatchObject([{ file: pack, message: 'Cannot read input file' }]);
  writeFileSync(pack, 'interface Invalid {');
  expect(await problem()).toMatchObject([{ file: tsPath(pack), message: "TS1005 '}' expected." }]);
});

test('deduplicates input paths and reports errors against each root', async () => {
  const declaration = join(dir, 'interface.d.ts');
  const missing = join(dir, 'missing.ts');
  const suppressed = join(dir, 'suppressed.ts');
  writeFileSync(declaration, 'declare const answer:number');
  writeFileSync(suppressed, '// @ts-nocheck\nconst value: number=false;');
  const report = await verify([declaration, declaration, missing, suppressed, missing]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(2);
  expect(report.diagnostics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ file: missing, message: 'Cannot read input file' }),
      expect.objectContaining({ file: suppressed, message: 'TypeScript diagnostic suppressions are unsupported' }),
    ]),
  );
});

test('keeps TypeScript evidence at the original contract location', async () => {
  const path = join(dir, 'identity.ts');
  writeFileSync(
    path,
    `import {ensures} from '@verifyscript/core';
  export function identity(x:number):number {
    ensures((result:number)=>Object.is(result,x));
    return x;
  }`,
  );
  const report = await verifyWithEvidence([path]);
  expect(report.diagnostics).toEqual([]);
  expect(report.evidence[0].goals).toContainEqual(
    expect.objectContaining({ file: tsPath(path), line: 3, violation: 'Postcondition failed' }),
  );
});

test('records why frontend diagnostics cannot generate regression tests', async () => {
  const path = join(dir, 'bad.ts');
  writeFileSync(path, 'const x:number = true;');
  const report = await verifyWithTests([path], join(dir, 'test.js'));
  expect(report.generation).toEqual({
    generated: 0,
    skipped: 1,
    reasons: [{ diagnostic: 0, reason: 'not-postcondition' }],
  });
  expect(report.tests).toBeUndefined();
});

test('skips contract review on synthetic isolated method results', async () => {
  const path = join(dir, 'method.js');
  writeFileSync(path, 'class A {\n/** @ensures Object.is(result, this.x) */ get(){return this.x} }');
  expect(await reviewContracts([path], { isolated: true })).toEqual({
    verified: ['A.get'],
    diagnostics: [],
    review: [],
    strength: [{ file: path, name: 'A.get', status: 'unsupported', restated: false, preconditions: 0 }],
  });
});

test('replays a modular certificate that depends on a callee guarantee', async () => {
  const path = join(dir, 'modular.vts');
  writeFileSync(
    path,
    `function identity(x:int):int ensures result === x; { return x; }
    function caller(x:int):int ensures result === x; { return identity(x); }`,
  );
  const result = await generateLinearProof([path]);
  expect(result.diagnostics).toEqual([]);
  expect(await replayLinearProof([path], result.proof)).toEqual({ verified: ['identity', 'caller'], diagnostics: [] });
});

test('native compilation leaves a colliding virtual source untouched', async () => {
  const path = join(dir, 'identity.vts');
  writeFileSync(path, 'export function identity(x: bigint): bigint ensures result === x; {return x;}');
  writeFileSync(path + '.ts', 'export const existing = 1;');
  await expect(compile([path])).rejects.toThrow('Reserved compiler path already exists: ' + path + '.ts');
  expect(readFileSync(path + '.ts', 'utf8')).toBe('export const existing = 1;');
});
