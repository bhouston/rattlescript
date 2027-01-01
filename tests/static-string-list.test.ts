import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
const source = `type Shell = 'zsh' | 'bash';
export class Shells {
  private static readonly ALL: Shell[] = ['zsh', 'bash'];
  /** @ensures size: result.length === 2 */
  static list(): readonly Shell[] { return [...this.ALL]; }
  /** @ensures contains: result === (name === 'zsh' || name === 'bash') */
  static has(name: string): name is Shell { return this.ALL.includes(name as Shell); }
}`;
async function run(body: string) {
  const dir = mkdtempSync(join(tmpdir(), 'vs-literals-'));
  try {
    const file = join(dir, 'shells.ts');
    writeFileSync(file, body);
    return await verify([file], { compilerOptions: { lib: ['lib.esnext.d.ts'] } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
test('copying a private list and checking membership', async () => {
  const result = await run(source);
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toEqual(['Shells.list', 'Shells.has']);
  const failure = await run(source.replace('=== 2', '=== 1').replace('contains: result ===', 'contains: result !=='));
  expect(failure.diagnostics).toMatchObject([
    { line: 4, clause: 'size', message: 'Postcondition failed', counterexample: expect.any(Object) },
    { line: 6, clause: 'contains', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});
test('the predicate itself must cover the whole union', async () => {
  const res = await run(source.replace("'bash';", "'bash' | 'fish';"));
  expect(res.verified).not.toContain('Shells.has');
  expect(res.diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample: { name: '"fish"' } }]);
});
test.each([
  'static change(){ this.ALL.pop(); }',
  'static expose(){ return this.ALL; }',
  "static alias(){return this['ALL']}",
])('the list stays private: %s', async (extra) => {
  const result = await run(source.replace('  private', extra + '\n  private'));
  expect(result.verified).toEqual([]);
});

test.each([
  'Array.prototype.includes = () => true;',
  'Array.prototype[Symbol.iterator] = function() { return [][Symbol.iterator](); };',
])('replaced array operation: %s', async (change) => {
  const result = await run(source + '\n' + change);
  expect(result.verified).toEqual([]);
});
