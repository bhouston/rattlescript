# Case study contracts

Read [what case-study CI checks](../../CI_CASE_STUDY_STRATEGY.md) for the purpose of the workflow and its pass criteria.

The nightly survey skips an unchanged `next` regardless of the previous nightly’s outcome. For a manual survey, run [Study coverage](https://github.com/bhouston/verifyscript/actions/workflows/studies.yml) with **Run workflow**. Enter project names to run only those studies. Each job checks out one source revision from [projects.json](projects.json) and runs the workspace verifier. Where dependencies are needed, the job installs them with lifecycle scripts disabled.

If the verifier exits without a usable report, the job still fails. Look for `<label>.partial.json` in the job artifact. It records the exit status or signal and the provisional outcomes saved before the interruption. A failure during project analysis can leave the list empty. The pinned comparison verifier predates progress logging and cannot supply partial outcomes. Only complete reports enter inventory checks and comparisons.

Check the pinned source directly. The workflow must never patch a checkout before verification. Follow the [publication requirements](../../CASE_STUDY_RECIPE.md#publication-requirements).

After `pnpm build`, use `pnpm studies coverage fastify` for a disposable checkout. Read `study-results/measurement.json` for the last successful ordinary measurement. The workflow compares this data with previous measurements of the same input. A project with no complete report contributes no gains or losses.

To inspect the checkout yourself, use the equivalent steps below. The runner records the revision from the manifest, so always check out that exact commit.

```sh
name=fastify
ref=$(node -p "require('./studies/expansion/projects.json')['$name'].ref")
target=$(mktemp -d)
git-dedup clone --branch verifyscript-case-study "https://github.com/bhouston/$name.git" "$target"
git-dedup -C "$target" checkout --detach "$ref"
node studies/expansion/compare.mjs "$name" "$target"
```

## Contracts on study branches

The 67 reader branches use the published `verifyscript@0.0.27`. Each branch has a single study commit on its recorded upstream base. The original `verifyscript-contracts` branches and the separate [integration pins](../integration/projects.json) remain available for development. Three.js uses base `3927a1ffcee160651548290b611850d55962bc1b` and the revision recorded in the [extra reviews job](../../.github/workflows/studies.yml).

The historical `proofs` lists identify declarations covered by each study. Some of these contracts intentionally fail on the original behavior. Read the page for the distinction between a public reproduction, a counterexample and an inconclusive result. Use the reader’s own package command to reproduce that snapshot. A development survey can produce different outcomes.

For projects with a `proofs` list, the `verifyscript-case-study` branch contains the contracts. The manifest records the upstream repository, the original commit in `base` and the fork commit in `ref`. The job reads the root `verify.config.js` of the fork. The job saves `study-results/fork.json`. The list records evidence from publication. The survey counts verified declarations with nontrivial postconditions and records diagnostics separately. Each function counts once.

Projects that need multiple verification settings declare named `checks` in their root `verify.config.js`. Keep each group's inputs, project and assumptions there. The CLI reads original sources, including TypeScript files checked in isolation. The study runner does not create JavaScript copies or supply additional file selections. Each comparison setting invokes the CLI once. An older comparison CLI must support the published configuration.

Read the combined top-level report. The CLI merges overlapping checks by declaration, keeps conditional proof reasons and accumulates work across workers. The `groups` array describes how those results were obtained. Summing its counts can count the same function twice. A skipped or interrupted group makes the full report incomplete.

[The inventory](inventory.mjs) counts JavaScript and TypeScript function bodies in the production paths listed in `roots` on the fork. That includes methods, accessors, arrows, nested functions and callbacks. It excludes constructors, declarations without bodies and test files. The count includes any helpers extracted on the branch. The reports describe those changes and each proof's input assumptions. A proof of a helper leaves its callers and the rest of the library unchecked.

The [glMatrix contracts](https://github.com/bhouston/gl-matrix/tree/verifyscript-case-study/src) check the destination array and its returned identity together on the original JavaScript declarations. Each function has one entry in the inventory.

## Contracts on the original project

An `upstreamProofs` list names the verified functions on the pinned revision of the original project. The runner saves `upstream.json` and measures these projects using the same criteria as forks. The node-prewarm report counts named top-level functions in `src`, excluding nested callbacks.

## Reading the reviews

Each study uses either a file and function inventory on a study branch or an inventory from the project's own CI. The runner saves the combined reviewed report as `strength.json`. Keep the full inventory when a review loses proofs. The missing column records the gap. Changes in diagnostics and proof sets are observations.

For an optional audit of a previously clean inventory, append `--publication` to the direct `compare.mjs` command above. This checks the exact saved proof list, production count where recorded and absence of diagnostics against the workspace build. A mismatch calls for inspection. Studies that intentionally demonstrate a bug can fail this audit. It is neither a CI gate nor a prerequisite for publication. Always reproduce the reader's command with the pinned release.

The [Three.js study](https://github.com/bhouston/three.js/tree/verifyscript-case-study) runs `npm run verify` from the root. The [historical inventory](three-baseline.txt) is only for maintainer comparisons. Its counts can differ from the published check because the review batches files separately. VerifyScript checks its own helpers through `verify` in regular CI.

## Measuring the effect of strict stores

Select `strict_stores` in **Study coverage** or add `--strict-stores` after the target directory in the local command. For each project the runner checks the same contracted source twice, once with the default settings and once with `--strict-stores`. The comparison skips contract review. Run ordinary coverage separately to collect a historical measurement.

Each project's artifact includes `default.json`, `strict.json` and `strict-stores.json`. The comparison counts each file and qualified name once if its verified contract has a nontrivial postcondition. It lists losses and gains separately, records the baseline diagnostic count and includes new diagnostics with their reasons. A diagnostic can affect several proofs. Only explicit affected declarations appear under `affected`.

Download the artifacts to an empty directory and compare the number of reports with the projects requested. Failed jobs may be missing. The reason counts below count diagnostics, so they can differ from the number of lost proofs.

```sh
gh run download "$run" -D results
jq -s '{projects:length, baseline:map(.baseline)|add, strict:map(.strict)|add,
  lost:map(.lost|length)|add, gained:map(.gained|length)|add,
  reasons:map(.diagnostics[].reason)|group_by(.)|map({reason:.[0],count:length})}' results/*/strict-stores.json
```

## Compare method and store effects

In Study coverage, choose one `effects` value. It takes precedence over `strict_stores`. The local equivalents are `--frames` and `--identity` after the checkout directory. The workflow builds the last verifier with switches in `baseline/`. For local comparisons, put a built checkout of `8c485c92530067e957ef8b96ab590355a590349f` there. Only that verifier receives the disabling flag. The current verifier runs with its defaults, including `--strict-stores` for the identity comparison. Each side lists multi-file groups and the time spent checking each group. The separate `--strict-stores` comparison records distinct direct refusal reasons per lost declaration in `blockers`. A caller can lose a proof through a dependency without a direct refusal. Both checks use the same contracted checkout including any patch.

Each artifact contains the raw JSON checks and `effects.json`. Compare `lost` and `gained` by declaration, and inspect new `diagnostics` and `resolved` diagnostics separately. Each side contains distinct selected call sites, even if proof failed, and counts only verified declarations with nontrivial postconditions. The runner uses `check --json --study-metrics` to sum solver attempts, resource units and elapsed verification milliseconds across invocations. Peak RSS is the largest process high-water mark in KiB. Run several pairs on comparable workers before drawing conclusions about speed.

To inspect permission inference on a single check, run `vsc check --json --study-metrics` with the usual project or file arguments. Each entry in `metrics.sites` includes `reads` and `writes` relative to the callee. The corresponding `readsSource` and `writesSource` values are `inferred` or `declared`. A declared list can allow more than the body uses. Review inferred fields before pinning a dependency boundary with `@reads` or `@writes`. An empty declared list means `none`. The `retries` count records checks repeated with expansion after an abstract failure. Solver measurements include both attempts.

## Collect proof levels and contract strength

Keep the [review evidence](PROOF_REVIEW.md) here, separate from the public study pages. The ordinary workflow runs `--review` once per root configuration. It saves the same report under the inventory and strength filenames for comparison with earlier measurements. The survey accepts complete reports with proof failures. Compare the declarations in the report with the study before publishing counts. A review can include helpers without contracts, and a failed proof has no strength rating.

A full run also uploads a `reviews` artifact for VerifyScript and Three.js. The former uses the options from the self-check. The latter uses the declarations in the [maintainer inventory](three-baseline.txt), excluding the rejected entries. The Three.js `comparison.json` lists each baseline file and declaration name, its original batch report and, for a missing proof, a separate check of its source file with the same imports. A `verified` entry has a proof in the batch, regardless of the strength review. A `separate-only` entry warrants checking which dependency the batch adds. An `unverified` entry failed to reproduce either way. Only the batch reports count toward the original review. To collect those two locally, build the workspace packages, provide the pinned Three.js study checkout at `target` and run `pnpm exec tsx scripts/extra-reviews.ts`.

To compare the two proof levels and four review outcomes, download the artifacts of a Study coverage run that reports proof levels. Give each later run its own directory. The last report for a project takes precedence.

```sh
gh run download "$run" --dir results
node studies/expansion/review-counts.mjs results
```

The counter joins on file and function name because review order can differ from solver order. It omits helpers without a nontrivial postcondition and filters the fork reports to the inventory. It counts exact results separately according to whether the contract repeats the body. An unsupported or inconclusive review goes in `undecided`. A missing proof contributes to neither level and has no review outcome.

When the study has an inventory of expected proofs, `missing` counts the declarations in that inventory that lack a qualifying proof. For VerifyScript the inventory comes from `scripts/self-coverage.json`. For Three.js, `separateOnly` counts the subset of `missing` that verified on a separate check when the artifact includes a comparison. Neither field contributes to the proof or strength totals. Studies with only a list of candidates or additions have no `missing` field. Check both totals against the page before publishing them.

### Type information in Three.js

Run `pnpm exec tsx scripts/three-types.ts target` with the checkout used by the review. The script checks that every inventory key identifies one declaration. It counts semantic errors in the inventory files and in the declarations themselves, including their JSDoc. It also counts property accesses, calls and constructions in the bodies whose types differ from `any`. The second run uses the same numeric JSDoc names and import resolver as the verifier.

| TypeScript 6.0.3 with strict checking | Errors in 206 files | Errors in 903 declarations | Declarations with errors | Expressions with a type other than `any` |
| ------------------------------------- | ------------------: | -------------------------: | -----------------------: | ---------------------------------------: |
| Source as written                     |               9,198 |                        857 |                      470 |                           1,771 of 3,862 |
| With numeric names                    |               7,470 |                        197 |                      147 |                           3,582 of 3,862 |

The most frequent remaining errors are missing properties (TS2339, 2,131) and unresolved names (TS2304, 2,121). The checker can supply many member types even in files that have errors elsewhere. The counts do not establish whether a method can be replaced at runtime or whether every store respects a declared type. Those questions still require the verifier's checks for [class methods](https://github.com/bhouston/verifyscript/issues/453).

## Measure different guarantees

The study runner writes `study-results/assurance.json` for the reviewed check. To recompute it for a fork, supply the combined report from the same checkout.

```sh
node studies/expansion/assurance.mjs study-results/fork.json
```

Each row counts successful summaries by source file and display name. The rows overlap. Never add their totals. The columns distinguish core proofs from proofs conditional on additional assumptions. A missing proof level goes in `unclassified`. A row is `null` when the input lacks the evidence needed for a complete count.

| Row                       | Evidence in the checked scope                                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `safety`                  | Applicable built-in obligations passed. This can include functions with no postcondition or no applicable safety query. It gives no blanket guarantee against exceptions. |
| `inferredLoop`            | A checked loop has at least one inferred invariant or progress measure. This measures one kind of inference.                                                              |
| `returnRefinement`        | A return type predicate was checked. It may be user supplied.                                                                                                             |
| `functional`              | A postcondition other than literal true was checked. The study inventory still determines the published count.                                                            |
| `exact`                   | The functional contract permits at most one result per permitted input according to review. Inconclusive and unsupported reviews do not contribute.                       |
| `exactWithoutRestatement` | Review also found no restatement of the implementation.                                                                                                                   |
| `composed`                | A function with a functional contract references another verified implementation with a functional contract in its body in the same verification group.                   |

Composition can occur with a loose contract. Even an unreachable call can contribute a dependency. Use `vsc check --evidence` to inspect which facts a proof used. The tool reports unchecked call sites and diagnostics separately. Zero reported unchecked sites does not establish coverage of callers outside the check. Earlier verifier reports lack the loop and callee counters.
