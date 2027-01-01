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

test('the release notes name a commit by its hash and keep the other links', async () => {
  const hash = 'acc5df6d048695c74e38c88555593b009b1079a7';
  const notes = await config.plugins
    .find((plugin) => plugin.generateNotes)
    .generateNotes(
      {},
      {
        cwd: process.cwd(),
        commits: [
          {
            hash,
            commit: { long: hash, short: hash.slice(0, 7) },
            message: 'fix: report missing files\n\nCloses #12',
            committerDate: '2027-01-01',
          },
        ],
        lastRelease: { gitTag: 'v0.0.1', gitHead: 'a' },
        nextRelease: { gitTag: 'v0.0.2', gitHead: hash, version: '0.0.2' },
        options: { repositoryUrl: config.repositoryUrl },
        logger: { log() {} },
      },
    );
  const project = 'https://github.com/bhouston/verifyscript';
  assert.ok(notes.includes(`* report missing files (acc5df6), closes [#12](${project}/issues/12)`), notes);
  assert.ok(notes.includes(`(${project}/compare/v0.0.1...v0.0.2)`), notes);
});
