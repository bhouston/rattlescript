# Case study recipe

A reader should be able to clone a project, install its dependencies and run one command to see what VerifyScript proves and which contracts fail.

## When to revisit a study

Publish once and keep the evidence for that release. Revisit a study to correct a factual error, repair a broken reproduction or report a new investigation. A new VerifyScript release, a changed diagnostic or a different proof count in a survey creates no obligation to refresh it.

Use the [CI strategy](CI_CASE_STUDY_STRATEGY.md) to protect a verifier feature. Test pins, options and expectations live separately. A published study needs no integration entry, and adding a regression test requires no edits to the reader's branch or page.

## Publication requirements

### 1. Prepare the branch

Choose a maintained, permissively licensed project with testable behavior. Check its owner, fork status and default branch. Record the original revision and run the project’s tests before adding contracts. Use a fresh worktree and disable dependency lifecycle scripts when inspecting unfamiliar projects.

- **Third-party projects** belong on `bhouston/<repo>`, branch `verifyscript-case-study`. Keep the original repository read-only. Never send it notifications through issues, PRs, comments or commit references. Check the push destination and preserve existing branch work.
- **Projects maintained by bhouston** use a PR to the original project’s default branch. Follow its contribution instructions, run CI including verification and merge after the checks pass. Follow [CONTRIBUTING.md](CONTRIBUTING.md) for VerifyScript itself.

For a new fork study, start at the recorded upstream commit and publish one commit containing the contracts, the verification setup and any behavior-preserving refactors needed to state the contracts. Keep fixes and exploratory work off the reader’s branch. Compare the final tree with the base. Exercise the same public inputs on both versions, including boundary cases, mutation and aliasing. Retain a helper extraction only if callers still see the same behavior. Never overwrite another contributor’s work.

### 2. Set up one verification command

Pin the latest published VerifyScript release at the start of the study as a dev dependency. Commit the lockfile, contracts, one root `verify.config.js` and one root package script, `"verify": "vsc"`. For example, to discover contracts in a source directory and produce a coverage report, use the following config.

```js
export default {
  files: ['src'],
  discover: true,
  coverage: true,
};
```

A TypeScript `project` already discovers annotated files. Use named `checks` in the same config for groups that need different settings. Choose `isolated` only when its assumptions hold. For new isolated checks, start with `batchSize: 1` to recycle workers between independent units. Keep coupled files together. A whole-project check cannot set `batchSize`. Never enable isolation to work around a timeout. State and justify any assumption about stable globals or shared objects on the study page. Changing it must preserve proof identities, levels and diagnostics. Report differences as bugs. See [configuration](packages/docs/docs/config.md) for these options and resource limits.

Use the same command and source files in the project’s own CI. Never require patches, rewritten copies, custom runners, file lists maintained by readers or a baseline comparison. A real failure must print the diagnostic and retain the exit status. If the built-in command cannot handle the study, file a VerifyScript issue.

### 3. Check the contracts and findings

- Start with documented behavior. Cover boundary values, mutation, aliasing and error cases. Preserve the original behavior and intended guarantees. Investigate changed proofs and document any genuine loss of coverage. State the intended behavior even when the current implementation violates it. Keep valid failing examples in the normal run. Never narrow a precondition just to make a failure disappear.
- Use only VerifyScript’s contract review, replay and [generated inputs](packages/docs/docs/generated-inputs.md) to challenge the claims. Test discovery with a new annotated file and confirm that a deliberately false claim fails. Remove that temporary control before committing.
- Count a bug once per mistake, even when it affects several functions. Confirm it through the original public API and check that the project did not intend the behavior. Count only findings made during the study. Keep uncertain cases separate.
- Follow the [reporting procedure](CI_CASE_STUDY_STRATEGY.md#report-unexpected-results) for every crash, incomplete check, unexpected result or verifier error, including cases with a workaround. Try to reproduce on the release and current main. Search open and closed issues first. File new cases in [VerifyScript](https://github.com/bhouston/verifyscript/issues) with a minimal example, command, actual and expected results, affected scope and appropriate labels. Prioritize false proofs and label them `bug` and `soundness`.

### 4. Write the page

Use [Three.js](packages/docs/docs/case-studies/threejs.md) as the format. Link to branch names. Keep exact revisions and evidence in the [study tooling](studies/expansion/README.md).

- **Introduction**. Write two sentences. Link the project and explain what it does. Then state how many distinct functions or methods VerifyScript checked and how many confirmed bugs the study found.
- **Run it yourself**. Use exactly the following text and one shell block. Substitute the actual repository, branch, package manager and commands. Use plain Git and a full clone. For an owned project use its merged default branch.

> Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/<repo>.git
cd <repo>
npm ci
npm run verify
```

- **Example contract**. Show one short contract and a concrete input.
- **Bugs found**. Preserve the complete table and worked examples on refresh. List each confirmed mistake once with all affected public functions in backticks. Give the input, actual behavior and expected result. Distinguish counterexamples printed by the command from findings made while writing contracts. Several diagnostics can describe one mistake, and some findings have no failing clause. If there are none, say so. Only call a fix upstream after it lands there.
- **Why coverage stops here**. Retest the important blockers. Keep current examples, necessary assumptions and open issue links. Remove obsolete reasons and closed links. If a failure persists, reproduce it and find or file a follow-up. State the verified count here when it differs from the number checked.

Omit proof-level tables, shared-input tutorials, integration history, locations of fixes, repeated guarantees and configuration trials. Keep suspected bugs only when there is evidence worth explaining.

### 5. Publish and verify

Reproduce the page from a clean checkout with the locked dependencies and the reader's command. Record the source revision, published verifier version, command, exit status and findings with the study evidence. If the project has moved since publication, use that recorded revision to reproduce the original result. On a deliberate refresh, explain changed outcomes from the actual reports. A development build's survey cannot substitute for this check.

Count each eligible production implementation with a verified nontrivial postcondition once. Extra clauses, aliases and generated helpers add no coverage. Keep interrupted results out of completed totals.

Update the [manifest](studies/expansion/projects.json), [review evidence](studies/expansion/PROOF_REVIEW.md), page, index, homepage and sidebar as applicable. Follow [AGENTS.md](AGENTS.md) for counts, CI and promotion. Run the inventory tests, submit a draft PR against `next`, and check the live page after promotion and deployment.
