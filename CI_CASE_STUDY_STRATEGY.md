# What case-study CI checks

A published case study records what happened with a particular project and release. **Shipping a verifier release requires no changes to existing studies.** Choose the workflow according to the question.

| Question                                          | Evidence                                                                          | When it runs                                 | Can block promotion? |
| ------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------- | -------------------- |
| Does a protected property still hold?             | [Integration expectations](studies/integration/projects.json) on pinned real code | Standard CI                                  | Yes                  |
| Can the verifier still detect a specific mistake? | [Bug and correction pairs](tests/study-bugs.test.ts)                              | Standard CI                                  | Yes                  |
| What changed across the wider corpus?             | [Study coverage](.github/workflows/studies.yml)                                   | Nightly after changes to `next` or on demand | No                   |
| Do the site and its recorded evidence agree?      | [Inventory tests](studies/expansion/inventory.test.mjs)                           | Standard CI, offline                         | Yes                  |
| Are there candidates for refreshing test inputs?  | [Maintenance report](.github/workflows/study-maintenance.yml)                     | Weekly or on demand                          | No                   |

## Protect a property

Keep a small isolated test for each verifier feature. When real code exercises an important interaction, add a focused example to the [integration manifest](studies/integration/projects.json). Choose a commit in a repository under `bhouston`, the minimum verification options, a feature, a source path and a qualified declaration name. Prefer a named clause for a single guarantee.

```json
{
  "target": "src/chunk.js#slices",
  "clause": "bounded",
  "feature": "arrays",
  "expect": "verified"
}
```

| Expected outcome | Evidence                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------- |
| `verified`       | The named clause is proved, or the declaration verifies with nontrivial postconditions when no clause is named. |
| `counterexample` | The selected claim is refuted with a concrete witness. Use a named clause to distinguish multiple claims.       |
| `unverified`     | The claim is refuted or inconclusive. Use this only where a proof would be incorrect.                           |
| `observe`        | Log the outcome for exploration. It imposes no proof expectation.                                               |

Missing evidence cannot satisfy a protected expectation. Diagnostic text, result order and unrelated additional proofs carry no expectations. A missing required checkout, crash or incomplete report fails the check.

After [setup](CONTRIBUTING.md#set-up), use the following commands from the root with `git-dedup` available.

```sh
pnpm studies checkout d3-array ramda
pnpm studies test --feature arrays
pnpm studies test ramda --required
pnpm studies checkout
pnpm studies test --required
```

Local tests skip absent checkouts by default (`--available`). The cache lives under `~/.cache/verifyscript/integration` and raw reports go to `build/integration`. The [sound job](.github/workflows/ci.yml) fetches every integration pin and requires every selected project. The runner checks only selected files with the workspace CLI and explicit options. It ignores the project's root verification configuration. Keep inputs small enough to run without installing the project's dependencies.

Readers clone `verifyscript-case-study`. The integration suite keeps separate pins on `verifyscript-contracts`. A pin may point to independently instrumented code. Keep test-only instrumentation off the branch readers clone. Use `pnpm studies update <project> <full-sha>` to test a candidate before recording its revision. Review changes together by feature. The maintenance workflow proposes candidates and leaves the decision to maintainers. Updating a documentation branch or its [publication manifest](studies/expansion/projects.json) never moves a test pin.

For a confirmed bug, keep a reduced failing calculation, the public input and a corrected calculation in the regression suite. Check the behavior in Node, require a concrete witness for the intended clause and prove the correction. These examples remain useful after a project fixes the bug. Reproduce the original public API separately when [publishing](CASE_STUDY_RECIPE.md).

## Read a coverage change

Each night a small job checks the previous scheduled run on `next`. If it targeted the current commit, the workflow skips all project jobs, extra reviews and summary generation. Only a first run or a new commit triggers the full survey. Failed, cancelled and incomplete attempts also count. Manual runs bypass this check and never reset the nightly schedule.

The survey reuses the published source revisions as inputs to the development CLI. It never rewrites pages or test expectations. Run `pnpm studies coverage <project>` locally or select names in the workflow. Reserve full surveys for `next`.

Each ordinary run reports complete measurements in its job summary. The `study-history` artifact from a full default run on `next` contains two files.

- `history.json` retains the latest complete measurement and verifier commit for each project. The first run or an expired history starts a baseline.
- `comparison.json` records this run's status and changes for each requested project. It lists gained and lost proofs separately, even when the total stays constant. It also tracks counterexample sites, abstract models, other diagnostic sites, unsupported and inconclusive contract reviews, proof levels, strength and assurance. Wording changes alone do not matter.

Compare only identical project revisions and settings. Changed inputs start a fresh baseline. A missing or partial report means incomplete coverage. Keep the last good result for the next comparison and investigate setup, resource limits or a crash. Those operational failures can turn a job red. A complete measurement with fewer proofs or more diagnostics succeeds.

Inspect the affected declarations and raw project artifacts. A lost proof may expose an unsound assumption. A disappearing counterexample may expose a false proof. Reproduce the behavior before deciding whether to change the verifier. Never weaken a contract, remove instrumentation or restore unsound behavior to match a count. Change protected expectations only after reviewing the intended semantics.

Selected runs save a separate `study-comparison` artifact. Modular runs stay outside default history. Strict-store and effects experiments compare modes separately. The additional Three.js and self reviews retain their own reports. See the [tooling guide](studies/expansion/README.md) for details.

## Report unexpected results

Track every verifier crash, incomplete run, unexpected result and incorrect diagnostic in [VerifyScript issues](https://github.com/bhouston/verifyscript/issues). Search open and closed reports first. Reuse an open issue for the same failure. If a closed problem recurs, link the earlier investigation from the new report. Keep unrelated failures separate. A single cause that blocks many declarations needs one report listing its scope.

Record the verifier revision or release, project pin, command, expected behavior, actual result, exit status and a link to the job or log. Include a reduced example when possible. File the report even if the only reproduction is the full project. For a suspected false proof, include a public input that contradicts the contract and prioritize the soundness investigation. Do not rerun an unchanged nightly to collect evidence.

A counterexample that correctly exposes a project bug belongs in the study findings. A changed count or wording alone does not establish a verifier bug.

## Publish a study

Follow the [case study recipe](CASE_STUDY_RECIPE.md) when publishing, correcting or deliberately revisiting a study. Record what readers can reproduce with the pinned release. A project may intentionally exhibit failing contracts. Neither a survey result nor a green integration check establishes what the reader will see.
