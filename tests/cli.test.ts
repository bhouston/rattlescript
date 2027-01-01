import { execFileSync, spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';

const cli = ['--import', 'tsx', 'packages/cli/src/cli.ts'];

const run = (...args: string[]) => execFileSync(process.execPath, [...cli, ...args], { encoding: 'utf8' });

test('CLI reports every input file in structured output', () => {
  const output = run('check', '--json', 'examples/refund.js', 'examples/native/discount.vts');
  expect(JSON.parse(output)).toMatchObject({
    verified: ['refund', 'discount'],
    diagnostics: [],
    summaries: [
      { name: 'refund', postconditions: 4 },
      { name: 'discount', postconditions: 3 },
    ],
  });
}, 15000);

test('CLI separates verification failures from usage errors', () => {
  const error = spawnSync(process.execPath, [...cli, 'examples/failing/caller.ts'], {
    encoding: 'utf8',
  });
  expect(error.status).toBe(1);
  expect(error.stderr).toContain('Precondition failed calling withdraw');
  expect(error.stderr).toContain('balance = 0');
  const usage = spawnSync(process.execPath, [...cli, 'check', '--nope'], { encoding: 'utf8' });
  expect(usage.status).toBe(2);
  expect(usage.stderr).toContain('Usage: vsc <command> --help');
}, 15000);

test('OpenCLI describes the same file commands and flags as help', () => {
  const { commands } = JSON.parse(run('__opencli'));
  expect(commands['vsc check'].aliases ?? []).not.toContain('$0');
  expect(Object.keys(commands).toSorted()).toEqual([
    'vsc build',
    'vsc check',
    'vsc explore-aliases',
    'vsc export-lean',
    'vsc export-tla',
    'vsc replay',
    'vsc suggest',
    'vsc test',
  ]);
  for (const name of ['check', 'build']) {
    const command = commands['vsc ' + name];
    expect(command.args).toMatchObject([{ name: 'files', required: false, variadic: true }]);
    const help = run(name, '--help');
    expect(help).toContain(`vsc ${name} `);
    for (const flag of command.flags) expect(help).toContain('--' + flag.name);
    expect(command.flags).toContainEqual(
      expect.objectContaining({ name: name === 'check' ? 'gen-tests' : 'checked-exports' }),
    );
  }
});

test.each(['default', 'plain'])(
  'streams each result once without terminal controls in logs (%s)',
  (reporter) => {
    const result = spawnSync(
      process.execPath,
      [...cli, 'check', 'examples/failing/caller.ts', '--reporter', reporter],
      {
        encoding: 'utf8',
        env: { ...process.env, NO_COLOR: undefined, FORCE_COLOR: '1' },
      },
    );
    expect(result.status).toBe(1);
    expect(result.stdout.match(/✓ withdraw/g)).toHaveLength(1);
    expect(result.stderr).toContain('✗ payFee');
    expect(result.stderr).toContain('Precondition failed');
    expect(result.stdout + result.stderr).not.toContain('\x1b');
    expect(result.stdout + result.stderr).not.toMatch(/\r(?!\n)/);
  },
  15000,
);

test('review progress stays on stderr and preserves the JSON report and failure status', () => {
  const args = [...cli, 'check', '--review', '--json', 'examples/failing/caller.ts'];
  const check = (...flags: string[]) =>
    spawnSync(process.execPath, [...args, ...flags], {
      encoding: 'utf8',
    });
  const quiet = check();
  expect(quiet.stderr).toBe('');
  expect(quiet.status).toBe(1);
  const logged = check('--progress');
  expect(logged.status).toBe(quiet.status);
  expect(JSON.parse(logged.stdout)).toEqual(JSON.parse(quiet.stdout));
  expect(logged.stderr.trimEnd().split(/\r?\n/)).toEqual([
    'checking withdraw (0 checks completed)',
    'verified withdraw (1 check completed)',
    'checking payFee (1 check completed)',
    'failed payFee (2 checks completed)',
    'reviewing withdraw (0 reviews completed)',
    'reviewed withdraw (1 review completed)',
  ]);
}, 30000);

test('review progress counts across files in a successful run', () => {
  const result = spawnSync(
    process.execPath,
    [...cli, 'check', '--review', '--json', '--progress', 'examples/refund.js', 'examples/native/discount.vts'],
    { encoding: 'utf8' },
  );
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout).verified).toEqual(['refund', 'discount']);
  expect(result.stderr).toContain('reviewed discount (2 reviews completed)');
}, 30000);
