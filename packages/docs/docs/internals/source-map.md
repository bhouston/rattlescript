---
description: Find your way around the VerifyScript repository, with the packages, the role of each group of modules in the core, and where to start reading.
sidebar_label: Source map
---

# Source map

Find the package or module responsible for a task below. [The pipeline in code](pipeline.md) shows how the modules work together.

## Packages

| Path                                                                                                                                         | Contents                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [packages/core](https://github.com/bhouston/verifyscript/tree/main/packages/core/src)                                                        | Contract syntax, lowering, the `.vts` compiler and the contract packs                                           |
| [packages/ir](https://github.com/bhouston/verifyscript/tree/main/packages/ir/src)                                                            | The intermediate language, its validator and the engine that checks it with Z3                                  |
| [packages/cli](https://github.com/bhouston/verifyscript/tree/main/packages/cli/src)                                                          | The `vsc` command. It parses options, calls core and prints the report                                          |
| [packages/typescript-plugin](https://github.com/bhouston/verifyscript/tree/main/packages/typescript-plugin/src)                              | Shows the results in editors. `index.ts` runs in `tsserver` and `verifier.mts` calls core in a separate process |
| [packages/docs](https://github.com/bhouston/verifyscript/tree/main/packages/docs)                                                            | This site and its playground                                                                                    |
| [examples](https://github.com/bhouston/verifyscript/tree/main/examples), [tests](https://github.com/bhouston/verifyscript/tree/main/tests)   | Programs to try, and the test suite for core and CLI                                                            |
| [scripts](https://github.com/bhouston/verifyscript/tree/main/scripts), [studies](https://github.com/bhouston/verifyscript/tree/main/studies) | Self-verification, the search for false proofs, package checks, latency and library studies                     |
| [skills](https://github.com/bhouston/verifyscript/tree/main/skills)                                                                          | Instructions for AI agents that write contracts                                                                 |

The executable in `cli.ts` runs `cli-worker.ts` in a separate process. During verification `recovery.ts` sends completed function outcomes to the parent so it can report partial results if the worker fails.

The CLI's `load-config.ts` discovers a trusted configuration module, loads it with jiti and validates it against the schema in `config.ts`. The latter exposes `defineConfig` through `verifyscript/config`. The CLI applies defaults before invoking the command handler. Core APIs do not load executable configuration.

The [TLA-ts exporter](https://github.com/bhouston/verifyscript/blob/main/packages/cli/src/export-tla.ts) shares the CLI's `test-plan.ts` contract reader with `vsc test`. It generates a bounded model for an external checker without running the verification pipeline.

## Modules of the core

`packages/core/src` is one flat folder. Its files fall into these groups. Names are without their extension, and `*` stands for any text.

| Group                      | Files                                                                                                                                                                                                                                                        | Role                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Public API                 | `index`, `verify`, `project`, `annotations`                                                                                                                                                                                                                  | Entry points and the marker functions users import                                                                        |
| Modular verification       | `modular`                                                                                                                                                                                                                                                    | Plan independent source batches and combine their reports                                                                 |
| Parallel verification      | `proof-worker`, `proof-workers`                                                                                                                                                                                                                              | Dispatch independent module groups to solver processes and collect results in order                                       |
| Pipeline                   | `pipeline`, `load-program`, `settings`, `extensions`, `number-warnings`                                                                                                                                                                                      | Translate the options, load the program, check each module group, map results to the original source and produce outputs  |
| Contract syntax            | `syntax`, `jsdoc`, `contract-expression`, `clause-syntax`, `callback-contract`, `jsdoc-numeric`, `numeric-limits`, `proof-imports`, `object-methods`                                                                                                         | Turn `.vts` clauses and JSDoc tags into typed calls and keep the position map                                             |
| Lowering                   | `frontend`, `lowering`, `lower-*`, `value-search`, `comparators`, `scalar`, `entry-value`, `evaluation-order`, `local-functions`, `inner-functions`, `function-parameters`, `callback-context`, `typed-callbacks`, `constant-tables`                         | Translate typed TypeScript syntax into the intermediate language                                                          |
| Lowering of data           | `records`, `record-results`, `record-search`, `record-storage`, `row-results`, `bucket-results`, `tagged-unions`, `class-fields`, `generic-fields`, `read-keys`, `array-reads`, `object-writes`, `object-array-writes`, `page-globals`, `page-state`         | Records, instances and nested results, including the lengths of copied rows                                               |
| Module state               | `module-cache`                                                                                                                                                                                                                                               | Check private counter caches, complete resets of private records and typed array constructor setters                      |
| Loop invariants            | `loop-inference`, `linear-invariants`, `record-resets`                                                                                                                                                                                                       | Infer bounds, measures and invariants, including the prefix invariant for resets of record fields                         |
| Names and types            | `module-scope`, `module-maps`, `scopes`, `var-scope`, `declared-sorts`, `signature-types`, `type-predicates`, `overloads`, `field-types`, `property-origin`                                                                                                  | Resolve names, map types to sorts and turn type predicates into proof obligations                                         |
| Refused syntax             | `unsupported`, `unsupported-styles`, `refused-features`                                                                                                                                                                                                      | Recognize what VerifyScript does not support and say so                                                                   |
| Code outside the contracts | `untrusted`, `harmless`, `module-writes`, `patches`, `outside-stores`, `wrong-stores`, `copied-values`, `shared-arrays`, `strict-stores`, `store-identity`, `tested-casts`, `undone-checks`, `checked-values`, `void-results`, `early-reads`, `reached-code` | Find code that could make a proof false: hidden type errors, replaced methods, wrong values in fields and reads too early |
| Local helper effects       | `helper-effects`                                                                                                                                                                                                                                             | Infer reads, writes, scalar results and calls through a fresh object’s aliases for strict store checks                    |
| Module callbacks           | `module-provider`                                                                                                                                                                                                                                            | Identify replaceable callbacks with a typed setter and a result-only wrapper                                              |
| Evidence and reuse         | `assumptions`, `clause-coverage`                                                                                                                                                                                                                             | Trusted declarations and the coverage of clauses                                                                          |
| Library contracts          | `library-imports`, `library`, `external`                                                                                                                                                                                                                     | Read contracts from the declarations of packages, and load the `.d.ts` models of built-in APIs                            |
| Schemas                    | `schemas`, `schema-*`                                                                                                                                                                                                                                        | Read the rules of schema libraries. See [schema providers](#schema-providers)                                             |
| Classes and methods        | `isolated`, `methods`, `accessors`, `ts-classes`, `field-access`, `scratch`, `null-guard`, `component-switch`, `notifications`, `string-tokens`, `method-lowering`, `method-source`, `method-symbols`, `class-types`, `subclasses`                           | Resolve the classes, fields and methods of a file, and lower a method with the objects it uses                            |
| Output                     | `emit`, `contract-docs`, `guards`, `lean`                                                                                                                                                                                                                    | Compiled modules with contracts and runtime guards, and standalone Lean proof scripts for checked bigint functions        |
| Runtime property tests     | `model-commands`, `promise-order`, `generated-inputs`                                                                                                                                                                                                        | Compare a model to an implementation and replay controlled promise orders in trusted tests                                |
| Tools on top of a check    | `replay`, `replay-shrink`, `regression`, `method-replay`, `properties`, `suggest-annotations`, `suggest-contracts`, `loop-proof`                                                                                                                             | Replay counterexamples, generate tests, measure and suggest contracts, and check loop proofs from a separate file         |
| Separate checkers          | `bounds`, `error-budget`, `typed-view`                                                                                                                                                                                                                       | Self-contained APIs that do not use the pipeline                                                                          |
| Checked helpers            | `verified-*`, `self-*`                                                                                                                                                                                                                                       | Small production helpers whose contracts VerifyScript checks in CI, and the types that this check needs                   |

The [contract packs](https://github.com/bhouston/verifyscript/tree/main/packages/core/contracts) for the JavaScript standard library, the DOM and Node are next to `src`.

## Modules of the intermediate language

`packages/ir/src` holds the intermediate language and its engine. It imports nothing from core and does not use the TypeScript compiler, which `tests/ir-boundary.test.ts` checks. Its files are listed as above.

| Group                               | Files                                                                                                                                                                                     | Role                                                                                                                     |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Public API                          | `index`, `settings`                                                                                                                                                                       | What core imports, and the options and results of the engine                                                             |
| Intermediate language               | `ir`, `shapes`                                                                                                                                                                            | The types that lowering produces and the engine reads, their traversal, and the scalars and arrays that make up a record |
| Validator                           | `validate`                                                                                                                                                                                | Finds malformed functions before the engine runs                                                                         |
| Numbers and samples of the language | `numeric-refinement`, `number-types`, `generated-inputs`, `binary64-range`                                                                                                                | Numeric ranges and the names of number types, inputs within them, and interval arithmetic on floats                      |
| Engine                              | `engine`, `terms`, `heap`, `call-groups`, `conversions`, `generics`, `float64`, `int32`, `loop-limits`, `arrays`, `collections`, `strings`, `string-functions`, `regex`, `bytes`, `dates` | Symbolic execution and the Z3 encodings of values                                                                        |
| Solver answers                      | `answer`, `restate`, `known-lengths`, `rounding-facts`, `rounding-errors`, `simplest-model`, `numeric-samples`, `record-samples`, `solver-limits`, `replay-arrays`                        | Send queries to Z3, restate them in easier forms, retry them and describe counterexamples                                |
| Evidence and reuse                  | `certificates`, `premises`, `review`, `incremental`                                                                                                                                       | Linear certificates, the facts each proof used, the review of contracts and proof reuse in a session                     |
| Checked helpers                     | `verified-*`, `self-*`                                                                                                                                                                    | Small production helpers whose contracts VerifyScript checks in CI, and the types that this check needs                  |

## Read the lowering

Start at `lower` near the end of `frontend.ts`. It calls `lowerBody` for each function, which lowers the contract and the body. `statement` and `expression` lower the simple forms and pass every other form to the module of its feature:

| Module                           | What it lowers                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------ |
| `lower-loops`                    | Loops and synchronous forEach callbacks that update scalar locals                    |
| `lower-switch`                   | `switch`                                                                             |
| `lower-locals`                   | Declarations and assignments, including conditional writes to scalar locals          |
| `lower-updates`                  | `++`, `--`, `shift` and assignments as values, which run before or after a statement |
| `lower-arrays`                   | Arrays and callbacks, including checked unary predicates in filter                   |
| `typed-callbacks`                | The numeric types that the parameters and result of a callback declare               |
| `value-search`                   | The search for an equal value in an array or in the keys of a `Map`                  |
| `comparators`                    | The order that a comparator such as `(a, b) => a - b` gives to `sort` and `toSorted` |
| `lower-collections`              | `Map` and `Set`                                                                      |
| `lower-path`                     | Imported Node path operations and separator                                          |
| `lower-utf8`                     | UTF-8 lengths and decoding through Buffer and the web codecs                         |
| `lower-strings`, `lower-math`    | String operations and direct or destructured `Math` calls with their contracts       |
| `lower-process`                  | Node process bindings, platform reads, working directories and empty callbacks       |
| `lower-node-classes`             | Node class imports, opaque storage instances and agent comparisons                   |
| `lower-browser-results`          | New responses and detached HTML elements returned by a checked function              |
| `lower-records`, `lower-objects` | Records, and objects of a library                                                    |
| `page-state`                     | What a function forgets after it changes a library object                            |
| `lower-matches`                  | Matches, their groups and loops, and iterators of arrays and `matchAll`              |
| `lower-replacements`             | The functions that `replace` and `replaceAll` call for each match                    |
| `lower-dates`                    | Dates and unary plus on unions of dates, numbers and strings                         |
| `lower-calls`                    | Calls                                                                                |
| `lower-socket`                   | First fulfillment of a socket probe with one-shot listeners and a timer              |
| `lower-await`                    | Async functions and generators. A promise parameter is a function in the IR          |
| `lower-unknown`                  | `typeof`, `instanceof` and casts                                                     |
| `local-functions`                | A function inside a function, or one that a call passes                              |

These functions take the `Lowering` of the current function, defined in `lowering.ts`. It holds the names, locals and other state that the features share, and they lower a nested expression through it. A `Mode` passed with each expression says whether it is in a contract, an assertion, a loop test, a quantifier or an array callback, and so what it may contain.

**Local functions.** A call is lowered as the body of the function if that is one expression. Otherwise it is a call of a function of its own, which is listed in `Fn.locals` and which the engine runs there. The engine evaluates a function that a call passes wherever the callee calls its parameter.

## Read the engine

In `packages/ir/src/engine.ts`, start at `solve` near the end, then read `build`, `invoke`, `block` and `anyExpr` in `Execution`. Most values are one Z3 term. These are not:

| Value            | Sort in `ir.ts`                  | In the engine                                                                                                               |
| ---------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Can be missing   | `Nullable`, as in `number\|null` | A `NullableTerm`: a flag for `null`, a flag for `undefined`, and the value                                                  |
| `unknown`, `any` | `unknown`                        | An `UnknownTerm`: the number of its type, one view for each scalar type, and an identity for symbols, functions and objects |
| A type parameter | `Generic`, as in `<T>`           | Integer codes that are equal exactly when `Object.is` holds. Nothing converts to or from them                               |

**Unions of scalars.** A type such as `string | number` or `boolean | 'auto'` has the sort `unknown` too, and its `refinement` lists the members. A field of an object can hold a union of booleans and string literals (`booleanOrLiterals` in `string-tokens.ts`).

**Checked frames.** `method-source.ts` carries the experimental option to `method-lowering.ts`, which selects eligible calls and records their proof dependencies. `pipeline.ts` maps reported call sites back to the TypeScript source. `engine.ts` checks that the proposed frame covers the separately proved method’s field accesses before applying its writes.

**Implicit reads.** For unary plus on a simple class instance, `methods.ts` checks the dispatch of `valueOf` and rules out custom primitive conversion hooks. `method-lowering.ts` uses the checked contract for a direct numeric field return. When a getter and every override return a string literal, a hidden string field records a stable but unknown value for each receiver. This lets contracts repeat a read without choosing the base implementation.

**Missing values.** `expr` rejects a `NullableTerm`, so a form that does not handle one cannot read its value by mistake. A `convert` to the plain sort proves that the value is there. A nullable field of an object has the same states, but the heap holds only plain values, so `method-lowering.ts` keeps them in a hidden integer field beside the value. For an inline numeric record that can itself be null, the reference carries the outer null state. A member that can be undefined uses its own tag inside the record. A conditional return of nullable text converts each arm to the result sort independently.

**Arrays.** An array is an `ArrayValue`: a length and a function that reads an element. A postcondition that compares the result with a parameter also asks which array it is. `identityOf` gives an array that the function made a number of its own, and a parameter an unknown one, because two parameters can be the same array. A function that can return its own mutable parameter has `sharesInput` in place of `newArray`, so its callers never take the result for a new array.

**Unknown values.** Only the view of the actual type counts. TypeScript says where a test has narrowed such a value, and the `convert` there proves it. For an argument that is an object or an array, `objectValue` in `lower-records.ts` gives a new unknown value at each call, of which only its `typeof` is known.

**Type parameters.** A call replaces the sort with that of the argument (`instantiate` in `generics.ts`). A field that the constraint declares is an unknown function of the code (`generic-fields.ts`), like a function parameter with `@pure`. The engine names it after the type parameter that the value has in the function being checked, so a call connects the field of the called function with that of the caller. If a call gives a type parameter a record parameter of the caller, `givenRecord` in `generic-fields.ts` makes a `record` expression for it: a new code whose fields the engine assumes to be the inputs of the record.

## Schema providers

[Schema providers](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/schema-providers.ts) register the bundled [readers](https://github.com/bhouston/verifyscript/tree/main/packages/core/src/schema-plugins) for Zod and Effect. A reader recognizes a package's type syntax and calls, lists the versions tested against the library, and translates supported rules to the shared [schema representation](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/schema-parts.ts). Keep package-specific behavior in that reader. The registry scopes selection to a TypeScript checker, so independent runs can use different providers.

[schemas.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/schemas.ts) checks the resulting type against TypeScript and builds facts. A provider can also describe a structural input record without reading a decoder. This requires the field checks registered in `class-fields.ts`. [schema-parses.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/schema-parses.ts) lowers a parse to external calls and control flow. The frontend checks approval separately. Disabled schemas are still recognized, so their obligations cannot disappear silently. Only bundled readers run. Projects cannot load executable readers from configuration.
