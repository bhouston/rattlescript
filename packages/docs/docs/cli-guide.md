---
description: Use the vsc command to verify JavaScript and TypeScript contracts, replay counterexamples, generate tests and compile .vts modules.
---

# CLI guide

Run `vsc checkout.js` to check a file. This is shorthand for `vsc check checkout.js`. Run `vsc` with no files to check the nearest TypeScript project.

Three `vsc` commands read your code without running it. The others run a counterexample or a fixture that you write.

| Command                                               | What it does                                                               | Runs your code |
| ----------------------------------------------------- | -------------------------------------------------------------------------- | -------------- |
| [`vsc check`](cli/vsc-check.md)                       | Checks the contracts in JavaScript, TypeScript and `.vts` files.           | No             |
| [`vsc build`](cli/vsc-build.md)                       | Checks `.vts` modules, then writes JavaScript and TypeScript declarations. | No             |
| [`vsc replay`](cli/vsc-replay.md)                     | Checks contracts and runs scalar counterexamples on the actual exports.    | Yes            |
| [`vsc suggest`](cli/vsc-suggest.md)                   | Suggests preconditions, postconditions or loop annotations.                | No             |
| [`vsc explore-aliases`](cli/vsc-explore-aliases.md)   | Runs a fixture with each pair of its objects made the same object.         | Yes            |
| [`vsc explore-numerics`](cli/vsc-explore-numerics.md) | Runs the numeric properties of a fixture on generated numbers.             | Yes            |

Each link opens the full list of flags, which is generated from the program. [Install the CLI](tutorial.md#1-install) first.

## Commands that read your code

### check

Checks contracts and built-in rules. A failure can include a concrete input or an abstract model. Use [`--clause-coverage`](diagnostics.md#find-clauses-that-did-not-get-a-proof) for the status of each clause, including any the checker could not reach.

```sh
vsc check search.js
```

[search.js](https://github.com/bhouston/verifyscript/blob/main/examples/search.js) is a binary search from the repository that you can download.

- With files, `check` checks those files. They can be JavaScript, TypeScript and `.vts` files together.
- Without files, it checks the project of the [nearest `tsconfig.json`](tsconfig.md).
- `--isolated` checks only the annotated functions and instance methods of a JavaScript file.
- `--json` prints the report as JSON.

[Diagnostics](diagnostics.md) explains each kind of result.

To add a loop invariant without editing a TypeScript function, use `vsc check file.ts --init-proof file.proof.json` to generate a template. Fill it in and run `vsc check file.ts --proof file.proof.json`. [Loop annotations in a separate file](loop-invariants.md#keep-loop-annotations-in-a-separate-file) shows a complete example.

### build

Checks `.vts` modules and writes a `.js` and a `.d.ts` file for each one.

```sh
vsc build samples.vts
```

[samples.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/samples.vts) is in the repository too.

- The files go to `build/` by default. Use `--outDir` for another folder.
- Without files, `build` takes the `.vts` files of the nearest `tsconfig.json`.
- **If any check fails, `build` writes nothing for that run.** Files from an earlier build stay on disk, so a `build/` folder can hold output that is older than the source. Look at the exit code before you use the output.

See [VerifyScript modules](vts.md).

### suggest

By default, checks functions that have no contract as they are. For each built-in check that can fail, such as a division by zero or an array index out of bounds, it prints the input and a `@requires` that rules it out, if a simple one exists.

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

Use `vsc suggest --ensures bounds.ts` for independently checked postconditions or `vsc suggest --loops scan.ts` for proved loop annotations. You can combine both flags. See [suggest postconditions and loop annotations](diagnostics.md#suggest-postconditions-and-loop-annotations).

`suggest` needs at least one file. It writes nothing to disk. A later `vsc check` uses only the annotations you actually add. A guard can handle input that you mean to accept, so review each suggestion before you add it. See [suggest a first contract](diagnostics.md#suggest-a-first-contract).

### Exit codes

| Code | Meaning                                                       |
| ---- | ------------------------------------------------------------- |
| 0    | Success.                                                      |
| 1    | `check`, `replay` or `build` printed at least one diagnostic. |
| 2    | The command line or the configuration is wrong.               |

## Replay a counterexample

**Use `vsc replay` only on trusted code.** It loads source modules and their dependencies with your user permissions. A separate Node process limits the time per replay and gives each call fresh module state. It does not sandbox the code. Ordinary `vsc check` never runs it.

```ts title="next.ts"
/** @ensures grows: result > x */
export function next(x: bigint): bigint {
  return x === 0n ? x : x + 1n;
}
```

Run `vsc replay next.ts`. The checker reports the failed `grows` clause at zero. Replay checks the preconditions, calls `next(0n)` once and reports `confirmed  result = 0n`.

- `--json` adds a `replays` array. Each entry's `diagnostic` is a zero-based index into `diagnostics`. Results use text to preserve values such as `0n`, `NaN` and `-0`.
- `confirmed` means the same clause failed at runtime. `not-reproduced` means the result met that clause. An abstract model can supply concrete input values even if its intermediate state is unreachable.
- `precondition-failed` skips the call. `skipped` gives a reason for an unsupported case, such as an incomplete model. Replay supports synchronous named JavaScript or TypeScript function exports with scalar arguments and predicates the checker can reconstruct. TypeScript must run under Node's built-in type stripping.
- `threw` means the function threw. `error` covers loading errors, missing names and failures evaluating the contract. `timeout` means the child exceeded `--timeout` (default 5000 milliseconds).

A verifier diagnostic still gives exit code 1 for every replay outcome. A successful verification runs no counterexamples.

## Commands that run a fixture

`explore-aliases` and `explore-numerics` import a JavaScript file and run it in Node. **Use them only on code that you trust.** They test concrete inputs at run time and prove nothing: a run that passes covers only the inputs that it tried. Both print a JSON report, exit with 1 if a case fails, and can save the failures as a Node test with `--gen-tests`.

### explore-aliases

Calls your function again and again, each time with two of its objects made the same object. This finds code that reads an input after it has written to the output, which goes wrong if both are one object.

```sh
vsc explore-aliases fixture.mjs --budget 64 --gen-tests regression.mjs
node --test regression.mjs
```

The repository has a complete fixture in `packages/three/scripts/box3-aliases.mjs`. [Explore aliases at runtime](verification.md#explore-aliases-at-runtime) says what a fixture exports and which pairs are tried.

### explore-numerics

Tries each property of the fixture on generated numbers and on boundary values, then shrinks each failure to a smaller number.

```sh
vsc explore-numerics fixture.mjs --seed 114 --budget 128 --gen-tests repro.mjs
node --test repro.mjs
```

The repository has a complete fixture in `packages/three/scripts/three-numerics.mjs`. A fixture follows these rules:

- It exports a `properties` array. Each property has a unique `name` and two synchronous functions of one number: `accepts(x)` says whether the input is allowed, and `holds(x)` says whether the property holds for it.
- One number can stand for several related inputs, such as two opposite endpoints.
- Only a property with `nonfinite: true` gets NaN and the infinities.
- `symbolic: { source, parameter }` is optional. It gives one isolated JavaScript contract and the name of its number parameter, and the checker looks for an input that breaks it.
- `--budget` counts the inputs tried for each property, including the ones that `accepts` turns down. `--seed` is a `uint32`, and the same seed gives the same inputs.
- Only a failure at run time becomes a test. Each test keeps one failing value for each property.
