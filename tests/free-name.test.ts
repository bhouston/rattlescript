import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const source = `/**
 * @requires used.size < Number.MAX_SAFE_INTEGER
 * @ensures target: !used.has(result)
 */
export function freeName(name: string, used: ReadonlySet<string>): string {
  let count = 1;
  let free = name;
  /**
   * @invariant 1 <= count && count <= used.size + 1
   * @decreases used.size + 1 - count
   */
  while (used.has(free)) {
    free = \`\${name}-\${count}\`;
    count++;
  }
  return free;
}`;
test('search for a free name', async () => {
  await expectProofPair({
    name: 'freeName',
    source,
    property: '!used.has(result)',
    replacement: 'used.has(result)',
    witness: {},
  });
});

test.each([
  ['a later counter', 'let count = 1;', 'let count = 2;', 'x'],
  ['a repeated candidate', 'let free = name;', "let free = 'x-1';", 'x-1'],
  ['a constant candidate', '${name}-${count}', '${name}', 'x'],
])('the counting argument excludes %s', async (_, before, after, member) => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-name-'));
  try {
    const file = join(dir, 'name.ts');
    const text = source
      .replace(before, after)
      .replace('used.size < Number.MAX_SAFE_INTEGER', `name === 'x' && used.size === 1 && used.has('${member}')`);
    writeFileSync(file, text);
    const result = await verify([file]);
    expect(result.diagnostics).toMatchObject([
      { message: expect.stringMatching(/^Loop invariant not preserved/), counterexample: expect.any(Object) },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
