import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { generateLinearProof, replayLinearProof, verify } from '../packages/core/src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'replay-linear-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function program(minimum: number) {
  const file = join(dir, 'bound.vts');
  writeFileSync(
    file,
    `export function bound(x:bigint):bigint
    requires x >= ${minimum}n;
    ensures result >= 1n;
    {return x + 1n;}`,
  );
  return [file];
}

test('replay serialized guarded proofs independently of solver obligation checks', async () => {
  const files = ['examples/native/clamp.vts'];
  const { proof, diagnostics } = await generateLinearProof(files);
  expect(diagnostics).toEqual([]);
  expect(proof?.steps.some((s) => s.rule === 'linear-combination' && s.weights.length > 1)).toBe(true);
  const categories: string[] = [];
  const report = await replayLinearProof(files, JSON.parse(JSON.stringify(proof)), {
    onQuery: (q) => categories.push(q.category),
  });
  expect(report).toEqual({ verified: ['clamp'], diagnostics: [] });
  expect(categories).toEqual(['feasibility']);
});

test('changing just one premise invalidates the recording even for a still valid theorem', async () => {
  const { proof } = await generateLinearProof(program(0));
  expect((await replayLinearProof(program(0), proof)).diagnostics).toEqual([]);
  expect((await verify(program(1))).diagnostics).toEqual([]);
  const stale = await replayLinearProof(program(1), proof);
  expect(stale.verified).toEqual([]);
  expect(stale.diagnostics[0].message).toContain('premises changed');
  expect((await replayLinearProof(program(-1), proof)).diagnostics[0].message).toContain('Stale proof');
});

test('reject stale, missing, extra and unsupported steps, malformed weights and unsupported formats', async () => {
  const files = program(0);
  const { proof } = await generateLinearProof(files);
  const step = proof!.steps.filter((s) => s.rule === 'linear-combination').find((s) => s.weights.length > 0)!;
  expect(step.weights.length).toBeGreaterThan(0);
  const error = async (input: unknown) => (await replayLinearProof(files, input)).diagnostics[0]?.message;
  expect(await error({})).toContain('Unsupported linear proof format');
  expect(await error({ ...proof, steps: [] })).toContain('Missing proof step');
  expect(await error({ ...proof, steps: [...proof!.steps, step] })).toContain('unused steps');
  expect(
    await error({ ...proof, steps: proof!.steps.map((s) => (s === step ? { ...s, rule: 'trust-me' } : s)) }),
  ).toContain('Unsupported');
  for (const value of ['0', '-1', '1.5', '1'.repeat(1250)]) {
    const weights = step.weights.map((row) => row.map(() => value));
    expect(await error({ ...proof, steps: proof!.steps.map((s) => (s === step ? { ...s, weights } : s)) })).toContain(
      'Invalid linear proof weights',
    );
  }
  step.formulas[0] = 'false';
  expect(await error(proof)).toContain('Stale proof');
});

test('unsupported proof generation reports the gap and publishes no partial proof', async () => {
  const file = join(dir, 'square.vts');
  writeFileSync(file, 'export function square(x:bigint):bigint ensures result >= x; { return x*x; }');
  const report = await generateLinearProof([file]);
  expect(report.proof).toBeUndefined();
  expect(report.diagnostics[0].message).toContain('Unsupported linear proof step');
});

test('malformed proof headers identify errors even without a source path', async () => {
  const format = 'verifyscript-linear-v1';
  for (const input of [null, 'proof', { format: 'future' }, { format }, { format, steps: {} }]) {
    expect(await replayLinearProof([], input)).toMatchObject({
      verified: [],
      diagnostics: [{ file: '<proof>', message: 'Unsupported linear proof format' }],
    });
  }
});

test('replay validates branch and row dimensions before accepting a witness', async () => {
  const files = program(0);
  const { proof } = await generateLinearProof(files);
  const step = proof!.steps.find((s) => s.rule === 'linear-combination' && s.weights.length > 0);
  if (step?.rule !== 'linear-combination') throw new Error('Missing witness');
  const replace = async (patch: object) => {
    const steps = proof!.steps.map((s) => (s === step ? { ...s, ...patch } : s));
    return (await replayLinearProof(files, { ...proof, steps })).diagnostics[0]?.message;
  };
  const [row, ...rest] = step.weights;
  for (const weights of [null, [], [null, ...rest], [[...row, '0'], ...rest], [row.map(Number), ...rest]]) {
    expect(await replace({ weights })).toContain('Invalid linear proof weights');
  }
  for (const change of [{ file: '' }, { name: '' }, { goal: -1 }, { formulas: null }, { formulas: [] }]) {
    expect(await replace(change)).toContain('Stale proof step');
  }
});

