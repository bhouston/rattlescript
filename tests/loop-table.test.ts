import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const setup = `const digits: string[] = [];
for (let i = 0; i < 10; ++i) {
  digits.push(String(i));
}`;

test('read a table initialized by a module loop', async () => {
  await expectProofPair({
    source: `${setup}
/**
 * @numeric int
 * @requires 0 <= digit && digit < 10
 * @ensures target: result.length === 1
 */
export function subject(digit: number): string { return digits[digit]; }`,
    property: 'result.length === 1',
    replacement: "digit !== 2 || result !== '2'",
    witness: { digit: '2' },
  });
});

test('the table starts with the initial counter value', async () => {
  await expectProofPair({
    source: `${setup.replace('i = 0', 'i = 7').replace('++i', 'i++')}
/** @ensures target: result === '8' */
export function subject(): string { return digits[1]; }`,
    property: "result === '8'",
    replacement: "result === '1'",
    witness: { $result: '"8"' },
  });
});

test.each([
  'Array.prototype.push = function () { return 0; };\n' + setup,
  "globalThis.String = (() => 'changed') as any;\n" + setup,
  setup + "\ndigits.push('another');",
  setup.replace('i < 10', 'i < 257'),
  setup.replace('String(i)', 'String(i+1)'),
  setup.replace('++i', 'i += 2'),
  setup.replace('for (', 'const alias = digits;\nfor ('),
])('refuse an unrecognized initialization or a further write in %s', async (code) => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-table-'));
  try {
    const file = join(dir, 'table.ts');
    writeFileSync(
      file,
      `${code}
/** @ensures result === '0' */
export function subject(): string { return digits[0]; }`,
    );
    const report = await verify([file]);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message).join(' ')).toMatch(/whose (contents are|value is) unknown/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
