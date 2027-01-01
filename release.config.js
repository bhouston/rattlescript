import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { generateNotes } from '@semantic-release/release-notes-generator';

// Publish each package after those it depends on, so its workspace:* range resolves to the same release.
const packages = ['packages/ir', 'packages/core', 'packages/cli', 'packages/typescript-plugin'];

export default {
  branches: ['release'],
  repositoryUrl: 'https://github.com/bhouston/verifyscript.git',
  tagFormat: 'v${version}',
  plugins: [
    [
      '@semantic-release/commit-analyzer',
      {
        preset: 'conventionalcommits',
        // Current policy increments the patch version for every release, e.g. 0.0.10, 0.0.11 and so on.
        // Remove these rules to let features and breaking changes raise the version.
        releaseRules: [
          { breaking: true, release: 'patch' },
          { type: 'feat', release: 'patch' },
        ],
      },
    ],
    {
      // GitHub rejects notes of more than 125,000 characters. It links a commit hash without a URL by itself.
      generateNotes: async (_, context) =>
        (await generateNotes({ preset: 'conventionalcommits' }, context)).replace(
          /\[([0-9a-f]{7,40})\]\(https:\/\/[^)]+\/commit\/[0-9a-f]+\)/g,
          '$1',
        ),
    },
    ...packages.map((path) => ['@anolilab/semantic-release-pnpm', { pkgRoot: path }]),
    {
      prepare: () => {
        // Pack after both version updates so pnpm resolves workspace:* to the released versions.
        const tarballDir = resolve('release-artifacts');
        for (const path of packages) {
          execFileSync('pnpm', ['--dir', path, 'pack', '--pack-destination', tarballDir], {
            stdio: 'inherit',
          });
        }
      },
    },
    [
      '@semantic-release/github',
      {
        assets: ['release-artifacts/*.tgz'],
        successComment: false,
        failComment: false,
        releasedLabels: false,
      },
    ],
    {
      success: (_, { nextRelease }) => {
        if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tag=${nextRelease.gitTag}\n`);
      },
    },
  ],
};
