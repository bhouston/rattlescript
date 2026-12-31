# Show verified coverage in your README

The badge shows the percentage from the last successful default branch verification published by this workflow. A failed check leaves the previous badge in place.

Save this as `.github/workflows/verify.yml`. The example pins both actions to the first VerifyScript commit and installs the latest CLI. For reproducible builds, pin the CLI to a published version. Change `main` if your default branch has another name.

```yaml
name: Verify
on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: verifyscript-${{ github.ref }}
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
      - uses: bhouston/verifyscript@8070c897436387b8fdd6a9b997508828d232bf3d
        id: check
        with:
          version: latest
          minimum-coverage: 0

  badge:
    needs: verify
    if: github.event_name == 'push' && github.ref_name == github.event.repository.default_branch
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: bhouston/verifyscript/badge@8070c897436387b8fdd6a9b997508828d232bf3d
        with:
          coverage: ${{ needs.verify.outputs.coverage }}
```

The badge action defaults to the repository’s default branch. To publish from another branch with a version of the action that supports the `branch` input, set that input and match the push trigger and job condition to the same branch. VerifyScript uses `main` for all public badges.

The second job uses the built-in GitHub token. It creates the `verifyscript-badges` branch on the first run, then updates `verified.svg` only when the image changes. Reserve this path for the publisher. Repository rules must allow the job to create and update that branch. Pull requests only run the read-only job.

For a public repository, replace `OWNER` and `REPO` in this README link. GitHub hosts the image directly. You need no server, Pages site or separate secret.

```markdown
[![VerifyScript verified coverage](https://raw.githubusercontent.com/OWNER/REPO/verifyscript-badges/verified.svg)](https://verifyscript.org/)
```

The image appears after the first successful publication and may be cached for a few minutes. For private repositories, keep the result in the job summary unless you have an image host accessible to the intended readers.

## Show proof levels separately

Use a revision of the check action and CLI that supports [proof levels](../packages/docs/docs/verification.md#proof-levels). Add two outputs to the verify job.

```yaml
core: ${{ steps.check.outputs.core-coverage }}
conditional: ${{ steps.check.outputs.conditional-coverage }}
```

Publish each percentage in its own file in the badge job. Both use the same denominator as verified coverage. Each percentage is rounded down independently to two decimal places.

```yaml
- uses: bhouston/verifyscript/badge@main
  with:
    label: core
    file: core.svg
    coverage: ${{ needs.verify.outputs.core }}
- uses: bhouston/verifyscript/badge@main
  with:
    label: under assumptions
    file: conditional.svg
    coverage: ${{ needs.verify.outputs.conditional }}
```

## Show the share of exact contracts

The review counts an exact contract as independent if it finds no repetition of the body. The share uses all verified functions as the denominator, even those outside the review’s scope. With no verified functions it is zero.

Use a revision of the check action with the `independent-share` output and a CLI release that supports it. The original pin above predates these outputs. Add `args: --review` to the check step and expose another job output alongside `coverage` in the verify job.

```yaml
independent-share: ${{ steps.check.outputs.independent-share }}
```

Add this step after the coverage badge in the badge job. The two files can be linked separately from the README.

```yaml
- uses: bhouston/verifyscript/badge@012841c9b778c5d84c0585630c656b2440f3af0f
  with:
    coverage: ${{ needs.verify.outputs.independent-share }}
    label: exact independent
    file: strength.svg
```
