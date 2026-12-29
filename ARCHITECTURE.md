# Architecture

VerifyScript turns a function and its contract into logical formulas, then asks [Z3](https://github.com/Z3Prover/z3) for an input that breaks the contract. If Z3 shows that no such input exists, the function is reported as verified.

This document is for people about to read or change `packages/core/src`. For what a successful check means to a user, see [How verification works](packages/docs/docs/verification.md).

## The packages

| Path                                                         | Contents                                                                                                        |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| [packages/core](packages/core/src)                           | The verifier, the `.vts` compiler and the contract packs                                                        |
| [packages/cli](packages/cli/src)                             | The `vsc` command. It parses options, calls core and prints the report                                          |
| [packages/typescript-plugin](packages/typescript-plugin/src) | Shows the results in editors. `index.ts` runs in `tsserver` and `verifier.mts` calls core in a separate process |
| [packages/docs](packages/docs/docs)                          | The documentation site                                                                                          |
| [packages/three](packages/three)                             | A private package that checks a contract-annotated fork of Three.js                                             |
| [examples](examples), [tests](tests)                         | Programs to try, and the test suite for core and CLI                                                            |
| [scripts](scripts), [studies](studies)                       | Self-verification, package checks, latency and library studies                                                  |
| [submodules/three.js](submodules)                            | The Three.js fork. Some tests read it, so initialise it before testing                                          |

## Follow one function through the code

Save this as `clamp.js`. The author forgot the case `x > high`.

```js
/**
 * @param {bigint} x
 * @param {bigint} low
 * @param {bigint} high
 * @returns {bigint}
 * @requires low <= high
 * @ensures inRange: low <= result && result <= high
 */
export function clamp(x, low, high) {
  if (x < low) return low;
  return x;
}
```

```console
$ pnpm vsc check clamp.js
clamp.js:7:22  Postcondition failed [inRange]
  7 |  * @ensures inRange: low <= result && result <= high
    |                      ^
  Counterexample  x = 1, low = 0, high = 0, $result = 1
0 verified, 1 diagnostics
```

Here is how the source becomes that diagnostic. Every step is driven by `analyze` in [pipeline.ts](packages/core/src/pipeline.ts). All the public entry points in [verify.ts](packages/core/src/verify.ts) call it, except the separate interval checker. `analyze` only connects the stages: `loadProgram` (steps 1 and 2), `checkGroup` for each group of modules (steps 2 to 5), the mapping of results to the original source and `emitOutputs` (step 6).

### 1. Rewrite contracts as calls

`annotate` in [jsdoc.ts](packages/core/src/jsdoc.ts) finds the contract tags and inserts equivalent marker calls at the start of the function body. Reformatted for reading, the text given to TypeScript is:

```js
export function clamp(x, low, high) {
  __verifyscript_js_requires(low <= high);
  __verifyscript_js_ensures(
    /** @param {ReturnType<typeof clamp>} result */ (result) => low <= result && result <= high,
  );
  if (x < low) return low;
  return x;
}
```

The real insertion is on one line and the original comment stays in place. A comment inside a body becomes calls in the same way: `@invariant` and `@decreases` before a loop go to the start of its body, and `@assert` and the use of a lemma, `@lemma name(a)`, go before their statement, as `bodyComments` in [contract-expression.ts](packages/core/src/contract-expression.ts) finds them. A tag that nothing reads is an error. An import of the markers is appended to the file. The result carries an `original` function that maps a position in the rewritten text back to the user's file and restores the label `inRange`.

Two other functions produce the same `Parsed` shape. `parse` in [syntax.ts](packages/core/src/syntax.ts) handles the clauses in `.vts` files. `isolate` in [isolated.ts](packages/core/src/isolated.ts) handles class methods and `--isolated` checks. TypeScript files that call `requires` and `ensures` directly need no rewriting.

### 2. Type check

`loadProgram` in [load-program.ts](packages/core/src/load-program.ts) serves the rewritten text to the TypeScript compiler API through a custom compiler host, in strict mode. A type error in a contract is therefore an ordinary TypeScript error. Files connected by relative imports and re-exports or by path aliases to source are checked together as a group by `checkGroup`. The host also gives every function in a package's `.d.ts` file a body made of its contract tags ([library-imports.ts](packages/core/src/library-imports.ts)), so the next step reads it like a function of the project. A comment such as `@ts-ignore` can hide a wrong type, so `untrustedStatements` in [untrusted.ts](packages/core/src/untrusted.ts) finds every top-level statement that depends on one. `libraryImports` in the same file decides which declarations may be trusted, by symbol and by the package that holds the file.

### 3. Lower to the intermediate representation

`lower` in [frontend.ts](packages/core/src/frontend.ts) first collects every function signature and follows the imports that each function uses (`importUse` in [module-scope.ts](packages/core/src/module-scope.ts)), then `lowerBody` translates each body to the small language in [ir.ts](packages/core/src/ir.ts). For `clamp`, without source locations and with expressions abbreviated:

```text
name:     clamp
params:   x: bigint, low: bigint, high: bigint
requires: low <= high
ensures:  result => low <= result && result <= high
body:     if (x < low) return low
          return x
```

The frontend accepts a fixed set of syntax forms. Anything else calls `fail`, which reports the function as unsupported. No construct inside a function should be skipped and the function then reported as verified. If that happens, it is a soundness bug.

### 4. Execute symbolically

`solve` in [engine.ts](packages/core/src/engine.ts) orders functions so that callees come first ([call-groups.ts](packages/core/src/call-groups.ts)), then creates an `Execution` for each one. `Execution.build` replaces the parameters with symbols, and `invoke` walks both sides of every branch, recording assumptions and queries. A query is a formula describing a violation. For `clamp` there are three:

| Query                       | Question for Z3                                                       | Answer  |
| --------------------------- | --------------------------------------------------------------------- | ------- |
| Unsatisfiable preconditions | Can `low <= high` hold at all?                                        | `sat`   |
| Missing return              | Can execution reach the end of the body without returning?            | `unsat` |
| Postcondition failed        | Can a permitted input return a value outside `low <= result <= high`? | `sat`   |

The first query is the only one here that should be satisfiable. It rejects contracts that no input can meet. Run `pnpm vsc check --trace-solver clamp.js` to see each attempt as JSON on stderr.

At a call, the caller must prove the callee's `requires` clauses and may then assume its `ensures` clauses. For a function from a package, one more query must be satisfiable: that some result meets those clauses. Its body is never executed. A `throw` ends the path without a result, so the caller may assume the guarantees only after the call. `inOrder` keeps the checks before a call from relying on them, and `mayThrow` finds the functions that the report names. A function from a package counts as one that may throw, because its contract does not say that it returns. Inside a `try`, and at the root of a method, `Execution` has a `handler` that collects each path that throws, with its locals and fields. `begin` adds such a path before each statement with a call (`Stmt.calls`) or other work that can fail, and `run` adds those of an expanded method. `attempt` joins them for the `catch` and the `finally` block. At the root of a method, the class invariants must hold on each of them. A loop is checked through its invariant and a decreasing measure. The state before an arbitrary iteration forgets each local that the loop assigns, and in a method each field that the loop or a method called in it can write, in every object. The engine checks any guessed loop invariant like one the user wrote and drops those it cannot prove.

### 5. Ask Z3

`Execution.build` returns a `Problem`: the assumptions and queries in order, with what is needed to explain a failure. `Answering.check` in [answer.ts](packages/core/src/answer.ts) sends the queries in that order and stops at the first one that fails, so each function produces at most one solver diagnostic per run. The answers mean:

- `unsat` on a violation: no permitted input causes it, within the model.
- `sat` on a violation: the model is a counterexample. `display` prints its values.
- `unknown`: the check fails with `Inconclusive solver result`. An exhausted limit is never treated as a proof. Each attempt has a deterministic resource limit from [solver-limits.ts](packages/core/src/solver-limits.ts) and a backstop on processor time, and the message says which one was reached. The engine first retries some queries, sometimes with extra restrictions that can find a counterexample but cannot establish a proof. If Z3 runs out of memory, the function is inconclusive, and the engine discards the Z3 module and checks the remaining functions in a new one.

### 6. Report

The failing formula has the location of the `ensures` expression in the rewritten text, on the function's line. `checkProgram` passes it through `original`, giving `clamp.js:7:22` and `[inRange]`. [cli-shared.ts](packages/cli/src/cli-shared.ts) prints the report and sets the exit code to 1.

For `vsc build`, `analyze` continues only if there are no diagnostics. `emit` in [emit.ts](packages/core/src/emit.ts) erases contracts and proof-only code from the `.vts` module and prints JavaScript and declarations. [contract-docs.ts](packages/core/src/contract-docs.ts) prints each contract as JSDoc tags for both outputs. With `--checked-exports`, `guardExports` in [guards.ts](packages/core/src/guards.ts) adds runtime checks on exported functions. It prints them from the lowered contract, so they have the meaning that was proved. It also takes `.ts` and `.js` modules, which `emitSources` compiles from the text that the user wrote.

## Module groups

`packages/core/src` is one flat folder. The files fall into these groups.

| Group                       | Files                                                                                                                                                                                                                                                                                            | Role                                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Public API                  | `index`, `verify`, `project`, `annotations`                                                                                                                                                                                                                                                      | Entry points and the marker functions users import                                                                                    |
| Pipeline                    | `pipeline`, `load-program`, `settings`                                                                                                                                                                                                                                                           | Translate the options, load the program, check each module group, map results to the original source and produce outputs              |
| Contract syntax             | `syntax`, `jsdoc`, `contract-expression`, `jsdoc-numeric`, `numeric-limits`, `proof-imports`                                                                                                                                                                                                     | Turn `.vts` clauses and JSDoc tags into typed calls and keep the position map                                                         |
| Lowering                    | `frontend`, `lowering`, `lower-*`, `untrusted`, `module-scope`, `declared-sorts`, `loop-inference`, `linear-invariants`, `unsupported`, `ir`, `scalar`, `records`, `callback-context`, `numeric-refinement`, `array-reads`, `object-writes`, `entry-value`, `local-functions`, `inner-functions` | Translate typed TypeScript syntax into the intermediate representation                                                                |
| Solving                     | `engine`, `answer`, `simplest-model`, `solver-limits`, `terms`, `float64`, `int32`, `loop-limits`, `arrays`, `collections`, `strings`, `string-functions`, `regex`, `bytes`, `error-budget`, `call-groups`, `heap`, `generics`                                                                   | Symbolic execution, the Z3 encodings of numbers, arrays, maps, sets, strings and buffers, and the solver attempts and counterexamples |
| Evidence and reuse          | `certificates`, `premises`, `assumptions`, `incremental`                                                                                                                                                                                                                                         | Linear certificates, the facts each proof used, trusted declarations and proof reuse in a session                                     |
| Library contracts           | `library-imports`, `library`, `external`, `schemas` and the [contract packs](packages/core/contracts)                                                                                                                                                                                            | Read contracts from the declarations of packages and the rules of schemas, and load the `.d.ts` models of built-in APIs               |
| Classes and isolated checks | `isolated`, `methods`, `module-writes`, `accessors`, `ts-classes`, `field-access`, `scratch`, `null-guard`, `component-switch`, `notifications`, `string-tokens`, `method-lowering`, `method-source`, `class-types`, `subclasses`                                                                | Resolve the classes, fields and methods of a file, and lower a method with the objects it uses                                        |
| Output                      | `emit`, `contract-docs`, `guards`, `regression`, `method-replay`, `review`, `properties`                                                                                                                                                                                                         | Compiled modules with their contracts, runtime guards, generated regression tests, contract review and property suggestions           |
| Separate checkers           | `bounds`, `typed-view`                                                                                                                                                                                                                                                                           | Self-contained APIs that do not use the pipeline above                                                                                |
| Checked helpers             | `verified-*.js`                                                                                                                                                                                                                                                                                  | Small production helpers whose contracts VerifyScript checks in CI                                                                    |

Lowering starts at `lower` near the end of `frontend.ts`. It calls `lowerBody` for each function, which lowers the contract and the body. `statement` and `expression` lower the simple forms and pass every other form to the module of its feature: `lower-loops`, `lower-locals` (declarations and assignments), `lower-arrays` (arrays and their callbacks), `lower-collections` (`Map` and `Set`), `lower-strings`, `lower-records`, `lower-objects` (library objects), `lower-calls`, `lower-math`, `lower-await` (async functions, whose promise parameters are functions without arguments in the IR), `local-functions` (a function inside a function, whose call is lowered as its body if that is one expression and otherwise as a call of a function of its own, which the engine runs there and which is listed in `Fn.locals`, and a function that a call passes, which the engine evaluates wherever the callee calls its parameter) or `lower-unknown` (`typeof`, `instanceof` and casts). The functions in these modules take the `Lowering` of the current function, defined in `lowering.ts`, which holds the names, locals and other state that the features share. They lower a nested expression through it. A `Mode` passed with each expression says whether it is in a contract, an assertion, a loop test, a quantifier or an array callback, and so what it may contain. Other modules check top-level declarations and imports (`module-scope.ts`), map type annotations to IR sorts (`declared-sorts.ts`) and guess loop bounds and invariants (`loop-inference.ts`).

In `engine.ts`, start at `solve` near the end, then read `build`, `invoke`, `block` and `anyExpr` in `Execution`. A value that can be null or undefined has a sort such as `number|null` (`Nullable` in `ir.ts`) and is a `NullableTerm` (`terms.ts`): one flag for each and the value. `expr` rejects such a term, so a form that does not handle one cannot read its value by mistake. A `convert` to the plain sort proves that the value is there. A value of type `unknown` or `any` has the sort `unknown` and is an `UnknownTerm`: the number of its type, one view for each scalar type, and an identity for symbols, functions and objects. Only the view of its type counts. TypeScript says where a test has narrowed such a value, and the `convert` there proves it. A type parameter has a sort of its own, such as `<T>` (`Generic` in `ir.ts`), and nothing converts to or from it, so a proof cannot depend on the type. Its terms are integer codes that are equal exactly when `Object.is` holds. A call replaces the sort with that of the argument (`instantiate` in `generics.ts`). A field that its constraint declares is an unknown function of that code (`generic-fields.ts`), like a function parameter with `@pure`. The engine names it after the type parameter that the value has in the function being checked, so a call connects the field of the called function with that of the caller. A call can also give a type parameter a record parameter of the caller: `givenRecord` in `generic-fields.ts` makes a `record` expression for it, a new code whose fields the engine assumes to be the inputs of the record. A nullable field of an object has the same states, but the heap holds only plain values, so `method-lowering.ts` keeps them in a hidden integer field beside the value. Its neighbours send the queries to Z3 and describe counterexamples (`answer.ts`) and encode floating-point numbers (`float64.ts`), 32-bit operators (`int32.ts`), arrays (`arrays.ts`), maps and sets (`collections.ts`) and strings (`strings.ts`).

`project` in `isolated.ts` gives each method to `lowerMethod` in `method-lowering.ts`, which passes it to the same `lowerBody` as a function and lowers only the forms that use objects itself: `this`, fields, references and method calls. `heap.ts` holds the fields in the engine. The program of the run does not exist yet at that point, so `method-source.ts` makes one for each file, with the contracts as calls in the bodies and without the imports of the file. Nobody reports its type errors, so a type from its checker may select a form but never prove anything. An error that says that a stored value does not fit its field rejects the methods that read the field. If anything in the method is unsupported there, the method gets a diagnostic and no proof. Locations of methods carry a marked file name (`methodFile` in `extensions.ts`), because the text at those positions is the original and not the projection. [The design](docs/design/object-ir.md) explains how objects are modeled.

A class in an ordinary module takes a second pass. The first pass skips it, then `analyze` calls `checkClasses`, which runs the same stages with isolated checking on the files that contain contract classes. `classInputs` chooses those files, and `classesAsJavaScript` converts TypeScript classes to JavaScript with JSDoc types. `checkClasses` maps the results back to the TypeScript source.

## Schema providers

[Schema providers](packages/core/src/schema-providers.ts) register the bundled [readers](packages/core/src/schema-plugins). A reader recognizes a package's type syntax and calls, lists the versions tested against the library, and translates supported rules to the shared [schema representation](packages/core/src/schema-parts.ts). Keep package-specific behavior in that reader. The registry scopes selection to a TypeScript checker so independent runs can use different providers.

[schemas.ts](packages/core/src/schemas.ts) checks the resulting type against TypeScript and builds facts. [schema-parses.ts](packages/core/src/schema-parses.ts) lowers a parse to external calls and control flow. The frontend checks approval separately. Disabled schemas are still recognized so their obligations cannot disappear silently. Only bundled readers run. Projects cannot load executable readers from configuration.

## What is trusted

VerifyScript has no verified backend and no proof that its translation is correct. A bug in any of the following can produce a wrong "verified".

- **Translation to formulas.** The TypeScript parser and type checker, the modules in the contract syntax and isolated groups, the lowering of methods, the frontend and the engine, including its models of numbers, strings, regular expressions and arrays.
- **Z3.** With `--require-certificates`, [certificates.ts](packages/core/src/certificates.ts) also checks a certificate in integer arithmetic for each `unsat` answer and rejects the function if there is none. The translation, the certificate checker and `sat` answers remain trusted.
- **External contracts.** The verifier assumes that contract packs and the contracts in package declarations describe the real library. For a parse or decoder, it assumes the installed library enforces the rules read by its schema provider.
- **Proof reuse.** A verification session trusts the comparison in [incremental.ts](packages/core/src/incremental.ts) when it reuses a result.
- **Output and runtime.** For `vsc build`, the emitter, the TypeScript printer and transpiler, and any generated guards. In every mode, the JavaScript engine that runs the code.
- **Callers.** Unchecked code must pass values that meet the declared types and preconditions.

The following can be wrong without making a false proof: guessed loop invariants, which the engine must prove, suggested properties, which the verifier checks, and the display of counterexamples.

`pnpm check:core` checks the contracts of the `verified-*.js` helpers with VerifyScript itself. That covers a few arithmetic functions, not the pipeline. [CONTRIBUTING.md](CONTRIBUTING.md#self-verification) explains its limits.

## Where to make a change

### Accept a new syntax form

1. Prefer an existing IR form. A plain block, for example, becomes `if (true)` in `statement`, and `for` loops share the lowering of `while`. Such a change stays in `statement` or `expression` in `frontend.ts`, or in the `lower-*` module of the feature. For an expression, decide which of the modes in `lowering.ts` may contain it, pass the mode on to the expressions inside it and add the rejected ones to [lowering-modes.test.ts](tests/lowering-modes.test.ts).
2. If the meaning is new, add a kind to `Expr` or `Stmt` in `ir.ts`, then evaluate it in `Execution.anyExpr` or `Execution.block`. Push a query for every way it can fail at runtime.
3. For a new `Expr` kind, list the expressions inside it in `mapChildren` in `ir.ts` and in the table in [expression-tree.test.ts](tests/expression-tree.test.ts). The compiler reports a missing kind in both. For a new `Stmt` kind, list its expressions in `expressions` and its blocks in `blocks` in `ir.ts`. If it does work that can fail, `risky` in `engine.ts` has to know. The compiler will not report an expression that `mapChildren` or `expressions` leaves out, and a call inside it is not checked for a verified callee.
4. Consider `predicate` in `guards.ts` and `render` in `regression.ts`. They print contracts as JavaScript and return `undefined` for kinds they do not handle.
5. A form that uses no object then works in methods too, unless `lowerMethod` rejects it. A form that uses one belongs in `method-lowering.ts`. [method-parity.test.ts](tests/method-parity.test.ts) lists what works in functions only.

Add a program that verifies, a wrong program that must fail, and a neighbouring form that stays unsupported.

### Add a contract pack or declaration

1. Edit the file for the area in `packages/core/contracts/<pack>/`. A new file needs a line in the pack's `index.d.ts`. Fields, ranges, reads and methods with `@requires` and `@ensures` need no TypeScript changes. The [pack guide](packages/core/contracts/README.md) describes the format, and `loadLibraries` in `library.ts` rejects declarations it cannot model.
2. An `@intrinsic` has its meaning in the verifier. Extend `validIntrinsic` in `library.ts`, the lowering in `lower-math.ts` and the model in `engine.ts` or an encoding such as `float64.ts`.
3. A new bundled pack needs its name in `approvals` in `library.ts` and a rule in `platformPacks` in `project.ts` that says which `lib` or `types` selects it. A project can also have contracts in its own `.d.ts` files, which need none of this. A pack can span several files: its `index.d.ts` lists them with `/// <reference path="..." />`, as TypeScript's own libraries do.
4. Link the upstream specification. Test boundary values and a call that must be rejected, and compare with the real API in Node when you can. See `es-coverage`, `node-coverage` and `dom-coverage` in [tests](tests).

### Add or improve a diagnostic

- Unsupported syntax in a function: call `fail(node, message)` in `frontend.ts` or a `lower-*` module. It never returns.
- A failed runtime condition: push a query with `loc`, `message` and the violating `formula` in `engine.ts`. The text added to a failed query, such as the advice after an inconclusive answer, is in `answer.ts`. If other code must recognize the failure, give the query a `kind`. Every solver failure has one inside the verifier. Never match the message.
- An unsupported IR shape in the engine: throw its `Unsupported` with a location.
- A contract tag problem: return a `Diagnostic` from `jsdoc.ts` or `syntax.ts`. `isolated.ts` uses the `error` callback, and the modules it calls throw an `Error`.

Say what was found and what to write instead. Report the position in the text you were given, and `checkProgram` maps it back. Exact messages are asserted in [diagnostic-hints.test.ts](tests/diagnostic-hints.test.ts) and other tests, so search for the old text before changing it.

## Tests

Vitest runs the files in [tests](tests) and [packages/three/tests](packages/three/tests). Most are named after a feature or a source module, write short programs to a temporary folder and call `verify` from source. Some tests import `@verifyscript/core` by name, which resolves to `dist`, so build first. Useful groups:

| Files                                                          | What they check                                                                   |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `examples`, `platform`, `native`                               | The programs in [examples](examples), including the ones that must fail           |
| `diagnostic-hints`, `*-boundaries`, `*-validation`             | Rejected input and exact messages                                                 |
| `adversarial-*`                                                | Deliberately wrong programs. Each must be rejected, and Node confirms it is wrong |
| `differential`, `generated-differential`, `runtime`            | Agreement between verified programs or the IR and real execution in Node          |
| `certificates`, `proof-replay`, `evidence`, `proof-boundaries` | Certificates, replay and the recorded inputs to a proof                           |
| `self-*`, `core-contracts`, `core-certificate-contracts`       | Runtime behaviour and mutations of the `verified-*.js` helpers                    |
| `packages/three/tests`                                         | Three.js reports and suggesters                                                   |

Solver budgets count Z3's steps, so they do not depend on machine load. Vitest's test timeouts do. Run single files while you work. CI also builds the examples, checks the helpers and the Three.js fork, and installs the packed packages in an empty project.
