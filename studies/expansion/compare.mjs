import { deepStrictEqual } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { assurance } from './assurance.mjs';
import { check as runCheck } from './check.mjs';
import { checkInventory } from './inventory.mjs';
import { compareEffects, compareStores } from './strict-stores.mjs';

const [name, directory, mode] = process.argv.slice(2);
if (mode !== undefined && !['--strict-stores', '--frames', '--identity'].includes(mode))
  throw new Error('Unknown study mode ' + mode);
const here = import.meta.dirname;
const projects = JSON.parse(readFileSync(join(here, 'projects.json'), 'utf8'));
if (!Object.hasOwn(projects, name) || !directory) throw new Error('Expected a study name and a disposable checkout');
const { manager, setup } = projects[name];
const cli = resolve(here, '../../packages/cli/dist/cli.js');
const cwd = realpathSync(directory);

function run(command, params, from = cwd) {
  const child = spawnSync(command, params, { cwd: from, stdio: 'inherit' });
  if (child.status !== 0) throw child.error ?? new Error(command + ' failed');
}

// Each verification invocation reads the complete root configuration.
if (!existsSync(join(cwd, 'verify.config.js'))) throw new Error('Missing root verify.config.js');
if (manager === 'npm') run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund']);
else if (manager?.startsWith('bun@'))
  run('npx', ['--yes', manager, 'install', '--frozen-lockfile', '--ignore-scripts']);
else if (manager?.startsWith('yarn@1.'))
  run('npx', ['--yes', manager, 'install', '--frozen-lockfile', '--ignore-scripts']);
else if (manager?.startsWith('yarn@'))
  run('node', ['.yarn/releases/yarn-' + manager.slice(5) + '.cjs', 'install', '--immutable', '--mode=skip-build']);
// npx does not start in a project whose devEngines names another package manager.
else if (manager)
  run('npx', ['--yes', manager, '--dir', cwd, 'install', '--frozen-lockfile', '--ignore-scripts'], here);

// Scripts of the project that create files its imports need.
for (const script of setup ?? []) run('npx', ['--yes', manager, 'run', script]);

mkdirSync('study-results', { recursive: true });
function verify(label, params = [], executable = cli) {
  const modular = process.env.MODULAR === 'true' && !mode ? ['--modular'] : [];
  const report = runCheck(cwd, resolve('study-results', label), [executable], [...modular, ...params]);
  if (report.moduleBatches) console.log(label, 'module batch sizes', report.moduleBatches);
  console.log(label, report.verified.length, 'verified,', report.diagnostics.length, 'diagnostics');
  for (const d of report.diagnostics) console.log(d.file, d.line, d.message);
  return report;
}

if (mode === '--frames' || mode === '--identity') {
  const flags = mode === '--identity' ? ['--strict-stores'] : [];
  // Compare with the last version that supported disabling these checks.
  const baseline = resolve(here, '../../baseline/packages/cli/dist/cli.js');
  const feature = mode === '--identity' ? 'store-identity' : 'checked-frames';
  const check = (label, executable, options) => [verify(label, ['--study-metrics', ...flags, ...options], executable)];
  const comparison = compareEffects(name, cwd, check('before', baseline, ['--no-' + feature]), check('after', cli, []));
  writeFileSync(
    'study-results/effects.json',
    JSON.stringify({ feature: '--' + feature, ...comparison }, null, 2) + '\n',
  );
  console.log(
    name,
    feature,
    comparison.before.proofs,
    'before',
    comparison.after.proofs,
    'after',
    comparison.after.sites.length,
    'sites',
  );
} else if (mode === '--strict-stores') {
  const baseline = [verify('default')];
  const strict = [verify('strict', ['--strict-stores', '--study-metrics'])];
  const comparison = compareStores(name, cwd, baseline, strict);
  writeFileSync('study-results/strict-stores.json', JSON.stringify(comparison, null, 2) + '\n');
  console.log(
    name,
    comparison.baseline,
    'contracted proofs,',
    comparison.lost.length,
    'lost,',
    comparison.gained.length,
    'gained',
  );
} else if (projects[name].upstreamProofs) {
  const report = review('upstream');
  deepStrictEqual(report.diagnostics, []);
  deepStrictEqual(report.verified.toSorted(), projects[name].upstreamProofs.toSorted());
  const contracted = report.summaries.filter((s) => s.postconditions > s.trivialPostconditions);
  deepStrictEqual(contracted.map((s) => s.name).toSorted(), projects[name].upstreamProofs.toSorted());
} else if (projects[name].proofs) {
  checkInventory(cwd, projects[name], review('fork'));
} else {
  throw new Error('No study inventory for ' + name);
}

function review(label) {
  // The CLI has already merged overlapping groups by declaration. Its top-level
  // summaries, strengths and metrics count each result in the appropriate scope.
  const report = verify(label, ['--review']);
  copyFileSync('study-results/' + label + '.json', 'study-results/strength.json');
  writeFileSync('study-results/assurance.json', JSON.stringify(assurance([report]), null, 2) + '\n');
  const { strength } = report;
  const counts = Object.groupBy(strength, ({ status }) => status);
  const restated = strength.filter((item) => item.status === 'exact' && item.restated).length;
  console.log(
    'contract strength:',
    Object.entries(counts)
      .map(([status, items]) => items.length + ' ' + status)
      .join(', ') + `, ${restated} exact ones repeat the body`,
  );
  return report;
}
