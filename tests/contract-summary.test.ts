import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { createVerificationSession, verify, type ContractSummary } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'contract-summary-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('counts clauses once across return paths, exemptions and cached runs', async () => {
  const file = join(dir, 'input.vts');
  writeFileSync(
    file,
    `spec function valid(x: float64): boolean {return x >= 0;}
function empty(): void {}
export function abs(x: float64): float64
  requires x === x;
  ensures valid(result);
{if(x < 0) return -x; return x;}`,
  );
  const session = createVerificationSession();
  const summaries: ContractSummary[] = [];
  const run = () => session.verify([file], { requirePostconditions: true, onSummary: (s) => summaries.push(s) });
  expect((await run()).diagnostics).toEqual([]);
  expect(summaries).toMatchObject([
    { name: 'valid', requiresPostcondition: false },
    { name: 'empty', requiresPostcondition: false },
    { name: 'abs', file, requiresPostcondition: true, preconditions: 1, postconditions: 1 },
  ]);
  const first = summaries.splice(0);
  expect((await run()).reused).toBe(3);
  expect(summaries).toEqual(first);
});

test('isolated writes count original method tags, including literal true', async () => {
  const file = join(dir, 'methods.js');
  writeFileSync(
    file,
    `class Vector {
    /** @param {number} s
     * @ensures result === this
     * @ensures Object.is(this.x, s)
     * @ensures placeholder: (true)
     */
    set(s) { this.x = s; return this; }
  }`,
  );
  const summaries: ContractSummary[] = [];
  const report = await verify([file], {
    isolated: true,
    requirePostconditions: true,
    onSummary: (s) => summaries.push(s),
  });
  expect(report).toEqual({ verified: ['Vector.set'], diagnostics: [] });
  expect(summaries).toMatchObject([{ name: 'Vector.set', postconditions: 3, trivialPostconditions: 1 }]);
});
