---
description: Use the vsc command to verify JavaScript and TypeScript contracts, replay counterexamples, generate tests and compile .vts modules.
---

# CLI guide

The `vsc` command has six subcommands; this page shows the usual call of each, starting with `check`, and links to the generated list of flags.

| Command                                               | What it does                                                               | Runs your code |
| ----------------------------------------------------- | -------------------------------------------------------------------------- | -------------- |
| [`vsc check`](cli/vsc-check.md)                       | Checks the contracts in JavaScript, TypeScript and `.vts` files.           | No             |
| [`vsc build`](cli/vsc-build.md)                       | Checks `.vts` modules, then writes JavaScript and TypeScript declarations. | No             |
| [`vsc replay`](cli/vsc-replay.md)                     | Checks contracts and runs scalar counterexamples on the actual exports.    | Yes            |
| [`vsc suggest`](cli/vsc-suggest.md)                   | Suggests preconditions, postconditions or loop annotations.                | No             |
| [`vsc explore-aliases`](cli/vsc-explore-aliases.md)   | Runs a fixture with each pair of its objects made the same object.         | Yes            |
| [`vsc explore-numerics`](cli/vsc-explore-numerics.md) | Runs the numeric properties of a fixture on generated numbers.             | Yes            |

[Install the CLI](tutorial.md#1-install) first.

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
- `--init-proof` and `--proof` keep [loop annotations in a separate file](loop-invariants.md#keep-loop-annotations-in-a-separate-file).

[Diagnostics](diagnostics.md) explains each kind of result.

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

`vsc replay` checks a file, then runs each scalar counterexample on the real export in Node.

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

- Replay supports synchronous named JavaScript or TypeScript function exports with scalar arguments and predicates the checker can reconstruct. TypeScript must run under Node's built-in type stripping.
- An abstract model can supply concrete input values even if its intermediate state is unreachable.
- `--json` adds a `replays` array. Each entry's `diagnostic` is a zero-based index into `diagnostics`. Results use text to preserve values such as `0n`, `NaN` and `-0`.
- A verifier diagnostic gives exit code 1 for every replay outcome.

## Run a fixture

`explore-aliases` and `explore-numerics` import a JavaScript file that you write and run it in Node. **Use them only on code that you trust.** They test concrete inputs at run time and prove nothing. Both print a JSON report, exit with 1 if a case fails, and can save the failures as a Node test with `--gen-tests`.

### Explore aliases

`vsc explore-aliases` calls your function again and again, each time with two of its objects made the same object. This finds code that reads an input after it has written to the output.

```sh
vsc explore-aliases fixture.mjs --budget 64 --gen-tests regression.mjs
node --test regression.mjs
```

The Three.js study has a complete fixture in [`box3-aliases.mjs`](https://github.com/bhouston/three.js/blob/proofscript-math/verification/scripts/box3-aliases.mjs). [Explore aliases at runtime](verification.md#explore-aliases-at-runtime) says what a fixture exports and which pairs are tried.

### Explore numerics

`vsc explore-numerics` tries each property of the fixture on generated numbers and on boundary values, then shrinks each failure to a smaller number.

```sh
vsc explore-numerics fixture.mjs --seed 114 --budget 128 --gen-tests repro.mjs
node --test repro.mjs
```

The Three.js study has a complete fixture in [`three-numerics.mjs`](https://github.com/bhouston/three.js/blob/proofscript-math/verification/scripts/three-numerics.mjs). A fixture follows these rules:

- It exports a `properties` array. Each property has a unique `name` and two synchronous functions of one number: `accepts(x)` says whether the input is allowed, and `holds(x)` says whether the property holds for it.
- One number can stand for several related inputs, such as two opposite endpoints.
- Only a property with `nonfinite: true` gets NaN and the infinities.
- `symbolic: { source, parameter }` is optional. It gives one isolated JavaScript contract and the name of its number parameter, and the checker looks for an input that breaks it.
- `--budget` counts the inputs tried for each property, including the ones that `accepts` turns down. `--seed` is a `uint32`, and the same seed gives the same inputs.
- Only a failure at run time becomes a test. Each test keeps one failing value for each property.

## Exit codes

| Code | Meaning                                                       |
| ---- | ------------------------------------------------------------- |
| 0    | Success.                                                      |
| 1    | `check`, `replay` or `build` printed at least one diagnostic. |
| 2    | The command line or the configuration is wrong.               |
