---
description: Use the vsc command to verify JavaScript and TypeScript contracts, replay counterexamples, generate tests and compile .vts modules.
---

# CLI guide

Start with `vsc check` to verify contracts. Select a command below for its options.

| Command                                             | What it does                                                               | Runs your code |
| --------------------------------------------------- | -------------------------------------------------------------------------- | -------------- |
| [`vsc check`](cli/vsc-check.md)                     | Checks the contracts in JavaScript, TypeScript and `.vts` files.           | No             |
| [`vsc build`](cli/vsc-build.md)                     | Checks `.vts` modules, then writes JavaScript and TypeScript declarations. | No             |
| [`vsc export-lean`](cli/vsc-export-lean.md)         | Verifies a bigint function and prints a Lean 4 proof script.               | No             |
| [`vsc replay`](cli/vsc-replay.md)                   | Checks contracts and runs supported counterexamples on the actual exports. | Yes            |
| [`vsc suggest`](cli/vsc-suggest.md)                 | Suggests preconditions, postconditions or loop annotations.                | No             |
| [`vsc explore-aliases`](cli/vsc-explore-aliases.md) | Runs a fixture with each pair of its objects made the same object.         | Yes            |
| [`vsc export-tla`](cli/vsc-export-tla.md)           | Generates a bounded TLA-ts model for an npm package.                       | No             |

