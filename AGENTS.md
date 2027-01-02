# VerifyScript repository instructions

See [CONTRIBUTING.md](CONTRIBUTING.md) for project setup and the contribution workflow.

## Merging pull requests

Follow [How a change reaches main](CONTRIBUTING.md#how-a-change-reaches-main). In short:

- Open every PR as a draft against `next` with `gh pr create --draft --base next`. CI does not run on drafts, which keeps the runner queue short. Run the tests that cover your change locally. Never target, merge into or push to `main`. The ci workflow moves `main` to each commit of `next` that passes.
- Group related PRs when you can, so that one CI run checks all of them. When related draft PRs are waiting, combine them on an `integration/` branch cut from `main`, open the group as a ready PR against `next` and fix whatever its checks find. It is recommended, not required: to land a PR on its own, mark it ready with `gh pr ready` and merge it once its checks pass. Group by what the PRs touch, so that changes likely to conflict meet in the group and not on `next`.
- A good size for a group is around 8 original PRs. Count the PRs inside nested merges, too. Split earlier when the changes are large or unrelated. Once a group enters CI, limit further changes to fixes for that group.
- Merge a green group or a green single PR into `next` with `gh pr merge --merge`. If one group fails, keep merging the others as they pass.
- When `next` is red, read the failing job and push a fix to `next`. Do not revert, and do not wait for it to be green before merging other groups.
- Do not merge `next` into a PR branch. The one exception is an `integration/` branch that conflicts with `next`.

## Releasing VerifyScript

Follow [RELEASING.md](RELEASING.md). For an authorized release, run the publishing workflow once. Skip the separate dry run because both modes run the same pre-publication checks. Use a dry run only when a preview is requested.

## Keeping the architecture docs current

- The architecture is documented on the site, in [packages/docs/docs/internals](packages/docs/docs/internals/index.md). Update it in the same pull request as a change to the pipeline, the intermediate language, the engine, proof replay, certificates, what is trusted or the role of a module.
- Edit the page that covers the change: the [overview](packages/docs/docs/internals/index.md) for the design and its reasons, [the pipeline in code](packages/docs/docs/internals/pipeline.md) for the steps and their functions, the [source map](packages/docs/docs/internals/source-map.md) for modules, and [change the verifier](packages/docs/docs/internals/changing-the-verifier.md) for contributor steps.
- List each new, renamed or removed file in `packages/core/src` and `packages/ir/src` in the source map. `tests/source-map.test.ts` checks this. No test checks the descriptions, so read the affected ones again.

## Maintaining the case studies

Before publishing or refreshing any study, follow the [publication requirements](CASE_STUDY_RECIPE.md#publication-requirements). Verify the branch itself from a clean checkout with the same root config and command shown to readers. Publish fork studies on `verifyscript-case-study`. Leave the separate `verifyscript-contracts` branches alone. Preserve original bugs, retain behavior-preserving refactors and make valid failing contracts part of the reader command.

- To add a project, follow the [case study recipe](CASE_STUDY_RECIPE.md). Never write to the original project: no issues, pull requests, comments or commit messages that link to it.
- Check the repository owner, fork status and default branch on GitHub. For original projects maintained by `bhouston`, including clidoc and HDRify, submit the contracts to the original repository in a pull request against its default branch. Follow that project's contribution instructions. A patch stored in VerifyScript alone does not complete an update to an owned project.
- Run the project's GitHub Actions checks, including verification. Resolve failures and merge each pull request once its checks pass, unless the user asks to leave it open. Confirm the merge and record the pull request link. Keep changes to third-party projects on the study forks unless the user requests upstream contributions.
- Treat published studies as snapshots. New releases and survey changes require no updates to their pins, branches, pages or counts. Follow the [CI strategy](CI_CASE_STUDY_STRATEGY.md) for verifier development. Protect selected properties in the independent integration manifest and keep known bug controls in the regular tests.
- Broad coverage is observational. Use the scheduled survey on `next` or select individual studies there when needed. Never run the full survey on a group or verifier PR. Inspect incomplete measurements separately. Investigate changed results before calling them regressions. Never weaken contracts, suppress diagnostics or undo soundness fixes to match historical counts. Change protected expectations only for reviewed semantic reasons. Track every crash, unexpected result and verifier error in `bhouston/verifyscript`. Search open and closed issues first. Link the investigation to an existing issue or file the missing report as described in the [CI strategy](CI_CASE_STUDY_STRATEGY.md).
- Count each eligible verified function or method once. Stronger guarantees on an already counted function do not increase the total. State that count on the study's own page. The case-study index and homepage lead with the number of bugs instead. The table under “Bugs found” on a study page lists every bug, one row for each mistake, with all the functions it affects. Count a bug only if it reproduces on the original code through the public API and the project does not clearly intend the behavior. `studies/expansion/inventory.test.mjs` checks these counts. List every project that checks contracts in its own CI under “Projects that use VerifyScript” in the case-study index. List the most used ones on the homepage, with their GitHub stars and the monthly npm downloads summed over the packages each publishes. Link the homepage list to the projects and the index to the case-study pages, which link to the repository or study branch. Count only the study forks in the homepage case studies. When editing the homepage, check its comparison examples and links to open limitations.
- Link readers to branch names for source files and repositories. Keep exact revisions in the study tooling for reproducibility. Describe current properties, assumptions and main blockers in reports. Omit verifier version comparisons and descriptions of limitations as new.
