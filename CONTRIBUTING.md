# Contributing

Bug reports, small programs that VerifyScript handles badly, documentation fixes and code are all welcome. A wrong "verified" is the most serious kind of bug. If you find one, include the program and an input that breaks its contract.

## Set up

GitHub opens the repository and new pull requests on `next`. Clone `main` explicitly to start from a commit that has passed CI. In an existing clone, fetch and branch from `origin/main`.

Use the Node version in `.nvmrc` and the pnpm version in `package.json`.

```sh
git clone --branch main https://github.com/bhouston/verifyscript.git
cd verifyscript
pnpm install --frozen-lockfile
pnpm build
```

Check that the verifier runs, first on a correct program and then on one with a bug:

```sh
pnpm vsc check examples/discount.js
pnpm vsc check examples/failing/clamp.ts
```

The second command reports `Postcondition failed` with a counterexample and exits with an error.

`pnpm vsc` runs the CLI from source but uses the built packages, so run `pnpm build` again after editing `packages/core` or `packages/ir`. Most tests import both from source. While you work, run only the files that cover your change, by name:

```sh
pnpm exec vitest run tests/diagnostic-hints.test.ts tests/syntax-gaps.test.ts --maxWorkers=2
```

Two workers leave room for other work on the machine. Do not choose the files with `vitest related` or `--changed`. Nearly every test imports the whole verifier, so a change in core selects most of the suite. A change to a contract pack selects nothing, and neither option sees tests that use the built packages or start the CLI. CI runs the full suite on every group, on every pull request marked ready and on `next`.

## Make a small first change

Improving the message for unsupported syntax is a good way in. It touches one line of the frontend and one test. Here is a complete example that gives `switch` its own message.

1. In [tests/diagnostic-hints.test.ts](tests/diagnostic-hints.test.ts), add a row to the first `test.each` table and run the file. It fails, because the message is still the general one.

   ```ts
   [
     fn('number', 'number', 'result >= 0', 'switch (x) { default: return 0; }'),
     'switch is unsupported. Use if and else',
   ],
   ```

2. In [packages/core/src/frontend.ts](packages/core/src/frontend.ts), find `function statement` and add a line above the `ts.isIfStatement` case.

   ```ts
   if (ts.isSwitchStatement(node)) fail(node, 'switch is unsupported. Use if and else');
   ```

3. Run the test again. It passes.

To choose your own, write a function you would like to check, run `pnpm vsc check` on it and look for a message that does not tell you what to do next.

Before a larger change, read [The pipeline in code](packages/docs/docs/internals/pipeline.md), which follows one function from source text to diagnostic. [Change the verifier](packages/docs/docs/internals/changing-the-verifier.md) lists the places to edit for a new syntax form, contract pack or diagnostic, and the [source map](packages/docs/docs/internals/source-map.md) says what each module does. A new file in `packages/core/src` or `packages/ir/src` needs an entry there. [PLAN.md](PLAN.md) lists what is planned.

## Open a pull request

For tracked changes, start with a GitHub issue describing the behavior and a testable acceptance criterion. Branch from current `main` using a name like `feat/42-array-contracts`. Use Conventional Commits and include a link to the issue and the checks you ran in your pull request.

Open the pull request against `next`, not `main`, and open it as a draft:

```sh
gh pr create --draft --base next
```

CI does not run on a draft. The full suite takes about 20 minutes on a dozen runners, and running it for every pull request fills the runner queue. Run the tests that cover your change locally, as described above. The full suite runs when your pull request is checked as part of a group, or when you mark it ready.

### How a change reaches main

`main` only receives commits that have already passed the full suite, so it is always safe to branch from. Nothing is merged into it directly, and a ruleset refuses the attempt.

```text
pull requests ──► integration/<topic> ──► next ──► main
                  checks, fix             checks, fix   fast-forward only
```

