# Releasing VerifyScript

`main` only receives commits that passed CI on `next`. A maintainer starts a release manually. The public packages `@verifyscript/ir`, `@verifyscript/core`, `verifyscript` and `@verifyscript/typescript-plugin` share a version. The workspace root, `@verifyscript/docs` and `@verifyscript/three` stay private.

## Before the first release

Confirm ownership of the `@verifyscript` npm scope and publishing access for each package. If npm requires an existing package before trusted publishing can be configured, bootstrap each package at a version below its first planned release, in the order `@verifyscript/ir`, `@verifyscript/core`, `verifyscript`, `@verifyscript/typescript-plugin`. A new package needs this before the release that adds it. See the [pnpm release plugin’s setup instructions](https://github.com/anolilab/semantic-release/tree/main/packages/semantic-release-pnpm).

Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for each package. Use GitHub Actions, owner `bhouston`, repository `verifyscript`, workflow `release.yml` and environment `npm`. `npm trust github <package> --file release.yml --repo bhouston/verifyscript --env npm --allow-publish` does this from a terminal, and `npm trust list <package>` shows the result. Allow the branch `release` in the GitHub environments `npm` and `github-pages`. The workflow uses OIDC and needs no stored npm token.

## Validate and publish

Run `pnpm test:release` to check version selection and publish order. Run `pnpm package:check` to build, pack and install the intermediate language, the library, the CLI and the TypeScript plugin in a temporary project. Neither command publishes.

Point the `release` branch at the commit to publish. It must be a commit of `main`, and `main` can move on during the release. This selects the latest one:

```sh
git fetch origin main
git push origin origin/main:refs/heads/release
gh workflow run release.yml --ref release
```

A separate dry run is unnecessary. The publishing workflow runs the same pre-publication checks. To preview a release without publishing, add `-f dry_run=true` to the workflow command.

Every release currently increments the patch version, including releases with new features or breaking changes. The `releaseRules` in `release.config.js` set this. Versions count up from the last `v*` tag on the `release` branch, so the first release needs a `v0.0.9` tag to become 0.0.10. With no tag, semantic-release starts at 1.0.0.

The workflow checks that the commit belongs to `main` and reruns CI. Do not push to `release` until it finishes. It publishes `@verifyscript/ir` first, then core, then the CLI and the TypeScript plugin. Each has an exact dependency on the matching version of the one before it: core on `@verifyscript/ir`, the CLI and the plugin on core. GitHub receives a version tag, release notes and the tarballs. The source manifests retain development versions.

A successful release calls the Pages workflow with the new tag. The site uses the tag version in the generated CLI reference. To publish documentation changes between releases, dispatch `pages.yml` on `main`; the CLI reference then shows the latest version on npm. Dry runs and runs without a new release skip deployment. To retry Pages alone, dispatch `pages.yml` on the release tag.
