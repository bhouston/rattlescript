---
title: 'Aliasing and method calls'
sidebar_label: 'Aliasing and calls'
---

# Aliasing and method calls

This page covers calls from one method to another and the tags that say which objects and fields a method may touch when two names can mean one object.

## Follow calls between methods

An isolated check starts at each tagged top-level function or instance method in the input files. When a method calls another method, VerifyScript finds the class of the receiver from its JSDoc type and checks the body of the called method with the actual arguments.

```js
class Span {
  constructor(start, end) {
    /** @type {Point} */
    this.start = start;
    /** @type {Point} */
    this.end = end;
  }

  /**
   * @param {Point} target
   * @ensures result === target
   * @ensures Object.is(target.x, old(this.end.x) - old(this.start.x))
   */
  delta(target) {
    return target.subtract(this.end, this.start);
  }
}

class Point {
  /**
   * @param {Point} a
   * @param {Point} b
   */
  subtract(a, b) {
    this.x = a.x - b.x;
    return this;
  }
}
```

VerifyScript expands the body of `subtract`, even though it has no contract, and checks its preconditions against the state at each call. The caller does not assume the postconditions of the called method. They are checked separately when its file is an input.

For a [trusted method](../contracts.md#trust-a-function-of-your-own), the caller uses the declared postconditions and field permissions. A trusted method without `@writes` promises to change nothing visible to the caller.

A parameter can be the receiver, and two fields can hold the same object. VerifyScript checks these cases too and reports one as `alias.this.p` in a counterexample, as in the [swap example](../classes.md#check-class-methods-in-isolation). To run such a failure in Node, use [`vsc replay --isolated Point.js`](../cli-guide.md#replay-a-counterexample) on a named exported class. `vsc check --isolated --gen-tests swap.test.mjs Point.js` writes a test for it.

**Limits.**

- Classes are found in the file, in imports from relative `.js` files, also with `@import`, and through re-exports such as `export * from './point.js'`, unless a file exports something else under that name or takes `export *` from a package. An import can leave out the extension if [no tool could load another file](../tsconfig.md#relative-imports). A JSDoc type can also name a class in a sibling module of exactly that name, so `Zone` is found in `Zone.js` but not in `zone.js`.
- An object member such as `this.start` needs `@type {Point}` on the class field or its constructor assignment.
- Each input file must have a contract. Module initialization and unrelated code are skipped.
- Recursion, arbitrary control flow inside expanded methods and calls to user methods in contracts are unsupported.
- `super.copy(source)` runs the method of the nearest base class that has it, on the same object, so a method that the base method calls on `this` can be an override. `super` works only in calls of methods, outside getters and contracts.
- A generated test calls the method on plain objects and bypasses constructors. It skips method calls inside the body, nested fields and unsupported predicates.

### Pass an object of a subclass

An object of a subclass can be passed, stored or returned where its base class is declared, as when `LineCurve.copy` passes a `LineCurve` to `Curve.copy`.

**Limits.** The object is rejected if:

- The subclass overrides a field that the code uses through the base class, or a method or getter that cannot be [checked against that of the base class](inheritance.md#override-a-method).
- The subclass, the base class or a class between them has an `@invariant`.
- The subclass or a class between them is in a file that the check does not search for overrides. Declare it in the checked file, or in one file with the base class and all classes above that.
- They are the classes of the elements of two arrays. Arrays need the same class.

### Create an object in a method

A method can create an object with `new Point(x, y)`, or with `new this.constructor(x, y)` if no known class derives from its own. VerifyScript runs the constructor like a called method, and that of a [base class](inheritance.md#subclasses) where it calls `super(...)`. The new object differs from every other object. The `@requires` of the constructor must hold for the arguments, and the class invariants must hold when it returns.

A constructor can keep an array without a check of its contents, as in `this.table = table` for `@param {readonly number[] | null} table`. This needs a class without a base class, and `table` cannot have another use in the constructor. Pass `[]`, or `null` or `undefined` where the type of the parameter has it. An array with elements is rejected, because nothing checks them against that type. Nothing is known about the field after the call, so a method that reads or writes it cannot be checked together with the call.

A parameter can have a new object as its default, as in `getPoint(t, target = new Point())`. The method is checked for any object of the class, and each call that omits the argument gets a new one.

**Limits.**

- The class needs one constructor and `@param` types.
- `old(result.x)` is an error for an object that did not exist on entry.
- A default takes no arguments, and its constructor may only store literals and its own parameters, which need numeric defaults. The class cannot have a base class or an `@invariant`, and the method can use only the fields that the constructor or a property initializer sets.

### Call a top-level function

A class method can call a top-level function of the same module or of a relative import, and use its result or, in a statement such as `check(x);`, only what it does.

```ts
/** @ensures result === (value !== undefined && value !== null) */
export function isDefined(value: unknown): boolean {
  return value !== undefined && value !== null;
}

export class Counter {
  count = 0;

  /**
   * @requires Number.isSafeInteger(this.count + 1)
   * @ensures this.count >= old(this.count)
   */
  add(value: string | undefined): void {
    if (!isDefined(value)) return;
    this.count += 1;
  }
}
```

In TypeScript, the function is checked on its own, as for a call from another function. The method proves its `@requires` and learns only its `@ensures`. If the function is not verified, neither is the method. In a JavaScript class, each call checks the body of the function with these arguments, so the function needs no `@ensures` of its own and can change an object that it gets, as in `reset(this);`.

In TypeScript, an argument is one of these:

- A number, bigint, string, boolean, `null` or `undefined`.
- The name of an array of such values. It is a parameter of the method or a `const` in it, as in `this.total = count(xs)`. An array in a field and a new array such as `[1, 2]` cannot be arguments.
- An object that a parameter, a `const` or a field holds, or `this`, as in `this.width = widthOf(box)` or `widthOf(this.box)`. A new object such as `{ width: 1 }` cannot be an argument. The function gets the values that its fields have at the call. The type of the parameter has only fields with a number, bigint, string or boolean, and none is optional. If another argument calls code, store its result in a `const` first.

A function that writes to the array or the object cannot be called.

A method can also read module constants, [lookup tables](../supported/arrays.md#lookup-tables), and an array of numbers, strings, booleans or bigints that it takes as `readonly number[]` or another of the [array types](../vts/collections.md#check-array-callbacks) for functions.

**Limits.**

- In a TypeScript class, the parameters and the result of the function are numbers, bigints, strings, booleans, `null`, `undefined`, `unknown` or a type parameter. A parameter can also be an array or an object as above. Pass a value for a parameter with a default.
- In a JavaScript class, recursion is unsupported.
- An `async` function is unsupported here, and so is a call through `import * as name` without `--isolated`.
- A module constant is initialized with numeric literals, `Math.PI`, arithmetic and calls such as `Math.sqrt(2)`, or with a `bigint` literal. A call whose result ECMAScript does not fix, such as `Math.exp(1)`, is rejected.
- A result that is an array needs a readonly type. An alias such as `type Row = readonly number[]` works. In JavaScript, declare it with `@typedef` in the file of the class.

### Read and write fixed cells of an array field

A method can use fixed cells of a numeric array, such as a matrix, when a top-level precondition states the length, as in `@requires this.elements.length === 16`. Array parameters use `Array<number>` with a stated length and fixed numeric indices. Fixed forward loops support cell copies and read-only searches with a bound of at most 64.

**Limits.**

- The field is undeclared or declared `@type {Array<number>}`. A field declared with another type, such as `Array<Point>`, is an object array.
- The contract is rejected if the class creates or declares the field as another container, such as `new Float32Array(16)`, because a store could round the value.
- Two objects can share the same array. A guard such as `if (a !== b) b.update()` can prevent a second write to a shared object.
- A read-only search may stop at a receiver field with a top-level upper bound such as `@requires this.count <= 2`. Declare the storage size separately, including nested shapes such as `@requires this.views[0].planes.length === 6`.

## Protect live inputs across calls

Use `@preserves` to forbid stores to specific numeric fields of an object, including stores through other names and temporary writes that restore the original value. Combine it with `@writes` to restrict the paths that the body may use.

```js
/** @invariant this.lo <= this.hi */
class Span {
  /** @param {Span} target
   * @requires target !== this
   * @preserves this.lo, this.hi
   * @writes target.lo, target.hi
   * @ensures result === target
   * @ensures Object.is(target.lo, old(this.lo))
   * @ensures Object.is(target.hi, old(this.hi))
   */
  copyTo(target) {
    target.lo = this.lo;
    target.hi = this.hi;
    return target;
  }
}
```

Without `@requires target !== this`, a store can reach the protected input and the check fails. The checker expands helper bodies, including named imports, and applies their permissions to the actual paths at the call. Nested paths with types, such as `target.center.x`, are supported.

**Limits.**

- The class-level `@invariant` is assumed at entry for typed inputs and members, and checked on return and for the receiver and arguments of each helper call. An object that the method creates must establish it.
- Construction elsewhere, unverified methods and aliases from outside the checked code remain caller obligations.

## Limit field access and notification writes

Add `@reads this.x, other.y` and `@writes this.z` to an isolated method to limit which numeric fields it may access. An omitted list is unrestricted, and `none` forbids that kind of access.

```js
class Point {
  notify() {
    const p = this;
    p.dirty = 1;
  }
  /** @param {number} n
   * @requires writesOnly(this.notify, this.dirty)
   * @reads none
   * @writes this.x, this.dirty
   * @ensures Object.is(this.x, n)
   */
  set(n) {
    this.x = n;
    this.notify();
    return this;
  }
}
```

The lists are checked against the paths that the body uses, also through local aliases and expanded helpers. `writesOnly(this.notify, this.dirty)` lets the method call a notification that the application may replace. Each call gives `this.dirty` a new arbitrary number, also through aliases.

**Limits.**

- Permissions follow the reference used for access. Granting `this.x` does not grant `other.x`, even if the objects might alias. To prove that the value of another object is preserved, state it in a postcondition and require disjointness if needed.
- The assumptions report shows both the inferred fields and the declared permissions.
- A replacement for the notification must accept every entry state, return normally, avoid reentry and preserve method bindings. It may write only the named numeric field and must not read modeled data. VerifyScript checks the declared method, which may be empty or store safe integer literals through the receiver, but not a replacement installed elsewhere.
- Every checked wrapper must repeat the same requirement.

## State-preserving notifications

Use `@requires preservesState( this.notify )` on an isolated method that calls `this.notify()` immediately before `return this`. The class must declare `notify` as an empty synchronous method without parameters. The caller promises that a replacement of this method returns normally, preserves the modeled state of all objects, including aliases and captured inputs, and leaves the relevant method bindings unchanged.

**Limits.**

- VerifyScript does not analyze the replacement. A callback that changes a modeled field or throws invalidates the proof.
- A call of an empty method without this requirement is rejected, as are a missing declaration, a call with arguments and a notification earlier in the method.
- Every checked wrapper must repeat the same requirement on the same receiver.

## Verify private temporary objects

Mark a private module declaration with `/** @scratch */ const temp = new Vector3();` when methods reuse one object across calls, as some geometry methods do with a vector. Each verified entry starts with no initialized fields in the temporary. A call such as `temp.copy(point)` initializes them, and later inlined calls see those writes, also through a local alias of `temp`.

**Limits.**

- A read of a field that the call may not have written yet is rejected. So are an export of the object and code in the file that returns it or stores it in a property, a literal or a module variable.
- The annotation asserts that no caller input aliases the object, that no function that receives it keeps it, and that execution cannot reenter while the temporary is in use. VerifyScript cannot establish this for the whole module, so audit helpers and callbacks before you add the annotation.