1. **Group, where you can.** Draft pull requests that touch the same feature or the same part of the code are best combined on an `integration/` branch and checked together, with one CI run for all of them. Whatever breaks when they are combined is fixed on that branch. Breaks are most likely between changes to related code, so it is best to meet them early, before `next`, where someone has both changes in front of them. In practice this greatly reduces breaks on `next`.
2. **Land on `next`.** A green group, or a green pull request on its own, is merged into `next` with a merge commit. CI runs on the tip of `next`. If it is red, push a fix to `next`.
3. **Promote.** The [ci workflow](.github/workflows/ci.yml) pushes each commit of `next` that passes to `main` as a fast-forward.

The rules that keep this working:

- **Branch from `main`**, including `integration/` branches. Do not merge `next` into a pull request branch. `next` may hold code that has not passed yet.
- **Checks run on groups and on ready pull requests, not on drafts.** They test the pull request's own branch, not its merge with `next`.
- **Fix forward.** A red group is fixed on its `integration/` branch, and a red `next` is fixed on `next`. Do not revert a merge to get back to green.
- **Use merge commits.** They keep each pull request's commits intact, so GitHub marks a pull request as merged when its group lands on `next`.
- **Run protected integration checks in regular CI.** Reserve the full coverage survey for `next`.
- **Grouping is recommended, not required.** To land a pull request on its own, mark it ready with `gh pr ready`, wait for its checks and merge it into `next`. Prefer a group when related pull requests are waiting. It keeps their conflicts off `next`, and it checks them all with one CI run.

### Build a group

Grouping is a good practice and not a rule. Use it when several related pull requests are ready at once. Whoever combines them owns the group until it lands. Take the related draft pull requests. Their own checks have not run, so the group's run is the first time the full suite sees them, and you fix what it finds. We found a good size for a group is around 8.

```sh
git fetch origin
git checkout -b integration/array-contracts origin/main
for pr in 2377 2381 2390; do
  git fetch origin "pull/$pr/head"
  git merge --no-ff -m "Merge #$pr into integration/array-contracts" FETCH_HEAD
done
git push -u origin integration/array-contracts
gh pr create --base next --title "Group: array contracts" --body "Combines #2377, #2381 and #2390."
```

Open the group as a ready pull request, not a draft, so that its checks start. Resolve conflicts between the pull requests as you merge them. When the group's checks pass, merge it:

```sh
gh pr merge --merge
```

If the group conflicts with `next`, GitHub does not start its checks. Merge `origin/next` into the `integration/` branch, resolve the conflict there and push. This is the one case where `next` is merged into another branch.

Run these checks first:

```sh
pnpm tsc
pnpm lint
pnpm exec oxfmt --check .
pnpm test
pnpm verify
```

Use `pnpm format` and `pnpm lint:fix` to apply routine fixes.

Coverage is optional. `pnpm test --coverage` runs the full suite with the thresholds in [vitest.config.ts](vitest.config.ts). CI does not measure coverage. To measure it on GitHub, run `gh workflow run coverage.yml --ref main`. On `main`, the [coverage workflow](.github/workflows/coverage.yml) also updates the badge in the README. Replace `main` with another branch name to measure that branch.

### Test real projects

For significant verifier changes, add an isolated test and, where useful, protect a representative property in the [integration manifest](studies/integration/projects.json). Keep regression examples independent of the published studies. Build first, then select by project or feature.

```sh
pnpm studies checkout --feature arrays
pnpm studies test --feature arrays --required
pnpm exec vitest run tests/study-bugs.test.ts --maxWorkers=2
```

The [CI strategy](CI_CASE_STUDY_STRATEGY.md) explains pin updates, expected outcomes and historical comparisons. The nightly survey measures broad coverage on `next`. For an additional measurement, use `gh workflow run studies.yml --ref next -f studies=ramda`. Check for a run in progress before requesting another. A verifier change needs no publication refresh.

Solver budgets count Z3's steps, so they do not depend on machine load. The message says which limit stopped the solver. Only the 60-second wall-clock backstop and Vitest's own test timeouts depend on load. The budgets in [solver-limits.ts](packages/ir/src/solver-limits.ts) are calibrated for one Z3 version. After a `z3-solver` upgrade, run the full suite and `pnpm verify`, and compare `resources` with `resourceLimit` in `--trace-solver` output if a proof becomes inconclusive.

What to test depends on the change:

