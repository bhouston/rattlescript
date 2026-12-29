// Compares the facts that the checker takes from Effect schemas with the published versions of Effect 3.
//
//   pnpm exec tsx scripts/compare-effect.ts            every stable version of Effect 3 with schemas
//   pnpm exec tsx scripts/compare-effect.ts 3.22.6 3.23  versions that start with one of these
//
// It downloads each version from npm and exits with 1 if a version that the checker reads gives a value against a fact,
// or if it lacks a rule. It also exits with 1 if npm has a newer version than packages/core/src/schema-plugins/effect.ts names.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { effect } from '../packages/core/src/schema-plugins/effect.js';
import { differences, forms, outputs, rules, type Library } from '../tests/effect-rules.js';

const { from, to } = effect.versions['3']!;
const wanted = process.argv.slice(2);
const listed = JSON.parse(
  execFileSync('npm', ['view', 'effect', 'versions', '--json'], { encoding: 'utf8' }),
) as string[];
const stable = listed.filter((version) => /^3\.\d+\.\d+$/.test(version) && Number(version.split('.')[1]) >= from);
const versions = stable.filter(
  (version) => !wanted.length || wanted.some((start) => version === start || version.startsWith(start + '.')),
);
if (!versions.length) throw Error('No version of Effect to compare');
const newer = stable.filter((version) => {
  const [, minor, patch] = version.split('.').map(Number) as [number, number, number];
  return minor > to[0] || (minor === to[0] && patch > to[1]);
});
if (newer.length) console.log(`newer than 3.${to.join('.')}: ${newer.join(', ')}`);
let failed = newer.length;
const root = mkdtempSync(join(tmpdir(), 'compare-effect-'));
const unpack = (name: string, version: string, home: string) => {
  mkdirSync(home, { recursive: true });
  const file = execFileSync('npm', ['pack', `${name}@${version}`, '--silent'], {
    cwd: root,
    encoding: 'utf8',
    // The versions take more than 1 GB together.
    env: { ...process.env, npm_config_cache: join(root, 'cache') },
  }).trim();
  execFileSync('tar', ['-xzf', join(root, file), '--strip-components=1'], { cwd: home });
  for (const made of [file, 'cache']) rmSync(join(root, made), { recursive: true, force: true });
};
try {
  // The schemas of Effect need these at run time. They stand beside the folder of each version.
  for (const [name, version] of [
    ['fast-check', '3.23.2'],
    ['pure-rand', '6.1.0'],
    ['@standard-schema/spec', '1.0.0'],
  ] as const)
    unpack(name, version, join(root, 'node_modules', name));
  for (const version of versions) {
    const folder = join(root, version);
    unpack('effect', version, join(folder, 'node_modules', 'effect'));
    let Schema: Library;
    try {
      ({ Schema } = createRequire(join(folder, 'use.js'))('effect') as { Schema: Library });
    } catch (error) {
      // Version 3.12.8 lacks a file, so no program can use it.
      console.log(`effect ${version}: cannot be loaded, ${String(error).split('\n')[0]}`);
      if (version !== '3.12.8') failed++;
      rmSync(folder, { recursive: true, force: true });
      continue;
    }
    const found = [
      ...differences(Schema),
      ...[...rules, ...forms].filter(({ rule }) => !outputs(Schema, rule)).map(({ rule }) => `has no ${rule}`),
    ];
    failed += found.length;
    console.log(`effect ${version}: ${found.length ? found.join('; ') : 'agrees'}`);
    rmSync(folder, { recursive: true, force: true });
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
if (failed) process.exitCode = 1;
