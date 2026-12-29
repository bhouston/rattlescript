import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import ts from 'typescript';
import { createLoopProof, verifyWithLoopProof } from '../packages/core/src/loop-proof.js';
import { verify } from '../packages/core/src/verify.js';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'vts-loop-proof-')));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let next = 0;
const advance = `import type { int } from '@verifyscript/core';
/** @requires n >= 0
 * @ensures result === n */
export function advance(n: int): int {
  let i: int = 0;
  while (i < n) { i++; }
  return i;
}
`;
async function setup(text = advance) {
  const file = join(dir, ++next + '.ts');
  const proof = file + '.proof.json';
  writeFileSync(file, text);
  const plan = await createLoopProof(file, proof);
  const entry = plan.loops[0]!;
  entry.invariants = ['0 <= i', 'i <= n'];
  entry.decreases = 'n - i';
  const check = async () => {
    writeFileSync(proof, JSON.stringify(plan));
    return verifyWithLoopProof(file, proof);
  };
  return { file, proof, plan, entry, check };
}

test('loop hints survive formatting and leave the checked source and its behavior unchanged', async () => {
  const { file, check } = await setup();
  const formatted = advance.replace('while (i < n) { i++; }', 'while(i<n){\n    // count\n    i++;\n  }');
  writeFileSync(file, formatted);
  expect(await check()).toMatchObject({ verified: ['advance'], diagnostics: [] });
  expect(readFileSync(file, 'utf8')).toBe(formatted);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  const { advance: run } = await import('data:text/javascript,' + encodeURIComponent(outputText));
  expect(run(5)).toBe(5);
});

test('loop invariant and progress failures point to the original loop and its proof entry', async () => {
  const { file, proof, entry, check } = await setup();
  entry.invariants = ['i > 0'];
  expect((await check()).diagnostics).toMatchObject([
    {
      file,
      line: 6,
      column: 3,
      message: 'Loop invariant failed on entry',
      hint: expect.stringContaining(proof + ': loops[0]'),
    },
  ]);
  entry.invariants = ['0 <= i && i <= n'];
  entry.decreases = 'n';
  expect((await check()).diagnostics).toMatchObject([
    {
      file,
      line: 6,
      column: 3,
      message: 'Loop measure did not strictly decrease',
      hint: expect.stringContaining('loops[0]'),
    },
  ]);
});

test('a later proof entry on the same line keeps its own diagnostic position', async () => {
  const line = '  while (i < n) { i++; } while (i > 0) { i--; }';
  const { plan, check } = await setup(
    advance.replace('  while (i < n) { i++; }', line).replace('result === n', 'result === 0'),
  );
  const second = plan.loops[1]!;
  second.invariants = ['i >= 0'];
  second.decreases = 'n';
  expect((await check()).diagnostics).toMatchObject([
    {
      line: 6,
      column: line.lastIndexOf('while') + 1,
      hint: expect.stringContaining('loops[1]'),
      message: 'Loop measure did not strictly decrease',
    },
  ]);
  second.decreases = 'i';
  expect(await check()).toMatchObject({ verified: ['advance'], diagnostics: [] });
});

test('stale, missing, ambiguous, repeated and cross-file loop targets are rejected', async () => {
  const { file, plan, entry, check } = await setup();
  for (const change of [
    advance.replaceAll(/\bi\b/g, 'index'),
    advance.replace('i++', 'i--'),
    advance.replace('while (i < n) { i++; }', ''),
  ]) {
    writeFileSync(file, change);
    await expect(check()).rejects.toThrow('missing or stale');
  }
  writeFileSync(file, advance.replace('return i;', 'while (i<n) { i++; } return i;'));
  await expect(check()).rejects.toThrow('ambiguous');
  writeFileSync(file, advance);
  plan.loops.push(entry);
  await expect(check()).rejects.toThrow('duplicate');
  plan.source = 'different.ts';
  await expect(check()).rejects.toThrow('does not match');
});

test('proofs accept expressions only, and fail closed on malformed or missing input', async () => {
  const { file, proof, entry, check } = await setup();
  await expect(verifyWithLoopProof(file, proof)).rejects.toThrow('ENOENT');
  writeFileSync(proof, '{');
  await expect(verifyWithLoopProof(file, proof)).rejects.toThrow('invalid proof JSON');
  for (const invalid of [
    'true */ break; /**',
    'true @trusted',
    'true\n@decreases n',
    'true\u2028',
    'true\u2029',
    'true); return n; (false',
    'true // skip',
    '',
    false,
    null,
  ]) {
    entry.invariants = [invalid as string];
    await expect(check()).rejects.toThrow('expected one invariant');
  }
  entry.invariants = [];
  entry.decreases = '';
  await expect(check()).rejects.toThrow('at least one invariant');
  expect(readFileSync(file, 'utf8')).toBe(advance);
});

test('explicit and inferred proofs for the Recharts bisect loop establish index bounds on nonempty arrays', async () => {
  // Recharts 3.11.3 src/util/scale/createCategoricalInverse.ts, as annotated on the case-study fork.
  const { entry, check, file } = await setup(`import type { float64, int } from '@verifyscript/core';
/** @requires haystack.length > 0
 * @ensures place: 0 <= result && result <= haystack.length */
export function bisect(haystack: ReadonlyArray<float64>, needle: float64): int {
  let lo = 0;
  let hi = haystack.length;
  const ascending = haystack[0]! < haystack[haystack.length - 1]!;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (ascending ? haystack[mid]! < needle : haystack[mid]! > needle) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}`);
  entry.invariants = ['0 <= lo && lo <= hi && hi <= haystack.length'];
  entry.decreases = 'hi - lo';
  expect(await check()).toMatchObject({ verified: ['bisect'], diagnostics: [] });
  expect(await verify([file])).toMatchObject({ verified: ['bisect'], diagnostics: [] });
});
