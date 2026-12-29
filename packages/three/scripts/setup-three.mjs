import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join, sep } from 'node:path';

const [revision, expected] = readFileSync(new URL('./three-baseline.txt', import.meta.url), 'utf8').split(/\r?\n/);
const target = 'build/three.js';

// Check the same source inventory as the coverage report before any test imports the fork.
function check(root) {
  const src = join(root, 'src');
  const hash = createHash('sha256');
  for (const path of readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((p) => p.endsWith('.js'))
    .map((p) => p.split(sep).join('/'))
    .toSorted()) {
    hash.update(path + '\0' + readFileSync(join(src, path), 'utf8') + '\0');
  }
  if (hash.digest('hex') !== expected)
    throw new Error('Three.js sources differ from the baseline. Move build/three.js aside and rerun pnpm setup:three.');
}

if (existsSync(target)) check(target);
else {
  mkdirSync('build', { recursive: true });
  const temp = mkdtempSync('build/three-study-');
  try {
    const archive = join(temp, 'source.tar.gz');
    execFileSync(
      'curl',
      [
        '--fail',
        '--location',
        '--speed-limit',
        '1000',
        '--speed-time',
        '60',
        '--retry',
        '3',
        '--output',
        archive,
        'https://codeload.github.com/bhouston/three.js/tar.gz/' + revision,
      ],
      { stdio: 'inherit' },
    );
    execFileSync('tar', ['-xzf', archive, '-C', temp, 'three.js-' + revision + '/src']);
    const extracted = join(temp, 'three.js-' + revision);
    check(extracted);
    renameSync(extracted, target);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
