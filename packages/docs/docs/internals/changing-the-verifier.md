---
description: Step by step guides for adding a syntax form, a contract pack or a diagnostic to VerifyScript, and the tests each change needs.
sidebar_label: Change the verifier
---

# Change the verifier

This page lists the places to edit for the three most common changes, and the tests to add. For setup and pull requests, see [CONTRIBUTING.md](https://github.com/bhouston/verifyscript/blob/main/CONTRIBUTING.md). The [source map](source-map.md) says what each file does.

## Accept a new syntax form

1. **Prefer an existing IR form.** A plain block, for example, becomes `if (true)` in `statement`, and `for` loops share the lowering of `while`. Such a change stays in `statement` or `expression` in `frontend.ts`, or in the `lower-*` module of the feature. For an expression, decide which of the modes in `lowering.ts` may contain it, pass the mode on to the expressions inside it and add the rejected ones to [lowering-modes.test.ts](https://github.com/bhouston/verifyscript/blob/main/tests/lowering-modes.test.ts).
2. **If the meaning is new,** add a kind to `Expr` or `Stmt` in `ir.ts` of [packages/ir](https://github.com/bhouston/verifyscript/tree/main/packages/ir/src), then evaluate it in `Execution.anyExpr` or `Execution.block`. Push a query for every way it can fail at runtime. In `validate.ts`, check its names and sorts and return the sort of its value. The validator refuses a kind that it does not know.
3. **List what is inside it.**
   - For a new `Expr` kind, list its expressions in `mapChildren` in `ir.ts` and in the table in [expression-tree.test.ts](https://github.com/bhouston/verifyscript/blob/main/tests/expression-tree.test.ts). The compiler reports a missing kind in both.
   - For a new `Stmt` kind, list its expressions in `expressions` and its blocks in `blocks` in `ir.ts`.
   - If it does work that can fail, `risky` in `engine.ts` has to know.
4. **Consider the printers.** `predicate` in `guards.ts` and `render` in `regression.ts` print contracts as JavaScript and return `undefined` for kinds they do not handle.
5. **Check methods.** A form that uses no object then works in methods too, unless `lowerMethod` rejects it. A form that uses one belongs in `method-lowering.ts`. [method-parity.test.ts](https://github.com/bhouston/verifyscript/blob/main/tests/method-parity.test.ts) lists what works in functions only.

:::warning

The compiler does not report an expression that `mapChildren` or `expressions` leaves out. A call inside it is then not checked for a verified callee.

:::

Add a program that verifies, a wrong program that must fail, and a neighboring form that stays unsupported.

## Add a contract pack or declaration

1. Edit the file for the area in `packages/core/contracts/<pack>/`. A function that code imports from `node:fs` goes in `declare module 'verifyscript:fs'`, with one signature. A new file needs a line in the pack's `index.d.ts`. Fields, ranges, reads and methods with `@requires` and `@ensures` need no TypeScript changes. The [pack guide](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/README.md) describes the format, and `loadLibraries` in `library.ts` rejects declarations it cannot model.
2. An `@intrinsic` has its meaning in the verifier. Extend `validIntrinsic` in `library.ts`, the lowering in `lower-math.ts` and the model in `engine.ts` or an encoding such as `float64.ts`.
3. A new bundled pack needs its name in `approvals` in `library.ts` and a rule in `platformPacks` in `project.ts` that says which `lib` or `types` selects it. A pack can span several files: its `index.d.ts` lists them with `/// <reference path="..." />`, as TypeScript's own libraries do.
4. Link the upstream specification. Test boundary values and a call that must be rejected, and compare with the real API in Node when you can. See `es-coverage`, `node-coverage` and `dom-coverage` in [tests](https://github.com/bhouston/verifyscript/tree/main/tests).

A project can also have [contracts in its own `.d.ts` files](../contracts.md), which need none of this.

## Add or improve a diagnostic

| Problem                      | How to report it                                                                                                                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unsupported syntax           | Call `fail(node, message)` in `frontend.ts` or a `lower-*` module. It never returns                                                                                                                                                         |
| A failed runtime condition   | Push a query with `loc`, `message` and the violating `formula` in `engine.ts`. If other code must recognize the failure, give it a `kind`. The text added to a failed query, such as advice after an inconclusive answer, is in `answer.ts` |
| An IR shape the engine lacks | Throw its `Unsupported` with a location. If only a mistake in the lowering can cause it, `refuse` it in `validate.ts`                                                                                                                       |
| A problem in a contract tag  | Return a `Diagnostic` from `jsdoc.ts` or `syntax.ts`. `isolated.ts` uses the `error` callback, and the modules it calls throw an `Error`                                                                                                    |

Every solver failure has a `kind` inside the verifier. Never match the message.

Say what was found and what to write instead. Report the position in the text you were given, and `checkProgram` maps it back. Exact messages are asserted in [diagnostic-hints.test.ts](https://github.com/bhouston/verifyscript/blob/main/tests/diagnostic-hints.test.ts) and other tests, so search for the old text before changing it.

## Tests

Vitest runs the files in [tests](https://github.com/bhouston/verifyscript/tree/main/tests), and those in [packages/ir/tests](https://github.com/bhouston/verifyscript/tree/main/packages/ir/tests), which build the intermediate language directly and need no frontend. Most are named after a feature or a source module, write short programs to a temporary folder and call `verify` from source. Some tests import `@verifyscript/core` by name, which resolves to `dist`, so build first. Useful groups:

| Files                                                          | What they check                                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `examples`, `platform`, `native`                               | The programs in `examples`, including the ones that must fail                                    |
| `diagnostic-hints`, `*-boundaries`, `*-validation`             | Rejected input and exact messages                                                                |
| `adversarial-*`                                                | Deliberately wrong programs. Each must be rejected, and Node confirms it is wrong                |
| `differential`, `generated-differential`, `runtime`            | Agreement between verified programs or the IR and real execution in Node                         |
| `certificates`, `proof-replay`, `evidence`, `proof-boundaries` | Certificates, replay and the recorded inputs to a proof                                          |
| `self-*`, `core-contracts`, `core-certificate-contracts`       | Runtime behavior and mutations of the `verified-*.js` helpers                                    |
| `source-map`                                                   | That the [source map](source-map.md) lists every module of core and of the intermediate language |

Solver budgets count Z3's steps, so they do not depend on machine load. Vitest's test timeouts do. Run single files while you work. CI also builds the examples, checks the helpers, searches for false proofs, and installs the packed packages in an empty project.
