---
description: Use the vsc command to verify JavaScript and TypeScript contracts, replay counterexamples, generate tests and compile .vts modules.
---

# CLI guide

This page shows how to run the `vsc` subcommands, starting with `check`, and links to the generated list of flags.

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

## Check contracts

`vsc check` checks contracts and built-in rules. `vsc checkout.js` is shorthand for `vsc check checkout.js`.

```sh
vsc check search.js
```

[search.js](https://github.com/bhouston/verifyscript/blob/main/examples/search.js) is a binary search from the repository that you can download.

- With files, `check` checks those files. They can be JavaScript, TypeScript and `.vts` files together.
- Without files, it checks the project of the [nearest `tsconfig.json`](tsconfig.md).
- `--isolated` checks only the annotated functions and instance methods of a JavaScript file.
- `--json` prints the report as JSON.
- [`--clause-coverage`](diagnostics.md#find-clauses-that-did-not-get-a-proof) prints the status of each clause, including any the checker could not reach.
- [`--review`](ai-agents.md#review-the-contract) says whether each verified contract determines the result. `--review-changes` also tries small changes of the bodies.
- `--init-proof` and `--proof` keep [loop annotations in a separate file](loop-invariants.md#keep-loop-annotations-in-a-separate-file).

[Diagnostics](diagnostics.md) explains each kind of result.

### Name files with globs

`check`, `build`, `replay`, `suggest` and `vsc test` accept globs in place of file names. Put them in quotes, so that the shell does not expand them in its own way:

```sh
vsc check 'src/**/*.ts'
vsc check --isolated 'src/**/*.{js,mjs}'
```

- `**` matches folders at any depth. It leaves out `node_modules`, unless the pattern names that folder.
- A glob matches only JavaScript, TypeScript and `.vts` files, so `'src/**'` works too.
- A path that exists is read as it is written, so `app/[id]/page.ts` needs no escapes.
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
- **If any check fails, `build` writes nothing for that run.** Files from an earlier build stay on disk, so a `build/` folder can hold output that is older than the source. Look at the exit code before you use the output.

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

**Use `vsc replay` only on trusted code.** It loads source modules and their dependencies with your user permissions. A separate Node process limits the time per replay and gives each call fresh module state, but does not sandbox the code.

| Outcome               | Meaning                                                              |
| --------------------- | -------------------------------------------------------------------- |
| `confirmed`           | The same clause failed at run time                                   |
| `not-reproduced`      | The result met that clause                                           |
| `precondition-failed` | The inputs break a precondition, so the call is skipped              |
| `skipped`             | An unsupported case, such as an incomplete model, with a reason      |
| `threw`               | The function threw                                                   |
| `error`               | A loading error, a missing name or a failure evaluating the contract |
| `timeout`             | The child exceeded `--timeout` (default 5000 milliseconds)           |

Details:

- Replay supports synchronous named JavaScript or TypeScript function exports with predicates the checker can reconstruct. Arguments can include scalars and one dense array of up to eight scalars or plain records with required scalar fields. TypeScript must run under Node's built-in type stripping.
- `--isolated` checks the file as `vsc check --isolated` does, and so also a CommonJS file. Its function must be the export itself, as in `module.exports = next`, or a property of it, as in `module.exports = { next }` or `exports.next = next`. If the file assigns that export again, replay skips it with `reassigned-export`. If the loaded module exports a function with another text, the outcome is `error`.
- With `--isolated`, replay also calls a method of a class that its file exports by name. The receiver, and each parameter with the type of the class, is an object with the number fields of the counterexample, and 0 in the fields that the counterexample leaves out. A method that calls another function or throws is skipped with `unsupported-isolated-method`.
- For an array of records such as `{ price: number }[]`, replay uses model values directly and preserves repeated references when the function compares elements by identity. It checks supported preconditions, including array lengths, indexed fields and simple `every` and `some` tests.
- Replay skips a partial array with `incomplete-model`. It skips multiple input arrays with `unknown-aliasing` because the model cannot tell whether they share a reference. Unsupported predicates or preconditions also produce a skip.
- An abstract model can supply concrete input values even if its intermediate state is unreachable.
- `--json` adds a `replays` array. Each entry's `diagnostic` is a zero-based index into `diagnostics`. Results use text to preserve values such as `0n`, `NaN` and `-0`.
- A verifier diagnostic gives exit code 1 for every replay outcome.

### Smaller replay examples

After confirming a failure on a supported array, `vsc replay` automatically tries deleting chunks and simplifying individual elements or record fields. Each candidate runs in a fresh Node process. The command may load your module and run its side effects repeatedly. It tries at most 48 additional calls within the diagnostic's `--timeout` budget.

A reduced example must still satisfy the preconditions and fail the same clause. A timeout, exception or different outcome leaves the last confirmed example intact. The reducer keeps record fields and shared references. It may stop before finding the smallest example.

When a reduction succeeds, the `Reduced` line shows a JavaScript call you can copy into a test that imports the function. In JSON, the replay's `shrink` object includes the original and reduced calls, the reduced result and the number of attempts. The original diagnostic and replay result stay unchanged.

## Check a package with TLA-ts

`vsc export-tla` writes a [TLA-ts](https://tla-ts.com/) model to standard output. It reads the JSDoc contract of a named or default export from one JavaScript or TypeScript file. The model imports the corresponding export from the installed package. Generating it does not load the package or verify the implementation.

For example, save this contract in `major.d.ts` to check how `semver` extracts the major version from two releases.

```ts
/**
 * @requires version === "1.2.3" || version === "2.3.4"
 * @ensures result === (version === "1.2.3" ? 1 : 2)
 */
export default function major(version: string): number;
```

In a [FormalJS](https://github.com/aidenybai/formaljs) checkout with `semver` pinned to `7.8.6` in `packages/formalized/package.json`, run these commands from its root with `vsc` on your path.

```sh
pnpm install --frozen-lockfile
vsc export-tla major.d.ts --function default --module semver/functions/major.js \
  --domain '{"version":["1.2.3","2.3.4"]}' > packages/formalized/semver/major.tla.ts
pnpm verify
```

Change the expected second major from `2` to `3`, regenerate and run `pnpm verify` again. The `contractHolds` invariant should now fail. Reproduce any suspected bug in Node against the same package and patches. Only run models for packages you trust.

- Provide a nonempty JSON array for each parameter. TLA-ts explores the Cartesian product. If any combination violates a precondition, the `inputsMeetPreconditions` invariant fails and the model skips that call. Narrow the domain to valid inputs.
- Use synchronous functions with boolean, ASCII string, safe integer or bigint parameters. Write bigints as strings ending in `n`, such as `"9007199254740993n"`. Use the export name for `--function`, or `default` for a default export.
- The model checks `@requires` and `@ensures` expressions with parameters, `result` in postconditions, primitive literals, strict equality and inequality, comparisons, boolean operators, conditionals, addition, subtraction and multiplication. At least one guarantee must mention `result`. Calls, property access and `old` are unsupported.
- A pass covers the selected inputs under TLA-ts semantics. It gives no guarantee for other inputs. Review the generated model and rerun it after a package or contract change.

## Numeric counterexamples

With `vsc check`, simple single-return float64 arithmetic contracts get boundary inputs automatically. If the solver is inconclusive, the checker can also try a reproducible sample of inputs. It checks candidates against the original proof obligation without executing your code. Missing a counterexample proves nothing.

For custom generators, shrinking and runtime properties, see [fast-check](comparisons/fast-check.md) and the [Three.js numeric tests](https://github.com/bhouston/three.js/blob/proofscript-math/verification/tests/numeric-properties.test.mjs).

## Explore aliases

`vsc explore-aliases` imports a JavaScript fixture and runs it in Node. **Use it only with code you trust.** It prints a JSON report, exits with 1 on failure and can save failures with `--gen-tests`.

`vsc explore-aliases` calls your function again and again, each time with two of its objects made the same object. This finds code that reads an input after it has written to the output.

```sh
vsc explore-aliases fixture.mjs --budget 64 --gen-tests regression.mjs
node --test regression.mjs
```

The Three.js study has a complete fixture in [`box3-aliases.mjs`](https://github.com/bhouston/three.js/blob/proofscript-math/verification/scripts/box3-aliases.mjs). [Explore aliases at runtime](verification.md#explore-aliases-at-runtime) says what a fixture exports and which pairs are tried.

## Exit codes

| Code | Meaning                                                                  |
| ---- | ------------------------------------------------------------------------ |
| 0    | Success.                                                                 |
| 1    | `check`, `replay` or `build` printed at least one diagnostic.            |
| 2    | The command line or the configuration is wrong, or VerifyScript crashed. |

## Crash reports

A crash is a bug in VerifyScript, not a failed check or a wrong option. `vsc` then prints the error and asks you to [report it](https://github.com/bhouston/verifyscript/issues). It can also send a report to the maintainers through [Sentry](https://sentry.io). **This is off unless you turn it on**:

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

Check [discount.js](https://github.com/bhouston/verifyscript/blob/main/examples/discount.js) and print a standalone Lean 4 file. Run Lean separately to check the generated theorem and the example showing that the preconditions can hold.

```sh
vsc export-lean examples/discount.js > Discount.lean
lean -DwarningAsError=true Discount.lean
```

Supply a JavaScript or TypeScript file containing one named `export function` with simple `bigint` parameters, a `bigint` result and at least one postcondition. Use returns, returning `if` branches, conditional expressions, integer addition, subtraction, negation, comparisons and Boolean connectives. The entry example tries zero for every parameter. Use `--witness=10,2` to give an input in parameter order, with decimal integers and no `n` suffix.

For [FormalJS](comparisons/formaljs.md), use `--package name@1.2.3` and `--source-path dist/file.js` to identify the release and original file. If you applied a patch, `--patch fix.patch` records its hash. These options supply metadata. The command reads the annotated local source and does not fetch, patch or execute a package.

Lean proves the claim about the generated definition over mathematical integers. Review it against the published implementation and compare their outputs on boundary cases. Regenerate in the same directory layout and compare the files in CI to detect changes to the source, contract or patch. A successful export alone does not establish that Lean checked the proof.
