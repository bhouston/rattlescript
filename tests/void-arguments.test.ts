import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'void-arguments-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const callee = `/** @pure notify
 * @ensures result === n */
function pass(n: bigint, notify: (x: bigint) => void): bigint {
  notify(n);
  return n;
}`;
test.each(['(x) => {}', '(x) => x + 1n', 'report'])('passes %s to a pure void parameter', async (arg) => {
  const source = `${callee}
  /** ${arg === 'report' ? '@pure report' : ''}
   * @ensures target: result === n */
  export function subject(n: bigint${arg === 'report' ? ', report: (x: bigint) => void' : ''}): bigint { return pass(n, ${arg}); }`;
  await expectProofPair({
    source,
    property: 'result === n',
    replacement: 'result !== n',
    witness: { n: expect.any(String) },
  });
});
test.each([
  ['(x) => 1n / x', 'Division by zero'],
  ['(x) => n++', 'assign'],
  ['async (x) => {}', 'async'],
])('rejects %s', async (arg, message) => {
  const file = join(dir, 'unsafe.ts');
  writeFileSync(
    file,
    callee + '\n/** @ensures true */\nexport function subject(n: bigint): bigint { return pass(n, ' + arg + '); }',
  );
  const result = await verify([file]);
  expect(result.verified).not.toContain('subject');
  expect(result.diagnostics.map((d) => d.message).join(' ')).toContain(message);
});

test('an effectful notification cannot satisfy a pure parameter', async () => {
  const file = join(dir, 'impure.ts');
  writeFileSync(
    file,
    `${callee}
  /** @ensures true */
  export function subject(n: bigint, report: (x: bigint) => void): bigint {
    return pass(n, report);
  }`,
  );
  const result = await verify([file]);
  expect(result.verified).not.toContain('subject');
  expect(result.diagnostics[0]?.message).toContain('@pure');
});