[Install VerifyScript](tutorial.md#1-install) as a development dependency first. The docs show each command as you write it in a `package.json` script. To run one directly in a terminal, put `npx` in front, as in `npx vsc replay file.ts`.

## Set project defaults

Put shared options in [`verify.config.ts` or `verify.config.js`](config.md) and run `vsc`. Command-line options override those defaults. The CLI runs the config file and its imports as code. Use `--no-config` to skip it.

## Check contracts

Use `--assume-stable-globals` or `assumeStableGlobals: true` to assume writes through parameters in unrelated modules leave globals and built-ins unchanged. This marks all proofs in the run as conditional, including callers. `--require-core` rejects them.

Use `--assume-no-external-aliasing` or `assumeNoExternalAliasing: true` to assume unrelated modules cannot mutate checked instances through external aliases. This marks all proofs in the run as conditional, including callers. `--require-core` rejects them.

Run `vsc check --modular` or use `modular: true` to load independent modules in batches of 16 input files. Dependencies can join adjacent batches. This trades a second pass over the inputs for smaller TypeScript programs. JSON lists batch sizes in `moduleBatches`. The verifier keeps the ordinary check when it cannot separate the inputs safely. It introduces no additional proof assumptions. You can combine it with either assumption above.

Run `vsc check --workers 4` to use up to four solver processes, or set `workers: 4` in `verify.config.ts` for bare `vsc`. The default is one. Use `--workers 1` to override a project setting. Each process needs its own JavaScript heap and solver memory, so choose a count that fits your machine.

Independent groups of modules can run in parallel during ordinary checks and reviews. Files connected by runtime imports or method proofs stay together. Watch sessions share a live proof cache and reject both `--modular` and `--workers`. A single group, proof replay, clause coverage, evidence collection and test generation use the sequential solver.

`vsc check` checks contracts and built-in rules. `vsc checkout.js` is shorthand for `vsc check checkout.js`.

```sh
vsc check search.js
```

[search.js](https://github.com/bhouston/verifyscript/blob/main/examples/search.js) is a binary search from the repository that you can download.

- With files, `check` checks those files. They can be JavaScript, TypeScript and `.vts` files together.
- Without files or a configured selection, it checks the project of the [nearest `tsconfig.json`](tsconfig.md).
- `--isolated` checks only the annotated functions and instance methods of a JavaScript file.
- `--json` prints the report as JSON.
- Each solver attempt gets 10 seconds of processor time by default. Use `vsc check --query-timeout 30s` to allow 30 seconds per attempt. The CLI and config accept decimal seconds or milliseconds. For example, `queryTimeout: 1.5`, `queryTimeout: "1.5S"` and `queryTimeout: "1500ms"` are equivalent. Suffixes ignore case. Fractional milliseconds round up. For `vsc test` and `vsc replay`, `--timeout` and `timeout` use the same syntax and default to five seconds. A function can require several attempts. If the solver cannot settle a query, the check reports an inconclusive result and continues with other functions.
- Each verification worker has a 2 GiB JavaScript heap budget by default. The CLI checks heap usage during verification and reports an incomplete check if it observes usage above the budget. V8 gets an additional 1 GiB of headroom to reduce the chance of a fatal allocation before the next sample. Native allocations, solver memory and the parent process can bring total memory use above either value. Use `vsc check --heap-size 4g` or `heapSize: "4gb"` in the config for 4 GiB per process. Numbers without units are bytes. Use an integer or decimal with an optional case-insensitive `b`, `k`, `kb`, `m`, `mb`, `g` or `gb` suffix. Units use powers of 1024, and the limit rounds up to whole MiB. For example, `1.5G` sets 1536 MiB. The flag overrides the config. An explicit Node heap or old-space limit takes precedence over both and disables the separate CLI budget. This option requires the executable because an existing Node process cannot resize its heap.
- If the verifier stops early, `vsc` and `vsc check` print partial results and exit with code 2. With `--json`, look for `complete: false` and an `outcomes` array of provisional function results. It can be empty if checking stopped before the first proof. Only a complete report includes full diagnostics and proof assumptions. Run the command again to start a fresh check.
- [`--clause-coverage`](diagnostics.md#find-clauses-that-did-not-get-a-proof) prints the status of each clause, including any the checker could not reach.
- [`--review`](ai-agents.md#review-the-contract) says whether each verified contract determines the result. `--review-changes` also tries small changes of the bodies. [`--require-strength`](diagnostics.md#check-whether-a-contract-permits-another-result) fails CI for loose or repeated contracts unless accepted with `--allow-weak file#name`.
- `--init-proof` and `--proof` keep [loop annotations in a separate file](loop-invariants.md#keep-loop-annotations-in-a-separate-file).

[Diagnostics](diagnostics.md) explains each kind of result.

A function can pass the built-in safety checks with only a precondition or a trivial postcondition such as `@ensures true`. When some verified functions lack a functional guarantee, the summary gives both counts. For example, `2 verified, 1 with a nontrivial postcondition, 0 diagnostics` means one function has at least one explicit postcondition other than literal `true`. This count uses the clause summaries alone. It can include other tautologies and loose guarantees such as `result >= 0`. Use `--review` to count independent exact contracts, which determine a single result without repeating the body.

### Follow a check

In a terminal, `vsc check` shows the current function on one line and keeps the finished results. A green ✓ means the proof passed and a red ✗ means the function could not be verified. The final report has the source locations and counterexamples.

`vsc check --reporter plain` prints an append-only log without colors or cursor movement. This is the default in CI and when the output is redirected. Set `NO_COLOR=1` to keep the live line without colors.

For a long review, use `vsc check --review --progress --json > review.json`. The report stays on stdout. On stderr, `--progress` appends one line when each check or review starts and another when it ends. Each line names the function and gives the number completed in that phase. A failed proof counts as a completed check. The exit code stays the same. Leave off `--progress` for a quiet JSON check.

### Name files with globs

`check`, `build`, `replay`, `suggest` and `vsc test` accept globs in place of file names. Put them in quotes, so that the shell does not expand them:

```sh
vsc check 'src/**/*.ts'
vsc check --isolated 'src/**/*.{js,mjs}'
```

- `**` matches folders at any depth. It leaves out `node_modules`, unless the pattern names that folder.
- A glob matches only JavaScript, TypeScript and `.vts` files, so `'src/**'` works too.
- A glob that matches no source file is an error, with exit code 2.
- `cmd.exe` on Windows does not remove single quotes. Use double quotes there, and `\"src/**/*.ts\"` in a `package.json` script.

## Build `.vts` modules

`vsc build` checks `.vts` modules and writes a `.js` and a `.d.ts` file for each one.

```sh
vsc build samples.vts
```

[samples.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/samples.vts) is in the repository too.

- The files go to `build/` by default. Use `--outDir` for another folder.
- Without files, `build` takes the `.vts` files of the nearest `tsconfig.json`.
- **If any check fails, `build` writes nothing.** Files from an earlier build stay on disk, so look at the exit code before you use the output.

See [VerifyScript modules](vts.md).

## Suggest a contract

`vsc suggest` checks functions that have no contract as they are. For each built-in check that can fail, such as a division by zero or an array index out of bounds, it prints the input and a `@requires` that rules it out, if a simple one exists.

```ts title="average.ts"
export function average(total: bigint, count: bigint): bigint {
  return total / count;
}
```

```console
$ vsc suggest average.ts
average.ts:2:10  average: Division by zero
  2 |   return total / count;
    |          ^
  Counterexample  count = 0
  Suggestion  @requires count !== 0n
1 suggestions, 0 not checked
```

A guard can handle input that you mean to accept, so review each suggestion before you add it. See [suggest a first contract](diagnostics.md#suggest-a-first-contract).

- `vsc suggest --ensures bounds.ts` suggests checked postconditions, and `vsc suggest --loops scan.ts` proved loop annotations. You can combine both flags. See [suggest postconditions and loop annotations](diagnostics.md#suggest-postconditions-and-loop-annotations).
- `suggest` needs at least one file and writes nothing to disk.

## Replay a counterexample

`vsc replay` checks a file, then runs each supported counterexample on the real export in Node.

```ts title="next.ts"
/** @ensures grows: result > x */
export function next(x: bigint): bigint {
  return x === 0n ? x : x + 1n;
}
```

Run `vsc replay next.ts`. The checker reports the failed `grows` clause at zero. Replay checks the preconditions, calls `next(0n)` once and reports `confirmed  result = 0n`.

**Use `vsc replay` only on trusted code.** It loads your modules and their dependencies with your user permissions, in a separate Node process that is not a sandbox.

| Outcome               | Meaning                                                              |
| --------------------- | -------------------------------------------------------------------- |
| `confirmed`           | The same clause failed at run time                                   |
| `not-reproduced`      | The result met that clause                                           |
| `precondition-failed` | The inputs break a precondition, so the call is skipped              |
| `skipped`             | An unsupported case, such as an incomplete model, with a reason      |
| `threw`               | The function threw                                                   |
| `error`               | A loading error, a missing name or a failure evaluating the contract |
| `timeout`             | The child exceeded `--timeout` (default 5s)                          |

- Replay supports synchronous named function exports and named declarations such as `export default function label(s)`. The arguments can be scalars and one dense array of up to eight scalars or plain records with scalar fields. TypeScript must run under Node's built-in type stripping.
- With `--isolated`, replay checks the file as `vsc check --isolated` does. It also accepts a CommonJS export and a method of an exported class.
- A case that replay cannot run is `skipped` with a reason, such as `incomplete-model` for a partial array or `unknown-aliasing` for several input arrays.
- After it confirms a failure on an array, replay tries up to 48 smaller inputs, each in a fresh Node process, so your module can load many times. A `Reduced` line shows a call that you can copy into a test. It may not be the smallest example.
- `--json` adds a `replays` array. Each entry's `diagnostic` is a zero-based index into `diagnostics`, and `shrink` has the reduced call.
- A verifier diagnostic gives exit code 1 for every replay outcome.

### Compare a replacement with its model

Save this as `unpad.ts` and run `vsc replay --no-config unpad.ts`.

```ts
/** @ensures implies(s === "001", result === "1") */
export function unpad(s: string): string {
  return s.replace(/^0+(?=\d)/u, '');
}
```

| Input   | Solver `$result` | Node result | Replay           |
| ------- | ---------------- | ----------- | ---------------- |
| `"001"` | `"01"`           | `"1"`       | `not-reproduced` |

The solver approximates the replacement. In Node the pattern consumes both leading zeros because a digit follows them. The actual return value satisfies the clause, so this example fails to show a bug. A single run cannot prove the function correct.

### Replay a default export

Save this as `label.mjs` and run `vsc replay --no-config --isolated label.mjs`.

```js
/**
 * @param {string} s
 * @ensures result.length > 0
 */
export default function label(s) {
  return s.trim();
}
```

The declaration names the function `label`, and the module exports it as `default`. Replay calls that export with a tab and prints `confirmed  result = ''`. Removing just `default` gives a named export with the same outcome. Removing both `export` and `default` makes the function private. Replay prints `skipped  not-named-export` and makes no call, so the skip gives no evidence either way.

To check the original public entry point without changing its exports, keep the default declaration and run this in the same directory on trusted code.

```sh
node --input-type=module -e 'import label from "./label.mjs"; console.log(JSON.stringify(label("\t")))'
```

Node prints `""` and exits with 0. Both `vsc replay` examples exit with 1, even for `not-reproduced` or `skipped`, because the diagnostic remains. Add `--json` to either replay command to match each observation to its diagnostic using `diagnostics[replays[i].diagnostic]`.

## Check a package with TLA-ts

Use [TLA-ts generation](exports/tla-ts.md) to check a published export on a finite set of inputs. The guide includes a complete example for `semver`.

## Numeric counterexamples

For simple float64 contracts, `vsc check` also tries boundary inputs and, if the solver is inconclusive, a reproducible sample of inputs. It tests them against the proof obligation without running your code. A search that finds no counterexample proves nothing.

For custom generators, shrinking and runtime properties, see [fast-check](comparisons/fast-check.md) and the [Three.js numeric tests](https://github.com/bhouston/three.js/blob/proofscript-math/verification/tests/numeric-properties.test.mjs).

## Explore aliases

`vsc explore-aliases` calls a function from a JavaScript fixture again and again in Node, each time with two of its objects made the same object. This finds code that reads an input after it has written to the output. **Use it only with code you trust.** It prints a JSON report, exits with 1 on failure and can save failures with `--gen-tests`.

```sh
vsc explore-aliases fixture.mjs --budget 64 --gen-tests regression.mjs
node --test regression.mjs
```

The Three.js study has a complete fixture in [`box3-aliases.mjs`](https://github.com/bhouston/three.js/blob/proofscript-math/verification/scripts/box3-aliases.mjs). [Explore aliases at runtime](verification.md#explore-aliases-at-runtime) says what a fixture exports and which pairs are tried.

## Use the GitHub Action

The repository has an action that installs the CLI, runs the check and reports verified coverage.

```yaml
- uses: actions/setup-node@v6
  with:
    node-version: 22
- uses: bhouston/verifyscript@8070c897436387b8fdd6a9b997508828d232bf3d
  id: verify
  with:
    version: latest
    files: src/pages.js src/prices.js
    args: --isolated
    minimum-coverage: 80
```

The action writes a job summary and these outputs, which you read as `${{ steps.verify.outputs.coverage }}`, for example.

| Output                                  | Meaning                                                                                       |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| `checked`                               | Functions submitted for verification, including failures                                      |
| `verified`                              | The subset that passed. A function can pass built-in checks without an explicit postcondition |
| `trusted`                               | Functions whose contracts were assumed                                                        |
| `core`, `conditional`                   | Verified functions at each [proof level](verification.md#proof-levels)                        |
| `core-coverage`, `conditional-coverage` | Percentage at each level using the same denominator as total coverage                         |
| `coverage`                              | 100 × verified / (checked + trusted + skipped), or zero for an empty scope                    |

With `--review` in `args`, the summary also shows [how much the contracts rule out](ai-agents.md#review-the-contract), and the outputs `exact`, `loose`, `none`, `inconclusive` and `unsupported` count the verified functions with each status. `independent` counts the exact contracts that do not repeat the body, and `independent-share` gives that count as a percentage of all verified functions.

- The action needs Node.js 22.12 or later from `actions/setup-node`. It installs the latest CLI unless you set `version`.
- `files` accepts globs. Paths cannot contain spaces. Omit `files` and `args` to check the current TypeScript project.
- `minimum-coverage` is a percentage from 0 (the default) to 100. A verification error always fails the step.
- Skipped functions are the ones that the checker left unchecked and the ones without contracts.

The [badge guide](https://github.com/bhouston/verifyscript/blob/main/badge/README.md) shows how to publish the coverage output in your README.

## Exit codes

| Code | Meaning                                                                  |
| ---- | ------------------------------------------------------------------------ |
| 0    | Success.                                                                 |
| 1    | `check`, `replay` or `build` printed at least one diagnostic.            |
| 2    | The command line or the configuration is wrong, or VerifyScript crashed. |

## Crash reports

A crash is a bug in VerifyScript. `vsc` prints the error and asks you to [report it](https://github.com/bhouston/verifyscript/issues). It can also send a report to the maintainers through [Sentry](https://sentry.io). **This is off unless you turn it on**:

```sh
export VERIFYSCRIPT_CRASH_REPORTS=1
```

| Sent                                                                                       | Not sent                                       |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| The kind of error, such as `TypeError`, and its message if it is a known one without names | Your code, contracts and counterexamples       |
| The functions, files and lines of VerifyScript, TypeScript and Z3 in the stack trace       | Paths and names of your files, and the command |
| The versions of VerifyScript and Node.js, and the operating system                         | Your user name, host name and environment      |

As with any request, the server sees your IP address. The report asks Sentry not to store it. `vsc` prints the ID of each report that it sends, which you can add to an issue. [crash-report.ts](https://github.com/bhouston/verifyscript/blob/main/packages/cli/src/crash-report.ts) builds the report.

## Export a Lean proof

Use [Lean generation and certificates](exports/lean.md) to prove a bigint contract in Lean or replay recorded proof steps against your current source.
