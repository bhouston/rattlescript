# VerifyScript repository instructions

See [CONTRIBUTING.md](CONTRIBUTING.md) for project setup and the contribution workflow.

## Merging batches of pull requests

- Merge independent PRs into `main` as soon as their checks pass and `main` is available. While it is busy, combine related PRs in small groups and run GitHub Actions on each group.
- For a large queue, keep at least two groups independently mergeable. Stop each group at about half the queue or eight original PRs, whichever is smaller. Count the PRs inside nested merges, too. Split earlier when the changes are large or unrelated.
- Keep each group on its own branch from `main`. Once a group enters CI, limit further changes to fixes for that group. If one group fails, keep merging the others as they pass.

## Keeping the architecture docs current

- The architecture is documented on the site, in [packages/docs/docs/internals](packages/docs/docs/internals/index.md). Update it in the same pull request as a change to the pipeline, the intermediate language, the engine, proof replay, certificates, what is trusted or the role of a module.
- Edit the page that covers the change: the [overview](packages/docs/docs/internals/index.md) for the design and its reasons, [the pipeline in code](packages/docs/docs/internals/pipeline.md) for the steps and their functions, the [source map](packages/docs/docs/internals/source-map.md) for modules, and [change the verifier](packages/docs/docs/internals/changing-the-verifier.md) for contributor steps.
- List each new, renamed or removed file in `packages/core/src` and `packages/ir/src` in the source map. `tests/source-map.test.ts` checks this. No test checks the descriptions, so read the affected ones again.

## Maintaining the case studies

- Check the repository owner, fork status and default branch on GitHub. For original projects maintained by `bhouston`, including clidoc and HDRify, submit the contracts to the original repository in a pull request against its default branch. Follow that project's contribution instructions. A patch stored in VerifyScript alone does not complete an update to an owned project.
- Run the project's GitHub Actions checks, including verification. Resolve failures and merge each pull request once its checks pass, unless the user asks to leave it open. Confirm the merge and record the pull request link. Keep changes to third-party projects on the study forks unless the user requests upstream contributions.
- Check all studies affected by a verifier change. Preserve existing proofs and record reproducible blockers and verifier bugs as issues in `bhouston/verifyscript`. Check for existing issues first.
- Count each eligible verified function or method once. Stronger guarantees on an already counted function do not increase the total. Keep the report, case-study index and homepage counts consistent. After verifier changes merge, refresh the homepage comparison examples and links to open limitations.
- Link readers to branch names for source files and repositories. Keep exact revisions in the study tooling for reproducibility. Describe current properties, assumptions and main blockers in reports. Omit verifier version comparisons and descriptions of limitations as new.
