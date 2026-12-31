---
description: Follow one function through the VerifyScript source code, from its JSDoc contract to the diagnostic, with the functions and files behind each step.
sidebar_label: The pipeline in code
---

# The pipeline in code

Trace a function from source to diagnostic. For the design, see the [overview](index.md). Steps 1 to 3 and 6 are in [packages/core](https://github.com/bhouston/verifyscript/tree/main/packages/core/src). Steps 4 and 5 are in [packages/ir](https://github.com/bhouston/verifyscript/tree/main/packages/ir/src). Core imports IR. IR never imports core.

Every step is driven by `analyze` in [pipeline.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/pipeline.ts). The entry points in [verify.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/verify.ts) all call it, and so do replay, contract suggestions and loop proofs. `analyze` only connects the stages:

| Stage                                            | Steps below |
| ------------------------------------------------ | ----------- |
| `loadProgram`                                    | 1 and 2     |
| `checkGroup`, once for each group of modules     | 2 to 5      |
| `checkProgram` maps results to the original file | 6           |
| `emitOutputs`, only for a build                  | 6           |

The explicit `vsc test` command starts outside this pipeline. In the CLI, `test-plan.ts` reads parameter types and JSDoc clauses from syntax. A separate Node process runs `test-worker.ts` to generate, execute and reduce calls. The CLI can consult `verify` after a failure to flag a possible wrong proof. No test observation is evidence for a proof.

The example is `clamp.js`. The author forgot the case `x > high`.

```js title="clamp.js"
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

## 1. Rewrite contracts as calls

`annotate` in [jsdoc.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/jsdoc.ts) finds the contract tags and inserts equivalent marker calls at the start of the function body. Reformatted for reading, TypeScript gets this text:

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

The real insertion is on one line, the original comment stays in place, and an import of the markers is appended to the file. The result carries an `original` function that maps a position in the rewritten text back to the user's file and restores the label `inRange`.

**`@snapshot dx = x - y`** becomes `const dx = __verifyscript_js_snapshot(x - y)` before the clauses. A local of the body with that name puts the rest of the body in a block of its own. A call of a function does not run its body, so the lowering puts the value of a snapshot into each `@ensures` that reads it, as a `binding`.

**`Math.sign || function (x) { ... }`** with a contract becomes an arrow function, like each function expression with a contract. `boundExpressions` keeps the built-in in a comment before it, and `insertClauses` writes `if (__verifyscript_js_native('Math.sign')) return Math.sign(x);` after the clauses. The frontend gives that call a boolean that nothing determines, so the contract is proved for both functions.

**Comments inside a body** become calls in the same way. `@invariant` and `@decreases` before a loop go to the start of its body. `@assert` and the use of a lemma, `@lemma name(a)`, go before their statement. `bodyComments` in [contract-expression.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/contract-expression.ts) finds them. A tag that nothing reads is an error.

**Methods of a constant object.** Before `annotate` reads a file, `copyObjectMethods` in [object-methods.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/object-methods.ts) adds a copy of each method with a contract to the end of the text, as a top-level function, and hides the contract tags of the original. An object literal has no scope of its own, so the copy means the same if it does not use `this` or `super`. Every later step, also of an isolated check, sees only a function. The name of the copy has a letter in place of the dot, which `shownName` replaces in reports, and `origin` maps positions back.

**Native proof dependencies.** For a leading named `@import` from a relative `.vts` file, `checkedImport` in `proof-imports.ts` substitutes a same-length import in the checked module only. It marks that declaration for module resolution and rejects names used in source code. The native dependency is checked as a proof module. Emission reads the original file.

**Tags that a comment only shows**, in a code span or a fenced example, are no contract. `withoutExamples` in `jsdoc.ts` blanks the `@` of each one when a file is read, so every later step agrees on which tags exist and every offset stays the same. A tag that is hidden by mistake would leave a guarantee unchecked, so a tag in unclear Markdown stays a real one.

**Other inputs** give the same `Parsed` shape:

- `parse` in [syntax.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/syntax.ts) handles the clauses in `.vts` files.
- `isolate` in [isolated.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/isolated.ts) handles class methods and `--isolated` checks.
- TypeScript files that call `requires` and `ensures` directly need no rewriting.

## 2. Type check

`loadProgram` in [load-program.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/load-program.ts) gives the rewritten text to the TypeScript compiler API through a custom compiler host, in strict mode. A type error in a contract is therefore an ordinary TypeScript error.

An isolated projection sees the ES declarations and the packs, but no globals of a page. `isolatedGlobals` declares the logging methods of `console` and each object of a page, such as `navigator`, that `project` in `isolated.ts` finds as a global name in the projected code. `project` refuses such a name if the file declares it and the projection leaves the declaration out.

- **Groups.** `checkGroup` checks files together if relative imports, re-exports or path aliases to source connect them.
- **Packages.** The host gives every function in a package's `.d.ts` file a body made of its contract tags ([library-imports.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/library-imports.ts)), so the next step reads it like a function of the project. A function of `@types/node` gets the contract that the Node pack declares for it in a module such as `verifyscript:fs`, and keeps its type.
- **Hidden errors.** A comment such as `@ts-ignore` can hide a wrong type. `untrustedStatements` in [untrusted.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/untrusted.ts) finds every top-level statement that depends on one. In a TypeScript class without a base class or an invariant, `memberDependencies` follows the names of the members, so an error in the code of one member stops the class only if a checked member can depend on it. Two fields can hold one object, and an object can come in as a parameter, so names of members are not enough. If code with a wrong value stores it outside its own variables or passes an argument to a call (`changesObjects`), in any file of the program, every class with contracts that the code can reach through names is stopped, and every one that uses the same module variable or static field. A class is left out if its checked members use only fields that no other code can give a value (`keepsFields`). `lentClasses` finds each class with a checked method that code can run with another object as `this`, and each one with a cast to `any` or `unknown`; it is never left out. `wrongTypes` finds the errors that start this, also behind a comment: those that can give a value another type than its declared one, with the `strictNullChecks` of the project. If the error is a direct store in a field, the search for wrong stores already stops the proofs that read the field, so this starts at the code that reads it (`wrongField`, `readsField`). `followErrors` in `pipeline.ts` adds the visible type errors of files that the check does not accept as `acceptErrors` does. They mark no code, and stop only the classes of other files that a wrong value reaches.
- **Members of `any`.** TypeScript accepts `this.y = k.z` for `y: number` and `k: any`. In [wrong-stores.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/wrong-stores.ts), `uncheckedMember` checks the type at the store. If the value still has type `any`, `heldField` follows local initializers to the receiver of the member read. If that receiver also has type `any`, the store stops proofs that depend on the narrower field type.
- **Optional reads.** When a field gets a copy of `g.t?.w`, `wrongRead` in [undone-checks.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/undone-checks.ts) checks both the type of `w` and whether a hidden store can give `t` an unexpected `null` or `undefined`. In the second case the chain gives `undefined`, which matters only if it reaches a place that excludes it. A plain read `g.t.w` throws in that case. For a copy such as `this.box = { t: g.t }`, `follow` in [wrong-stores.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/wrong-stores.ts) records which members can be missing. Each pass can add only paths written in the literal, even if two fields copy each other.
- **Early reads.** `earlyReads` in [early-reads.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/early-reads.ts) walks through the code that `new` runs and stops a class if that code reads a field before it is set. In JavaScript it also tracks a bare `this.x;` when TypeScript drops a `@type` comment after the opening brace and omits the field from the instance type. `spreads` spares a read in an object literal such as `{ size: 1, ...object.options }`, where the type says that the value can be `undefined`. The literal then has to fit the declared result without the spread, and each call has to store the result where it fits (`resultType`). Both compare the types themselves, because TypeScript errors in code without a contract can be suppressed or left out. A proof takes each field as set, so code with a contract is never spared. After an `await` statement (`waits`), the fields that `new` can leave without a value count as set. `unset` lists them, and refuses the proofs that read them. Any other missing field still counts as missing, because a constructor can throw before it sets the field, and the rest of the async function runs then too. A path around the `await`, as with a branch, a loop or a `catch`, changes nothing.
- **Shared collections.** TypeScript lets a caller pass the same array as `number[]` and as `(number | string)[]`. A write through the wider type can break a proof about a field that holds the array. [shared-arrays.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/shared-arrays.ts) records where assignments, parameters and results pass an array, record or map. For each field or copied element, `findStore` follows those edges backwards to the possible sources, then forwards to names that can hold that collection. It compares writes through those names with the original element type. A shallow copy shares only its contents.
- **Non-null assertions.** As `unsetSource` in [undone-checks.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/undone-checks.ts) follows a value to a field, `assertedMissing` checks the type of the operand of `!` where the code reads it. A test may already have excluded `null` or `undefined`. If either remains, the check asks whether the destination allows it or a default replaces it. Indexed elements and standard map lookups are [trusted](../verification.md#what-you-still-have-to-trust).
- **Trusted declarations.** `libraryImports` in the same file decides which declarations may be trusted, by symbol and by the package that holds the file.

**Objects passed to functions.** `recordField` in [records.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/records.ts) asks `shapeStore` about the object type with its type arguments. For an inline numeric parameter of a method, `checkRecordField` asks about the parameter in the original program. In `wrong-stores.ts`, `mayFitType` compares the receiver before and after a cast with the parameter type. The check includes stores through the declaration of an inherited member and calculated keys that can name that member. For a calculated store, `genericObject` looks through a local or record cast for a generic receiver, including a mapped type or a lookup in a map. The check treats a fresh dictionary as exposed when code reads it through `any`, `Reflect.get`, a local, a getter or an enumeration of its values. Calling a function stored in the dictionary also gives that function the dictionary as its receiver. The check also indexes objects that `membersOf` in `undone-checks.ts` finds can lose a member in a spread or `Object.assign`. The search compares types across the program without requiring a direct call.

**Casts in field values.** In [wrong-stores.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/wrong-stores.ts), `pickedStore` checks an initializer or a later assignment against the field type. `pickedMismatch` follows branches, assignments, patterns, array copies, elements passed through `forEach` or returned from `map`, parameter defaults and literal members. It checks TypeScript and JSDoc casts, including those in arguments to a method in the same file and in return expressions of a resolved synchronous call. It compares the type under a cast with the destination type, including any required members of an intersection. It tracks the destination type as well as the expression because a local can supply two differently typed members. The constructor check handles an initial `null` or `undefined` that the constructor may replace. The walk does not follow arbitrary calls across function boundaries.

**Type guards before field writes.** `beforeGuard` in [tested-casts.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/tested-casts.ts) finds an earlier predicate call on the same binding, including a method that narrows its receiver. It also checks predicate callbacks to `filter`, `find` and `every`. Unless the guard directly checks the claimed primitive type with `typeof`, `pickedMismatch` compares the field with the type before narrowing. `sharedArrays` applies the same check to writes through another name for the field, even if its element type is unchanged. This can reject a safe write if another check has since ruled out the wrong value.

### Experimental check on field writes

With `strictStores`, `checkProgram` shares one lazy index from [strict-stores.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/strict-stores.ts) across functions and methods. It scans the original implementation files, including files skipped for proof and code omitted by isolated projection. Type declarations do not run. The index groups writes by field name across the program because an invalid type could hide an alias.

- Direct stores and initializers of scalar literals, including negative numeric literals, must agree with the sort of the field. A missing initializer, a nonliteral write, a parameter property or an accessor disqualifies the name.
- Direct calls by identifier with only scalar literals cannot pass an existing object as an argument. For other calls, computed writes, spreads of objects, decorators and unclassified expressions, the index cannot limit the effect to a name. Any proof that needs a field can lose its assumption, even in unrelated code.
- `checkGroup` checks the lowered heap and record fields before solving, including those of expanded callees and overrides. Nested records and indirect fields are outside this experiment. A refusal blocks the proof before cache reuse and propagates to callers.

When `storeIdentity` is enabled alongside `strictStores`, [store-identity.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/store-identity.ts) groups direct function-body `const` bindings by object literal allocation. Each immutable alias shares the same group. The pass checks every occurrence of the names, including uses in nested scopes. An escape, capture, shadowing declaration, unknown use, delete or computed access keeps the whole group in the ordinary audit. A direct write needs a data property defined by the literal because an inherited setter could otherwise run. Only effects confined to the allocation leave the shared index. The audit still visits initializer expressions and right-hand sides for other effects. Session options include both flags.

The same pass infers effects for a `const` arrow helper whose block consists of assignments to the first parameter’s own fields. Other arguments must be scalar literals. A field used as a source must have a scalar literal initializer and stay scalar under direct stores. The pass collects direct calls in declaration order and binds the first parameter separately at each call. A second scan checks all uses of the helper and the object, including captures, shadowing and dynamic scope. Only after every binding passes can the audit exclude the call expressions and the helper’s writes. It still visits the children of those expressions. No type annotation supplies evidence of identity.

The ordinary checks for early reads, hidden type errors and writes still run. This experiment checks the kinds of values stored in fields. It cannot establish when every field becomes initialized, validate every type guard or recover the contents of a mutable object on function entry.

## 3. Lower to the intermediate representation

The `--closed-regex-imports` option adds an explicit assumption to module proofs. Every consumer of an exported regular expression must be in the supplied program and use static ES imports. In `module-scope.ts`, `regexProblem` and `otherUse` follow named imports through TypeScript symbols, including renamed bindings, across checked and unchecked files. They reject escapes, re-exports, changes and stateful patterns. The proof inventory records this assumption. Isolated projections cannot establish these uses.

`lower` in [frontend.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/frontend.ts) collects every function signature and follows the imports that each function uses (`importUse` in [module-scope.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/module-scope.ts)). Then `lowerBody` translates each body to the language in [ir.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/ir.ts). For `clamp`, abbreviated:

```text
name:     clamp
params:   x: bigint, low: bigint, high: bigint
requires: low <= high
ensures:  result => low <= result && result <= high
body:     if (x < low) return low
          return x
```

For indexed writes and appends to a scalar array parameter, `indexedStore` routes the function and callers through the object heap. This keeps old values and aliasing visible when two indices coincide. In isolated functions a write inside a nested callback alone leaves the function with the read-only array parameter checker, which rejects the write at its source. A tuple result selects mixed mode for its fixed positions. A returned array reference retains its identity. `writeArray` checks the length limit for an append and checks that an index computed from the length before evaluating the right side still equals the length.

`object-writes.ts` and `method-lowering.ts` lower the operand of `old` with reads directed to the entry heap. `checkEntryValue` in `entry-value.ts` rejects a bare object reference such as `old(b)`. An index outside that expression would read the current heap. A field read can still yield the reference held in the field on entry, even if the body replaces it.

A tuple parameter of such a function is an object in the heap with the fields `0`, `1` and so on. `declare` in `object-writes.ts` refuses a function that has both such a parameter and another array, because the elements of the two would be in different heap fields. A write at a calculated index writes every one of these fields, and all but the one at the index keep their value.

A `let` local initialized with an array literal can take another literal, including a spread. `lower-locals.ts` checks the same element sort on every replacement. The engine evaluates the new array before updating the local in the path environment. Other bindings keep their old array, and a loop forgets the replaced value before checking the invariant.

A conditional `for` update lowers to an `if` in the loop tail, including on `continue` paths. For opposite strict comparisons of the same integer locals, `directional` proposes a distance to the limit, bounds on the index and a relation to a counter. The engine checks termination and drops any guess it cannot prove.

For a local `const out = Array(n)` followed by a filling `for` loop, `mutableLocal` checks the capacity and starts with an empty initialized prefix. Until the end of the loop only indexed uses are allowed. Indexed stores can extend that prefix by one, and reads must stay within it. `forLoop` checks that its final length equals the saved capacity.

A function can use a top-level `let` that `numberVariable` in `var-scope.ts` accepts: each value that the file gives it is a number by the operators of its expression alone, so no cast can hide another one. `moduleVariable` in `lower-math.ts` lowers each read to an external call without a precondition, whose result is new each time. A write evaluates its value and keeps nothing. `countedRange` gives the bounds of a variable that the file only counts with. A projection leaves out the other writes, so `constants` in `isolated.ts` checks the original file, and a read there has no bounds.

For destructuring assignment into scalar locals declared without an initializer or into initialized `let` locals in an array pattern, `literalStores` matches the pattern against a literal for both type inference and lowering. `assign` saves every value in an IR constant before checking each target and preserves possible interruptions at array iterator steps. For a `const` pattern on an array result, `variables` evaluates the call once, then checks an indexed read for each binding. The contract must establish that these positions exist.

For a local array copy, `checkArrayBinding` checks assignments to the binding before lowering a `let` or `var` to an IR constant. A separate check handles element writes. `objectKeys` diagnoses the additional enumerability and key restrictions needed to count array indexes.

For dense arrays with the standard iterator, `arrayValue` in [lower-arrays.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/lower-arrays.ts) translates `Array.from(xs)` to a full slice. With a mapper, it uses the same iteration as `xs.map`. Each index yields one element, and both operations allocate a fresh result.

The frontend accepts a fixed set of syntax forms. Anything else calls `fail`, which reports the function as unsupported. **No construct inside a function may be skipped and the function then reported as verified.** If that happens, it is a soundness bug.

**Arrays of arrays.** `rowShape` in [records.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/records.ts) represents a parameter such as `ring: number[][]` as an array of objects with one field, the length of the row, and the identity of each row. An element `ring[i][j]` is an uninterpreted function of the identity of the row and of `j`, with a proof that both indices are in bounds. See `readCell` in `lower-records.ts`. This is sound because no checked function changes a row. A call passes the lengths and the identities, so the called function reads the same elements.

**Numeric reductions of rows.** `checkRows` in `lower-arrays.ts` finds a function that returns a map of pure numeric reductions of a readonly matrix, with an explicit seed, and otherwise reads only the outer length. Only the length of the input reaches the proof. An external array expression gives the same length and arbitrary binary64 values. The assumption report records the nested type and standard map and reduce behavior. Calls and generated guards reject this representation because they cannot validate individual rows.

**A scalar or an array.** For a parameter `c: string | readonly string[]`, `arrayUnion` in [records.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/records.ts) gives the function two inputs: `c` with the sort `unknown`, and an array that exists only if `c` is one. `typeof`, `Array.isArray` and comparisons use the first. Where TypeScript has narrowed `c` to the array, reads use the second, and the engine must prove that `c` is an array there. The narrowing selects the input and proves nothing.

**A scalar or an object.** For a parameter `r: { min: number } | number`, `objectUnion` gives the entry in `Fn.records` the presence `unknown` instead of `boolean|undefined`. The first input `r` is then the whole value with the sort `unknown`, and `object` in its refinement stands for the object, which can also be a function with these fields. The inputs for the fields, such as `r.min`, follow, and `whenObject` says that a read of one needs `r` to be an object. A result has the same parts, with `Fn.object`.

For an array local declared without an initializer, `undefinedLocal` uses `missingLocal` to store its elements and a separate presence flag. The flag starts as undefined even when the declared type omits it. Reading the array requires a proof of presence.

For a string-or-array result, `returned` checks each return arm against its type. The engine evaluates every operation of the array expression before converting it to a tagged value of sort `unknown`. It retains the array tag and leaves identity unconstrained. A contract can distinguish the two cases and compare the string, but cannot inspect the array contents.

**A result that is one object.** If the result type is written in place with scalar `readonly` fields and every `return` gives an object literal, the result is a list of fields (`recordFields` in `records.ts`). No other name can lead to such an object. In any other case `recordResult` in `record-results.ts` returns the object as the only element of an array, which has its fields and its identity. An isolated function with such a result uses mixed mode.

**Function defaults.** `closed` admits the non-coercing `Number` predicates when checking a parameter initializer. It also admits a named field of a constant object whose value is known. `defaultOf` substitutes the earlier arguments in the caller. `repeatableArgument` permits only deterministic numeric calls with repeatable operands and no spread or quotient rewrite. A user call still needs a local binding.

A constructor call packs its trailing scalar arguments into a sequence. When the constructor stores a `readonly number[]` rest parameter in a field of the same type, `method-lowering.ts` allocates a fresh array and records the length of that sequence. The stored elements remain unknown. Storing the array more than once is unsupported.

For a rest parameter of records, `lower-calls.ts` forms the same columns as an array parameter, including an identity column. Only literal data fields can be regrouped this way. A single named spread copies all columns and carries the argument-count exception on the first one.

For a generic rest parameter, `instantiation` in `lower-calls.ts` infers the element sort from each remaining argument and named spread. It keeps the lowered scalar arguments for `joined` or the IR element list so each argument is lowered once.

**Properties of a global.** For `window.gtag`, `pageSignature` in [page-globals.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/page-globals.ts) gives the function one more input, a reference to `window` that can be absent. [heap.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/heap.ts) holds its properties, each with the sort `unknown`. The declared type, or `undefined`, is a fact at entry and an obligation at each write. No statement of the body may run code that is not lowered, because that could change a property.

**Argument forwarding.** `pageSignature` recognizes a strict, parameterless function whose sole action is `window.queue.push(arguments)`. It records the ordinary-array assumption as `nativeQueuePush`. Missing globals, absent queues and maximum-length arrays take exceptional paths. For normal returns, `forms` keeps the queue identity and computes its new length from the entry length. The appended slot and the native arguments object share a reference, a count and the same unknown value at each observed literal index. A missing argument remains unconstrained. No other use of the queue elements or escape of the arguments object is modeled.

**Matches of an unknown pattern.** For a pattern of the type `RegExp` of which only the type is known, `patternCall` in `lower-matches.ts` finds the calls of `test`, `match`, `exec` and `replace`. Each becomes a call of an external function without a contract pack, which has a new value each time it runs, because the pattern can have a `lastIndex`, and which can throw. For `const m = s.match(pattern)`, `firstMatch` makes such a value for whether there is a match. `foundMatch` makes two for each element that the code reads: whether it is there, and its text, which `s` includes. It does the same for a group of a known pattern without a place. `new RegExp(text)` with a text that is not constant is a value of the kind `RegExp` in the same way.

**Groups of a match.** `groupPlaces` adds up the fixed widths of the parts between a group and `^` or `$`. The result is the arguments of a `slice` of the input for the match and for each group that always takes part in it. `matchLocal` saves the input and the membership test once. `firstRead` requires a match before it slices. In `lower-strings.ts`, `replaceFirst` builds a replacement such as `'<$1>'` from the same places. For `/^A|B/`, `startAlternative` gives two patterns, and `replaceFirst` tests the first one to choose between them. For radix 10, the engine excludes NaN when the input starts with a digit or a sign and a digit.

**Local match iterators.** For a supported `const it = s.matchAll(/a+/g)`, `matchLocal` in [lower-matches.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/lower-matches.ts) saves the original string in a mutable local. Before each statement that always evaluates `it.next()` once, `matchReads` saves the first match and assigns the remaining suffix to that local. Both operations use the same decomposition in `firstMatch`. Since the pattern must consume at least one code unit, an empty match means the iterator is done. An unchecked read of `m.value[0]` must prove that a match exists.

## 4. Execute symbolically

`solve` in [engine.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/engine.ts) first calls `validate` in [validate.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/validate.ts). It checks that names are declared once and before use, that sorts agree, that every jump has a target and that calls match a signature. It also reads code that no execution can reach, which the engine skips. A function that fails has no proof, and neither have its callers. Its diagnostic asks for a report, because only a bug in the lowering can cause it.

For the ordinary CLI check, `checkGroup` forwards progress from `solve` through `Options.onProgress`. The engine reports a result only after the whole recursive group finishes. It delays the result of a method with additional override contracts until it knows whether all of them hold. The CLI prints proof summaries as results arrive and uses the final report for diagnostics, warnings, totals and the exit code.

`solve` then orders functions so that callees come first ([call-groups.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/call-groups.ts)), then creates an `Execution` for each one. `Execution.build` replaces the parameters with symbols, and `invoke` walks both sides of every branch, recording assumptions and queries. A query is a formula that describes a violation. For `clamp` there are three:

| Query                       | Question for Z3                                                       | Answer  |
| --------------------------- | --------------------------------------------------------------------- | ------- |
| Unsatisfiable preconditions | Can `low <= high` hold at all?                                        | `sat`   |
| Missing return              | Can execution reach the end of the body without returning?            | `unsat` |
| Postcondition failed        | Can a permitted input return a value outside `low <= result <= high`? | `sat`   |

The first query is the only one here that should be satisfiable. It rejects contracts that no input can meet. Run `pnpm vsc check --trace-solver clamp.js` to see each attempt as JSON on stderr.

**Calls.** The caller must prove the callee's `requires` clauses and may then assume its `ensures` clauses. For a function from a package, one more query must be satisfiable: that some result meets those clauses. Its body is never executed.

**Constant tables.** `tableOf` expands a spread of an earlier table of the file in its place. The source of the spread must pass `tableProblem` too. `moduleTable` finds the source with the checker, and `isolatedTable` in `isolated.ts` finds it by scope and copies it into the projection. `tableOf` splits literal strings with literal separators and keeps each part with its source. A frozen inner object supplies named fields. For an indexed read from a table of arrays, `privateRows` checks the original module for escapes or writes before `tableRead` selects a column and requires the row to exist. A spread copies a frozen array's elements. A computed read from a local literal checks that the key selects a field and evaluates the key once.

**Functions in a table.** `tableRead` lowers a call such as `checks[key](x)` to a choice of the bodies, which `inline` lowers as for a function inside the checked one. `tableProblem` accepts only arrow functions, because a call gives them no `this`. A call with a calculated key keeps a table without `Object.freeze` known only if `keyNames` in `module-scope.ts` finds that each value of the key names an entry. Another key could reach `__defineGetter__`. The type of a variable does not count alone, because a cast can hide its value.

**Defaults in object patterns.** `tableProblem` checks mutation and escape of the whole table before `defaultsPattern` selects fields from `options ?? DEFAULTS`. A nested literal or imported array can coexist with scalar fields. `tableIn` refuses to read its contents because an alias can mutate them independently.

**Byte inputs.** `byteInput` in `lower-views.ts` replaces a `Uint8Array` parameter by an array of numbers, if the function only does what gives the same for both. The input is `typed`, so its length can be greater than that of an ordinary array, and its elements are from 0 to 255 without a union. Any other use, such as `Array.isArray(bytes)`, keeps the library object.

**Typed array writes.** A function that writes to an element of a typed array, creates one or returns one goes through the object heap, like its callers. `object-writes.ts` then uses the views of `lower-views.ts`: a typed array is a reference with a hidden start on a line of cells and a length. Two parameters can have overlapping parts of that line, so a write through one can change what the other gives. After a write to one kind of array the engine knows no element of the other kinds, which can share the buffer. A read outside a quantifier gives a constant for its address. The first read inside a quantifier makes an array over all addresses in `heap.ts`, and links each constant to it. A `write` with a `count` changes a range of addresses at once, to one value or to what another range was before. `fill`, `set`, `slice` and copies use it.

`checkCalls` in `frontend.ts` refuses a Node.js `Buffer` argument for a `Uint8Array` parameter. To cover callers outside the checked code, `object-writes.ts` follows local constants to distinguish fresh allocations from possible buffers. For a possible buffer it checks the bounds of `fill` and models a `slice` as a copy only when reads cannot observe sharing. An immediate copy from `subarray` reads the source range directly.

**Dictionary writes.** For a mutable `Record<string, T>`, `object-writes.ts` uses two heap fields keyed by object identity and string. One stores the value. The other records a write so a read cannot assume that an arbitrary key was present on entry. The key is evaluated once and checked against `__proto__`.

**Host features.** `intlProbe` in `frontend.ts` gives a guarded availability check such as `typeof Intl !== "undefined" && !!Intl.RelativeTimeFormat` an unknown boolean result. It checks that both identifiers name the platform namespace. For `Date.UTC`, `Execution.external` supplies a whole time value or NaN and applies the bounds in the ES contract pack. As with the clock, different calls can give unrelated results.

**Time zone.** One unknown time zone holds for a whole run. `Execution.dateValue` gives the time of a text as an uninterpreted function of the text, so equal texts have equal times. Known UTC literals keep their exact time. `Execution.getter` gives a local getter as an uninterpreted function of the time value if `host` is set on the call. The lowering sets it only for `new Date(x)`, because a parameter or the result of a call can be a `Date` of a subclass with its own time zone. Each use of a local setter takes new offsets.

**Evaluation order.** For arithmetic returns, `lower-updates.ts` emits a leading prefix or compound update before the expression that reads the new value. For a conditional update it saves the condition in a temporary and branches on it. The lowering also recognizes a function parameter by its declaration for a `typeof` guard, and preserves the time value of a copied Date through unary plus.

**Classifying products.** When a conditional selects a factor, `arithmetic` in `float64.ts` can decide `Number.isNaN(a * b)` from the operands. The product is `NaN` exactly when an operand is `NaN` or a signed zero multiplies an infinity. This handles a scale factor chosen from a table. With ordinary factors, the NaN check uses the product itself, so a loop invariant can share the same term with a sign comparison. The engine builds this test only on demand, so an unrelated interpolation proof gets no extra terms. Checks of the numeric result still use the rounded multiplication.

**Square roots of sums of squares.** After validating a global ES pack call, `methodCall` in `lower-objects.ts` lowers `Math.sqrt(a ** 2 + b ** 2)` to the IEEE square root intrinsic. The operand can be NaN. The intrinsic preserves it and evaluates the original sum once. Other executable square roots keep their pack precondition.

**Math bindings.** `mathPattern` accepts plain names and aliases in a top-level constant pattern on the global `Math`. The checker resolves the declaration before using a numeric constant or lowering a method call. An isolated projection copies the bindings used in the function after checking for shadowing and writes.

**A spread into `Math.min` or `Math.max`.** `mathCall` in `lower-math.ts` stores the array separately from the fixed arguments on the `math` expression. `Execution` evaluates the fixed arguments and then the array once. If the length is a constant of at most 32, it adds the elements to the arguments and folds them with the ordinary operation. Otherwise `extreme` gives a new value with facts that hold for every array: the value is one of the fixed arguments or an element at some index, and none of them comes before it. The facts name the first nine elements too, so that a proof about a short array needs no instance of the quantifier. Without a fixed argument, the infinite result of an empty array counts as one, and integers keep their integer term for an array that is not empty.

**Powers of two.** `exponentOfTwo` in `module-scope.ts` finds `2 ** x` and `Math.pow(2, x)`. For a whole `x` from -1,074 to 1,023, `powerOfTwo` in `float64.ts` writes `x` into the exponent bits of the result, or sets one bit of the significand if the result is subnormal. That trusts the engine to return a power that binary64 can represent, as for a power of constants. Any other result is a function of `x` with the bounds of the `Math.pow` contract. Most proofs need only the range of the power, so an attempt that can only prove replaces it by any value within `powerBounds`. A power from 0 to 1 is also a `scaledUnit`: rounding is monotone, so a comparison of `power * a + b` with a constant follows from the values at both ends.

**Bits of a float64 sum.** `arithmeticWord` in `int32.ts` gives a float64 sum, difference or product that involves the result of a 32-bit operator a second form: the 32-bit operation on the low bits of its operands. The two agree if the operands are whole and the size of the result stays below 2^53, because the result is then exact. Masks and literals bound the size. A float64 symbol is tested for a whole number in the range of an int32 or uint32, and where a test fails the bits come from the float64 itself. The form is built only when a 32-bit operator reads the value. An attempt that can only prove a goal replaces the bits that come from a float64 by unknown ones.

**32-bit results as integers.** `joined` in `engine.ts` gives the result of `x << k`, of an `|` or `^` whose operands have no bit in common and of `>>> 0` as integer arithmetic. `Word.zeros` counts the lowest bits that a shift has cleared. These equations are only in the attempt that can prove but not refute, where a free integer stands for the bits. `x & -(2 ** k)` of an integer is a remainder in every attempt. `alsoWords` goes the other way: for sums of masked numbers, that attempt compares the bits in place of the integers. A comparison of a 32-bit result with a literal uses the bits, also after a division by a power of two. The bits of `(x >>> 0) / 2 ** 32` alone show that it is below 1, so the solver need not follow how `x` is made.

**Type names in templates.** `typeTest` in `lower-unknown.ts` binds the operand of `typeof` once and selects the text with the same tag tests as a comparison. Objects and `null` both give `'object'`.

**Type assertions.** `lower-unknown.ts` checks the value behind both `x as T` and `<T>x`. A literal union needs proof that the value belongs to it. For a return cast to a string type parameter, `refuseCastResult` in `declared-sorts.ts` stops callers from assuming a narrower result.

**Boolean conversion to a number.** `conversion` in `lower-math.ts` lowers a call to the global `Number(b)` on a boolean to `b ? 1 : 0`. The test evaluates the argument once and `integer` gives the result the numeric sort of the current mode.

**Built-ins with an unknown result.** `Number(text)` and `2 ** x` for a fraction can have a result that the engine does not describe. `Problem.hosted` lists such calls with a function that calculates the result in the engine that runs the check. If a model of a failure has a different result for its input, `hostFacts` states the right one for that input alone, and the solver looks for another model. After eight rounds, or without another model, the answer is inconclusive. These facts never prove a goal.

**Exceptions.** A `throw` ends the path without a result.

- The caller may assume the guarantees only after the call. `inOrder` keeps the checks before a call from relying on them.
- `mayThrow` finds the functions that the report names. A function from a package counts as one that may throw, because its contract does not say that it returns.
- Inside a `try`, and at the root of a method, `Execution` has a `handler` that collects each path that throws, with its locals and fields. `begin` adds such a path before each statement with a call (`Stmt.calls`) or other work that can fail, and `run` adds those of an expanded method.
- `attempt` joins these paths for the `catch` and the `finally` block. At the root of a method, the class invariants must hold on each of them.

**Objects of a package without contracts.** `packageParameter` in `lower-objects.ts` accepts such a parameter as a library object without fields, if the function calls a method of it, itself or through a function that it passes the parameter to, and no other parameter is an object that the methods could change. A parameter without such a call is read as a record. `packageCall` lowers a call of a method to an external call that can throw and has no guarantees, with the declared type as its sort.

**Library objects that change.** The fields of a library object are inputs of the function. When its body is lowered, `forgetPage` in [page-state.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/page-state.ts) puts a `wait` statement, the same as after an `await`, behind each statement that can change one. A write to a field that the pack describes is an assignment to the input. The answer of `element.matches` for a plain literal selector is such an input too, which `matchInput` adds. For a call, `Signature.changes` says whether the called function changes only the drawing state of a canvas or the whole page, so `lower` lowers that function first. A postcondition that reads a changed input lists it in `exit`. The engine proves such a clause for each return with the values that the return leaves, and does not give it to callers. `forgetPage` adds it to the `wait` after the call, in terms of the inputs of the caller. Class methods, and isolated functions that go through the method checker, have a heap instead. There `refuseStaleReads` refuses a read of a field of a browser type after a write to one.

**Async generators.** The `ensures` clauses of a generator describe each value that it yields. A `yield` leaves the function on a path of its own, like a return, but no `finally` runs on it. The other path goes on, and `yields` in `frontend.ts` splits it into the next step, a throw and a return for a consumer that stops. A return ends the body and has nothing to check. `forAwait` in `lower-loops.ts` saves the arguments of the call before the loop and calls the generator once for each value. The engine takes such a call by its contract, never by its body.

**Loops.** A loop is checked through its invariant and a decreasing measure. The state before an arbitrary iteration forgets each local that the loop assigns. In a method it also forgets each field that the loop, or a method called in it, can write.

- `do body while (test)` becomes `while (true) { body; if (!test) break; }` in `doLoop` ([lower-loops.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/lower-loops.ts)), so the body is lowered once and a `continue` runs the test.
- A pass that another one follows must preserve the invariants and decrease the measure. Under `while (true)` the measure must be at or above zero there. Any other loop checks that at the start of each pass.

**Whole float64 locals in a measure.** If a loop measure uses `BigInt` and a written invariant says that a float64 local is a safe integer, or equal to its own `x | 0` or `x >>> 0`, `forget` gives the local an integer symbol for an arbitrary iteration. Every state that the loop reaches satisfies the invariants, so this leaves no state out. The local remains a float64 that can be -0, and the invariant is still checked at the start and after each pass. Parameters with such a precondition are treated in the same way. For sums and differences of these values, `roundSum` calculates the binary64 result as an integer, with each step rounded, so `BigInt` needs no conversion from bits. If the proof stays open, `integers.allowed` is turned off and the function is checked on floats alone.

**Counter steps.** `counterStep` in `linear-invariants.ts` computes the largest advance when every path moves in the same direction. Guard inference uses it to bound overshoot. Only a fixed advance can generate an exact step relation. The engine checks progress and the proposed bounds on every path.

**Exact array sums.** For a contract with a zero seed and a callback that just adds the next element, `reduce` in `lower-arrays.ts` sets the count to the array length. Loop inference substitutes the current index for that length. `Execution.prefix` gives the empty prefix its seed and relates each nonempty prefix to its predecessor using bigint or rounded float64 addition. The engine checks this relation as a candidate invariant for the loop. It assumes no associativity.

**Repeated attempts.** `solveAlone` can check one function more than once:

- `prove` checks guessed loop invariants like those a user wrote, drops the ones that fail and starts again, until a round drops none.
- An integer that may leave the safe range fails with an overflow. The function is then checked again with `float64` values, and its callers use that version.
- If a proof fails and depends on the length of a string or array, it is tried again with the limit that JavaScript engines put on lengths.

For `Array.from(s.matchAll(/a+/g), m => m[0].length)`, `mappedMatchLengths` checks the literal pattern and mapper and emits a `matchLengths` expression. The engine uses the same non-overlapping matches as a split. There is one fewer match than split parts. The first three matches have exact lengths from the regex decomposition. Later reads at the same index agree and give a positive length at most `s.length`. This approximation can leave a claim about later matches unproved.

**The text of an array.** `listText` lowers an array in a template or in `String(x)` to a `joined` expression. For strings this uses the model of `join`. For numbers, booleans and bigints it is an unknown text for each length and content, and empty for no elements. The source does not name the methods that JavaScript calls here. The expression is therefore marked `implicit`, and a function that has one is refused if other code may replace `join` or `toString`.

**Array callback proofs.** `callbackBody` in `lower-arrays.ts` sequences a comment calling a lemma as an unused binding. The engine evaluates the initializer as erased proof code. After checking the preconditions, it guards the lemma's guarantee with the path and preconditions and universally quantifies all enclosing array indices. This permits the fact to be used in a callback without leaking a free index. The usual purity checks still reject other calls that introduce assumptions.

**Weighted sums of code units.** In a function that multiplies two values, each `s.charCodeAt(i)` becomes a free function of the text and the index for the attempt that can only prove (`Execution.units`). A regular expression from `^` to `$` that the text passes gives the smallest and the largest value (`Execution.alphabets`). The rest is integer arithmetic.

**String operations.** `substr` uses the start position of `slice` and extracts a count of UTF-16 units. For literal replacement text without dollar substitutions, `replacementPattern` can turn a choice of single characters into a class. When a switch selects a literal template, `replaceTemplates` finds the first match of a fixed sequence of character sets in each branch. Longer choices and variable-width patterns use the general match constraints. `regex.ts` uses the case sets from refa for `i`. Its `sequence` lowers a pattern with a lookahead, an inner anchor or a backreference from the right, because an assertion restricts everything that follows it. A lookahead is the intersection with that language, or with the complement for `(?!...)`, and `$` is the intersection with the empty string. What follows a group with a backreference is copied for each text of the group. Such a pattern has only its language, which `test` needs, and no exact match. For case conversion the engine adds conditional equalities for a bounded set of non-ASCII literals using the verifier runtime's Unicode tables. `casedTest` moves a test with a regular expression from the converted text to its source: for every source if the expression has no letters and nothing outside ASCII, and otherwise for an ASCII source.

**Replacement with alternatives.** For `/^\s+|\s+$/g`, `endAlternatives` in `regex.ts` gives the two parts, and `replaceFirst` in `lower-strings.ts` replaces the match at the start and then that at the end of the rest. For other alternatives, `unknownText` in `strings.ts` makes the result an abstract function of the input, the pattern and the replacement. `replacedMatches` states the facts from `matchFacts`: the lengths of the shortest and longest match, and the units that a global search cannot leave.

**Text and numbers.** `stringOperation` projects an integer to one UTF-16 unit modulo 65536 for `String.fromCharCode`. For `decodeURIComponent`, the engine checks the exception path and models a normal return as a function that fixes strings without percent signs and never increases length. It supplies consequences of exact string operations to Z3. When `includes` finds a concatenation, the same string contains each of its parts. The engine keeps the full match test, since the parts alone can occur out of order. Removing trailing space from a prefix preserves a prefix. A literal replacement can only reintroduce an absent code unit through its replacement text.

For a safe integer and a literal radix from 2 to 36, `radixText` uses integer division and remainder to form each digit. The solver receives the corresponding digit count and a function that gives the integer of the text, so different integers have different texts. `sameText` compares such a text with a literal by the integer that the literal writes. For a claim about two such texts, `radixSamples` finds up to four pairs of different integers with equal texts, also after a literal of the function, and `answer.ts` tries them before the long search. For an uppercased concatenation of ASCII literals and digits, `upperDigits` prints uppercase digits directly. A radix of 10 uses decimal conversion. For a binary64 value that is not a safe integer, `Execution.radixText` gives NaN, the infinities and the sign as text, and takes the digits from an abstract function of the magnitude that is never empty. The integer digits are expensive, so they are built only for a value that the program tests with `Number.isSafeInteger`. For another value, `formatFacts` states the texts of the integers that the program compares it with.

For a global replacement with a delimited capture, `capturePattern` checks that neither delimiter can appear in the captured run. `replaceCapture` returns the input when there is no match. A match covering the input uniquely determines the capture and the result. Other matches produce an abstract result, independent of the model for callbacks that preserve the whole match.

`parsedBigint` obliges the text of `BigInt(text)` to match the grammar of the language. Decimal digits, also after a minus sign, have the value that SMT-LIB reads from them. Another text has the value of an abstract function, which is known for the literals of the function.

For an explicit `String(x)` of a binary64 value the engine selects exact decimal digits for safe integers and a nonempty function of the input otherwise. When `endsWith` tests a single decimal digit at the end of an integer string, `stringOperation` compares it to the magnitude modulo ten. For `parseInt` in radix ten or sixteen, `Execution.external` relates the result to up to eight digit strings per radix from the function. The digits must represent a safe integer, and both the text and the radix must match. For `Number(text)` and `parseInt` in radix ten, `digitsOf` keeps the integer that SMT-LIB reads from a text of 1 to 15 decimal digits. `compareDigits` uses it for a comparison with another whole number, which spares the solver the conversion to a float64. These facts, and that only a text with a minus sign gives a negative number, are left out at first. `solveAlone` adds them in a second attempt if the proof fails without them.

For `startsWith` and `endsWith`, the engine can use the count of a repeated literal at the corresponding end of a concatenation. Enough copies prove the test immediately. With fewer copies, the solver checks the whole concatenation because the next piece may complete the prefix or suffix.

For an implication whose guard fixes a string to a literal, `specializeText` substitutes that value into the consequent. For a short disjunction it does this separately under each alternative and keeps all the guards. The solver can then simplify a lookup and its fallback before reasoning about replacements. A consequent that does not compare the string with a literal stays as it is, because the value would decide nothing there.

The solver does not connect a suffix with the slice of the same length. For a string variable and a suffix that is not a literal, `endsWith` is therefore that slice compared with the suffix.

## 5. Ask Z3

`Execution.build` returns a `Problem`: the assumptions and queries in order, with what is needed to explain a failure. `Answering.check` in [answer.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/answer.ts) sends the queries in that order and stops at the first one that fails, so each function produces at most one solver diagnostic per run.

| Answer to a violation | Meaning                                                             |
| --------------------- | ------------------------------------------------------------------- |
| `unsat`               | No permitted input causes it, within the model                      |
| `sat`                 | The model is a counterexample. `display` prints its values          |
| `unknown`             | The check fails with `Inconclusive solver result`, never as a proof |

**States that may be impossible.** `Problem.vague` lists where the engine knows too little about a value to trust a model, such as the rows of a slice loop with a float64 stride (`chunks` in `engine.ts`). If a model is in such a state, the query is tried again without these states. Without another model, the answer is inconclusive.

**Limits.** Each attempt has a deterministic resource limit from [solver-limits.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/solver-limits.ts) and a backstop on processor time. The message says which one was reached. If Z3 runs out of memory, the function is inconclusive, and the engine discards the Z3 module and checks the remaining functions in a new one.

**Retries.** Some queries are tried in several forms. A form with extra restrictions, such as sample inputs, short arrays or an array of the numbers 1, 2 and 1, can find a counterexample but cannot establish a proof. A form with fewer facts can establish a proof but cannot find a counterexample.

**Easier forms.** Z3 turns a float64 into bits and each operation on it into a circuit, which can take millions of steps for a simple claim. So a query about floats gets 30,000 steps at first. If that gives no answer, [restate.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/restate.ts) supplies other forms. The first four have small limits.

1. Simple values, such as 1 or 0, for the float64 inputs, the integers that become a float64 and the strings. With unit numeric inputs the solver also tries leaving the strings free, so a union tag can select a case. -0 comes early in the list if a formula compares with -0 or divides a constant by a value. These can only find a counterexample or an input for the preconditions.
2. An unknown value for each term that is calculated from a float. This can only establish a proof, for a goal that does not depend on the floats.
3. The same claims in terms that Z3 decides without a circuit. Comparisons of converted integers become comparisons of integers, the comparison of a safe float64 with a literal needs no conversion to an integer, `a - b >= 0` becomes `a >= b` with the cases for NaN and infinity, a square root is negative for no input, and `1 / x === -Infinity` says that x is negative or -0 and at least -2^-1024.
4. If only the order of the float64 values is left, an integer for each value: its place in that order. The values of a model are then tried on the original query.
5. For a query that is only about float64 values and bits, a new solver translates the whole query once. This attempt gets the same step limit as the main query. For example, bounding a duration multiplied by a scale can take over eight million steps in isolation. If the easier form of item 3 has only float64 values, bits and calls of unknown functions, such as `x ** 2`, an unknown value replaces each call. That form gets a smaller limit and can only establish a proof.

If an unknown function such as `Math.atan2` gets a square root, the easier forms come before the first 30,000 steps, because the circuits can use all the memory of Z3 without taking many steps.

Only then does the main query get all its steps, in a solver that has seen none of these forms. Like the rest of the encoding, the rules in `restate.ts` are trusted. Its tests compare each rule with the values that Z3 calculates for the original formula. `--require-certificates` does not use them.

A strict comparison of `Math.floor(x)` above `x` is false even for NaN. When a path bounds a nonnegative input by a promoted safe integer, the engine can prove that its floor is a safe integer between zero and that bound. The easier query replaces the conversion, its safety check and the comparison by free constants and keeps this implication. The exact query remains available for other cases. For a normalized input multiplied by a literal integer, the floor also has its exact value at up to eight literal factors from equality tests.

For a sum returned on a path that requires an input to be zero, `specializeZero` tries both signs of zero. Multiplication by zero keeps the sign of the product and produces NaN for a nonfinite factor. Adding that product to another zero gives a negative zero only when both are negative.

For an integer bound `k` with `|k| < 2^52`, `roundedComparison` in `float64.ts` compares the input of `Math.round` directly to an exact half-integer. For example, `Math.round(x) < 60` becomes `x < 59.5`. Ties go toward positive infinity, and either comparison is false for `NaN`. Other bounds keep the full floating-point operation.

**Arrays of a known length.** A rule for all digits of a number with 11 digits is only 11 facts. While Z3 looks for these, sums and remainders of the digits can take all the steps. So if the main solver gives no answer to a query with such a rule and a constant length, [known-lengths.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/known-lengths.ts) writes the facts out, gives each element a name and settles each comparison that the ranges of the integers decide. A remainder in a sum under the same remainder also goes. A context of its own then gets up to 250,000 steps for this form. It can establish a proof, and the rules in it are trusted. It gives no counterexamples. A query that asks for an input that satisfies it gets up to a million steps. The values found count only if the original formulas are true for them, which needs no search.

**Rounded results by their order.** Before the fifth form, a separate proof attempt keeps the integer places of form 4 and replaces each other operation by a fresh function of its operands (`ordered` with `abstract` in `restate.ts`). Equal operands in the same order give the same result, with distinct places for the two zeros. For a sum, difference, product, quotient or square root that rounds to nearest, [rounding-facts.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/rounding-facts.ts) adds facts that hold for every pair of operands:

- when the result is NaN
- its sign, also for a product that underflows to 0
- bounds that follow because rounding is monotone. A factor of size at most 1 does not increase the size of the other factor, and `x / y` is at most 1 if the size of `x` is at most that of `y`.
- `Math.sqrt(x * x + y * y)` is at least the size of `x` if the sum is at least the rounded `x * x` and that size is at least 2^-511. The square of a smaller number can underflow, and then the root can be below `x`.

Comparisons with literals that hold for the whole query also give a range for each operand. Interval arithmetic with the corners of these ranges, as in `binary64-range.ts`, bounds the results, such as a polynomial of an input from 0 to 1. If the ranges leave only one case of an implication or an `||`, that case counts too, such as the limits of `Math.cos(x)` for an `x` that is finite. A converted safe integer keeps its order relative to the others. What a quantifier says about its own variable gets no such facts.

An array of float64 values with a changed element, or one that a condition chooses, becomes the array of the places with the same change or choice. So a read next to a changed element, such as `xs[0]` after `xs.push(a + b * i)`, depends only on the integers of the indexes.

The actual calculation is one of the possible functions, so an unsatisfiable query proves the goal. A part of the query without such a form is left out, which only adds models. This attempt never supplies a counterexample.

**Rounded results by their error.** If the order is not enough, `approximate` in [rounding-errors.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/rounding-errors.ts) states the query about real numbers, for a goal such as `t * a + (1 - t) * b <= 1001`. Each float64 value with a finite range, from the same intervals, becomes a real number in that range. For a sum, a difference, a product or a quotient by a literal, the result differs from the exact one by at most `m * 2 ** -53`, where `m` is the largest size in the range of the result, plus `2 ** -1075` for a product or a quotient that is subnormal. The exact product of two unknown factors is only known to lie between the four planes through the corners of their ranges. So everything stays linear, and Z3 adds up the errors. Equality of two zeros says nothing about their signs. Every other term about a float64 gets an unknown value, so this attempt can only prove too. It also gets the facts that the engine keeps for a relaxed term, such as the limits of `2 ** x`.

Both attempts run on a copy of the facts in a Z3 context of their own (`contexts.aside` in `engine.ts`). Each new term changes which way Z3 goes in later searches of the same context, and an attempt that proves nothing must not cost the proof that follows.

A test of a calculated float64 for zero is first tried on its operands (`zeroTest` in [float64.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/float64.ts)). For example, a sum of squares is zero if each squared value is, and `x - y` is zero exactly if `x` is finite and `x === y`. Whether another product underflows to zero stays open there, so this form alone can only establish a proof. The inputs of its model are then tried on the original query. Like the rest of the encoding, these rules are trusted. `--require-certificates` does not use them.

A comparison in the body of a loop can use the same integer approximation of a floating limit as the loop condition. The engine tries this form early for a counter that can trigger a return inside the loop.

A quotient of safe integers with a nonzero divisor rounds to an integer exactly when the remainder is zero. Otherwise the distance to any integer is at least the reciprocal of the divisor’s magnitude, greater than the binary64 rounding error. The engine uses this test when converting the quotient to an integer and keeps the sign of zero. For `~~`, or as the left operand of another 32-bit operator, it truncates the quotient toward zero and wraps to 32 bits. A zero divisor gives a nonfinite quotient, which these operators map to zero.

A rounded float64 is a whole number, an infinity or NaN, and so are sums, differences and products of such values (`FloatTerm.integral`). In the attempt that can only prove, `Number.isInteger` of a sum of a few rounded values and literals then asks only whether it is finite, and `sizeFacts` in `float64.ts` bounds the rounded quotients in it. In the same attempt, `quotientOrder` gives the sign of `a / k - b / k` for a constant `k` from the order of `a` and `b`.

A safe integer plus a quotient equals the original integer under `===` if the dividend is zero and the divisor is a finite nonzero literal. `unchangedInteger` in `float64.ts` tests the dividend and compares the two integers before promotion. This condition is sufficient. A nonzero fraction can also disappear in rounding. `Object.is` still needs the exact sum because adding zero can change its sign.

The test of an integer remainder by a positive literal against zero does not go through the sign of the remainder. Z3 then sees that a multiple of 400 is a multiple of 4 without the bits of a converted float64.

A goal of a function with a costly operation, such as a square root, is first tried with each predicate as an independent Boolean (`booleanContradiction` in [float64.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/float64.ts)). This does not expand the operations, so it can only establish a proof. It keeps comparisons of integers with literals and, in a goal with a quotient of two integers, whether integers are equal. Such a quotient is 0 there if the dividend is, 1 if the two are equal and not 0, and unknown otherwise. If this attempt fails, the engine looks for a counterexample with each integer argument set to 1, where such a quotient needs no rounding.

When dividing by a promoted integer, the relaxed query can also use the fact that either signed zero divided by a nonzero number is zero. A direct promotion uses the original integer only within its exact range. Other conversions test the binary64 divisor itself.

For extrema and conditional values, `unitBounds` in `float64.ts` keeps a constant upper bound that applies when the result is not NaN. A minimum needs one bounded operand. A maximum or a choice needs a bound on every alternative. For a positive finite constant `d`, binary64 division is monotone and maps `0` and `d` exactly to `0` and `1`. The engine can therefore keep each bound of a normalized interval without expanding the division. In particular the easier query uses `x <= d` to conclude `x / d <= 1` for a finite constant divisor of at least one. It still checks for NaN and uses the rounded quotient for value comparisons.

A contract such as `result === xs.length` or `result === (x < 0 ? -x : x)`, with an integer for `x`, says that the result of a call is an integer. So does `result === a * 256 + b` for integers `a` and `b` if the requirements of the function, such as the type `uint8`, limit each step to a safe integer, because then no step is rounded. A sum of two known integers rounds only once, also if a power of two multiplies one, as in `x * 256 + a`. So the engine compares it with a safe integer as the exact sum (`Sum` in `float64.ts`). A call can also return its `number` argument unchanged on some paths, as `implies(low <= x && x <= high, result === x)` says. If the argument is a known integer, `sameInteger` in the engine keeps that integer for those paths, also through a sum with another integer. `Problem.rounded` lists what the bits of the float64 say on the other paths. A query about such a value is first tried on integers alone: each entry of `rounded` becomes a free constant, and every other fact about a float64 is left out. This can only establish a proof.

A floating-point remainder is exact where the encoding is small: for literal powers of two, and for dividends below twice the divisor. For other inputs it is an uninterpreted function of the operands, cut to the range that every remainder has. `x ** 2` is an uninterpreted function too, except for the inputs that ECMAScript fixes. A proof then holds for every such function, and so for the real one, while a counterexample can be abstract. The bounds of a remainder, and of its sum with a literal, are first used in place of the rounded subtraction and addition.

**Sample inputs.** `numeric-samples` evaluates supported expressions on candidate numbers. If the solver gives up on a postcondition, `boundedSamples` runs the lowered statements of the body, without loops and calls, on 16,384 rows of numbers. `numbersWithin` in `generated-inputs` draws them inside the comparisons of the preconditions, also between parameters, and in half of the rows one number is at a limit. `vsc test` uses the same generator. The first violation at each `return` is a candidate. `record-samples` builds short arrays with one column per numeric field and picks indices from the generated length. It checks the preconditions before sending the candidate to `answer`. Z3 must still satisfy the original counterexample query with the candidate fixed. The checker never imports the user's module to try these inputs. The check that some input satisfies the preconditions tries 1 for each number first. It can also set the calls of a function without an exact model, such as `Math.tan`, to 1, because the solver may choose their value.

## 6. Report or compile

The failing formula has the location of the `ensures` expression in the rewritten text, on the function's line. `checkProgram` passes it through `original`, giving `clamp.js:7:22` and `[inRange]`. [cli-shared.ts](https://github.com/bhouston/verifyscript/blob/main/packages/cli/src/cli-shared.ts) prints the report and sets the exit code to 1.

For `vsc replay`, `pipeline` requests concrete inputs. While Z3's model is still available, `replay-arrays` reads the field values and identities for supported arrays. `regression` finds the export, prepares the preconditions and the failed clause, and for an isolated check reads the original file, because the projection has no CommonJS exports. `method-replay` makes the objects for an isolated method and prints its clauses. `replay` runs them against a trusted export in a child process. After a confirmed failure, `replay-shrink` proposes smaller inputs. Each attempt must pass the preconditions and fail the same clause in a fresh child. A timeout stops the search. The original diagnostic stays in the report.

The [property testing helpers](../comparisons/fast-check.md) run trusted callbacks in the caller's process. Input generators, model commands and scheduled promises can demonstrate a failing case. They never contribute a proof to `analyze`.

For [`vsc export-lean`](../cli-guide.md#export-a-lean-proof), `generateLeanProof` in `lean.ts` passes a snapshot of one source file to `analyze`. When the check succeeds, the `verifiedFunctions` collector reads the checked functions from each group's signatures. The exporter translates the supported intermediate expressions, returning branches and contract clauses into Lean. It evaluates the preconditions on an entry witness while translating them. Lean checks the witness and proves the theorem with `omega` when you run the generated file. This path shares the JavaScript front end with ordinary verification. Lean checks the translated definitions independently of Z3, but it cannot catch a translation error or a stale copy of a package.

For `vsc build`, `analyze` continues only if there are no diagnostics:

- `emit` in [emit.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/emit.ts) erases contracts and proof-only code from the `.vts` module and prints JavaScript and declarations.
- [contract-docs.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/contract-docs.ts) prints each contract as JSDoc tags for both outputs.
- With `--checked-exports`, `guardExports` in [guards.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/guards.ts) adds runtime checks on exported functions. It prints them from the lowered contract, so they have the meaning that was proved. It also takes `.ts` and `.js` modules, which `emitSources` compiles from the text that the user wrote. Its JavaScript transform removes a module-local lemma only when no identifier outside its proof names it or refers to `eval`. This keeps exports and possible runtime references intact.

## Methods and classes

**Arrays that a constructor keeps.** `keptIn` in `method-lowering.ts` finds an array parameter that a constructor only stores in a field. It becomes a boolean input that nothing reads, and the store changes no heap field. `keptArgument` refuses an array that another name could change. At the end, `lowerWith` refuses the check if any other code uses such a field.

**Accessor contracts.** `lowerMethod` checks static getters and setters without a receiver and rejects `this` and `super` there. A checked instance getter can return early after a comparison of plain fields, constants and literals. Executable reads of that getter rely on its separately checked contract, including the proof of each return path.

**Class members.** `methods.ts` checks whether a declaration or a write can replace a method. For the built-ins that a method uses, `lower` in `frontend.ts` collects the names that other code may replace (`replacedNames`). It refuses the functions that use one, and `method-lowering.ts` refuses the methods. A name that only constructors and initializers write to `this` counts for functions alone. A literal `Symbol.for` key cannot equal a string name, and a computed assignment on a constant bound to a fresh object literal cannot replace a static method. `staticValue` in `patches.ts` gives the literal of a static field, if no code in the program can change it. `staticStore` in `outside-stores.ts` looks for such code with the search that `@invariant` uses, in the checked methods too. In a static method, `this` can be a subclass, so `staticChange` also refuses a field or method that a subclass declares again. A constructor may return a parameter that is an instance of the class (`returnsGiven` in `patches.ts`). Then each object still comes from a run of the constructor that sets the fields, but a new expression can give an object that exists already, so `creator` refuses it. Before using an undeclared field as a number, the checker rejects stores that read a property from an explicitly `any` or `unknown` parameter or variable.

**Methods.** `project` in `isolated.ts` gives each method to `lowerMethod` in [method-lowering.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/method-lowering.ts). That passes it to the same `lowerBody` as a function and lowers only the forms that use objects itself: `this`, fields, references and method calls. [heap.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/heap.ts) holds the fields in the engine. The elements of typed arrays are one field for each kind, with a key made of the hidden start of the array and the index, because two arrays can share a buffer. After a write to one kind, the engine forgets the elements of all other kinds. The elements of an array that a function changes are a field with the array and the index as its key. `reverse` and `splice` become a `write` with `moved`: a later read of an element that moved is a read of its old index. If anything in the method is unsupported, the method gets a diagnostic and no proof.

At a call to a synchronous method with a rest parameter, `call` lowers the fixed arguments first and packs the remaining scalar arguments as `elements` or, for a spread, with `joined`. `lowerCallable` gives the method one array input for that sequence. Override checks reject rest parameters because a subclass could pack the arguments differently.

The program of the run does not exist yet at that point, so [method-source.ts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/method-source.ts) makes one for each file, with the contracts as calls in the bodies and without the imports of the file. Nobody reports its type errors, so a type from its checker may select a form but never prove anything. An error that says that a stored value does not fit its field rejects the methods that read the field.

For a class field with a numeric inline record type, `checkRecordRange` in `methods.ts` checks the literal initializers and possible stores to each narrow numeric property before the method can rely on its range. The check uses property names across files because a plain record may have aliases.

When a class has numeric constructor properties, `untrusted.ts` can isolate checked getters and methods from conflicting declarations behind unrelated fields. It checks every contracted member's body and postconditions. A rectangle method can return a fresh record of numeric literals and direct property reads. The engine evaluates fields in declaration order, so `recordValues` permits numeric literals to move past reads while preserving the relative order of other initializers.

The class lookup in `methods.ts` stops at the global `Error` and `EventTarget` constructors. It assumes they preserve the receiver, excludes collisions with their instance members and supplies no facts about inherited fields.

Locations of methods carry a marked file name (`methodFile` in `extensions.ts`), because the text at those positions is the original and not the projection. [Objects in the intermediate representation](https://github.com/bhouston/verifyscript/blob/main/docs/design/object-ir.md) explains how objects are modeled.

**Checked frames (experimental).** By default the checker expands ordinary method bodies. With `checkedFrames`, `frameLeaf` in `method-lowering.ts` can select a direct call statement in an instance method. The target must be a synchronous, non-overridden method with an `@ensures` clause. It can be in the same file or, in isolated JavaScript, in another explicit verification input. If the user supplies only the caller, the checker expands the imported body. A receiver or argument may be one direct data field of `this` or a parameter. The checker resolves that field before choosing a summary. It keeps the actual references so two fields can point to the same object. It can return void or end with `return this` if its contract proves `result === this` and the caller discards the result. Calls, branches, accessors in the body, trusted methods and default arguments stay on the existing paths.

For straight-line assignments to direct scalar data fields, the checker can infer a missing `@reads` or `@writes` list. Each field belongs to the receiver or a parameter of a resolved class. The checker collects reads from right-hand sides and every assignment target, even if a later assignment restores its value. An explicit list remains the upper bound for that effect. The `onCheckedFrame` callback reports a selection during lowering, before proof.

The target still needs its own body proof including `checkAccess`. That lowering independently records the paths it accesses in `Fn.fieldEffects`. The engine rejects a direct summary if those effects are unavailable or if `Fn.callFrame` omits any read or write. Dynamic dispatch still requires explicit writes. For an imported target, `connectedFiles` groups the files using the method’s proof dependencies. The caller records the dependency in `Fn.relies`, so an unverified target blocks the caller even during proof reuse. The session key includes the option. The separate `strictStores` check still runs when enabled.

At the call, the checker checks preconditions and takes a snapshot for `old`. The existing `contractEffects` and `applyMethodEffects` path applies each possible write through `Heap.write`, checks preservation obligations and constrains the resulting heap with the proved postconditions. Aliases see those writes. A weak postcondition can lose a proof. For example, `this.x >= 0` admits positive values even when the implementation always sets zero. An abstract counterexample for a caller expecting zero can therefore be spurious. Rerun with expansion before treating it as a concrete bug.

**Exact frame values.** A checked write normally gets a fresh value. For a frame that only writes receiver fields and has no preconditions, a proved `Object.is(this.x, old(rhs.x))` or `Object.is(this.x, n)` can supply the value directly. The first form reads the same field from the call’s entry heap. The second takes a float64 input. Both preserve signed zero and NaN. An equality using `===` cannot tell the zeros apart and does not qualify.

Grouping files for a call can introduce nullable parameters in unrelated methods. In a group with checked frames, `notNull` can omit a redundant query when the exact non-null expression is already an unconditional assumption in the current query stream. It keeps checks that require a path condition, and disables this optimization for evidence and inside quantifiers.

**Lemma calls in methods.** `method-lowering.ts` records the name and argument sorts of each lemma use. `checkGroup` in `pipeline.ts` links it to a proof in the same file and rejects mismatched arguments and dependencies on other functions. The class pass checks the original lemma body and measure again with its caller. The ordinary pass reports the lemma once. Isolated callers share the projected lemma directly.

**Calls of functions in TypeScript methods.** The JavaScript form of a class has no functions of the program, so `linkedCall` in `method-lowering.ts` asks `linkedFunctions` in `pipeline.ts` for the signature from the ordinary pass. It gives only a verified function whose result is a scalar and whose inputs are scalars, and arrays of scalars and objects with scalar fields that it only reads, with every function that its proof needs. For an object, `linkedCall` reads each field at the call. `checkGroup` adds them to the functions of the class pass with the mark `linked`. The engine proves them again there, so that a method never relies on a loop guess or a string limit that its own run has not established, and leaves them out of the report.

**Primitive types in JSDoc.** In `records.ts`, `members` skips record lookup when TypeScript gives a JSDoc type reference a primitive number, string or boolean type. The symbol of `Number` alone could lead to the boxed interface even when the annotation means `number`.

**Setter inputs.** In `method-lowering.ts`, `annotated` first looks for the parameter's own annotation. If missing, it accepts a primitive `@type` on the setter as an input assumption unless that excludes values of an inferred getter type. A checked assignment to the setter has to satisfy that input type.

**Non-null JSDoc primitives.** `declaredType` in `method-lowering.ts` treats `!string`, `!number`, `!boolean` and `!bigint` as the corresponding primitive in a method signature. It keeps the checks for nullable types and unions.

**Classes in ordinary modules** take a second pass. The first pass skips them. Then `analyze` calls `checkClasses`, which runs the same stages with isolated checking on the files that contain contract classes. `classInputs` chooses those files, and `classesAsJavaScript` converts TypeScript classes to JavaScript with JSDoc types. `checkClasses` maps the results back to the TypeScript source.

## Where a mistake can cause a false proof

VerifyScript has no verified backend and no proof that its translation is correct. A bug in any of these can produce a wrong "verified":

- **Translation to formulas.** The TypeScript parser and type checker, the contract syntax, the lowering of functions and methods, and the engine, including its models of numbers, strings, regular expressions and arrays. The validator finds malformed output of the lowering, but not a well-formed translation with the wrong meaning.
- **Checks of other code.** The modules that look for code that could break a contract from outside, such as a replaced method or a wrong value in a field.
- **Z3.** With `--require-certificates`, [certificates.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/certificates.ts) also checks a certificate in integer arithmetic for each `unsat` answer and rejects the function if there is none. The translation, the certificate checker and `sat` answers remain trusted.
- **External contracts.** The verifier assumes that contract packs and the contracts in package declarations describe the real library. For a parse or decoder, it assumes the installed library enforces the rules read by its schema provider.
- **Proof reuse.** A verification session trusts the comparison in [incremental.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/incremental.ts) when it reuses a result.
- **Output and runtime.** For `vsc export-lean`, the translation from the checked function and its contract to Lean. For `vsc build`, the emitter, the TypeScript printer and transpiler, and any generated guards. In every mode, the JavaScript engine that runs the code.
- **Callers.** Unchecked code must pass values that meet the declared types and preconditions.

These can be wrong without making a false proof: guessed loop invariants, which the engine must prove, suggested properties, which the verifier checks, and the display of counterexamples.

For what this means to a user, see [what you still have to trust](../verification.md#what-you-still-have-to-trust).

### Retrying abstract method failures

With checked frames enabled, plain `verify` and incremental verification in `verify.ts` retry the entire input once with expansion if a summary was selected and every diagnostic is an abstract postcondition failure. The retry uses the same store audit and solver limits and a fresh proof cache. The final report, counts and summaries come from one pass. Summary and progress callbacks wait for the decision. Query callbacks include work from both attempts, and `onFrameRetry` signals the second pass. Specialized collectors such as evidence, certificates, tests and clause coverage retain their single pass and can still report abstract failures.

### JavaScript bindings and isolated checks

In isolated checks, `MethodSources.auditInputs` includes the original roots and the skipped files in `otherFiles`. The method checker scans both for subclasses that may override a call target before choosing expansion or a checked summary. Only the roots belong to `MethodSources.inputs`, so the audit does not request proofs for skipped files.

The scan for ignored tags skips a detached line comment with `@requires` followed by a dependency name, a comma and prose that fails to parse as an expression. A direct write to a module object keeps its values unknown. The diagnostic explains how to move the state into a parameter for a postcondition.

`boundExpressions` in `jsdoc.ts` gives a top-level function expression the same contract handling as an arrow when it uses neither the receiver, the arguments object nor its private name. For a JavaScript default export of an arrow, the pass binds the arrow to an unused local name and appends its default export. The rewrite preserves the positions of the contract and body. It checks stability and declaration order before treating a module `var` as a lexical binding.

`constants` in `isolated.ts` inspects the original file for references to private regular expressions. It copies a stateless literal only when every use is a test (`onlyTested` in `constant-tables.ts`): a call of its `test` method, or a choice of a pattern or a local `const` with only such uses. `tableProblem` applies the same rule to a table with regular expressions, because `Object.freeze` does not protect them. The lowering gives each pattern of a choice a number (`choice` in `lower-strings.ts`), so the condition or the key is evaluated once, before the text. Constants with numbers, texts or booleans keep their initializers, unless a JSDoc type says more than `number`, `string` or `boolean`. A constant alias for `Array.isArray` keeps its initializer so the checker can resolve the platform binding. `namedWrites` keeps assignments to shadowing locals in `bindings` for field type checks. Only assignments that could affect the outer declaration enter `moduleBindings` for function stability checks. A constant that calls `Math` functions keeps its initializer too, so that `closed` in `module-scope.ts` decides whether JavaScript fixes the value. A constant bound with `var` must pass `varProblem`, which works from syntax there because a projection has no type checker, and in a file without `import` or `export`, `scriptWrite` refuses a write to a property of its name on any object, a write under an unknown name to an object that `mayBeGlobal` finds, and a function declaration of its name in a block (Annex B of ECMAScript). `moduleNumber` in `methods.ts` applies `varProblem` to an imported `var`. It gives the text of a closed number, or of a string or boolean literal. A name in a type counts only if its value is a number. `reserved` in `methods.ts` refuses a `$` in the names of members and of the function itself, the names that a projection adds, and escapes in names. A local or a parameter may have a `$`, because it is resolved by symbol.

An isolated function that calls an imported helper has two paths. `lowerMethod` reads it as a method and runs the body of the helper, which can say more than its contract. If that path refuses the form of the function, as for an array or a function parameter, the projection keeps the call and imports the helper. The function checker then uses the contract of the helper, or its body if it has no contract. The form of the code alone decides between the paths: a proof that fails is not tried again on the other one.

Before the projection, `namedNamespaces` in `module-scope.ts` rewrites a member of a namespace import, as in `m.f(x)` after `import * as m`, to a named import `m_f`. The name has the same length, so positions stay the same, and messages show the written name. `Methods.read` does the same for the files of helpers. A member whose new name occurs elsewhere in the file is left alone, and is then refused.

A function with `@trusted` keeps its signature and contract in the projection and loses its body. If its signature names a class, `lowerMethod` reads the contract instead, because a projection has no class. `keepsArguments` first looks for changes of an argument in the original body.

For such a call, `contractImport` finds the declaration of the helper behind any export, and `MethodSources.want` asks the projection of its file for it. That projection exports it as `verifyscript$name`, also if it has no contract, and leaves out the rest of a file that no input names. `rewriteProgram` projects a file again if another one asks for more of its functions later, and `MethodSources.refuse` drops the imports of a file whose projection fails as a whole. If a file cannot give the function, only the callers are unverified.

The projection has only the functions, with the comments in front of them. `lostTypes` in `isolated.ts` adds each `@typedef` or `@callback` comment that these functions name and that stands in front of another statement or at the end of the file. It leaves out a type that needs an import, a class or an unknown name, which is always an error in a projection.

A type error in a projection stops only the functions that it belongs to and their callers. `ownersOf` in `pipeline.ts` finds them. For an error in a `@typedef` or `@callback`, these are the functions that name the type, also through another such type. An error that belongs to no function stops the whole file.

For a lemma used only in comments, the projection keeps a named import from a relative JavaScript file if `MethodSources.lemmaExports` finds its declaration. The import connects the projected files for checking. The imported proof must succeed, and each use must meet the lemma's preconditions.

For a direct throw of an imported error, `Methods.importedError` checks the original module for a stable, empty subclass of the global `Error`. The projection keeps that class under its imported name. The ordinary throw checker still checks the message and constructor.

An isolated function that writes to an object parameter without a class takes the ordinary path through `ObjectWrites`. No class is known there, so `keepClasses` in `isolated.ts` first refuses writes to a field that a class invariant of the run reads, or that a class of the run declares with a narrower type (`narrowerField` in `methods.ts`). A function with a class parameter, and its callers, go to `lowerMethod`, which checks the invariants itself and calls `narrowerField` for each write to an object without a class.

A caller runs the body of a function that changes an object, through an `expanded` copy. For a function that can call itself, that would never end, so `ObjectWrites` marks the copy as `recursive`. A call of it then checks `@requires` and the measure, gives a new value to every field that the body or its callees write, in all objects, and assumes `@ensures`. The copy names the function in `relies`, so both are in one call group and a caller is verified only if the function is.

For an isolated function with a string parameter, the default numeric policy uses integer lengths and positions alongside floating-point numbers. A function with a loop that has no `decreases` clause gets the same policy (`infersLoops` in `frontend.ts`), because only an integer can count its steps. An explicit numeric mode still takes precedence. A required record field read with `?.` follows the same path as a direct read. Nullable records keep their conditional access. Inline readonly scalar results declared with JSDoc use the same fresh object checks as other scalar records.

When projecting TypeScript classes, `classesAsJavaScript` substitutes a numeric default helper's single closed return expression. It checks the original binding and excludes reassigned, trusted, asynchronous and effectful helpers. Calls that omit the argument evaluate this expression, and the method's contract sees the resulting parameter value.

### Object identities in maps

For an empty local Map or Set, `newCollection` retains the numeric ranges of both the declaration and the constructor. `collectionUpdate` binds each argument once and checks each applicable numeric refinement on a write. Reads need no additional assumptions about stored entries.

`mergedLocal` in `lower-records.ts` lowers a `const` with an object spread to one constant for each scalar field, in the order of the members. A spread drops every earlier field that its type does not declare. Where an optional field reads as `undefined`, an unknown boolean decides whether it replaces the earlier value.

A Map parameter or field is an array of entries with the fields `key` and `value` (`mapShape`). A value that is an object has its fields below `value` (`valueShape`). `mapValue` in `lower-records.ts` gives `m.get(k)` the path to that object at the position of the key, behind an entry that can be missing.

`identityMaps` in `declared-sorts.ts` recognizes top-level object-to-object map parameters. `frontend.ts` represents the key and value arrays, the corresponding parameter types and the result with the same opaque sort. It excludes numbers, null and undefined, so SameValueZero on keys is reference equality. A missing entry still yields undefined. The ordinary Map lookup handles `get` and `has`. For weak maps these operations observe only keys held by the caller. The checker exposes no enumeration or size. A required readonly field is a function of the identity in `generic-fields.ts`, so equal identities give equal field values while equal fields imply nothing about identity.

### Inspecting selected call permissions

The experimental `onCheckedFrame` callback receives copies of the effective read and write lists in the callee's vocabulary, with a separate origin for each list. The CLI collects these events and `onFrameRetry` counts only for `check --json --study-metrics`. A selection occurs before proof, so always inspect the final verification report.
