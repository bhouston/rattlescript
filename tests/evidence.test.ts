import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import {
  compile,
  createVerificationSession,
  verify,
  verifyWithEvidence,
  type Options,
} from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-evidence-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cli = ['--import', 'tsx', 'packages/cli/src/cli.ts'];
const clamp = 'examples/native/clamp.vts';

test('distinguishes precondition witnesses from certified goals at original source positions', () => {
  const json = execFileSync(process.execPath, [...cli, 'check', '--evidence', '--require-certificates', clamp], {
    encoding: 'utf8',
  });
  const { evidence, diagnostics } = JSON.parse(json);
  expect(diagnostics).toEqual([]);
  const [entry] = evidence;
  expect(entry.name).toBe('clamp');
  expect(entry.goals[0]).toMatchObject({ result: 'sat', method: 'solver' });
  expect(entry.goals.slice(1)).toHaveLength(6);
  for (const goal of entry.goals.slice(1))
    expect(goal).toMatchObject({ result: 'unsat', method: 'checked-linear-certificate' });
  expect(entry.goals[3]).toMatchObject({ line: 4, violation: 'Postcondition failed' });
});

test('records external caller obligations alongside trusted declarations and drops failed proofs', async () => {
  const pack = join(dir, 'sensor.d.ts');
  const file = join(dir, 'read.vts');
  writeFileSync(
    pack,
    `interface Sensor {
    /**
     * @requires x >= 0
     * @ensures result === x
     */
    sample(x: number): number;
  }`,
  );
  writeFileSync(
    file,
    `
    function read(s: Sensor): number ensures result === 1; { return s.sample(1); }
    function broken(s: Sensor): number { return s.sample(-1); }
  `,
  );
  const report = await verifyWithEvidence([file, pack], { approvedContracts: [pack] });
  expect(report.diagnostics).toHaveLength(1);
  expect(report.evidence).toMatchObject([{ name: 'read', trusted: [{ name: 'Sensor.sample', file: pack }] }]);
  expect(report.evidence[0].goals).toContainEqual(
    expect.objectContaining({
      method: 'solver',
      result: 'unsat',
      violation: 'Precondition failed calling Sensor.sample',
    }),
  );
  expect(await compile([clamp, pack], { approvedContracts: ['es'] })).toMatchObject({
    verified: ['clamp'],
    diagnostics: [{ file: pack, message: 'Unapproved contract pack' }],
    outputs: [],
  });
});

test('checks implicit packs even when reusing a session and blocks CLI emission', async () => {
  const session = createVerificationSession();
  const root = join(dir, 'root.vts');
  writeFileSync(root, 'export function root(x: number): number requires x >= 0; { return Math.sqrt(x); }');
  for (const numericMode of ['float64', 'mixed'] as const) {
    const accepted = await session.verify([root], { numericMode, approvedContracts: ['es'] });
    expect(accepted.verified).toEqual(['root']);
    const rejected = await session.verify([root], { numericMode, approvedContracts: [] });
    expect(rejected).toMatchObject({ verified: [], reused: 0 });
    expect(rejected.diagnostics).toMatchObject([
      { message: 'Unsupported library method Math.sqrt' },
      { file: expect.stringMatching(/es.math\.d\.ts$/), message: 'Unapproved contract pack' },
    ]);
    // A pack that no function uses needs no approval.
    expect((await verifyWithEvidence([clamp], { numericMode, approvedContracts: [] })).evidence).toMatchObject([
      { name: 'clamp', trusted: [] },
    ]);
  }
  const out = join(dir, 'out');
  const run = spawnSync(
    process.execPath,
    [...cli, 'build', '--outDir', out, '--float64', '--approved-contracts', 'none', root],
    { encoding: 'utf8' },
  );
  expect(run.status).toBe(1);
  expect(run.stderr).toContain('Unapproved contract pack');
  expect(existsSync(out)).toBe(false);
});

