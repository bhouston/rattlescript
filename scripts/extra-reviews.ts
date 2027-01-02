// These two projects have their own inventories and do not use compare.mjs.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { reviewContracts } from '@verifyscript/core';
import { compareThree } from './three-inventory.js';
import { modules } from './self-options.js';

const target = 'study-results';
mkdirSync(target, { recursive: true });
for (const [file, options] of Object.entries(modules)) {
  const report = await reviewContracts([join('packages', file)], { ...options, proofLevels: true });
  writeFileSync(join(target, 'self-' + file.split('/').at(-1) + '.json'), JSON.stringify(report));
}

// Track historical obligations separately from the command readers run on the fork.
const baseline = readFileSync(new URL('../studies/expansion/three-baseline.txt', import.meta.url), 'utf8')
  .trim()
  .split(/\r?\n/)
  .slice(2)
  .filter((line) => !line.startsWith('rejected:'));
writeFileSync(join(target, 'inventory.json'), JSON.stringify(baseline));
const files = [...new Set(baseline.map((line) => join('target/src', line.split('#')[0]!)))];
function check(paths: string[], output: string) {
  const result = spawnSync(
    process.execPath,
    ['packages/cli/dist/cli.js', '--no-config', 'check', '--isolated', '--float64', '--json', '--review', ...paths],
    { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 },
  );
  if (result.status !== 0 && result.status !== 1) throw result.error ?? new Error(result.stderr);
  writeFileSync(join(target, output), result.stdout);
  return JSON.parse(result.stdout) as { proofLevels: { file: string; name: string }[] };
}

const batches = [];
for (let i = 0; i < files.length; i += 3) {
  batches.push(check(files.slice(i, i + 3), 'three-' + i + '.json'));
}
const comparison = compareThree(baseline, batches, (file) => {
  const path = join('target/src', file);
  return check([path], 'individual-' + files.indexOf(path) + '.json');
});
writeFileSync(join(target, 'comparison.json'), JSON.stringify(comparison, null, 2));
