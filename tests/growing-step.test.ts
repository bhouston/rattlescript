import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, createVerificationSession, verifyWithAssumptions } from '../packages/core/src/verify.js';

const example = 'examples/native/growing-step.rts';
const source = readFileSync(example, 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-step-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function save(code: string, name = 'step.rts') {
  const path = join(dir, name);
  writeFileSync(path, code);
  return path;
}

test('one parametric proof, two concrete contexts and executable dispatch', async () => {
  const result = await compile([example], { checkedExports: true, inlineCalls: true });
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toEqual(['twiceWith', 'addSquare', 'addOffset', 'scalarStep', 'recordStep']);
  const { javascript, declarations } = result.outputs[0];
  expect((javascript + declarations).replace(/\/\*\*.*?\*\//gs, '')).not.toContain('GrowingStep');
  const { scalarStep, recordStep } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript)
  );
  for (const delta of [-4n, 0n, 8n]) {
    const expected = -8n + 2n * (delta * delta + 1n);
    expect(scalarStep(-8n, delta)).toBe(expected);
    expect(recordStep(-8n, delta)).toBe(expected);
  }
});

test('type-only imports support an explicitly read-only context', async () => {
  const file = save(
    `import type {GrowingStep as Step} from '@rattlescript/core';
    function apply<A>(step:Step<A>, x:bigint, ctx:A): bigint {return step(x,ctx);}
    function inc(x:bigint, ctx:{readonly d:bigint}):bigint {return x+ctx.d*ctx.d+1n;}
    export function run(x:bigint): bigint {return apply(inc,x,{d:2n});}`,
    'run.ts',
  );
  const report = await verifyWithAssumptions([file]);
  expect(report.diagnostics).toEqual([]);
  expect(report.assumptions[0].parameters).toEqual([
    { name: 'step', sort: 'GrowingStep<T>' },
    { name: 'x', sort: 'bigint' },
    { name: 'ctx', sort: 'T' },
  ]);
  expect(report.assumptions[2].callees).toEqual(['apply', 'inc']);
});

test('growth must hold for every context even if the actual argument excludes zero', async () => {
  const session = createVerificationSession();
  const code = source.replace('{ offset: delta }', '{ offset: 2n }');
  const file = save(code);
  expect((await session.verify([file])).diagnostics).toEqual([]);
  save(code.replace('amount.offset + 1n', 'amount.offset'));
  const result = await session.verify([file]);
  expect(result.verified).toEqual(['twiceWith', 'addSquare', 'scalarStep']);
  expect(result.reused).toBe(3);
  expect(result.diagnostics[0].message).toContain('Callback obligation failed: addOffset');
  expect(result.diagnostics[0].counterexample?.['amount.offset']).toBe('0');
});

test.each([
  [
    'narrower precondition',
    '): bigint {\n  return n + amount',
    '): bigint requires n > 0n; {\n  return n + amount',
    'preconditions are unsupported',
  ],
  ['writable record', 'readonly offset', 'offset', 'Expected a bigint step with a bigint or readonly record context'],
  ['local alias', 'return n + amount', 'const alias = amount; return n + alias', 'Unsupported callback body'],
  ['unchecked division', '{ offset: delta }', '{ offset: delta / delta }', 'Expected a bigint literal'],
  ['indirect context', '{ offset: delta }', '{ get offset(){return delta;} }', 'Expected a fresh record'],
  ['overspecified result', 'ensures result > n + 1n;', 'ensures result === n + 2n;', 'Postcondition failed'],
])('rejects %s', async (_, before, after, message) => {
  const file = save(source.replace(before, after));
  const result = await compile([file]);
  expect(result.outputs).toEqual([]);
  expect(result.diagnostics.some((d) => d.message.includes(message))).toBe(true);
});

test('a captured write cannot satisfy the pure step contract', async () => {
  const file = save(
    `let captured = { value: 0n };
    ` + source.replace('return n + amount', 'captured.value = n; return n + amount'),
  );
  const report = await compile([file]);
  expect(report.diagnostics.some((d) => d.message.startsWith('Unsupported callback body'))).toBe(true);
  expect(report.outputs).toEqual([]);
});
