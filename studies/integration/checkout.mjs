import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const cache = join(homedir(), '.cache', 'verifyscript', 'integration');

function run(cwd, ...args) {
  return execFileSync('git-dedup', args, { cwd, encoding: 'utf8' }).trim();
}

export function checkout(name, ref, download) {
  if (!/^[a-zA-Z0-9][\w.-]*$/.test(name) || !/^[0-9a-f]{40}$/.test(ref)) throw new Error('Invalid project or revision');
  const target = join(cache, name, ref);
  if (!existsSync(target)) {
    if (!download) return undefined;
    mkdirSync(join(cache, name), { recursive: true });
    const temp = mkdtempSync(target + '-');
    try {
      fetchProject(temp, name, ref);
      renameSync(temp, target);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  if (run(target, 'rev-parse', 'HEAD') !== ref || run(target, 'status', '--porcelain'))
    throw new Error('Expected a clean checkout of ' + ref + ' at ' + target);
  return target;
}

export function fetchProject(target, name, ref) {
  run(target, 'init', '--quiet');
  run(target, 'fetch', '--quiet', '--depth=1', 'https://github.com/bhouston/' + name + '.git', ref);
  run(target, 'checkout', '--quiet', '--detach', ref);
}
