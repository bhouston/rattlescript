# Show verified coverage in your README

The badge shows the percentage from the last successful default branch verification published by this workflow. A failed check leaves the previous badge in place. Click the badge to see the latest runs.

Save this as `.github/workflows/verify.yml`. The example uses [v0.0.17](https://github.com/bhouston/rattlescript/releases/tag/v0.0.17) for both actions and the CLI. Update all three together. Change `main` if your default branch has another name.

```yaml
name: Verify
on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: rattlescript-${{ github.ref }}
  cancel-in-progress: true

jobs:
  verify:
    runs-on: ubuntu-latest
    outputs:
      coverage: ${{ steps.check.outputs.coverage }}
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: actions/setup-node@v6
        with:
          node-version: 22
      # Install project dependencies here if needed for type resolution.
      - uses: bhouston/rattlescript@v0.0.17
        id: check
        with:
          version: '0.0.17'
          minimum-coverage: 0

  badge:
    needs: verify
    if: github.event_name == 'push' && github.ref_name == github.event.repository.default_branch
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: bhouston/rattlescript/badge@v0.0.17
        with:
          coverage: ${{ needs.verify.outputs.coverage }}
```

The second job uses the built-in GitHub token. It creates the `rattlescript-badges` branch on the first run, then updates `verified.svg` only when the image changes. Reserve this path for the publisher. Repository rules must allow the job to create and update that branch. Pull requests only run the read-only job.

For a public repository, replace `OWNER` and `REPO` in this README link. GitHub hosts the image directly. You need no server, Pages site or separate secret.

```markdown
[![RattleScript verified coverage](https://raw.githubusercontent.com/OWNER/REPO/rattlescript-badges/verified.svg)](https://github.com/OWNER/REPO/actions/workflows/verify.yml)
```

The image appears after the first successful publication and may be cached for a few minutes. For private repositories, keep the result in the job summary unless you have an image host accessible to the intended readers.
