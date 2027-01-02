// Prints the projects.json entry for a study branch. See CASE_STUDY_RECIPE.md.
// node entry.mjs <repo> <clone> <owner/repo> <base> <root>[,<root>]
// Use the same root configuration as the published verify script.
import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join, relative } from 'node:path';

import { checkInventory, inventory } from './inventory.mjs';

const [name, directory, upstream, base, roots, ...extra] = process.argv.slice(2);
if (!roots || extra.length) throw new Error('Usage: entry.mjs <repo> <clone> <owner/repo> <base> <root>[,<root>]');
const cwd = realpathSync(directory);
const git = (...params) => execFileSync('git', params, { cwd, encoding: 'utf8' }).trim();
if (git('status', '--porcelain', '--untracked-files=no')) throw new Error('Commit the changes in the clone first');

// The release installed in the clone. VSC names the cli.js of another one.
const cli = process.env.VSC ?? join(cwd, 'node_modules/verifyscript/dist/cli.js');
const { stdout, stderr } = spawnSync(process.execPath, [cli, 'check', '--json'], {
  cwd,
  encoding: 'utf8',
  maxBuffer: 50 * 1024 * 1024,
});
if (!stdout) throw new Error(stderr);
const report = JSON.parse(stdout);
const entry = {
  upstream,
  base: git('rev-parse', base),
  ref: git('rev-parse', 'HEAD'),
  roots: roots.split(','),
  total: inventory(cwd, roots.split(',')).count,
  proofs: report.summaries
    .filter((s) => s.postconditions > s.trivialPostconditions)
    .map((s) => relative(cwd, s.file).replace(/\.ts\.js$/, '.ts') + '#' + s.name)
    .toSorted(),
};
// The same check that CI runs. Its log goes to stderr, so stdout stays valid JSON.
console.log = console.error;
checkInventory(cwd, entry, report);
process.stdout.write(JSON.stringify({ [name]: entry }, null, 2) + '\n');
