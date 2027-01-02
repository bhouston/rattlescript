import { deepStrictEqual } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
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
const { manager, setup, args, moreArgs = [], strip } = projects[name];
const cli = resolve(here, '../../packages/cli/dist/cli.js');
const cwd = realpathSync(directory);

function run(command, params, from = cwd) {
  const child = spawnSync(command, params, { cwd: from, stdio: 'inherit' });
  if (child.status !== 0) throw child.error ?? new Error(command + ' failed');
}

function applyPatch(file) {
  run('patch', ['--batch', '--forward', '--fuzz=0', '-p1', '-i', join(here, name, file)]);
}

// Apply study annotations to the disposable checkout for every comparison.
for (const file of ['annotations.patch', 'predicates.patch']) {
  if (existsSync(join(here, name, file))) applyPatch(file);
}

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

for (const { source: input, output } of strip ?? []) {
  const source = readFileSync(join(cwd, input), 'utf8');
  writeFileSync(join(cwd, output), stripTypeScriptTypes(source));
}

mkdirSync('study-results', { recursive: true });
function verify(label, params = args, executable = cli) {
  // These whole-project checks need more than the default CLI worker heap.
  const nodeArgs = ['hono', 'motion', 'react-three-fiber'].includes(name) ? ['--max-old-space-size=8192'] : [];
  if (name === 'date-fns') nodeArgs.push('--max-old-space-size=4096');
  // Temporary headroom for #4225. Pinned comparison CLIs predate --heap-size.
  const large = ['pixijs', 'recharts', 'opencode', 'worldmonitor', 'TradingAgents', 'pi', 'tla-ts'];
  const limits = executable === cli && large.includes(name) ? ['--heap-size', '4g'] : [];
  const modular = process.env.MODULAR === 'true' && !mode ? ['--modular'] : [];
  const report = runCheck(
    cwd,
    resolve('study-results', label),
    [...nodeArgs, executable],
    [...limits, ...modular, ...params],
  );
  if (report.moduleBatches) console.log(label, 'module batch sizes', report.moduleBatches);
  console.log(label, report.verified.length, 'verified,', report.diagnostics.length, 'diagnostics');
  for (const d of report.diagnostics) console.log(d.file, d.line, d.message);
  return report;
}

if (mode === '--frames' || mode === '--identity') {
  const checks = [args, ...moreArgs];
  const flags = mode === '--identity' ? ['--strict-stores'] : [];
  // Compare with the last version that supported disabling these checks.
  const baseline = resolve(here, '../../baseline/packages/cli/dist/cli.js');
  const feature = mode === '--identity' ? 'store-identity' : 'checked-frames';
  const check = (label, executable, options) =>
    checks.map((params, i) => verify(label + i, ['--study-metrics', ...flags, ...options, ...params], executable));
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
  const checks = [args, ...moreArgs];
  const baseline = checks.map((params, i) => verify('default' + i, params));
  const strict = checks.map((params, i) => verify('strict' + i, ['--strict-stores', '--study-metrics', ...params]));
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
  const [report] = review('upstream');
  deepStrictEqual(report.diagnostics, []);
  deepStrictEqual(report.verified.toSorted(), projects[name].upstreamProofs.toSorted());
  const contracted = report.summaries.filter((s) => s.postconditions > s.trivialPostconditions);
  deepStrictEqual(contracted.map((s) => s.name).toSorted(), projects[name].upstreamProofs.toSorted());
} else if (projects[name].proofs) {
  // Files that cannot share one check have a command of their own.
  const reports = review('fork');
  const all = (key) => reports.flatMap((report) => report[key]);
  checkInventory(cwd, projects[name], {
    verified: all('verified'),
    diagnostics: all('diagnostics'),
    summaries: all('summaries'),
  });
  // These supplementary checks omit the return statement. Keep their
  // results separate from the count of directly verified functions.
  if (name === 'gl-matrix') {
    run(process.execPath, [
      '--permission',
      '--allow-fs-read=src',
      '--allow-fs-read=verification',
      '--allow-fs-write=verification/writes.ts',
      'verification/writes.mjs',
    ]);
    const writes = verify('writes', ['--no-isolated', 'verification/writes.ts']);
    deepStrictEqual(writes.diagnostics, []);
    deepStrictEqual(writes.verified.toSorted(), projects[name].writes.toSorted());
  }
} else {
  throw new Error('No study inventory for ' + name);
}

function review(label) {
  // The reviewed check also supplies the diagnostics and proof inventory.
  const reports = [args, ...moreArgs].map((params, i) => {
    const suffix = i || '';
    const report = verify(label + suffix, ['--review', ...params]);
    copyFileSync('study-results/' + label + suffix + '.json', 'study-results/strength' + suffix + '.json');
    return report;
  });
  writeFileSync('study-results/assurance.json', JSON.stringify(assurance(reports), null, 2) + '\n');
  const strength = reports.flatMap((report) => report.strength);
  const counts = Object.groupBy(strength, ({ status }) => status);
  const restated = strength.filter((item) => item.status === 'exact' && item.restated).length;
  console.log(
    'contract strength:',
    Object.entries(counts)
      .map(([status, items]) => items.length + ' ' + status)
      .join(', ') + `, ${restated} exact ones repeat the body`,
  );
  return reports;
}