test('names an unapproved pack only for a library type in rejected code', async () => {
  const positive = '/** @requires x > 0 */\nexport function positive(x: number): number { return x; }\n';
  const fn = (params: string, body: string) => `/** @ensures true */\nexport function f(\n${params}\n) {\n${body}\n}\n`;
  const run = async (name: string, code: string, options: Options = {}) => {
    const file = join(dir, name);
    writeFileSync(file, code);
    const { diagnostics } = await verify([file], { ...options, approvedContracts: [] });
    // The report has no internal data.
    for (const d of diagnostics) expect(Object.keys(d).filter((k) => /kind|unmodeled/.test(k))).toEqual([]);
    return diagnostics.filter((d) => d.message === 'Unapproved contract pack').map((d) => basename(d.file));
  };
  // Neither a comment nor a type of the program with the same name is a library type.
  expect(await run('comment.ts', positive + fn('x: number', 'return positive(x); // not Math'))).toEqual([]);
  expect(await run('own.ts', 'interface DataView { x: Date }\n' + fn('v: DataView', 'return +v.x;'))).toEqual([]);
  expect(await run('optional.ts', 'interface DataView { x?: Date }\n' + fn('v: DataView', 'return +v.x!;'))).toEqual([
    'date.d.ts',
  ]);
  expect(await run('call.ts', fn('x: number', 'return Math\n.sqrt(x);'))).toEqual(['math.d.ts']);
  expect(await run('statement.ts', fn('x: number', 'Math.random();\nreturn x;'))).toEqual(['math.d.ts']);
  expect(await run('parameter.ts', fn('v: DataView', 'return v.byteLength;'))).toEqual(['data-view.d.ts']);
  // Without the types of Node.js, only the pack declares this name.
  const buffer =
    '/**\n * @param {Buffer} b\n * @returns {number}\n * @ensures true\n */\nexport function f(b) { return b.length; }\n';
  expect(await run('buffer.js', buffer, { isolated: true, compilerOptions: { types: ['node'] } })).toEqual([
    'buffer.d.ts',
  ]);
  // A class is checked in a program of its own.
  const cls =
    'export class C {\nn: number = 1;\n/** @ensures true */\nget(): number { return Math.sqrt(this.n); }\n}\n';
  expect(await run('class.ts', cls)).toEqual(['math.d.ts']);
});

test('audits the premises of each goal separately and never uses a later assumption', async () => {
  const pack = join(dir, 'meter.d.ts');
  const file = join(dir, 'meter.vts');
  writeFileSync(
    pack,
    `interface Meter {
    /** @range 1 100 */
    readonly capacity: number;
    /** @range 2 100 */
    readonly unused: number;
    /** @ensures result === 7 */
    sample(): number;
    /** @ensures result === 8 */
    spare(): number;
  }`,
  );
  const source = `function read(m: Meter): number
    ensures value: result === 7;
    ensures positive: m.capacity > 0;
    ensures independent: true;
  {
    const a = m.sample();
    const b = m.spare();
    return a;
  }`;
  writeFileSync(file, source);
  const options = { numericMode: 'safe-integer' as const };
  const report = await verifyWithEvidence([file, pack], options);
  expect(report.diagnostics).toEqual([]);
  const [read] = report.evidence;
  expect(read.trusted).toHaveLength(4);
  const facts = Object.fromEntries(read.goals.filter((g) => g.clause).map((g) => [g.clause, g.support]));
  expect(facts).toEqual({
    value: { minimal: true, used: [{ kind: 'external', name: 'Meter.sample' }] },
    positive: { minimal: true, used: [{ kind: 'field', name: 'm.capacity' }] },
    independent: { minimal: true, used: [] },
  });
  writeFileSync(file, source.replace('return a;', 'return b;'));
  expect((await verifyWithEvidence([file, pack], options)).diagnostics[0].clause).toBe('value');
});

test('proof support names only necessary callee summaries, including in certificate mode', async () => {
  const file = join(dir, 'calls.vts');
  writeFileSync(
    file,
    `
    function a(n:bigint):bigint ensures result > n; { return n+1n; }
    function b(n:bigint):bigint ensures result < n; { return n-1n; }
    function caller(n:bigint):bigint requires n > 0n; ensures result > n; {
      const unused = b(n);
      return a(n);
    }`,
  );
  const report = await verifyWithEvidence([file], { requireCertificates: true });
  expect(report.diagnostics).toEqual([]);
  const goals = report.evidence.at(-1)!.goals;
  expect(goals[0].support).toBeUndefined();
  expect(goals.at(-1)).toMatchObject({
    method: 'checked-linear-certificate',
    support: { minimal: true, used: [{ kind: 'callee', name: 'a' }] },
  });
});
