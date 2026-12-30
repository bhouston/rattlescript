import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { analyzeCommits } from '@semantic-release/commit-analyzer';
import config from '../release.config.js';

for (const [message, expected] of [
  ['fix: report missing files', 'patch'],
  ['feat: add an annotation', 'patch'],
  ['feat!: change the API', 'patch'],
  ['docs: clarify a contract', null],
]) {
  test(message, async () => {
    const type = await analyzeCommits(config.plugins[0][1], {
      cwd: process.cwd(),
      commits: [{ hash: 'example', message }],
      logger: { log() {} },
    });
    assert.equal(type, expected);
  });
}

test('publish the public packages in dependency order from the release branch', () => {
  assert.deepEqual(config.branches, ['release']);
  const roots = config.plugins
    .filter((plugin) => plugin[0] === '@anolilab/semantic-release-pnpm')
    .map(([, options]) => options.pkgRoot);
  assert.deepEqual(roots, ['packages/ir', 'packages/core', 'packages/cli', 'packages/typescript-plugin']);
  for (const path of ['.', 'packages/docs', ...roots]) {
    const pkg = JSON.parse(readFileSync(path + '/package.json', 'utf8'));
    if (roots.includes(path)) {
      assert.equal(pkg.publishConfig.access, 'public');
      assert.ok(!pkg.private);
    } else assert.equal(pkg.private, true);
  }
});
