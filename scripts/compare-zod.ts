// Compares the facts that the checker takes from Zod schemas with the published versions of Zod.
//
//   pnpm exec tsx scripts/compare-zod.ts            every stable version of Zod 3 and Zod 4
//   pnpm exec tsx scripts/compare-zod.ts 4.6.8 4.7  versions that start with one of these
//
// It downloads each version from npm, also compares entry points such as `zod/v4`, and exits with 1 if a
// version gives a value against a fact. The minor versions in packages/core/src/schema-plugins/zod.ts are those without one.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { losesRules, sharesDefaults } from '../packages/core/src/schema-plugins/zod.js';
import { differences, forms, outputs, rules, waitingDifferences, type Library } from '../tests/zod-rules.js';

const wanted = process.argv.slice(2);
const listed = JSON.parse(execFileSync('npm', ['view', 'zod', 'versions', '--json'], { encoding: 'utf8' })) as string[];
const versions = listed.filter(
  (version) =>
    /^[34]\.\d+\.\d+$/.test(version) &&
    (!wanted.length || wanted.some((start) => version === start || version.startsWith(start + '.'))),
);
if (!versions.length) throw Error('No version of Zod to compare');
const root = mkdtempSync(join(tmpdir(), 'compare-zod-'));
let failed = 0;
try {
  for (const version of versions) {
    const folder = join(root, version);
    const home = join(folder, 'node_modules', 'zod');
    mkdirSync(home, { recursive: true });
    execFileSync('npm', ['pack', `zod@${version}`, '--silent'], { cwd: folder });
    execFileSync('tar', ['-xzf', join(folder, `zod-${version}.tgz`), '--strip-components=1'], { cwd: home });
    const { exports = {} } = JSON.parse(readFileSync(join(home, 'package.json'), 'utf8')) as { exports?: object };
    const load = createRequire(join(folder, 'use.js'));
    for (const entry of ['.', './v3', './v4', './mini', './v4-mini'].filter((one) => one === '.' || one in exports)) {
      const name = 'zod' + entry.slice(1);
      let z: Library;
      try {
        ({ z } = load(name) as { z: Library });
      } catch (error) {
        // A few versions were published without their files.
        console.log(`${name} ${version}: cannot be loaded. ${(error as Error).message.split('\n')[0]}`);
        continue;
      }
      const file = entry === './v3' || (entry === '.' && version.startsWith('3.')) ? 'v3/' : 'v4/';
      const refused = sharesDefaults({ file, version }) ? /\.default\(\[\]\)/ : undefined;
      const found = [
        ...differences(z, refused),
        ...(losesRules({ file, version }) ? [] : await waitingDifferences(z, refused)),
      ];
      const missing = [...rules, ...forms].filter(({ rule }) => !outputs(z, rule));
      failed += found.length;
      console.log(
        `${name} ${version}: ${found.length ? found.join('; ') : 'agrees'}`,
        missing.length ? `(without ${missing.map(({ rule }) => rule).join(', ')})` : '',
      );
    }
    rmSync(folder, { recursive: true, force: true });
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
if (failed) process.exitCode = 1;
