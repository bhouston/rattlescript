import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import { discount } from '../examples/discount.js';
import { generateLeanProof } from '../packages/core/src/lean.js';
import { command } from '../packages/cli/src/commands/export-lean.js';
import { runCli, type Commands } from '../packages/cli/src/run.js';

const dir = mkdtempSync(join(tmpdir(), 'vsc-lean-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = 'examples/discount.js';
const source = readFileSync(file, 'utf8');
function fixture(code: string) {
  const path = join(dir, 'test.js');
  writeFileSync(path, code);
  return path;
}

test('the theorem states every guarantee about the generated function', async () => {
  const proof = await generateLeanProof(file);
  expect(proof.lean).toContain('if (_arg_coupon ≥ _arg_price) then (0 : Int) else (_arg_price - _arg_coupon)');
  expect(proof.lean).toContain('exact ⟨0, 0, by decide⟩');
  expect(proof.lean).toContain('let _result := model_discount _arg_price _arg_coupon');
  expect(proof.lean).toContain('((_result ≥ (0 : Int)) ∧ (_result ≤ _arg_price))');
  expect(proof.lean).toContain('((_arg_coupon ≥ _arg_price) ∨ ((_result + _arg_coupon) = _arg_price))');
  expect(proof.lean).toContain('((_arg_coupon < _arg_price) ∨ (_result = (0 : Int)))');
  expect(proof.lean).not.toMatch(/sorry|axiom/);
  expect(await generateLeanProof(file)).toEqual(proof);
  const changed = await generateLeanProof(fixture(source.replace('price >= 0n', 'price > 0n')), [1n, 0n]);
  expect(changed.sourceHash).not.toBe(proof.sourceHash);
  expect(changed.contractHash).not.toBe(proof.contractHash);
});

test('handles early returns and negative constants without a precondition', async () => {
  const proof = await generateLeanProof(
    fixture(`/**
 * @param {bigint} value
 * @returns {bigint}
 * @ensures result !== -2n
 */
export function sign(value) {
  if(value > 0n) return 1n;
  if(value < 0n) return -1n;
  return 0n;
}`),
  );
  expect(proof.lean).toContain('else (if (_arg_value < (0 : Int)) then (-(1 : Int)) else (0 : Int))');
  expect(proof.lean).toContain('(_result ≠ (-(2 : Int)))');
});

test('rejects failed verification, bad witnesses and unsupported statements or expressions', async () => {
  await expect(generateLeanProof(fixture(source.replace('price - coupon', 'price + coupon')))).rejects.toThrow(
    /Postcondition failed/,
  );
  await expect(generateLeanProof(file, [-1n, 0n])).rejects.toThrow(/satisfies every precondition/);
  await expect(generateLeanProof(file, [1n])).rejects.toThrow(/one bigint witness/);
  await expect(
    generateLeanProof(fixture(source.replace('return coupon', 'const x = price; return coupon'))),
  ).rejects.toThrow(/return statements/);
  await expect(generateLeanProof(fixture(source.replace('price - coupon', 'price * 1n - coupon')))).rejects.toThrow(
    /Unsupported Lean expression/,
  );
  await expect(generateLeanProof(fixture(source.replace('export ', '')))).rejects.toThrow(/named exported/);
});

const run = (...args: string[]) => runCli(['export-lean', file, ...args], async () => [command] as Commands);

test('CLI records reproducible provenance and emits nothing for invalid metadata', async () => {
  const previous = process.exitCode;
  const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await run('--package', 'bad@latest');
    await run('--source-path', '../other');
    await run('--witness', 'x');
    expect(out).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
    await run(
      '--package',
      '@demo/math@1.2.3',
      '--source-path',
      'src/math.js',
      '--witness=5,3',
      '--patch',
      fixture('patch'),
    );
    const output = out.mock.calls[0]?.[0];
    expect(output).toContain('-- @demo/math@1.2.3 / src/math.js / export discount');
    expect(output).toContain('SHA-256 patch test.js');
    expect(output).toContain('exact ⟨5, 3, by decide⟩');
    expect(output).not.toContain(process.cwd());
  } finally {
    out.mockRestore();
    error.mockRestore();
    process.exitCode = previous;
  }
});

test.runIf(process.env.LEAN)('Lean checks the theorem and boundary cases and rejects a broken definition', async () => {
  const { lean } = await generateLeanProof(file);
  const inputs = [
    [0n, 0n],
    [4n, 3n],
    [4n, 4n],
    [4n, 5n],
    [2n ** 80n, 1n],
  ] as const;
  const examples = inputs.map(
    ([price, coupon]) => `example : model_discount ${price} ${coupon} = ${discount(price, coupon)} := by decide`,
  );
  const script = join(dir, 'Discount.lean');
  const check = (code: string) => {
    writeFileSync(script, code);
    return spawnSync(process.env.LEAN!, ['-DwarningAsError=true', script], { encoding: 'utf8' });
  };
  const valid = check(lean + '\n' + examples.join('\n'));
  expect(valid.status, valid.stdout + valid.stderr).toBe(0);
  const invalid = check(lean.replace('_arg_price - _arg_coupon', '_arg_price + _arg_coupon'));
  expect(invalid.status).toBe(1);
});
