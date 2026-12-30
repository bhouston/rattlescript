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
