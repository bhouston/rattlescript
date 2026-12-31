// These two projects have their own inventories and do not use compare.mjs.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { reviewContracts } from '@verifyscript/core';
import { modules } from '../../scripts/self-options.js';

const target = 'study-results';
mkdirSync(target, { recursive: true });
for (const [file, options] of Object.entries(modules)) {
  const report = await reviewContracts([join('packages', file)], { ...options, proofLevels: true });
  writeFileSync(join(target, 'self-' + file.split('/').at(-1) + '.json'), JSON.stringify(report));
}

// Use the fork's pinned inventory and a fresh solver per batch, as in check-three.ts.
const baseline = readFileSync('target/verification/scripts/three-baseline.txt', 'utf8')
  .trim()
  .split(/\r?\n/)
  .slice(2)
  .filter((line) => !line.startsWith('rejected:'));
writeFileSync(join(target, 'inventory.json'), JSON.stringify(baseline));
const files = [...new Set(baseline.map((line) => join('target/src', line.split('#')[0])))];
for (let i = 0; i < files.length; i += 3) {
  const result = spawnSync(
    process.execPath,
    [
      'packages/cli/dist/cli.js',
      '--no-config',
      'check',
      '--isolated',
      '--float64',
      '--json',
      '--review',
      ...files.slice(i, i + 3),
    ],
    { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 },
  );
  if (result.status !== 0 && result.status !== 1) throw result.error ?? new Error(result.stderr);
  writeFileSync(join(target, 'three-' + i + '.json'), result.stdout);
}
