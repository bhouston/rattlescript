---
title: 'Aliasing and method calls'
sidebar_label: 'Aliasing and calls'
---

# Aliasing and method calls

Two names can refer to the same object. Use contract tags to specify which objects and fields a method may change.

## Follow calls between methods

When a method calls another method, VerifyScript finds the class of the receiver from its JSDoc type and checks the body of the called method with the actual arguments.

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

VerifyScript runs the body of `subtract`, even though it has no contract, and checks its preconditions at each call. The caller does not assume the postconditions of the called method. For a [trusted method](../contracts.md#trust-a-function-of-your-own), the caller uses the declared postconditions instead. A trusted method without `@writes` promises to change nothing that the caller can see.

A parameter can be the receiver, and two fields can hold the same object. VerifyScript checks these cases too and reports one as `alias.this.p` in a counterexample, as in the [swap example](../classes.md#check-class-methods-in-isolation). To run such a failure in Node, use [`vsc replay --isolated Point.js`](../cli-guide.md#replay-a-counterexample).

**Limits.**

- Classes are found in the file and in imports from relative files, also with `@import` and through re-exports.
- An object member such as `this.start` needs `@type {Point}` on the class field or its constructor assignment.
- Recursion and calls to your own methods in contracts are unsupported.
- `super` works only in calls of methods, outside getters and contracts.

### Pass an object of a subclass

An object of a subclass can be passed, stored or returned where its base class is declared. It is rejected if the subclass overrides a member that [cannot be checked against the base class](inheritance.md#override-a-method), or if one of the classes has an `@invariant`.

### Create an object in a method

A method can create an object with `new Point(x, y)`. VerifyScript runs the constructor like a called method. The new object differs from every other object. The `@requires` of the constructor must hold for the arguments, and the class invariants must hold when it returns.

A parameter can have a new object as its default, as in `getPoint(t, target = new Point())`. The method is checked for any object of the class.

**Limits.**

- The class needs one constructor and `@param` types.
- `old(result.x)` is an error for an object that did not exist on entry.
- A default takes no arguments, and its class cannot have a base class or an `@invariant`.

### Call a top-level function

A class method can call a top-level function of the same module or of a relative import.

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

In TypeScript, the function is checked on its own. The method proves its `@requires` and learns only its `@ensures`. If the function is not verified, neither is the method. In a JavaScript class, each call runs the body of the function with these arguments, so the function needs no `@ensures` of its own and can change an object that it gets, as in `reset(this);`.

In TypeScript, an argument is one of these:

- A number, bigint, string, boolean, `null` or `undefined`.
- The name of an array of such values that is a parameter of the method or a `const` in it.
- An object that a parameter, a `const` or a field holds, or `this`. The type of the parameter has only required fields with a number, bigint, string or boolean.

A function that writes to the array or the object cannot be called. An `async` function cannot be called either, and in a JavaScript class recursion is unsupported.

A method can also read module constants and [lookup tables](../supported/arrays.md#lookup-tables).

### Read and write fixed cells of an array field

A method can use fixed cells of a numeric array, such as a matrix, when a precondition states the length, as in `@requires this.elements.length === 16`. Declare the field as `@type {Array<number>}` or leave it undeclared. Array parameters use `Array<number>` with a stated length and fixed numeric indices.

Two objects can share the same array.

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

Without `@requires target !== this`, a store can reach the protected input and the check fails. Nested paths with types, such as `target.center.x`, are supported.

The check covers the method body. Construction elsewhere, unverified methods and aliases from outside the checked code remain the caller's responsibility.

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

The lists are checked against the paths that the body uses, also through local aliases and called methods. Permissions follow the name used for access: `this.x` does not grant `other.x`, even if the two can be the same object.

`writesOnly(this.notify, this.dirty)` lets the method call a notification that the application may replace. Each call gives `this.dirty` a new arbitrary number.

VerifyScript checks the declared `notify`, but not a replacement installed elsewhere. You promise that a replacement returns normally, writes only the named field and does not call back into the object. Every checked method that calls `set` must repeat the requirement.

## State-preserving notifications

Use `@requires preservesState( this.notify )` on an isolated method that calls `this.notify()` immediately before `return this`. The class must declare `notify` as an empty synchronous method without parameters.

VerifyScript does not analyze a replacement of `notify`. You promise that it returns normally and changes no field of any object that the proof uses. A replacement that changes such a field or throws invalidates the proof. Every checked method that calls this one must repeat the requirement.

## Verify private temporary objects

Mark a private module declaration with `/** @scratch */ const temp = new Vector3();` when methods reuse one object across calls. Each verified method starts with no initialized fields in the temporary. A call such as `temp.copy(point)` initializes them.

A read of a field that may not be written yet is rejected. So is code that exports the object, returns it or stores it elsewhere.

The annotation asserts that no caller input is the temporary, that no function that receives it keeps it, and that no other call uses it while a method is running. VerifyScript cannot establish this for the whole module, so audit helpers and callbacks before you add the annotation.