- **Verifier.** Add a positive case and a counterexample that would pass if the new check were missing. Exercise unsupported input as well.
- **Compiler.** Run the emitted JavaScript.
- **[Contract packs](packages/core/contracts/README.md).** Link to the upstream specification and cover boundary values and failure cases.

CI runs `pnpm package:check` to test the packed library and CLI together. See [Releasing](RELEASING.md) for the manual release workflow.

## Documentation

Document public exports in [core](packages/core/src/index.ts) with JSDoc. The site builds the API reference directly from these declarations. Run `pnpm --filter @verifyscript/docs check:api` to check for missing API comments and invalid links.

Edit the guides in `packages/docs/docs/`. Run `pnpm docs:dev` for a local preview or `pnpm docs:build` to check links and build the production site. Both commands compile the CLI, export its OpenCLI document and generate the reference with clidoc. Restart the preview after editing command definitions in `packages/cli/src/commands/`.

The Pages workflow publishes the site from each published GitHub release tag. Set the repository’s Pages source to GitHub Actions and allow release tags in the `github-pages` environment. Run the workflow manually on a release tag to retry a deployment or on `main` to publish the current docs.

## Self-verification

You need this section when you change a `verified-*.js` file or when `pnpm verify` fails.

The [static CI job](.github/workflows/ci.yml) runs the certificate checks and inventory on the same runner as type checking and linting. Download its `self-coverage` artifact for the report. Promotion from `next` requires the static checks, every test shard, soundness and Windows checks to pass. Pull requests finish with those checks. After promotion, the [badge workflow](.github/workflows/verify.yml) reads that report from the `next` run for the exact commit on `main`.

