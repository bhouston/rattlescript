import { test, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyWithAssumptions } from '../packages/core/src/index.js';

test.each(['Set', 'Map'])('closed consumers of an exported Readonly%s (#3201)', async (kind) => {
  const dir = mkdtempSync(join(tmpdir(), 'closed-'));
  try {
    const file = join(dir, 'subject.ts');
    const other = join(dir, 'use.ts');
    const declaration =
      kind === 'Set'
        ? "export const marks: ReadonlySet<string> = new Set(['rule','grid']);"
        : "export const marks: ReadonlyMap<string,number> = new Map([['rule',1],['grid',2]]);";
    const run = async (claim: string, use = '', closedCollectionImports = true) => {
      writeFileSync(
        file,
        `${declaration}
/** @ensures target: implies(type === 'bar', ${claim}) */
export function isMark(type:string):boolean { return marks.has(type); }`,
      );
      writeFileSync(other, `import {marks as other} from './subject.js'; ${use}`);
      return verifyWithAssumptions([file, other], { closedCollectionImports, contractsOnly: true });
    };
    expect(await run('!result', "function use() { return other.has('rule'); }")).toMatchObject({
      verified: ['isMark'],
      diagnostics: [],
      assumptions: [{ closedCollectionImports: true }],
    });
    expect((await run('result')).diagnostics).toMatchObject([
      { line: 2, clause: 'target', message: 'Postcondition failed', counterexample: { type: '"bar"' } },
    ]);
    for (const use of [
      'export const escape = other;',
      'function clear() { (other as any).clear(); }',
      'export {other};',
      '',
    ]) {
      const report = await run('!result', use, !!use);
      expect(report.verified).not.toContain('isMark');
      expect(report.diagnostics.map((d) => d.message).join(' ')).toContain('It is exported');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
