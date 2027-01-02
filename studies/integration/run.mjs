import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { check } from '../expansion/check.mjs';
import { checkout, fetchProject } from './checkout.mjs';
import { evaluate, select } from './expectations.mjs';
import projects from './projects.json' with { type: 'json' };

const {
  positionals: [command, ...names],
  values: { feature, required, available },
} = parseArgs({
  allowPositionals: true,
  options: { feature: { type: 'string' }, required: { type: 'boolean' }, available: { type: 'boolean' } },
});
if (available && (command !== 'test' || required))
  throw new Error('Use --available only with test and without --required');
const here = import.meta.dirname;

async function coverage(name) {
  const { default: studies } = await import('../expansion/projects.json', { with: { type: 'json' } });
  if (!Object.hasOwn(studies, name)) throw new Error('Unknown coverage project ' + name);
  const temp = mkdtempSync(join(tmpdir(), 'verifyscript-study-'));
  try {
    fetchProject(temp, name, studies[name].ref);
    execFileSync(process.execPath, [join(here, '../expansion/compare.mjs'), name, temp], { stdio: 'inherit' });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function testProject(cwd, { name, args, expectations }) {
  const files = [...new Set(expectations.map((e) => e.target.split('#')[0]))];
  const output = resolve('build/integration');
  mkdirSync(output, { recursive: true });
  const report = check(
    cwd,
    join(output, name),
    [resolve(here, '../../packages/cli/dist/cli.js')],
    ['--no-config', '--clause-coverage', ...args, ...files],
  );
  for (const expectation of expectations) {
    const { actual, passed } = evaluate(cwd, report, expectation);
    console.log(
      passed ? 'PASS' : 'FAIL',
      name,
      expectation.target,
      expectation.clause ?? '',
      actual,
      'expected',
      expectation.expect,
    );
    if (!passed) process.exitCode = 1;
  }
}

if (command === 'coverage' && names.length === 1 && !required && feature === undefined) await coverage(names[0]);
else if (command === 'update' && names.length === 2 && !required && feature === undefined) {
  const [name, ref] = names;
  const [project] = select(projects, [name]);
  testProject(checkout(name, ref, true), project);
  if (!process.exitCode) {
    projects[name].ref = ref;
    const { format } = await import('oxfmt');
    const manifest = join(here, 'projects.json');
    const { code, errors } = await format(manifest, JSON.stringify(projects, null, 2), { printWidth: 120 });
    if (errors.length) throw new Error('Cannot format integration manifest');
    writeFileSync(manifest, code);
  }
} else if (command === 'test' || command === 'checkout') {
  for (const project of select(projects, names, feature)) {
    const { name, ref } = project;
    const cwd = checkout(name, ref, command === 'checkout');
    if (!cwd) {
      if (required) throw new Error('Missing required checkout for ' + name + ' at ' + ref);
      console.log('SKIP', name, 'run pnpm studies checkout', name);
    } else if (command === 'test') testProject(cwd, project);
    else console.log(name, cwd);
  }
} else
  throw new Error(
    'Expected checkout [names], test [names] [--feature name] [--available | --required], update name sha or coverage name',
  );
