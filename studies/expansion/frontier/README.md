# Replay candidate contracts

This is a development benchmark for [the strategy](../../../STRATEGY.md), separate from published case-study counts. The proposed claims are hypotheses. A counterexample may disprove one. A failure can reflect the contract, environment, file or the verifier. Diagnose it before filing a bug.

## Frozen inputs

The [manifest](cases.json) pins each study fork revision, file, declaration line, name and proposed postcondition. We selected named top-level functions outside the existing proof inventory, including collection callers, framework boundaries and short helpers. We sampled for variety, without estimating population frequencies. Some properties are deliberately partial. Review their value independently before crediting them. Files are allocated wholly to development or evaluation, with 20 and 10 functions per project respectively. Imported dependencies may be shared.

Use a detached, disposable worktree per project with the dependencies of the pinned revision installed. Follow the [recipe](../../../CASE_STUDY_RECIPE.md) for fork and dependency setup. Use only study forks. Run one split at a time per worktree. Keep the verifier build separate. For example, from the VerifyScript root after building the verifier:

```sh
project=react
ref=$(node -p "require('./studies/expansion/frontier/cases.json')['$project'].ref")
checkout="$HOME/Coding/.worktrees/react-candidates"
git-dedup -C "$HOME/Coding/.worktrees/react-study" worktree add --detach "$checkout" "$ref"
# Install the project's pinned dependencies in the disposable checkout.
build=$(git-dedup rev-parse HEAD)
node studies/expansion/frontier/replay.mjs "$project" "$checkout" packages/cli/dist/cli.js train "$build" > train-before.json
```

Use project keys `react`, `Understand-Anything` and `t3code`. Repeat with the second build and a new output path. Evaluate `holdout` only after freezing the implementation. Keep the same Node version and installed dependencies across paired runs. Record both with the results. The runner checks the requested revision and target files, inserts one JSDoc contract per candidate, runs each project group and restores its edits on normal completion or a caught error. A killed process can leave files modified. Discard its disposable checkout.

The pilot uses the standard project context discovered from the files, disables CLI config discovery, uses isolated mode on JavaScript, and allows two million solver resource units per query. The timeout is ten minutes per batch. These settings measure initial adoption. The regular study scripts have their own groups, annotations and budgets. Run them separately for retention.

## Score a comparison

```sh
node studies/expansion/frontier/score.mjs train-before.json train-after.json
node studies/expansion/frontier/score.mjs holdout-before.json holdout-after.json effort.json
```

Builds must use identical candidate IDs, splits, inputs and flags. The comparison rejects missing rows. It reports a result as unmeasured when neither a successful summary nor a relevant diagnostic is available. A file blocker is the first diagnostic elsewhere in that file. It may be unrelated. Lines in diagnostics refer to the annotated input. Inspect the before and after rows for changes in messages. The command measures elapsed wall time for the batches, which includes loading and checking. It does not isolate solver time.

An optional effort file such as `{"days": 1.5, "approved": []}` records measured engineering days allocated to this comparison and exact IDs of reviewed new caller proofs. Never charge the same day multiple times when aggregating across projects. Inspect assumptions, unchecked calls and preconditions before approving gains. Missing effort or incomplete observations suppress the rate.

To plan work, pass one proposal file to the same command. Use project-qualified IDs across projects. This example illustrates the input format with hypothetical costs.

```json
[
  { "name": "Support a shared parser operation", "days": 2, "callers": ["project/a.ts#parse", "project/b.ts#read"] },
  { "name": "Resolve a missing import", "days": 1, "callers": ["project/a.ts#parse"] }
]
```

The greedy estimate ranks additional distinct callers per day after subtracting prior selections. Enter a bundle for changes that must land together. Record the rationale for expecting each caller to finish. The result is a prioritization aid, with no guarantee of optimality.

## Batch evidence

Append `--study-metrics` after the build ID for both runs to measure solver attempts, retries and resource use. The score reports the sum across complete batches, including existing contracts in the checked files. An uninstrumented run reports unknown solver cost. Compare builds with the same Node version. The default pilot ran without metrics.

Each batch retains a first diagnostic and the reported number of unchecked functions. Treat dependency diagnostics as context, even if every candidate was skipped. A batch timeout emits unmeasured rows and the process exits with status 2 after saving the JSON to standard output. Other command failures stop the comparison.

Diagnostics on the injected contract line belong to the candidate. When the verifier explicitly identifies the affected function by file, location and name, the replay also attributes a diagnostic in another file to that function. The `affectedBy` path and line then refer to the cause. Without this link, a dependency error remains batch context.

## Type normalization

[Replay the record experiment](records.md) to compare the same claims with their original annotations and with eligible readonly records expanded. Expanded runs are reported separately from ordinary proof counts.
