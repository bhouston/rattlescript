# What case-study CI checks

The [Study coverage workflow](.github/workflows/studies.yml) asks **can this build of VerifyScript still prove the recorded contracts on the same project revisions?** The default comparison requires an exact match. It can fail when the verifier gains a proof as well as when it loses one.

CI has no expected counterexample count. It does not check whether the examples in “Bugs found” still fail through the public API. A study can reproduce a real bug for a reader and fail the default CI comparison for that very reason.

## Which command runs?

| Context                                           | Verifier and inputs                                                                                   | What the result means                                                                                    |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Reader running `npm run verify` or its equivalent | The published version installed by the project, using the root `verify.config.js`                     | Shows the study’s actual results. A failing contract can produce a counterexample and a nonzero exit.    |
| Study coverage on `next`                          | A fresh build of VerifyScript from the selected workflow revision, run against pinned project commits | Tests for changes in verification results against the saved inventory.                                   |
| Regular [CI](.github/workflows/ci.yml)            | Repository tests, including the [study consistency tests](studies/expansion/inventory.test.mjs)       | Checks that the reports, counts and manifests agree. Passing CI on `next` promotes the commit to `main`. |

Study coverage is a separate, manually dispatched workflow. Its result does not gate promotion or npm publication. Maintainers run it on `next` after verifier changes land. See [AGENTS.md](AGENTS.md#maintaining-the-case-studies) for when to dispatch it.

## What makes the default comparison pass?

The workflow reads [projects.json](studies/expansion/projects.json), checks out each selected revision, and installs dependencies where configured. The [study runner](studies/expansion/compare.mjs) invokes the development CLI directly with `check --json --review`. It reads the project config without invoking the package’s verify script. The project’s own CI and a clean installation remain separate checks.

The [report reader](studies/expansion/check.mjs) accepts a complete report from exit code 0 or 1 so that a failed proof can be inspected. A crash, incomplete report, malformed output or other exit code fails the job. The subsequent assertions require **zero diagnostics** for either manifest format.

- **66 study forks** use `proofs`. The [inventory check](studies/expansion/inventory.mjs) recounts function bodies under the production roots and requires the recorded total. It compares the exact set of source paths and function names with verified, nontrivial postconditions. Each counted summary needs a matching verified name. Duplicate proofs and proofs outside the inventory fail the check. Additional verified names without qualifying postconditions do not count.
- **14 projects with their own contracts** use `upstreamProofs`. Both the verified names and the names with nontrivial postconditions must match the saved list. These checks do not compare a separate production total.

For example, if the inventory expects `parse` and `format`, proving `parse` and `print` still fails. Proving all three also fails. Proof levels, contract strength and assurance measurements are saved for review. The default inventory check does not require those measurements to remain identical.

## What does the extra review do?

A full ordinary run also calls [extra-reviews.ts](scripts/extra-reviews.ts) for two projects outside the manifest.

- **Three.js** uses a [historical list](studies/expansion/three-baseline.txt) of 903 entries. The review bypasses the branch config, checks isolated JavaScript in groups of three files and retries missing entries on individual files. [The comparison](scripts/three-inventory.ts) records which entries verified in the group, only on retry, or in neither run. Missing proofs alone do not fail this comparison. Changing the source selection this way differs from changing only the CLI worker lifetime with `batchSize`.
- **VerifyScript** reviews its own modules with the [self-check settings](scripts/self-options.ts) and saves the reports. This job has no expected counterexample count or proof-list assertion for those modules.

## Reading a run

Check the failing step first. Installation failures, job timeouts, incomplete reports, diagnostics and inventory differences can all turn a job red. A red job alone cannot establish that the verifier regressed. A green job cannot establish that a known bug was reproduced or that every proof is sound.

Open the project artifact to inspect the JSON report, diagnostics and recorded proofs. A stopped check may leave only a partial report. Missing output provides no coverage measurement. See the [study tooling guide](studies/expansion/README.md) for commands and artifacts.

## Which runs are comparable?

Selecting study names limits the manifest jobs and skips both extra reviews. The optional workflow inputs also change what the results mean.

- **Modular** adds `--modular` to the ordinary manifest checks. The same inventory assertions apply.
- **Strict stores** compares the current build with and without `--strict-stores` and reports gained and lost proofs.
- **Effects** compares the current build with an older pinned verifier that could disable checked frames or store identity tracking. Other differences between those builds can affect the result.

Strict-store and effects comparisons skip both the ordinary inventory assertions and the extra reviews.
