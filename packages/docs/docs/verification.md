# How verification works

For details on the intermediate language, solver queries and proof replay, see [VerifyScript internals](internals/index.md).

## What a passing check means

A passing check means the function met its guarantees for every permitted input in the verifier’s model. Inputs must match the declared types and satisfy every `@requires` clause. VerifyScript checks each `@ensures` clause and built-in rules such as array bounds, division by zero and safe integer arithmetic.

Keep four limits in mind.

- **Only what the contract states.** A function with no postconditions can pass the built-in checks without establishing its intended result. Try [`vsc check --review`](ai-agents.md#review-the-contract) to see whether the contract allows more than one result.
- **Normal returns.** Postconditions are checked for every normal return. A contract cannot say when a function throws, or what holds then. The JSON report lists [possible throws](supported/statements.md#functions-that-throw) under `mayThrow`. For an [async function](supported/async.md), the postconditions describe the value that its promise is fulfilled with, and a rejection is a throw. VerifyScript does not check cancellation, or that a promise ever settles. Stack, time and memory limits are outside the model.
- **Assumptions.** Contracts of packages, of the built-in contract packs and of functions with `@trusted` are assumed and not checked. So are the points under [what you still have to trust](#what-you-still-have-to-trust). Run `vsc check --assumptions` to list the declarations that a proof can depend on.
- **Callers that are not checked.** Contracts in comments add no checks at run time. Code that VerifyScript does not check must pass arguments of the declared types that satisfy each `@requires`. Test input from users, files and the network, or let [`--checked-exports`](jsdoc.md#check-calls-at-run-time) write a copy with runtime checks.

Keep regression tests that run the code you ship against independently chosen expected results. For example, a test that expects `discount(100n, 100n)` to return `0n` catches a full-price charge even if someone removes the [clause covering that case](jsdoc.md#check-a-discount).

## Proof levels

`vsc check` groups successful proofs by the assumptions they use. Both levels rely on the verifier, its model of JavaScript, the numeric mode and the input conditions above. A core proof can still have a weak contract.

- **Core** covers module proofs with none of the extra premises below.
- **Verified under assumptions** covers isolated checks, including the class pass that relies on field types. It also covers a proof that depends on a trusted declaration directly or through a callee. This includes `@trusted`, package contracts and built-in packs such as ES. Reading class fields through record parameters relies on initialized instances with plain data fields. Global object properties must be writable data of their declared types or `undefined`. These assumptions, a native global queue, a closed set of regular expression imports or a special trigonometric accuracy assumption also put a proof in this group.

The text report lists the extra premises by function. In `--json`, `proofLevels` follows the order of `verified` and gives each declaration's location, `level` (`core` or `conditional`) and `reasons`. Library callers can request the same list with `{ proofLevels: true }`. Use `--assumptions` for the underlying declarations.

Run `vsc check --require-core` in CI to fail on either a conditional proof or a trusted declaration, even an unused one. As with a regular check, choose `--all` to include uncontracted functions in project mode.

## How checking works

VerifyScript reads your code with the TypeScript compiler in strict mode. It follows each branch of a function with symbols in place of values, and asks the Z3 solver whether any permitted input breaks a contract or a built-in check. If the solver finds one, you get it as a [counterexample](diagnostics.md).

- **Calls.** The caller proves the callee's preconditions and then assumes its guarantees. A call can rely on the contract of another function only after its implementation is verified, unless the contract is [trusted](#what-you-still-have-to-trust).
- **Simple method calls.** Ordinary checks can reuse a proved method contract and the fields it reads and writes. For example, if `clear()` writes only `this.x`, the caller can still rely on the old value of `this.y`. If a summary gives an abstract counterexample, VerifyScript retries once with the bodies expanded. Specialized reports such as evidence and clause coverage expand method bodies directly.
- **Loops.** A loop is not run from its first iteration. VerifyScript checks the initial state, an arbitrary iteration, and progress, from the [invariants and the measure](loop-invariants.md) that you write or that it [infers](vts/loops.md#infer-bounds-and-progress-for-an-integer-scan).
- **Recursion.** Direct and [mutual recursion](vts/proofs.md#prove-mutually-recursive-calls) use the callee's postconditions as the induction hypothesis for strictly smaller nonnegative measures.
- **Failures.** Unsupported syntax, contradictory preconditions and inconclusive solver answers fail the check. `build` never writes output while any diagnostic remains.

## What is checked

[Will it work on my code?](supported.md) has the full index of features.

| Area           | Checked                                                                                                      | Details                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Functions      | Named functions, top-level arrow functions, async functions, parameter defaults, recursion                   | [Functions](supported/functions.md), [async](supported/async.md)   |
| Statements     | `const`, `let`, `var`, assignments, branches, ternaries, short-circuit logic, `throw`, `try`                 | [Statements](supported/statements.md)                              |
| Loops          | `while`, `do`, counted `for`, `for...of` over a readonly array, unlabeled `break` and `continue`             | [Loops](vts/loops.md)                                              |
| Numbers        | `number` with fractions, infinities, NaN and both signed zeros; `int` for safe integers; `bigint`            | [Numbers](numbers.md)                                              |
| Strings        | UTF-16 code units: comparison, concatenation, `length`, indexing, a subset of search and slicing methods     | [Strings](strings.md)                                              |
| Arrays         | Readonly arrays: `length`, indexed reads, inline callbacks, `reduce`, `includes`, `indexOf`, `slice`, spread | [Arrays](supported/arrays.md), [collections](vts/collections.md)   |
| `Map`, `Set`   | `size`, `has`, `get`, and writes to a collection created empty in the function                               | [`Map` and `Set`](vts/collections.md#use-map-and-set)              |
| Records        | Record parameters and readonly record results                                                                | [Records](vts/records.md)                                          |
| Missing values | A scalar that can be `null` or `undefined`                                                                   | [Values](supported/values.md#values-that-can-be-null-or-undefined) |
| Classes        | Methods with JSDoc contracts                                                                                 | [Classes](classes.md)                                              |
| Files          | Named relative imports, also with `as`; a `.vts` file can import named proofs from relative `.vts` paths     | [Files](supported/files.md), [projects](tsconfig.md)               |

**How unsupported code is reported**

- Unsupported syntax inside one function is reported at that function, and the other functions in the module are still checked. A caller that relies on the unsupported function, including any member of its mutual recursion group, is rejected.
- Named top-level arrow functions, [rejected methods](classes/rejected.md#when-a-method-is-rejected), classes with methods but without contracts, namespaces and statements are reported individually in the same way.
- Top-level values, types and enums that no checked function uses are [not reported](supported/files.md#code-that-is-not-checked).
- Unsupported imports, refinement aliases, duplicate functions, `eval`, TypeScript errors, parse and JSDoc errors reject the whole module and every module connected to it by relative imports. So do unsupported declarations in a `.vts` file.
- `--fail-fast` on `check` or `build`, or `{ failFast: true }` in the API, rejects the whole module at the first unsupported function.

**Limits**

- Every solver attempt has a [resource limit and a time limit](api.md#limit-the-solver). The Node API accepts a positive integer `queryTimeoutMs` up to 2147483647.
- Each function is limited to 10,000 expression visits, 64 quantified expressions and eight nested quantifiers.
- A callback block can contain at most eight branches.

## What you still have to trust

A proof is only as good as what it assumes. These five assumptions matter to nearly every project:

1. **Callers that are not checked keep the contract.** Code that VerifyScript does not check must pass arguments of the declared types that satisfy each `@requires`. Test input from users, files and the network.
2. **Trusted contracts are believed.** The contracts of packages, of the built-in packs and of functions with `@trusted` are assumed and not checked against their code. A wrong one can make a false contract pass.
3. **No other code replaces a built-in or a method.** VerifyScript rejects the changes that [name their target](#changes-to-built-ins-prototypes-and-methods) and assumes that there are no others.
4. **The verifier is right.** The translation of your code into logic and the answers of the Z3 solver are not verified themselves.
5. **The program has the resources to run.** Stack, time and memory limits are outside the model, and a package function with a contract is assumed to return.

The rest of this section lists the special cases by topic. Read the topics that your code touches.

### The verifier and the check

- **Translation.** The parser, TypeScript frontend and symbolic engine must translate the source and its contracts faithfully.
- **Proof checking.** VerifyScript relies on its solver integration and on Z3’s answers. [Checked certificates](api.md#require-checked-certificates) independently validate contradictions in integer arithmetic, including products and division. For those results you still rely on the certificate checker and the translation that produced the obligations.
- **Execution.** For native builds, the JavaScript emitter must preserve the behavior of the checked source and write its contracts with the same meaning. The runtime must implement the modeled operations. VerifyScript checks some of its own arithmetic helpers with itself. These [helper proofs](https://github.com/bhouston/verifyscript/blob/main/docs/engineering-notes.md#how-verifyscript-checks-its-own-arithmetic) leave the overall verifier and compiler in the trusted code. Running the emitted JavaScript in your tests exercises the compiler and runtime.
- **Contracts that are not there.** A contract tag with one wrong letter, or one in an ordinary `//` or `/* */` comment, fails the check. A tag from another tool, such as `@postcondition`, is ignored. Look for the number of postconditions printed under each name, or pass `--require-postconditions`.
- **Tests.** A project check assumes that [test files without a contract](tsconfig.md#which-files-are-checked) do not run together with the program, so it does not look for changes in them.
- **Module initialization.** A check can miss a `ReferenceError` during module initialization. If `f` calls `h` and top-level code calls `f(1n)` before `const h = (x: bigint) => x` runs, `f` throws. Move the call below the declaration of `h`.

### Trusted contracts

- **External contracts.** Contracts that come from outside your own code are trusted by default: the [contracts of packages you import](contracts.md#contracts-of-packages), the ES, DOM and Node packs, and contracts in the `.d.ts` files of your project. VerifyScript proves their preconditions at each call and then assumes their guarantees, field ranges and types. It does not check them against the real code, and a contract that contradicts itself can make a false contract pass. Each call of a package function is checked for a contract that no result can satisfy, but the solver may miss one.
- **What a function with a contract does.** You trust that a function with a contract does not run forever, that a method of a pack returns normally, and that both change nothing that the checked code can see, including the DOM, other shared objects and their arguments. [Your own functions with `@trusted`](contracts.md#trust-a-function-of-your-own) must also not change an object that they returned before or that other code holds, also not through a cast.
- **Loading.** Loading a package, or a [file that is not code](tsconfig.md#files-that-are-not-code) through a bundler, must not change built-in objects.
- **See what a proof trusts.** Run `check --assumptions` and read `trusted` in the JSON to see each external declaration a proof can depend on, or `--evidence` to see which ones each goal used. Use [`--approved-contracts`](contracts.md#limit-what-is-trusted) to name the only packs, packages and files to trust. Of your own functions, only those with [`@trusted`](contracts.md#trust-a-function-of-your-own) are trusted this way, and every report lists them.
- **Types of packages.** For an [object of a class without contracts](contracts.md#an-object-of-a-class-without-contracts), a method is assumed to give a value of its declared type if it returns.
- **Trusted functions.** For a function with `@trusted`, VerifyScript rejects a direct write to a parameter in the body, but does not find a write in a function that the body calls or in a callback.
- **Schemas.** For `parse` of a Zod schema or a decoder of an Effect schema, you trust that the installed library enforces its rules, that the input does not change while the library reads it, and that no code changes the schema object or replaces `parse`.
- **Overloads.** Overload signatures are not checked. Callers outside the check rely on their types without a proof.
- **Function parameters.** [`@pure`](supported/functions.md#function-parameters) states that callers only pass a function that changes nothing, always returns and gives the same result for the same arguments. VerifyScript checks what a [checked caller passes](supported/functions.md#functions-as-arguments), and no other caller.
- **Math functions.** The ES pack assumes ranges for the trigonometric functions. See [supported operations](numbers.md#supported-operations). With `smallAngleTrigImplementation`, the accuracy of sine and cosine on the named runtime is trusted, not tested.

### Callers and the values they pass

- **Callers.** Code that VerifyScript does not check must pass arguments of the declared types that satisfy each `@requires`. This includes top-level code of the same file, such as `const start = clamp(input)`. A plain `.d.ts` signature does not enforce these obligations. Arrays must be dense and stable, with elements of the declared type.
- **Constructor parameters.** A supplied `new (value: number) => Date` must return a Date if construction succeeds. It can throw, return an existing Date or choose any time. The verifier checks a terminal construction in a standalone function and refuses checked calls to that function.
- **Records.** The fields of a record parameter are assumed to be own data properties whose values no other code changes during the call. See [pass a record](vts/records.md#pass-a-record).
- **Tests of an unknown value.** `x instanceof Date` and `Array.isArray(x)` have the same answer each time a function asks, and are false for `null` and other primitive values. So no code may change the prototype of a tested object or of a platform class, or the `Symbol.hasInstance` of a platform class, between two tests, or pass a `Proxy` whose handler does so. A test of a global, `typeof X === 'undefined'`, has one answer for the whole run. With `--isolated`, a function with `instanceof` is rejected if its file mentions `hasInstance`. Proofs do not cover [`document.all` and revoked proxies](supported/values.md#values-of-any-type).
- **The `length` of a value of type `unknown` or `any`.** It is assumed to be a data property whose value does not change during the call.
- **Length of strings.** A string is assumed to have [fewer than 2^32 characters](strings.md#the-longest-string).
- **Exported sets and maps.** A `ReadonlySet` or `ReadonlyMap` type leaves the underlying collection mutable. Use `vsc check -p tsconfig.json --closed-collection-imports` (API option `closedCollectionImports: true`) only if every consumer is in the project and uses static ES imports. The check follows named imports and accepts direct calls to `has` and `Map.get`. Isolated checks cannot use this option.
- **Default exports of helper functions.** Use `vsc check --closed-helper-imports app.js helpers.js` only when the check includes every consumer and each uses static ES imports. This lets the verifier follow calls such as `checks.isString(value)` through `export default { isString }`. An importer that stores, shares or changes the object prevents the proof. For a library with unknown consumers, use `export default Object.freeze({ isString })`.
- **Regular expressions from a caller.** A parameter of type `RegExp` is assumed to come from a literal or `new RegExp`, not from a class that extends `RegExp`. See [match a pattern from a caller](strings.md#match-a-pattern-from-a-caller). `--closed-regex-imports` assumes that every consumer of an exported regular expression is in the checked program.
- **Dates.** The host clock must stay at least four days inside the limits of a time value (±8.64e15 milliseconds). A value that passes `x instanceof Date` is assumed to be an object that `Date` or a subclass made, and not one such as `Object.create(Date.prototype)`. A subclass must not override `getTime`, `valueOf` or `Symbol.toPrimitive`. Its other getters must stay in the ranges of the ES pack and return `NaN` exactly for an invalid date. While the checked function runs, no other code may change the `Date`. A [setter on a parameter](supported/dates.md#change-a-date-parameter) must change only its time. The time zone of the host, which can be any, stays the same for a whole run: for all calls of all functions that one run of `vsc` checks. In Node.js, setting `process.env.TZ` changes it. So one string always gives the same `new Date(text)`. A [local setter](supported/dates.md#change-a-date) is assumed to use offsets from UTC of at most 26 hours and a whole number of seconds. The setters and UTC getters of a `Date` that a function with [`@fresh`](supported/dates.md#return-a-new-date) returns are assumed to work like those of `Date`, also for a subclass.

### Classes and `--isolated`

- **Built-in objects and methods.** Unchecked code must leave built-in objects and checked methods alone. VerifyScript finds the changes that [name their target](#changes-to-built-ins-prototypes-and-methods) and assumes that there are no others.
- **Receivers.** A method is assumed to run with an object of its class as `this`. `Grid.scale.call({ size: 5 }, 1)` runs it with another object, and its contract can be false there.
- **Instances that a function reads.** For a function that [reads the fields of an instance](classes/instances-in-functions.md#read-an-instance-in-a-function), the object is assumed to be complete, so its constructor has set each field. VerifyScript rejects a constructor that [reads a field before it sets it](classes/rejected.md#set-a-field-before-you-read-it), but does not find every way to pass an incomplete object on. The object is also assumed to have the class that its type names or a subclass of it. VerifyScript looks for a subclass that replaces a field with an accessor in the files that it loads, and assumes that there is none in another file.
- **Classes.** For [class methods](classes/accessors.md#getters-setters-and-replaced-methods) and `--isolated`, you trust that no other code replaces a method or redefines a field, that an object has the class its type names, and that a field holds a value of its declared type, or a number if it has none, where [TypeScript finds no error](classes/rejected.md#when-a-method-is-rejected). The fields of a `@typedef`, an `Object`, a built-in type or a [browser type](classes.md#check-class-methods-in-isolation) are taken to be plain numbers that do not change between two reads. A method cannot read a field of a browser type after it writes to one, because the browser can ignore or change the value. An untyped constructor parameter counts too: a proof about a field set from it does not cover a caller that passes a string.
- **Non-null assertions in unchecked code.** The check on field writes and on the members of object literals trusts `xs[i]!` and `map.get(key)!`, so the element or the entry must exist. For an optional member or a nullable value, test it first or give a default, as in `this.n = x.size ?? 0`. `this.n = x.size!` leaves the value `undefined` at run time when `size` is absent, and `return { n: x.size! }` stops the proofs of the functions that read `n` from such an object.
- **Writes under a calculated key.** `Object.assign(this, options)`, `this[key] = value`, `Object.defineProperties(this, fields)` and `delete this[key]` are assumed to leave each field a plain property with a value of its declared type, and to keep the class `@invariant`, unless [the type of the key or the value](#hidden-writes-to-a-field) shows that the value may not fit. So no proof covers `new Box({ count: undefined })` if `Box` passes its options to `Object.assign` and `count` is a number. The same goes for a write to an object frozen with `Object.freeze`, which JavaScript may ignore, and for code created with `new Function`.
- **Build flags with `--isolated`.** In JavaScript, `if (__DEV__)` and compound guards such as `if (__DEV__ && requested)` assume the build supplies the undeclared flag. The verifier considers both boolean values at each read. You can use parentheses, `!`, `&&` and `||` in the test.
- **Other scripts with `--isolated`.** A file without `import` or `export` can be a CommonJS module, whose functions and variables belong to it, or a script, where they are global. An isolated check assumes that no other file replaces its functions or assigns to its top-level `var` declarations. The default mode rejects such a `var`.
- **Class invariants with `--isolated`.** Field initializers and constructors without a contract are not checked against a class `@invariant`, so an object could break the invariant that its methods assume. The same goes for a write in a function or method without a contract. See [class invariants](classes.md#check-a-class-in-an-ordinary-module).

### Platform objects

- **DOM objects.** The packs assume that a call changes nothing in the DOM that the checked code can see. An exception is the [drawing state of a canvas](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/dom/README.md#fields-that-code-sets). A write to a field of a DOM object is assumed to run no code of your project, such as a setter of a custom element. A caller must not pass a browser object for a structural type such as `{ lineWidth: number }`, because the browser can ignore or change what the function writes. VerifyScript [finds these calls in the code that it reads, with some limits](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/dom/README.md#fields-that-code-sets).
- **Properties of a global object.** For a function that [uses properties of `window`](supported/values.md#properties-of-a-global-object), each property is assumed to be an ordinary one without a getter or setter, to have its declared type or be `undefined` when the function starts, and to be writable.
- **JSX.** For a function that returns an intrinsic JSX element, the React factory is assumed to return a non-null element, or throw, without changing program values.

## Try stricter checks on field writes

A method can rely on a field being a number even when a call through `any` gave it a string. To look for proofs that depend on writes the checker cannot account for, run both checks on the same files.

```sh
vsc check -p tsconfig.json
vsc check -p tsconfig.json --strict-stores
```

The second command enables an experimental check. You can also set `strictStores: true` in the configuration file or pass it to `verify`. A `Strict stores` diagnostic means the checker could not justify the field assumption. The program might still be correct. Inspect the reported code and the affected declarations before changing the program.

Strict stores tracks fresh local objects by default. For example, in a function with `const tmp = { x: 0 }; const alias = tmp; alias.x = value;`, the write cannot change a caller’s `point.x`. The experiment checks all uses of the local object. Returning it, capturing it or writing a new key keeps the ordinary strict check. Writes to `this.x` and caller-supplied parameters still count.

A local helper can call an earlier helper on the same object. For example, the write to `tmp.x` below stays local even when the checker follows both calls.

```js
function work() {
  const read = (p) => p.src;
  const copy = (p) => {
    p.x = read(p);
  };
  const tmp = { src: 'text', x: 0 };
  copy(tmp);
  return tmp.x;
}
```

The checker requires every call to use a fresh local object with its own data fields. A helper that reads global data, returns the object or passes it to an unknown function keeps the ordinary strict check.

The check is off by default. It adds no runtime guards and considers only the program that you give it. The other assumptions above still apply.

### What strict stores cost in a paired check

The [strict stores experiment](https://github.com/bhouston/verifyscript/actions/runs/52889197013) checked the same contracted source in 59 projects with the option off and on. The default check proved 4,429 declarations and the strict check proved 3,229. Strict checking lost 1,200 proofs (27.1%) and gained none. Among methods and accessors, it retained 74 of 863 proofs. A lost proof means that the checker could no longer establish a claim. It does not show that the claim is false.

| First reported reason                       | All lost proofs | Of which methods or accessors |
| ------------------------------------------- | --------------: | ----------------------------: |
| Nonliteral store                            |             585 |                           396 |
| Indirect field                              |             198 |                           186 |
| Call with an untracked receiver or argument |             156 |                           116 |
| Nested record                               |             132 |                             0 |
| Field without a literal initializer         |              97 |                            72 |
| No matching diagnostic                      |              22 |                            19 |
| Untracked expression                        |               7 |                             0 |
| Conflicting literal types                   |               3 |                             0 |
| **Total**                                   |       **1,200** |                       **789** |

The [project results](https://github.com/bhouston/verifyscript/pull/2470) count each file and qualified name with a nontrivial postcondition once per project. The last column uses qualified method and accessor names, ignoring file suffixes used to distinguish duplicates. A proof can have several blockers. The table associates each loss with its first matching diagnostic in the run's `strict-stores.json` report. The separate Three.js workflow was outside the comparison. These numbers describe the linked run. To measure another set of projects, see [Measuring the effect of strict stores](https://github.com/bhouston/verifyscript/blob/main/studies/expansion/README.md#measuring-the-effect-of-strict-stores).

## Explore aliases at runtime

`vsc explore-aliases` calls a function with pairs of its objects made the same object. It imports and executes the fixture in Node, so run it only on **trusted code**.

```sh
vsc explore-aliases fixture.mjs --budget 64 --gen-tests regression.mjs
node --test regression.mjs
```

The JSON report records concrete runtime checks, independently of abstract witnesses from `check`. Exit 1 indicates a failed predicate. A passing run covers only the exercised inputs. Keep the fixture alongside its generated tests. See [`box3-aliases.mjs`](https://github.com/bhouston/three.js/blob/proofscript-math/verification/scripts/box3-aliases.mjs) for a complete example.

A fixture exports synchronous functions:

| Export                         | What it does                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `create()`                     | Returns a new deterministic graph of named receiver and argument roots, inputs before output targets   |
| `requires(roots)`              | A pure boolean for disjointness, input ranges and other preconditions, including any JSDoc restriction |
| `snapshot(roots)`              | Copies the relevant entry values                                                                       |
| `invoke(roots)`                | Calls the implementation                                                                               |
| `check(before, roots, result)` | Returns one boolean property                                                                           |

An exception aborts the run.

The explorer tries the original graph and each pair of objects that have the same prototype, in one direction for each pair. The budget of 64 runs by default includes the runs whose preconditions are rejected. Each generated Node test builds its graph again and checks that the two objects are the same before it calls the implementation.

## Changes to built-ins, prototypes and methods

A proof relies on what `Math.abs`, `xs.every` or a method of a class does. Changing one of them at run time is unsupported. VerifyScript rejects the statements that name what they change and assumes that no other code changes it. Both lists hold in the default mode and with `--isolated`.

**Refused.** The code that depends on the change is an error:

- **A write to a built-in object, a class or its prototype,** as in `Math.max = f`, `Array.prototype.at = f`, `Counter.prototype.next = f` and `delete Counter.prototype.next`. A literal key in brackets and `window.Math = f` count too.
- **A built-in as a receiver.** This includes a direct alias such as `const m = Math; m.max = f` and a method called with `Reflect.apply(f, Array.prototype, args)`. VerifyScript refuses these cases even when the code may leave the built-in alone.
- **`Object.assign`, `Object.defineProperty`, `Object.defineProperties` and `Object.setPrototypeOf`,** and the same functions of `Reflect`, if the first argument names a built-in object, an object of the platform such as `performance`, a class or its prototype, as in `Object.assign(Counter.prototype, methods)`.
- **A write to a method of an object,** as in `this.next = f`, `counter.next = f` and `Object.assign(counter, { next: f })`. This goes by the name `next`, so an object of another class can count too. The type of an object shows nothing. In the file of the class, and with `--isolated`, every object counts, except for [plain data in another file](classes/accessors.md#getters-setters-and-replaced-methods).
- **A definition of a getter,** as in `Object.defineProperty(counter, 'total', { value: 3 })`, if the class has a getter or a field `total`. For a field only an accessor counts.
- **A declaration with the name of a built-in,** such as `const Math = {}`, and [`eval`, `Function`](supported/older-javascript.md#eval-and-function) and [`with`](supported/older-javascript.md#with).

A new name on a prototype changes no method, so `Vector.prototype.isVector = true` is accepted.

**Assumed not to happen.** VerifyScript may report nothing, and a contract could be reported as verified although it is false:

- **A change through another name,** as in `const m = Math; const alias = m; alias.max = f` and `export const Other = Counter`, also one for the global object.
- **A calculated key,** as in `Counter.prototype[key] = f` and `target[key] = f`, also if the key is `prototype`, or an object whose keys are not written there, as in `Object.assign(counter, methods)`.
- **A value passed to code that changes it,** as in `mixin(Array, methods)`, and code in a text, as in `x.constructor(text)`. In a project file without a contract that no import connects with a checked file, this includes `eval(text)` and `new Function(text)`.
- **An object of a class with other methods,** as in `Object.create(Counter.prototype, { next: { value: f } })` and `Reflect.construct(Job, [], Counter)`, or with another prototype, as in `Object.setPrototypeOf(this, other)` and `counter.__proto__ = other`. The same goes for a class that gets another base class in this way, as in `Object.setPrototypeOf(Slow.prototype, Counter.prototype)`: a class that extends `Slow` does not count as a subclass of `Counter`.
- **A prototype or a constructor that a value leads to,** as in `({}).__proto__.b = 7`, `Object.getPrototypeOf(value)[key] = f` and `xs.constructor = { [Symbol.species]: Other }`.
- **A change in code that is not read,** such as a package or a file that is not loaded. A check of named files reads only these and the files that they import. An import such as `./c.js?raw` counts as one of `./c.js`, whatever a bundler makes of it. A project check reads [all source files of the project](tsconfig.md#which-files-are-checked). `--isolated` reads only the file and the classes that it names.
- **A call of `compile` on a [frozen regular expression](strings.md#name-a-regular-expression) that is not seen,** as in `slug.compile('x')` in a file that is not read, or in code that gets the module through a calculated name, as in `Object.values(await import(path))`. `compile` gives a regular expression another pattern even if it is frozen.
- **A subclass that overrides a method in a file that is not read,** and a subclass of an array that is passed as a `readonly number[]`. If you name files, name the file of a subclass together with that of the class. `--isolated` compares the files that you name only to find subclasses.

## Hidden writes to a field

An `@invariant` and a field with a type such as `uint8` hold only if no other code gives the field a wrong value. `vsc check` looks for such writes in the code that it reads and does not check, such as the value of a constant, a `static` method and, in a check without files, a [function without a contract](tsconfig.md#which-files-are-checked). The methods that rely on the field are then errors.

**Refused.** These stores are errors, and each has a fix:

- **A value of type `any`.** `this.y = k.z` with `k: any` can put `undefined` in a field declared as `number`, also through `const t = k.z`. Read the member once and test that value, as in `const t = k.z; if (typeof t === 'number') this.y = t;`. A second read can give another value if `z` is a getter.
- **An element of type `any`** from a list, a `Map`, a `Set` or a record, as in `this.y = xs[0]` with `xs: any[]`, also after `const [t] = xs`, in `for (const t of xs)` and through a function that returns the element. Test the constant first, or convert the value, as in `this.y = Number(xs[0])`. A list with a type, such as `number[]`, needs no test.
- **A key with a type parameter.** TypeScript accepts `size[key] = value` for `key: K` and `value: Size[K]`, but a caller can use a union such as `'width' | 'name'` for `K`, and then the value of one field goes to another. The same holds for `{ ...size, [key]: value }`. The store is accepted if all these fields have the same type, if the value is `other[key]` with the same key and a type that fits, or if the function is not exported and each call names one key. With `patch: Partial<Size>`, test the value first, as in `const v = patch[key]; if (v !== undefined) size[key] = v;`. Otherwise, store each field by its own name, as in `size.width = value`.
- **A getter or setter on an object without a class,** in a literal such as `{ get size() { return next(); } }` or a definition such as `Object.defineProperty(shape, 'size', { get })`, if the object fits the type that a method reads `size` from. Rename the member in one of the two places, or declare the plain type as a class.
- **A dictionary passed as an object with optional members.** TypeScript accepts a `Record<string, unknown>` without a cast for a type such as `{ min?: number }`, although it can hold a text in `min`. Check the value and pass a new object, as in `minOf(typeof d.min === 'number' ? { min: d.min } : {})`.

**Not found.** The check finds a write by its type and assumes that there is none of these:

- **A getter hidden behind a plain object type.** `const shape: { size: number } = shop.stock` can hide a getter for `size`, including the one on a `Set` or `Map`. A proof can then assume that `size` stays the same when the underlying object changes. The same applies to an interface, a function result or an element of an array of these shapes. A setter can hide this way too: an object of another class with `get size()` and `set size(value)` fits a parameter of a class with a field `size`. `--isolated` compares only the name of the member.
- **A call through the type `any` that the code hides further.** VerifyScript follows a value of type `any` to the objects that the code gives it, and checks that the arguments of a call such as `(counter as any).setSize('x')` fit the types of the parameters. It can miss a bound method stored for later use, and an object that has the type `any` everywhere, such as one from a caller outside the project. It compares only the types, and not a `@requires` or a range such as that of `uint8`.
- **A write through an untyped JavaScript parameter.** In `function put(c) { c.xs = new Fake(); }`, the type `any` can hide the class whose array field is replaced. Give the parameter its class with `@param {C} c`.
- **A replacement through an indirect key.** For `room.lamp[key] = f`, the check recognizes a local `const key = 'light'` and names in a directly written type such as `key: 'light' | 'other'`. A key passed through a type alias or computed at run time can hide a replacement, including one of a method such as `Set.has`.
- **A calculated key on a value of type `any`,** as in `(counter as any)[key] = -1`, also in a `for...in` loop. A store of another type, such as `(counter as any)[key] = 'x'`, counts for a method that reads the field. A fresh dictionary can escape this check if only code outside the project reads it as that type.
- **A calculated key on a dictionary,** as in `counts[key] = -1` with `counts: Record<string, number>`. VerifyScript counts the write if the code passes an object that may be of the class as such a dictionary. It does not see an object that becomes a dictionary in another way: as an element of an array, a `Set` or a `Map`, as a member of a larger object, as the result of a function that is passed on, through a type parameter such as `T extends Record<string, number>`, or through a type guard.
- **An object that a function returns with more members in its type,** as in `merge<A, B>(a: A, b: B): A & B` that returns `a`, if `B` is a dictionary.
- **A source with members that its type does not list,** as in `Object.assign(counter, size)` or `this.f = { ...this.f, ...size }` with `const size: { width: number } = { width: 1, ...more }`.
- **A function such as `Object.assign` whose type does not tell what it is,** as in `const f: any = Object.assign`, `Object.assign.bind(null, counter)`, `Reflect.apply(Object.assign, null, args)` and `run(Object.assign)`. A constant with a name of its own is found, as in `const put = Object.assign`, but not a name in two steps, a `let`, a condition or a property of another object.
- **A dictionary that gets a type with optional members in two steps,** as in `{ max?: number }` and then `{ min?: number; max?: number }`, or through a cast.
- **An object that gets another type through `any`, `unknown`, `object` or `{}`,** as in `const other: Other = JSON.parse(text, () => counter)`, and a method of another class that runs on it, as in `Other.prototype.reset.call(counter)`.
- **A write in code that is not read,** such as a file that imports a file that you name.
- **An array passed on without its field name** in a project file that names neither the class nor the field, as in `export function add(xs: number[]) { xs.push(-1); }`. A write through `const xs = counter.items` in that file counts because the code names the field.
