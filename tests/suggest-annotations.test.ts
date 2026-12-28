import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { suggestAnnotations } from '../packages/core/src/suggest-annotations.js';
import { verify } from '../packages/core/src/verify.js';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rts-suggest-annotations-')));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function save(source: string, ext = '.ts') {
  const file = join(dir, ++id + ext);
  writeFileSync(file, source);
  return file;
}

const floor = `export function floorAt(x: bigint, low: bigint): bigint {
  if (x < low) return low;
  return x;
}`;
const comment = (tags: string[]) => '/** ' + tags.join('\n * ') + ' */\n';

test('independent bounds and preservation can be copied back and rule out a constant bound', async () => {
  const file = save(floor);
  const { suggestions, unsupported } = await suggestAnnotations([file], { ensures: true });
  expect(unsupported).toEqual([]);
  expect(suggestions).toMatchObject([
    { name: 'floorAt', line: 1, column: 1, status: 'proved', clauses: ['@ensures result >= low'] },
    { name: 'floorAt', line: 1, column: 1, status: 'proved', clauses: ['@ensures x < low || result === x'] },
  ]);
  expect(readFileSync(file, 'utf8')).toBe(floor);
  const docs = comment(suggestions.flatMap((s) => s.clauses));
  expect(await verify([save(docs + floor)])).toMatchObject({ verified: ['floorAt'], diagnostics: [] });
  const wrong = await verify([save(docs + floor.replace('return x;', 'return low;'))]);
  expect(wrong.diagnostics).toMatchObject([
    { line: 2, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});

test('the proof sees NaN unless the original contract excludes it', async () => {
  const float = floor.replaceAll('bigint', 'number');
  const file = save(float);
  const { suggestions } = await suggestAnnotations([file], { ensures: true });
  expect(suggestions[0]).toMatchObject({ status: 'refuted', counterexample: expect.any(Object) });
  expect(Object.values(suggestions[0]!.counterexample!)).toContain('NaN');
  const guarded = save('/** @requires Number.isFinite(x) && Number.isFinite(low) */\n' + float);
  expect((await suggestAnnotations([guarded], { ensures: true })).suggestions.map((s) => s.status)).toEqual([
    'proved',
    'proved',
  ]);
});

test('uses return paths and parameter identities, including JSDoc declarations', async () => {
  const file = save(
    `/** @param {bigint} a
   * @param {bigint} b
   * @returns {bigint} */
  export function select(b, a) {
    if (a >= b) { return b; } else return a;
  }`,
    '.js',
  );
  const { suggestions } = await suggestAnnotations([file], { ensures: true });
  expect(suggestions).toMatchObject([
    { status: 'proved', clauses: ['@ensures result <= b'] },
    { status: 'proved', clauses: ['@ensures a >= b || result === a'] },
  ]);
  const shadowed = save(floor.replace('return low;', '{ const low = 1n; return low; }'));
  expect((await suggestAnnotations([shadowed], { ensures: true })).suggestions).toEqual([]);
});

const scan = `/** @requires n >= 0n */
export function scan(n: bigint): bigint {
  let i = 0n;
  while (i < n) {
    i += 1n;
  }
  return i;
}`;

test('a loop proposal verifies when inserted as a group at the original position', async () => {
  const file = save(scan);
  const { suggestions } = await suggestAnnotations([file], { loops: true });
  expect(suggestions).toMatchObject([
    {
      name: 'scan',
      line: 4,
      column: 3,
      status: 'proved',
      clauses: ['@invariant 0n <= i && i <= n', '@decreases n - i'],
    },
  ]);
  const annotated = scan.replace('while', comment(suggestions[0]!.clauses) + 'while');
  expect(await verify([save(annotated)])).toMatchObject({ verified: ['scan'], diagnostics: [] });
  expect(readFileSync(file, 'utf8')).toBe(scan);
  const compact = save(scan.replace('0n;\n  while', '0n; while'));
  const inline = await suggestAnnotations([compact], { loops: true });
  expect(inline.suggestions[0]?.clauses).toEqual(suggestions[0]!.clauses);
  const negative = save(scan.slice(scan.indexOf('export')));
  const { suggestions: unbounded } = await suggestAnnotations([negative], { loops: true });
  expect(unbounded[0]!.clauses[0]).toContain('i <= n || i === 0n');
});

test('rejects an overshooting upper bound and a back edge without progress', async () => {
  const overshoot = scan.replace('n >= 0n', 'n === 1n').replace('i += 1n', 'i += 2n');
  const file = save(overshoot);
  const { suggestions } = await suggestAnnotations([file], { loops: true });
  expect(suggestions[0]!.clauses[0]).not.toContain('i <= n');
  expect(await verify([save(overshoot.replace('while', comment(suggestions[0]!.clauses) + 'while'))])).toMatchObject({
    verified: ['scan'],
    diagnostics: [],
  });
  const stalled = save(scan.replace('i += 1n', 'if (i === 0n) continue; i += 1n'));
  expect(await suggestAnnotations([stalled], { loops: true })).toMatchObject({
    suggestions: [],
    unsupported: [{ line: 4 }],
  });
});
