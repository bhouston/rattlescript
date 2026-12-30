// Prints the projects.json entry for a study branch. See CASE_STUDY_RECIPE.md.
// node entry.mjs <repo> <clone> <owner/repo> <base> <root>[,<root>] [-- <vsc check arguments>]
// Without arguments, vsc uses the verify.config.js of the clone.
import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join, relative } from 'node:path';

import { checkInventory, inventory } from './inventory.mjs';

const split = process.argv.indexOf('--');
const [name, directory, upstream, base, roots] = process.argv.slice(2, split === -1 ? undefined : split);
const args = split === -1 ? [] : process.argv.slice(split + 1);
if (!roots)
  throw new Error('Usage: entry.mjs <repo> <clone> <owner/repo> <base> <root>[,<root>] [-- <vsc check arguments>]');
const cwd = realpathSync(directory);
const git = (...params) => execFileSync('git', params, { cwd, encoding: 'utf8' }).trim();
if (git('status', '--porcelain', '--untracked-files=no')) throw new Error('Commit the changes in the clone first');

// The release installed in the clone. VSC names the cli.js of another one.
const cli = process.env.VSC ?? join(cwd, 'node_modules/verifyscript/dist/cli.js');
const { stdout, stderr } = spawnSync(process.execPath, [cli, 'check', '--json', ...args], {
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
  args,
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
