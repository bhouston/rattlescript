import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithEvidence } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-recursion-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(source: string) {
  const file = join(dir, 'recursion.ts');
  writeFileSync(file, "import { requires, ensures, decreases, assert } from '@verifyscript/core';\n" + source);
  return verify([file]);
}

test('uses the inductive contract for arbitrarily large arguments', async () => {
  const report = await check(`
    function twice(n:bigint):bigint{
      requires(n>=0n);
      ensures((r:bigint)=>r===2n*n);
      decreases(n);
      return n===0n?0n:twice(n-1n)+2n;
    }
    function run():bigint{
      const value=twice(10000000000000000000n);
      assert(value===20000000000000000000n);
      return value;
    }`);
  expect(report).toEqual({ verified: ['twice', 'run'], diagnostics: [] });
}, 30_000);

test.each([
  ['n', 'n', 'Recursive call did not strictly decrease'],
  ['n', 'n+1n', 'Recursive call did not strictly decrease'],
  ['-n', 'n-1n', 'Function measure may be negative'],
  ['n', 'n-2n', 'Precondition failed calling f'],
])('checks measure %s and recursive argument %s', async (rank, arg, message) => {
  const report = await check(`
    function f(n:bigint):bigint{
      requires(n>=0n);
      decreases(${rank});
      return n===0n?0n:f(${arg});
    }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe(message);
});

test('prevents failed inductive contracts from proving claims at call sites', async () => {
  const report = await check(`
    function caller():bigint{return step(3n);}
    function step(n:bigint):bigint{
      requires(n>=0n);
      decreases(n);
      ensures((r:bigint)=>r===n);
      return n===0n?1n:step(n-1n)+1n;
    }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Unverified callee step']);
  expect(report.diagnostics[0]?.counterexample).toEqual({ n: '0', $result: '1' });
});

test('rejects mutual recursion with two constant measures', async () => {
  const report = await check(`
    function first(n:bigint):bigint{decreases(0n);return second(n);}
    function second(n:bigint):bigint{decreases(0n);return first(n);}
  `);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/Recursive call did not strictly decrease/);
});

test('guards recursive hypotheses by the call path', async () => {
  const report = await check(`
    function impossible(n:bigint):boolean {
      requires(n>=0n);
      decreases(n);
      ensures((r:boolean)=>!r && r);
      return n===0n?true:impossible(n-1n);
    }`);
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
  expect(report.diagnostics[0]?.counterexample?.n).toBe('0');
});

const parity = `
function even(n:bigint):boolean {
 requires(n>=0n);
 decreases(n);
 ensures((r:boolean)=>r===(n%2n===0n));
 return n===0n?true:odd(n-1n);
}
function odd(n:bigint):boolean {
 requires(n>=0n);
 decreases(n);
 ensures((r:boolean)=>r===(n%2n===1n));
 return n===0n?false:even(n-1n);
}
function client():boolean{return even(20n);}
`;
test('proves parity by simultaneous induction', async () => {
  expect(await check(parity)).toEqual({ verified: ['even', 'odd', 'client'], diagnostics: [] });
});
test.each([
  ['odd(n-1n)', 'odd(n)', 'Recursive call did not strictly decrease'],
  ['even(n-1n)', 'even(n)', 'Recursive call did not strictly decrease'],
  ['odd(n-1n)', 'odd(n-2n)', 'Precondition failed calling odd'],
  ['decreases(n);', 'decreases(-n);', 'Function measure may be negative'],
  ['decreases(n);', '', 'requires decreases'],
  ['n%2n===1n', 'n%2n===0n', 'Postcondition failed'],
  ['?false:even', '?true:even', 'Postcondition failed'],
])('blocks the whole group and its clients after replacing %s with %s', async (before, after, reason) => {
  const report = await check(parity.replace(before, after));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain(reason);
  expect(report.diagnostics[1]?.message).toBe('Unverified callee even');
});

test('checks every call site and publishes no partial evidence when the second member fails', async () => {
  const file = join(dir, 'edges.ts');
  const source = parity.replace('even(n-1n)', '(n===5n ? even(n) : even(n-1n))');
  writeFileSync(file, "import { requires, ensures, decreases } from '@verifyscript/core';\n" + source);
  const result = await verifyWithEvidence([file], { inlineCalls: true });
  expect(result.evidence).toEqual([]);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]).toMatchObject({
    message: 'Recursive call did not strictly decrease',
    counterexample: { n: '5' },
  });
});