test('record the length-limited proof and recheck normal return feasibility on replay', async () => {
  const file = join(dir, 'add.vts');
  const files = [file];
  const add = (requires = '') =>
    writeFileSync(
      file,
      `export function add(xs: readonly int[], x: int): int
    ${requires}
    ensures result <= 4294967295;
    {const ys = [...xs, x]; return ys.length;}`,
    );
  add();
  expect((await verify(files, { requireCertificates: true })).diagnostics).toEqual([]);
  const { proof, diagnostics } = await generateLinearProof(files);
  expect(diagnostics).toEqual([]);
  expect(proof!.steps.every((s) => s.limited)).toBe(true);
  const categories: string[] = [];
  expect((await replayLinearProof(files, proof, { onQuery: (q) => categories.push(q.category) })).diagnostics).toEqual(
    [],
  );
  expect(categories).toEqual(['feasibility']);
  expect((await replayLinearProof(files, { ...proof, steps: proof!.steps.slice(0, -1) })).verified).toEqual([]);
  delete proof!.steps[0].limited;
  expect((await replayLinearProof(files, proof)).verified).toEqual([]);
  add('requires xs.length === 4294967295;');
  expect((await verify(files, { requireCertificates: true })).verified).toEqual([]);
});

test('replay instantiates a quantified array bound at the read index', async () => {
  const file = join(dir, 'read.vts');
  const code = `export function pick(xs: readonly bigint[], i: int): bigint
    requires 0 <= i && i < xs.length;
    requires forall(0, xs.length, k => xs[k] >= 0n);
    ensures result >= 0n;
    { return xs[i]; }`;
  writeFileSync(file, code);
  expect((await verify([file], { requireCertificates: true })).verified).toEqual(['pick']);
  const { proof } = await generateLinearProof([file]);
  expect((await replayLinearProof([file], JSON.parse(JSON.stringify(proof)))).verified).toEqual(['pick']);
  writeFileSync(file, code.replace('xs[k] >= 0n', 'xs[k] >= -1n'));
  expect((await verify([file], { requireCertificates: true })).verified).toEqual([]);
  expect((await replayLinearProof([file], proof)).verified).toEqual([]);
});

test('a string length certificate also needs a possible normal return', async () => {
  const file = join(dir, 'duplicate.vts');
  const code = `export function duplicate(s: string): int
    ensures s.length < 2147483648;
    { return (s + s).length; }`;
  writeFileSync(file, code);
  const { proof } = await generateLinearProof([file]);
  expect(proof?.steps.every((s) => s.limited)).toBe(true);
  expect((await replayLinearProof([file], proof)).verified).toEqual(['duplicate']);
  writeFileSync(file, code.replace('ensures', 'requires s.length >= 2147483648; ensures'));
  const report = await verify([file], { requireCertificates: true });
  expect(report.diagnostics[0]?.message).toMatch(/^Every permitted input throws/);
  expect((await replayLinearProof([file], proof)).verified).toEqual([]);
});

test('replay compares floating values by order and distinguishes NaN', async () => {
  const file = join(dir, 'order.ts');
  const code = `/** @requires x <= 0
 * @ensures result >= 0 */
export function reverse(x:number):number {return -x;}
/** @requires x <= y && y <= z
 * @ensures result <= z */
export function lower(x:number,y:number,z:number):number {return x;}
/** @requires x >= 0
 * @ensures result >= 0 */
export function square(x:number):number {return x*x;}
/** @requires !Number.isNaN(x)
 * @ensures result >= x */
export function size(x:number):number {return Math.abs(x);}`;
  writeFileSync(file, code);
  const expected = ['reverse', 'lower', 'square', 'size'];
  expect((await verify([file], { requireCertificates: true })).verified).toEqual(expected);
  const { proof } = await generateLinearProof([file]);
  expect((await replayLinearProof([file], JSON.parse(JSON.stringify(proof)))).verified).toEqual(expected);
  writeFileSync(file, code.replace('@requires !Number.isNaN(x)', ''));
  expect((await verify([file], { requireCertificates: true })).verified).not.toContain('size');
  expect((await replayLinearProof([file], proof)).diagnostics.length).toBeGreaterThan(0);
});
