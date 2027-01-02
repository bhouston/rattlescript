# Case study contracts

Run [Study coverage](https://github.com/bhouston/verifyscript/actions/workflows/studies.yml) with **Run workflow**. Enter project names to run only those studies. Each job checks out one source revision from [projects.json](projects.json) and runs the workspace verifier. Where dependencies are needed, the job installs them with lifecycle scripts disabled.

If the verifier exits without a usable report, the job still fails. Look for `<label>.partial.json` in the job artifact. It records the exit status or signal and the provisional outcomes saved before the interruption. A failure during project analysis can leave the list empty. The pinned comparison verifier predates progress logging and cannot supply partial outcomes. Only complete reports enter inventory checks and comparisons.

When a study has `annotations.patch` or `predicates.patch` in its project directory, the job applies them in that order to the disposable checkout before installation. Both the baseline and the expanded checks use these annotations. A patch that no longer applies cleanly stops the job.

The date-fns job applies [a patch](date-fns/lockfile.patch) to the disposable checkout before the frozen install. It omits the `@deno/doc` development dependency of the documentation workspace and its ten JSR lockfile entries. The core TypeScript project reads the documentation exports but does not use the generator. This keeps changes to the published JSR archives from blocking verification. The whole-project checks need more than the default CLI worker heap. The date-fns job uses a 4 GiB Node old-space limit. Hono, Motion and React Three Fiber use 8 GiB.

To check a single project locally, build VerifyScript with `pnpm build` and use a disposable checkout of the study fork. For example, from the VerifyScript root, run the following commands.

```sh
name=fastify
ref=$(node -p "require('./studies/expansion/projects.json')['$name'].ref")
target=$(mktemp -d)
git-dedup clone --branch verifyscript-contracts "https://github.com/bhouston/$name.git" "$target"
git-dedup -C "$target" checkout --detach "$ref"
node studies/expansion/compare.mjs "$name" "$target"
```

## Contracts on study branches

For projects with a `proofs` list, the `verifyscript-contracts` branch contains the contracts. The manifest records the upstream repository, the original commit in `base`, the fork commit in `ref` and the CLI arguments. With an empty argument list, the job uses the `verify.config.js` of the fork. The job saves `study-results/fork.json`. It checks each file and function name against the list, requires a nontrivial postcondition and rejects diagnostics. Each function counts once. The Immer check erases TypeScript types with Node before checking the same function bodies in isolation.

React, Understand-Anything and T3 Code run more than one check. The first uses `args`, and each entry in `moreArgs` runs another check. The runner saves the extra reports as `fork1.json`, `fork2.json` and so on. It combines the reports before checking the inventory. Keep the lists of verified functions disjoint, including any functions reached through imports. A separate TypeScript project can leave out writes from other callers, so document the assumptions on the study page.

[The inventory](inventory.mjs) counts JavaScript and TypeScript function bodies in the production paths listed in `roots` on the fork. That includes methods, accessors, arrows, nested functions and callbacks. It excludes constructors, declarations without bodies and test files. The count includes any helpers extracted on the branch. The reports describe those changes and each proof's input assumptions. A proof of a helper leaves its callers and the rest of the library unchecked.

The glMatrix job also checks the [output writes](https://github.com/bhouston/gl-matrix/blob/verifyscript-contracts/verification/writes.mjs) on dense arrays. Its separate `writes.json` records checks of typed function bodies that omit the final return. These checks do not contribute to the verified function total.

## Runtime predicates on study copies

A TypeScript type guard makes a claim about both branches. The following studies use `predicates.patch` to check the runtime contracts with boolean return types where the declared type does not describe exactly the accepted values. The verifier still checks both branches of every remaining type guard. These proofs do not establish the original narrowing annotations.

- anime rejects `NaN`, Luxon rejects nonintegers and orca rejects strings outside a hexadecimal format. The callers in Luxon and orca repeat a `typeof` check already implied by success so TypeScript can narrow their arguments.
- gods-eye-view checks coordinate limits that the point type does not express.
- excalidraw, hyperframes, Recordly and worldmonitor check for finite or bounded numbers, and Recharts rejects `NaN`. The type `number` also contains the rejected values.
- deepseek-harness, hyperframes, TradingAgents and worldmonitor have record guards that exclude functions, and most of them exclude arrays too. TypeScript can give both the type `Record<string, unknown>`, through a type such as `{ length: number }`. The callers assert the record type on values that the original guard narrowed.
- astryx excludes blank text.
- es-toolkit accepts some boxed primitives, excludes some numbers and checks both Blob and File. The weak collection predicates retain their type guards with the full `WeakKey` domain. The two type tests that expect a number after `isFinite` or `isSafeInteger` rely on the original annotations and do not type-check on this disposable copy.

The t3code and Understand-Anything forks carry the boolean checks directly. The first accepts only some tag names and the second requires a line range in ascending order.

## Contracts on the original project

An `upstreamProofs` list names the verified functions on the pinned revision of the original project. The runner requires a nontrivial postcondition for each, checks the complete list, rejects diagnostics and saves `upstream.json`. The node-prewarm report counts named top-level functions in `src`, excluding nested callbacks.

## Projects with additional patches

For entries with an `added` list, the job checks the pinned checkout, applies the corresponding `expanded.patch` and checks the same files again. The patches belong to this study. Upstream CI runs its own contracts.

Each job uploads both JSON reports, and a third one from `vsc check --review` of the patched files, whose `strength` says [how much each contract rules out](../../packages/docs/docs/ai-agents.md#review-the-contract). It requires all original proof names and each additional entry in `added`, including repeated names. A contract can also strengthen an existing proof without adding a function. The study counts explicitly contracted functions once. CLI output can include unannotated dependencies. PixiJS has a known diagnostic for replacement of `Rectangle.containsRect` in `init.ts`, and Recharts has one for the hidden type errors that `RechartsAnimation` depends on. The job accepts each only if it also occurs on the unpatched checkout.

The [Three.js study](https://github.com/bhouston/three.js/tree/proofscript-math/verification) maintains its contracts and checks the full inventory on the fork. VerifyScript checks its own helpers through `check:core` in regular CI.

### Narrowing in study callers

The pi, Recharts and worldmonitor study copies check runtime contracts for predicates that accept only some numbers or strings. Their callers use explicit type or null checks already implied by success. In pi, a union distinguishes the two possible cost types and lets TypeScript narrow the original object without an additional property read. Two predicates retain two-way narrowing with more precise claims. Recharts checks whether label content is a function, and worldmonitor checks exactly two campaign names.

## Measuring the effect of strict stores

Select `strict_stores` in **Study coverage** or add `--strict-stores` after the target directory in the local command. For each project the runner checks the same contracted source twice, once with the default settings and once with `--strict-stores`. For projects with patches, it applies the patch before both checks. The comparison skips inventory assertions, supplementary writes and contract review. Run ordinary coverage separately to check the inventory.

Each project's artifact includes the two sets of raw reports and `strict-stores.json`. The comparison counts each file and qualified name once if its verified contract has a nontrivial postcondition. It lists losses and gains separately, records the baseline diagnostic count and includes new diagnostics with their reasons. A diagnostic can affect several proofs. Only explicit affected declarations appear under `affected`.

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

The ordinary workflow runs `--review` once per argument list. It saves the same report under the inventory and strength filenames before checking the inventory. A failure in that inventory still fails the job. Compare the declarations in the report with the study before publishing counts. A review can include helpers without contracts, and a failed proof has no strength rating.

A full run also uploads a `reviews` artifact for VerifyScript and Three.js. The former uses the options from the self-check. The latter uses the declarations in the study fork's baseline, excluding the rejected entries. The Three.js `comparison.json` lists each baseline file and declaration name, its original batch report and, for a missing proof, a separate check of its source file with the same imports. A `verified` entry has a proof in the batch, regardless of the strength review. A `separate-only` entry warrants checking which dependency the batch adds. An `unverified` entry failed to reproduce either way. Only the batch reports count toward the original review. To collect those two locally, build the workspace packages, provide the pinned Three.js study checkout at `target` and run `pnpm exec tsx scripts/extra-reviews.ts`.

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

The study runner writes `study-results/assurance.json` for the reviewed check. To recompute it, supply all the disjoint reports from **one** project run with the same checkout path. For example, use the following command for React.

```sh
node studies/expansion/assurance.mjs study-results/fork.json study-results/fork1.json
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