Run `pnpm verify` to verify production helpers in `verified-*.js`. Arithmetic, typed window bounds, contract range checks and linear certificate helpers require checked linear certificates and use no trusted packs. The [report](https://github.com/bhouston/verifyscript/blob/main/scripts/check-core.ts) writes JSON and Markdown to `coverage/self/`. It counts top-level named functions with bodies, class methods and accessors in the intermediate language, core and CLI. It excludes nested functions, arrow functions, constructors and declaration files. Proofs cover helper bodies under their input contracts. Callers remain outside those proofs.

The README badges use that same report. Overall coverage and coverage at each [proof level](packages/docs/docs/verification.md#proof-levels) use all counted declarations as the denominator. Each percentage is rounded down independently to two decimal places. The independent share uses all verified functions, including any the review could not classify. It counts only exact contracts that do not repeat the body. The single inventory pass collects the proof evidence, levels and contract review together. The additional review queries do not contribute proof evidence.

The certificate checker participates in checking its own arithmetic. These proofs cover witness terms, coefficient limits, strict inequalities, conjunction sizes and pivot multipliers. Independent runtime and mutation tests exercise the checker separately. This leaves translation and the overall checker in the trusted base.

Binary64 budgets, hazard checks, array limits and float32 store rounding use the ES pack. The report lists the declarations referenced by each proof, including intrinsics such as `Math.fround` whose semantics are implemented by the verifier. These floating-point checks rely on the solver. Tests also compare stored values with a real `Float32Array`.

The Node pack models [performance.now()](https://nodejs.org/api/perf_hooks.html#performancenow) as a fresh, finite, nonnegative sample in milliseconds. Core passes the actual clock to the deadline and query helpers. The verifier assumes no ordering between reads, so the duration proof guarantees finiteness but allows negative differences. Filesystem operations, paths and process effects remain outside the model.

CLI exploration uses the ES pack to check budgets, seed validation, the unsigned generator step and shrinking decisions. Tests compare seeded sequences with the previous bitwise implementation. Neither the random distribution nor the behavior of user-provided fixtures is verified.

CI checks the names of verified functions, guarantees, explicit preconditions, numeric mode, certificate policy and trusted dependencies against `scripts/self-coverage.json`. After reviewing a deliberate change, run `pnpm exec tsx scripts/check-core.ts --update` and format the updated snapshot with `pnpm exec oxfmt scripts/self-coverage.json`.

## Differential checks against Node

You need this section when a `generated-differential` test fails or when you add a construct that should be compared with Node.

The default Vitest run generates four deterministic pairs of native and TypeScript programs in `tests/generated-differential.test.ts`. Each pair exercises guarded array reads and conversions in emitted JavaScript, then runtime contract helpers and bounded quantifiers in transpiled TypeScript. Add a new `Program` to `generate` with an exported `probe`, small inputs in increasing complexity order, an independent precondition and an independent expected result. Keep all execution bounded.

After `pnpm build`, run a larger sample locally or replay a single reported seed.

```sh
RATTLE_ROUNDS=50 pnpm exec vitest run tests/generated-differential.test.ts
RATTLE_SEED=191 RATTLE_ROUNDS=1 pnpm exec vitest run tests/generated-differential.test.ts
```

Unsupported, inconclusive and rejected programs fail the test separately from runtime mismatches. For a verified program that throws or returns an unexpected value, the harness keeps the first failing input in corpus order, the original source and executable module in `build/differential-*/`. CI uploads these directories as `differential-repros` on failure. Restore the directory under the checkout and run `node build/differential-<id>/replay.mjs` after building. The replay records the seed, expected and observed values and preserves aliases and signed zeros. This finite input search can expose false proofs but cannot establish soundness.

### Regular expression conformance

Run `pnpm exec vitest run tests/regex-conformance.test.ts` to compare VerifyScript with Node on a fixed set of small strings. The failing test name gives the operation, pattern and input. Use `-t 'split'`, for example, to focus the output on one operation. All cases share a single verifier run.

Add a row to `rows` with a pattern, inputs and operations. For example, `[/ab/, ['', 'ab', 'abab'], ['test', 'match', 'replace']]` generates nine cases. Keep the inputs short and the patterns safe for Node. For a new operation, add both a direct JavaScript computation and the corresponding TypeScript body to `operation`.

Each case fixes the input with a precondition. The verifier must prove the JavaScript result and give a counterexample for its negation with that same input and result. If a form is unsupported, put the exact reason in the fourth column and check both diagnostics. Keep known discrepancies such as [#2423](https://github.com/bhouston/verifyscript/issues/2423) separate. When a discrepancy is fixed, remove its special expectation so both ordinary checks apply.

### Test both outcomes of a proof

For each new verifier feature, include a program that verifies and a negative control with one deliberately false claim on a reachable input. Keep the implementation and assumptions fixed. Check the failing clause, location and counterexample. A parser error, an unrelated failure or an inconclusive check cannot establish that the verifier caught the false claim. Test unsupported constructs separately.

Use [expectProofPair](tests/proof-pair.ts) for a named TypeScript postcondition, or check both outcomes directly for other kinds of goals. The [control matrix](tests/negative-controls.test.ts) covers built-ins, local and imported bindings, external receivers, arithmetic, arrays and loops. For callbacks and erased lemmas, extend the dedicated [callback](tests/callbacks.test.ts) and [lemma](tests/lemmas.test.ts) suites. The matrix still needs coverage of asynchronous calls and class invariants. CI runs these tests in the regular Vitest shards alongside the separate generated programs in `pnpm check:sound`.

### Check a type across declarations

[The type compatibility matrix](tests/type-compatibility.test.ts) checks TypeScript and isolated JavaScript in the regular Vitest run. Use the verbose reporter to see each position and its expected outcome.

```sh
pnpm exec vitest run tests/type-compatibility.test.ts --reporter=verbose --maxWorkers=1
```

Add a row to `rows` with a type, an executable sample and a predicate that holds for the sample. The generator checks the type as a function parameter and result, a method parameter and result, and a class field. To add a position, extend `positions` and its declaration in `program`. The tuple length check requires an expectation for the new column in every row.

Use `proof` for a supported case. The test checks the contract, runs the sample in Node and checks that negating the same clause gives a counterexample. For a known refusal, match its specific diagnostic with a regular expression. Use `{ ts, js }` when the two modes differ. A refusal becoming a proof also fails the test. Check the generated program and change that cell to `proof` with the implementation. The skipped `noValue` cells need a fixed value of an arbitrary generic type, which the generator cannot construct.
