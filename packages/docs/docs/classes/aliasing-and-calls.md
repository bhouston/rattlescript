---
title: 'Aliasing and method calls'
sidebar_label: 'Aliasing and calls'
---

# Aliasing and method calls

Two names can mean one object: a parameter can be the receiver, and two fields can hold the same object. VerifyScript checks a method for these cases too and reports one as `alias.this.p` in a counterexample. The [swap example](../classes.md#check-class-methods-in-isolation) shows such a failure. This page covers calls from one method to another and the tags that say which objects and fields a method may touch.

This page belongs to the guide to [class methods](../classes.md), which starts with a first example.

## Follow calls between methods

An isolated check starts at each tagged top-level function or instance method in the input files. When a method calls another method, VerifyScript resolves the receiver from its JSDoc type, including local classes and imports from relative `.js` files, also with `@import`. An import can leave out the extension if [no tool could load another file](../tsconfig.md#relative-imports). A class or a top-level helper is also found through re-exports from such files, such as `export * from './point.js'`, unless a file exports something else under that name or takes `export *` from a package. Use `@type {Point}` on a class field or its constructor assignment for an object member such as `this.start`.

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

VerifyScript expands the actual body of `subtract`, even though it has no contract. It checks callee preconditions against the state at each call, captures scalar arguments before writes, and follows object identities through chained returns. A callee's postconditions are checked separately when its file is an input. The caller does not assume them.

A call such as `super.copy(source)` runs the method of the nearest base class that has it, starting above the class that contains the call. The object stays the same, so a method that the base method calls on `this` can be an override. `super` works only in calls of methods, outside getters and contracts. Reading or writing `super.x` is unsupported.

An object of a subclass can be passed, stored or returned where its base class is declared, as when `LineCurve.copy` passes a `LineCurve` to `Curve.copy`. It is rejected if:

- The subclass overrides a field that the code uses through the base class, or a method or getter that cannot be [checked against that of the base class](inheritance.md#override-a-method).
- The subclass, the base class or a class between them has an `@invariant`. The code would not check the invariants that the subclass adds.
- The subclass or a class between them is in a file that the check does not search for overrides. Declare it in the checked file, or in one file with the base class and all classes above that.
- They are the classes of the elements of two arrays. Arrays need the same class.

A method can create an object with `new Point(x, y)`, or with `new this.constructor(x, y)` if no known class derives from its own. The class needs one constructor and `@param` types. VerifyScript runs the constructor like a called method, and that of a [base class](inheritance.md#subclasses) where it calls `super(...)`. The new object differs from every other object, the `@requires` of the constructor must hold for the arguments, and the class invariants must hold when the constructor returns. Reading a field that the object can lack is an error, as is `old(result.x)` for an object that did not exist on entry.

A parameter can have a new object as its default, as in `getPoint(t, target = new Point())`. The method is checked for any object of the class, and each call that omits the argument gets a new one. The default takes no arguments, and its constructor may only store literals and its own parameters, which need numeric defaults. The class cannot have a base class or an `@invariant`, and the method can use only the fields that the constructor or a property initializer sets.

This mode assumes the declared implementations run with stable object references. It skips module initialization and unrelated code. Recursion, arbitrary control flow inside expanded methods and calls to user methods in contracts are unsupported. A leading undefined check on a required numeric parameter can be skipped because the argument is present and numeric. Each input file must have a contract. To replay a concrete failure like the in-place swap, run `verifyscript check --isolated --gen-tests swap.test.mjs Point.js` on a named exported class. The test calls its prototype method on plain objects with numeric fields, reuses one object per alias group and saves `old(field)` values before the call. It bypasses constructors. Method calls inside the body, nested fields, missing identity information and unsupported predicates are skipped. Running the test imports the original module.

Isolated functions with a single return can reference module constants initialized with numeric literals, `Math.PI` and arithmetic, or with a `bigint` literal, also in a contract clause or a comment in the body. They and class methods can also read [lookup tables](../supported/arrays.md#lookup-tables). A class method can call a top-level function of the same module or of a named relative import, and use its result. Each call checks the body of the function with these arguments, so its own `@ensures` is not needed. The function can have branches, local variables and loops, throw, and call other functions. Recursion and a call as a statement of its own, such as `log(x);`, are unsupported. Read-only calls on the right of short-circuit operators use the branch condition when checking preconditions. With `--isolated`, a JSDoc type can also refer to a class in a same-named sibling module, if the file neither imports nor declares the name. Fixed matrix cells require an explicit top-level length such as `@requires this.elements.length === 16` on a field that is either undeclared or declared `@type {Array<number>}`, and ordinary dense writable numeric storage. The field name carries no meaning; a field declared with another type, such as `Array<Point>`, is an object array instead. Aliases can share the same array. Array parameters use `Array<number>` with an explicit length and fixed numeric indices. Only supplied arrays meeting the shape contract are covered. A layout contract is rejected if the class creates or declares the field as another container, such as `new Float32Array(16)`, because a store could round the value. Fixed forward loops support cell copies and read-only searches with a bound of at most 64. A read-only search may also stop at a receiver field with a top-level upper bound such as `@requires this.count <= 2`. Both early success and early failure are supported. Declare the storage size separately, including nested array shapes such as `@requires this.views[0].planes.length === 6`. A guard such as `if (a !== b) b.update()` can prevent a second write to a shared object.

A method can also take an array of numbers, strings, booleans or bigints that it only reads, as `readonly number[]` or another of the [array types](../vts/collections.md#check-array-callbacks) for functions. A result needs a readonly type. An alias, such as `type Row = readonly number[]`, works for parameters and results. In JavaScript, declare it with `@typedef` in the file of the class.

## Protect live inputs across calls

Use `@preserves` to forbid stores to specific numeric slots by identity, including stores through other paths and temporary writes that restore the original value. Combine it with `@writes` to restrict the paths the body may use. An isolated class can give its numeric representation a class-level `@invariant`.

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

Removing the disjointness requirement allows a store to reach the protected input. The checker expands helper bodies, including named imports, and applies their permissions to the actual paths at the call. Typed nested paths such as `target.center.x` are supported. Use ordinary stable reference fields and numeric data slots. The checker assumes invariants at entry for existing typed inputs and encountered typed members. It checks them on return and checks helper receiver and argument invariants at call boundaries. A supported inlined construction must establish its invariant. These obligations cover checked methods and their inlined code. External construction, unverified methods and arbitrary external aliases remain caller obligations.

## Limit field access and notification writes

In isolated scalar method contracts, add `@reads this.x, other.y` and `@writes this.z` to limit numeric data accesses. Each omitted list is unrestricted. Use `none` to forbid a kind of access. Lists are checked against inferred paths through local aliases and expanded helpers. Permissions follow the reference used for access. Granting `this.x` does not grant `other.x`, even if these objects might alias. To prove another object's value is preserved, assert the postcondition and require disjointness if needed. The assumptions report shows both inferred fields and declared permissions. Unsupported summaries fail closed.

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

Like a preserving notification, the replacement must accept every entry state, return normally, avoid reentry and preserve method bindings. It may write just the specified ordinary numeric field and must not read modeled data. The checker accepts empty placeholders or unconditional safe integer literal stores through the receiver or immutable receiver aliases. External installations must independently satisfy this obligation. Each invocation gives the authorized field a fresh arbitrary numeric value, including through aliases. Wrappers must repeat the same requirement.

## State-preserving notifications

Use `@requires preservesState( this.notify )` on an isolated method that calls `this.notify()` immediately before `return this`. The class must declare an empty synchronous zero-argument placeholder. A call of an empty method without this requirement is rejected. Every checked wrapper must repeat the same requirement on the same receiver.

This is a caller obligation. If the application replaces the placeholder, its callback must return normally, preserve the modeled state of all objects including aliases and captured inputs, and leave the relevant method bindings unchanged. VerifyScript does not analyze the replacement. A callback that mutates a modeled field or throws invalidates this assumption. The checker rejects a missing declaration, calls with arguments, and notifications earlier in the method.

## Verify private temporary objects

Some geometry methods reuse a vector across calls. Mark a private module declaration with `/** @scratch */ const temp = new Vector3();` when the constructor creates a distinct ordinary object and the reference stays private. Each verified entry starts with no initialized temporary fields. A call such as `temp.copy(point)` can initialize them. Subsequent inlined calls see those writes, including writes through a local alias of `temp`.

The checker rejects a read of a field that the call may not have written yet, direct exports and code in the file that returns the object or stores it in a property, a literal or a module variable. The annotation asserts that no caller input aliases the object, no function that receives it as an argument keeps it, and execution cannot reenter while the temporary is live. Isolated verification cannot establish these guarantees for the entire module. Audit helpers and callbacks before applying the annotation.
