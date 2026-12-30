# Objects in the intermediate representation

This is the design for [#422](https://github.com/bhouston/verifyscript/issues/422), which every method uses. The choices are listed [at the end](#decisions).

**In short:** lower methods from the syntax tree to an IR with object references, field reads and field writes. Let `Execution` in the engine keep one map per field name, as it already keeps locals, and give each entry value a scalar symbol. Do not use SMT arrays for fields.

## Problem

The engine executes functions symbolically, with branches, loops and calls, but a function has no objects. A separate rewriter that prints a method as a plain function would need its own alias model, branch merging and inlining, and its own subset of JavaScript. Both it and the engine would then be part of the trusted base.

## Additions to the IR

These are in [ir.ts](../../packages/ir/src/ir.ts). Only `method-lowering.ts` produces them.

```ts
type Sort = … | 'object'; // a reference or null

type Expr = …
  | { kind: 'null' }
  | { kind: 'field'; object: Expr; field: string; entry?: boolean } // entry: inside old(...)
  | { kind: 'sequence'; op: string; args: Expr[] }; // the contents of an array of records after an operation

type Stmt = …
  | { kind: 'write'; object: Expr; field: string; value: Expr };

interface HeapField {
  name: string;
  sort: Sort;
  refinement?: string; // such as uint8
  nullable?: boolean;
  class?: string; // the class of a reference, if it has invariants
  keys?: Sort; // the sort of the key, if the field has a value for every key
}

interface Fn {
  …
  heap?: HeapField[]; // the fields in use, shared by a method and its callees
  preserves?: { object: Expr; field: string; path: string }[]; // slots that no write may reach
  invariants?: { class: string; expr: Expr }[]; // over a variable named this, shared like the heap
  expanded?: boolean; // only a callee: run its body at each call, with no proof of its own
}
```

A method is an `Fn` whose first parameter is `this`. A call of a method is an ordinary `call` with the receiver as the first argument. `===` and `!==` compare references through the existing `binary` kind.

`new C(…)` is a `call` of the constructor too. Its first argument is `{ kind: 'new' }`, a new object without fields, and the `Fn` of the constructor has `constructs` and returns that object.

## Semantics

**Identity.** An object is a value of an uninterpreted Z3 sort, and `null` is one such value. Two references are the same object exactly when their terms are equal. Nothing is assumed distinct, so every alias between parameters, the receiver and the objects in their fields is possible by default. Equality is transitive in the solver, so no constraints for that are generated.

**Fields.** The state has one map per field name, from object to value. A field name has one sort and one declared type in the whole method, whichever class it belongs to. Two references of different declared classes can therefore alias, which allows for subclasses and duck typing and can only make a proof harder.

**Reads.** `x.f` reads the current map of `f` at the object `x`. Reading `x.f.g` reads the map of `g` at the object that `x.f` holds now. If `x.f` and `a` are the same object, then `x.f.g` and `a.g` are the same value. This is what [#410](https://github.com/bhouston/verifyscript/issues/410) needs, and it holds without comparing paths.

**Writes.** `x.f = v` makes a new map that answers `v` for `x` and asks the previous map for any other object. JavaScript evaluates the object before the value, and so does the lowering. If the value contains a call, the write applies to the state after the call. A write to a refined type such as `uint8` first asserts its domain.

**Branches.** Each arm starts from the same maps. After the `if`, a map reads both arms and selects. A `return` keeps the state of its own path, and each postcondition is checked once per return.

**Distinct references.** If `a !== b` holds on a path, a read there skips writes that go through the other reference. This comes from `@requires`, `if`, `?:`, `&&` and `||`. It is only a simplification, but the solver needs it: see [the measurements](#measurements).

**`old`.** `old(e)` evaluates `e` with every field read from the entry maps. A parameter in a postcondition always has its value at entry. `old(this.f).g` is the current `g` of the object that `f` held at entry, and `old(this.f.g)` is its `g` at entry. A `@snapshot` is a constant at the start of the body.

**Entry facts.** For each entry value that is read, the engine assumes what the declared type says: a non-nullable reference is not `null`, and a refined number is in its domain. It assumes this for entry values and for values that a loop forgets, never for values the method wrote.

**Loops.** A loop with an `invariant` is checked as in a function. Before an arbitrary iteration, the engine forgets each field that the loop can write, in every object. This includes writes in nested loops and in the bodies of called methods. The other fields keep their values. A forgotten field gets a new map, a total function like the entry map, and the invariant restores what the proof needs. An object-valued `let` that the loop assigns is forgotten too, and can then be `null`. A `break` leaves with its own maps, merged like a branch, and a `return` keeps the state of its path.

The type of a field holds at entry and after a loop forgets it, so each write must keep it. The lowering checks the domain of a number at every write. It compares only the class of a reference, so the engine checks that no write stores `null` in a field whose type excludes it, also in a called method. Other methods rely on that type at entry.

The annotations and the test of a loop run, unlike the contract. They can read fields, and those reads count as field assumptions. They cannot use `old`, because nothing declares it when the loop runs. A `const` before the loop keeps an entry value.

**Null.** Reading or writing a field of a reference that can be `null` is a proof obligation at that access. If no field in use is nullable there is nothing to prove.

A field declared as a number or another type that can be `null` or `undefined` has a hidden integer field `f.kind` beside it: 0 is `null`, 1 is `undefined` and any other value means that `f` holds a value. A comparison with `null` reads only the kind. A precondition `this.f === null` on a field without a type gives it a kind too. A branch behind `this.f !== null` then need not lower, and the solver proves that no path reaches it. Such a field cannot be a number in another method of the same proof.

**Fresh objects.** A reference is a word of 32 bits. The words of `null`, of every parameter and of every reference read from an entry map are below 2^31, whether they are read before or after the allocation, and the `k`th object that the method makes is 2^31 + `k`. So a fresh object differs from all of these and from every other fresh object, and the engine knows most of that without the solver. The constructor then runs as an expanded callee with the fresh object as `this`, after the initializers of the declared fields.

A fresh object has no fields yet, and the entry maps say nothing about it. Each map also says where an object has no value in it, and each read has the obligation that this is not the case. This covers a field that a constructor leaves out or reads too early, an object that escapes from its constructor, and `old(…)` of an object that was not there at entry. A loop keeps the fields that an object had before it. An object made in a loop is rejected, because after the loop nothing would say which fields it has.

**Private objects of the module.** A `@scratch` or `@fixed` constant is an object like a fresh one, but the method starts with it. `Fn.globals` lists these objects, and each is a variable in the method and its callees. An earlier call may have written its fields, so at entry it has none, and a read before a write is rejected like one of a fresh object. A `@fixed` object has the fields that its literals give in the entry maps.

Such an object differs from every other one only while the tag holds. `scratch.ts` checks the text of the file for the constant leaving it, and the engine has three obligations: no write stores the object in a field, the method does not return it, and no write reaches a `@fixed` object. That callers have no reference to it, and that no called code outside the verified methods keeps one, stays an assumption of the tag.

## How the frontend finds methods and types

[Methods](../../packages/core/src/methods.ts) stays the only source for classes, fields, accessors, overrides and call targets. It already refuses what would make a field or a call unpredictable. The direct path uses it as it is. The TypeScript checker cannot replace it: a method is lowered before the program of the run exists, and the annotated Three.js files do not type-check.

**Overridden methods.** An ordinary call runs the body of its target. If a subclass can have another method there, `Methods.overriding` lists the overrides, and the call goes to a function that only has the contract of the base method. The engine proves its `requires`, gives the fields in `@writes` unknown values and assumes its `ensures`, with `old(...)` in the state of the call. This function relies on the proof of the base method and on one more proof for each override (`Fn.relies`): the contract of the base method, with the subclass as the type of `this` and a call of the override as the body. `Fn.overrides` marks such a proof. It has no line of its own in a report, and an override is verified only if all of them hold. A proof that no call relies on is left out, because two contracts can each be true and still differ. A cycle through `relies` would let a proof assume itself, so it is refused.

Methods and functions share `lowerBody` in `frontend.ts`, with the `lower-*` modules it calls. [method-lowering.ts](../../packages/core/src/method-lowering.ts) describes the method to it, with `this` as the first parameter, and gives it an `ObjectForms`: the lowering of `this`, `null`, fields, array elements, assignments to them, references and method calls. `lowerBody` tries these forms first. Everything else, such as arithmetic, locals, `Math` and strings, is lowered as in a function.

`lowerBody` needs symbols, for example to tell a local from a global. [method-source.ts](../../packages/core/src/method-source.ts) makes a program for one file. Its text is the original with each contract inserted into the body of its method as calls, as `jsdoc.ts` does for functions, and a position map leads back to the original. Imports other than `@verifyscript/core` do not resolve, and type errors are not reported. So no rule relies on a type:

- The sorts of fields, parameters and results come from their annotations, and a type of the checker that is `any` has no sort.
- A class, a field or a call target comes only from `Methods`. A name that is not a known class is not the type of an object, because it could stand for a number.
- Conversions between sorts, the domains of numeric types and a path without a `return` are checked by the lowering and the engine.

A constant of the module with a closed initializer is lowered as in a function, and so is an imported number that `numericImport` finds.

A method that uses no object at all is an ordinary function without `this`. In a method that uses objects, loops, readonly arrays, local arrays, `Map` and `Set` work as in a function. A readonly array parameter can be the array of a field, so a method that has one cannot write an element or the length of an array. An array or collection cannot be passed to another method.

A loop without an `invariant` is unrolled if it has the form `for (let i = 0; i < n; i++)`, contains no `break` or `continue`, and runs 1 to 64 times. The bound is a literal, or a field for which a precondition states an upper limit, as in `@requires this.count <= 2`. With such a field, each iteration is an `if` around the next one, and the lowering asserts after the last one that the test is false. So a body that raises the bound fails. In a method with a Float64Array the test can also be `i !== n`, the counter can go down, and the bound can be a field or parameter whose value a precondition states, as in `@requires this.stride === 3`, or a `const` for it. There the lowering asserts that the test has the expected value before each iteration and after the last one. The counter is a literal in each iteration, and an assignment to it is rejected.

The first assignment to `let x;` declares the local if it is a statement of the same block. A read before it, or a first assignment in a nested block, is rejected.

In a method with a loop that is unsupported otherwise, integer literals are integers even if no numeric type is in use, so that a counter can start at `0`.

## Calls, invariants and permissions

**Calls** run the callee's body in the caller's state, as today. Its `@requires` is an obligation at the call, and its `@ensures` is not used. A summary would need a statement of what the callee leaves alone, and `@writes` does not say that for objects other than the ones it names.

The engine enforces this, whatever a frontend produces:

- A call of an `expanded` function always runs its body, even if it has postconditions. They are then obligations at the call, never assumptions.
- A call of a function that has a heap and is not expanded is rejected.
- An expanded function has no proof of its own and is not reported as verified. The other members of its call group are still checked. An expanded callback still owes its growth obligation.
- Recursion through an expanded function is rejected. Without `decreases` it is rejected before anything runs. With `decreases` the second call is rejected, because only a summary could stand for it. A function that changes an object without a method has such a summary: its contract, and a new value for each field that it writes.
- In a postcondition, each return has its own fields and locals, and a local never replaces a parameter or the result.

A function with a single `return`, such as `clamp`, is called in the same way. It has no receiver, and it can come from the same file or a relative import. It cannot call another function.

A getter that is a single `return` of an expression over fields is replaced by its expression, in code and in contracts. The expression must read a field on every path, because a read through `null` throws. An accessor with a contract is lowered like a method, and its reads through another object need a class that declares the field.

`@requires preservesState(this.notify)` states that a replacement of `notify` keeps every field, so the notification lowers to nothing. Each caller needs the same requirement, about its own receiver. With `writesOnly(this.notify, this.count)` it lowers to a `write` without a value, which gives `count` an unknown number. The type of the field must be `number` or `float64`, because nothing says that a replacement keeps a smaller domain.

An operand of `?:`, `&&` or `||` runs in a state of its own, and the engine merges it like an `if`. The engine evaluates the fallback of `map.get(key) ?? fallback` in the state of the read, so a method call in an operand of `??` is rejected.

**Invariants.** Assume the invariant of a class the first time an entry object of that class is read, and prove it again at each return, for every object that the method read, its contract included. `Fn.invariants` has the clauses of every class in use, over a variable named `this`. A clause is evaluated where the clauses before it hold, and for a nullable field where the value is not `null`.

- The assumption is always about the entry maps. An object that the method makes gets no assumption. Its invariants are proved when its constructor returns, and again at each return of the method.
- A constructor with a contract is checked as a method of its own, and outside isolated mode so is every constructor of a class with invariants. Its receiver is an object that is not there at entry, and the proof is the one that a call makes when the constructor returns. A constructor that cannot be lowered gets a diagnostic, and the methods of the class are still checked.
- The aliases come from the same maps. A write through a parameter of another class breaks the invariant of an object that is the same one.
- An object that only an invariant leads to is an entry object too, and its own invariant counts.
- A check is skipped if every field that the invariant reads still has its entry map.
- At a call, the invariants of the receiver and the arguments are proved before and after the body runs. Nothing is assumed there.
- The invariants are preconditions, so together with `@requires` they must be satisfiable, also with those of the objects that only the body reaches.
- An invariant that leads to an object of its own class is rejected, because each object would lead to another one.
- Only the invariants of the declared class count, not those of a base class or a derived class. An object whose invariant a write can break but that the method never reads stays an obligation of the caller.

In a method with a loop, the engine does not know every object that an iteration reached. So a write there to a field that an invariant reads must go through a parameter or `this`, or through a path of fields that the method never writes. Those objects are checked at the end.

**Permissions.** `@reads` and `@writes` restrict paths in the source text, so the frontend checks them while it lowers, with no solver. A path through a field that the method gives another object, or an element of a view in such a field, no longer names the object at entry, and some locals have no path, so an access through one is rejected. The fields that a constructor gives its own object need no permission. `@preserves` is about identity: `Fn.preserves` lists the slots, and each `write` to such a field, also in a callee, gets the obligation that its object is not the one that the path names when the method starts.

## Counterexamples

Objects have no printable value. The engine names each entry object by the first path that reached it, such as `this`, `a` or `third.f`, and each scalar as that name and the field: `third.f.v = 3`. Aliases print as `alias.this.a = true`. The names come from IR nodes, so there is no `$` to decode and nothing for a user's own `$` to collide with. `Execution.build` makes the objects and hands them over in `Problem.heap`, and `answer.ts` adds them to the values it shows.

An alias is printed only if it is true.

## Unsupported

The current limits stay: Proxies, dynamic property names, `delete`, `defineProperty`, prototypes changed after the class, accessors with effects, recursion without a measure, and calls whose target can be replaced.

These are rejected too: nullable parameters and results, a default that names another parameter in a call with other calls in its arguments, and a field in a quantifier or an array callback. A parameter with several classes, such as `Vector3|Vector4`, can be compared and used for fields that hold a number in each class, but it cannot be passed on or receive a call. The method is checked for objects that have these fields, so `v.w !== undefined` holds. One field name with two declared types in one method is rejected too. `new` needs a class with one constructor. The constructor of a class with a base class starts with `super(...)`.

Array elements are fields named by a constant index, which needs a length in `@requires`. The index is a literal, or a sum with a parameter whose value a precondition states, such as `array[offset + 1]` with `@requires offset === 0`. The index can also be the counter of an unrolled loop. Only a [Float64Array](#elements-of-a-float64array) has elements at a symbolic index.

An array of objects, `Array<Plane>`, has a reference in each of these fields. Any two of them can be the same object, and one can be a parameter or the value of another field. So a write through one element is visible through all the others, and only a precondition such as `a[0] !== a[1]` separates them. A method cannot store an element in such an array.

A field with a record type such as `{start:number,count:number}` holds an object with these fields. It can be the same object as any other. A method cannot give the field another value.

An array of records has no elements in the IR. [lower-sequences.ts](../../packages/core/src/lower-sequences.ts) gives such an array three fields: its `length`, an opaque value for its contents, and whether it is an ordinary dense array. An operation such as `push({ a, b })` is an uninterpreted function of the values and the contents before it. `appended` and `shifted` compare the contents with the same functions of the contents at entry, so they hold only if they hold for every meaning of the functions. A method can treat an array this way only if a precondition or an invariant declares it with `writableRanges` or `boundedSequence`. `this.items = []` makes a fresh object with the length 0 and stores it. No other expression can be the new value of an array field.

## Elements of a Float64Array

A field or parameter holds a Float64Array, or view, if its type or a clause such as `float64View` says so. [lower-views.ts](../../packages/core/src/lower-views.ts) lowers these clauses. The heap keeps three fields of a view. The name of a hidden field has a space, which no private field can have:

| Field         | Sort      | Meaning                                                                         |
| ------------- | --------- | ------------------------------------------------------------------------------- |
| `length`      | `number`  | A nonnegative safe integer. Nothing writes it                                   |
| `#view start` | `bigint`  | The address of the first element on one line of 64-bit cells. Nothing writes it |
| `#view cells` | `float64` | The elements. In the IR, a `field` or a `write` of it has an `index`            |

**One place for each address.** Two accesses of `#view cells` name the same place if `#view start` plus the index is equal, so views can share storage at any offset. Views of separate buffers have separate intervals on the line. An index outside `0 <= index < length` is an obligation of its own, which is why the address of a valid access is always inside its view.

**Fewer cases for the solver.** A read skips a write to the same view if the difference of the indices is a known number other than zero, and a write to a view that a condition separates from it. The difference uses the integers that preconditions compare with a literal, as in `this.stride === 3`. Everything else is a condition for the solver.

**Clauses.** `disjointFloat64` and `disjointStorage` say that two intervals do not overlap, `sharedFloat64` relates two starts, and `stridedFloat64` and `completeRow` compare unbounded integers, so they cannot overflow. `writesRow` and `unchangedRange` hold for every element. The proof uses one arbitrary index for each clause, a hidden field that nothing else reads. They also require that the path still leads to the view it led to at entry. `disjointFloat64` adds a guarantee of the same kind, but about the view that its first argument led to at entry. A call does not use the guarantee, because it runs the body. A loop with an invariant that writes a view forgets every element, so the invariant must state those of the input.

**Types from clauses.** A clause makes the paths in it views, and the parts of a layout or a value compared with an integer literal integers. The value of a field is trusted like a declared type. A caller must have the same view in its contract, or a declaration of the field.

A store rounds nothing, because every other element type is rejected. The view must be attached and must not be resized, which is an assumption.

## Maps in fields

A `Map`, `Set`, `WeakMap` or `WeakSet` in a field is an object. [lower-maps.ts](../../packages/core/src/lower-maps.ts) gives it hidden fields: `#map size`, `#has K` and `#value K V`, where K and V are the sorts of the key and the value. The last two have a value for each key, which is the `index` in the IR. Keys are normalized as `SameValueZero` does. Two accesses name the same place if the object and the key are equal, so aliases and calls need no rule of their own.

- `get(k) === v` is `#has K && #value K V === v`, and `set`, `add` and `delete` write `#map size` and the entry of the key. A write without a key changes the entries of all keys, as for `clear` and `new Map()`.
- Code that is not checked can give one map to fields with different types. So `clear` writes `#has` for every sort of key, and `set` forgets the value of the key in every other sort. The engine skips a write to a field that nothing reads.
- The heap knows one relation at entry: a map with a key has a size of at least 1. No other fact lists keys or values, and the types that would allow such a claim are rejected.
- A map cannot leave its field, and a `ReadonlyMap` parameter is a value and no object. So a method that uses a map in a field cannot have such a parameter.

## Soundness assumptions

- Declared types hold for arguments and for every object reachable from them at entry. Callers outside the checked code must respect them.
- Fields are ordinary data properties, and `Methods` finds the only possible target of each call.
- No other code runs during the method.
- Entry maps are total functions. A fact about an entry value can therefore be assumed on every path. The same holds for the maps that a loop makes. The values that an entry map gives for a fresh object mean nothing, so no read may use one.
- A value read with the knowledge that two references differ is used only where they do. `Heap.within` is the single place that enters such a scope, and a mistake there could produce a false proof.
- Maps are cached by the number of a Z3 term. Z3 reuses the number of a term that nobody holds, so the heap keeps every such term.

The tests compare 40 random programs with execution on every heap of four objects, and a program must verify exactly when it holds. They include nested references, branches, early returns and preconditions. A longer run with 700 programs found no difference.

## Measurements

The unit is Z3's resource count, which does not depend on the load of the machine unless a query times out. Each method has its own process and only its own contract. The Three.js files are from the pinned [study branch](https://github.com/bhouston/three.js/pull/447).

The verifier has only the scalar encoding. The code for all the encodings, and the scripts that produced these numbers, are in commit [3c711fc](https://github.com/bhouston/verifyscript/tree/3c711fc26bd3f8090b4392f5bd73f081dcecf9c8/studies/object-ir).

- **Rewriter** prints the method as a plain function: scalars with one Boolean per pair of objects.
- **Scalars** gives each entry value a symbol. If two objects are equal, their values are equal. The engine resolves reads over writes.
- **Arrays** has one SMT array per field and leaves reads over writes to Z3.
- **Selects** is a diagnostic: entry values come from an array, but the engine resolves reads over writes.

| Method               |   Rewriter |    Scalars |      Selects |                Arrays |
| -------------------- | ---------: | ---------: | -----------: | --------------------: |
| Vector3.add          |      1,835 |         10 |           10 |                    10 |
| Vector3.crossVectors |      2,978 |         10 |           10 |                    10 |
| Vector3.applyMatrix4 |     11,531 |      1,090 |        7,427 |                 7,427 |
| Sphere.applyMatrix4  |     31,732 |      2,935 |        9,926 |                 9,942 |
| Line3.applyMatrix4   |     20,522 |      1,215 |        8,543 | not verified (memory) |
| Box3.translate       |      2,959 |        759 |        3,764 |               114,352 |
| Box3.union           |      4,305 |        858 |        4,762 |             1,641,008 |
| Triangle.getMidpoint |      4,351 |         14 |           14 |            34,900,303 |
| Box3.isEmpty         |  1,642,886 |  1,282,967 |    1,648,117 |             1,648,117 |
| Box3.expandByPoint   |  2,211,032 |  1,988,872 |    1,923,571 |             2,516,528 |
| Box3.intersectsBox   |  6,821,174 |  5,571,622 |    6,430,132 |             6,430,132 |
| **Wrong versions**   |            |            |              |                       |
| Box3.union           |     14,633 |      9,538 |       10,828 |                66,738 |
| Box3.translate       | 11,067,120 | 11,704,951 |    9,193,544 |            12,777,808 |
| Vector3.crossVectors | 12,027,474 | 12,384,035 | inconclusive |          inconclusive |

The same comparison on all contract methods of 18 files in `src/math`, with one process per file. The rewriter verifies all of them. The prototype supports 217 of the 346 methods, and the totals are for those 217.

|                                     |   Rewriter |    Scalars |    Selects |     Arrays |
| ----------------------------------- | ---------: | ---------: | ---------: | ---------: |
| Verified                            |        217 |        217 |        217 |        216 |
| Resources                           | 17,852,078 | 14,189,237 | 15,308,211 | 79,873,271 |
| Resources without the 7 most costly |    736,555 |    112,025 |    340,507 | 64,728,692 |

**Scalars cost no more than the rewriter in nearly every method.** On small methods most of the gain is one query. The rewriter asks whether its alias constraints can be satisfied, and the prototype has no such constraints. The goals themselves cost 2 units on both paths. On methods with costly goals the gain is small, because the solver does the same floating-point work.

**Arrays are much worse when two writes can alias.** With scalars, the engine resolves a read before Z3 sees it. If the references are known to differ, the two sides of `Object.is` become the same term and the goal is trivial. With arrays, Z3 gets two different terms over a chain of stores and starts to convert the floating-point arithmetic to bits before it settles the aliases. `Selects` shows that this is the cause: with the same arrays at entry and the engine resolving the writes, the cost is close to scalars. Methods that write through one object are not affected.

**These shapes get worse with scalars:**

- An early return with a long contract. Each clause is checked once per return instead of once on the merged state, so `Matrix4.invert` goes from 4,637 to 15,097 and `Matrix3.invert` from 2,614 to 3,594. Both remain cheap.
- Wrong versions of aliased methods with multiplication, by 3% to 6%. They are the slowest cases on both paths, at about 12 million units.
- `Box3.expandByPoint` varies in both directions. In its own process it is 10% cheaper, and after other methods in one process it is 13% dearer.

**The pruning of distinct references is necessary.** Without it for `if (this.end !== this.start)`, `Line3.applyMatrix4` runs out of memory with scalars too.

**What this does not show.** The 129 unsupported methods include those with scratch objects, trigonometry and conditional calls. Their cost is unknown. The files outside `src/math` were not measured, and neither were fresh objects or methods with many nullable references.

## Conditions with their own lowering

`uintRange` is a condition that `lower-calls.ts` lowers, and as a precondition it makes a parameter an integer. `someAtLeast` and `noNaN` lower to quantifiers over the indices. `firstMinimum` and `firstMaximum` lower to a fold, for which the engine keeps the sequence of intermediate values. `writableRanges` and `boundedSequence` declare [arrays of records](#unsupported). The clauses about a Float64Array declare [views](#elements-of-a-float64array).

## Decisions

| Subject                                | Decision                                                                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Encoding of fields                     | **Scalars**, not SMT arrays. Arrays verify less and cost more, see [the measurements](#measurements)                                   |
| References of unrelated classes        | **May alias**. Assuming otherwise needs a closed class hierarchy                                                                       |
| One field name with two declared types | **Rejected**. If real code needs it, use the weaker type and assume the stronger one per read                                          |
| Calls                                  | **Expand bodies**. Contracts need a new clause for what a method leaves alone                                                          |
| Where methods are lowered              | **`lowerBody`**, with the forms that use objects in `method-lowering.ts`                                                               |
| False aliases in counterexamples       | **Print only the true ones.** It changes output, so it is a separate change after the migration, and the current text stays until then |
| `@snapshot` and `old`                  | **Keep both.** Snapshots also avoid evaluating a long expression once per clause                                                       |
