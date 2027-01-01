---
title: 'Subclasses and overrides'
sidebar_label: 'Subclasses and overrides'
---

# Subclasses and overrides

## Subclasses

A class with contracts can extend another class of the project, in the same file or in one that it imports.

```ts
/** @invariant this.count >= 0 */
export class Counter {
  count: number;
  /** @requires start >= 0 */
  constructor(start: number) {
    this.count = start;
  }
  /** @ensures result >= 0 */
  get(): number {
    return this.count;
  }
}

export class Stepper extends Counter {
  step: number = 1;
  /** @requires start >= 1 */
  constructor(start: number) {
    super(start - 1);
  }
  /** @ensures result >= 0 */
  next(): number {
    return this.count + 1;
  }
}
```

VerifyScript reports `Counter.constructor`, `Counter.get`, `Stepper.constructor` and `Stepper.next`. With `super(start - 2)` the check fails with `Precondition failed calling Counter.constructor`, because `Counter.get` relies on the invariant for a `Stepper` too.

- **Invariants are inherited.** An object of a subclass keeps the invariants of its base classes and its own. So every method, accessor and constructor of the subclass is checked, also without a contract.
- **Constructors.** `super(...)` has to be the first statement. Its arguments must meet the `@requires` of the base constructor and cannot use `this`.
- **Inherited methods.** `this.get()` and `super.get()` run the method of the base class on the same object.
- **Overridden methods.** A subclass can override a method or a getter if [both have a contract](#override-a-method).

**Limits.**

- **Declare the subclass at the top level of a file and name the base class directly,** as in `class Stepper extends Counter`. A class expression, a class in a function or a base such as `ns.Counter` can stop the use of an invariant of the base class.
- **Built-in bases.** Methods of subclasses of `Error` and `EventTarget` can use their own fields, but not inherited members such as `message`. Other bases that are not found, such as `Array`, package classes and `mixin(Base)`, are rejected.
- **A field replaced with an accessor,** or an accessor with a field, stops the methods that use it, with a message such as `Counter.total is overridden in Stepper`.
- **In a check of named files,** a subclass needs a contract tag of its own. Without one it is reported as `Unsupported top-level class`.
- **Subclasses in other files are not always seen.** VerifyScript looks for subclasses in the files that it checks and those that they import. A subclass elsewhere can override a method or break an inherited invariant, and the proofs of the base class do not hold for its objects. Name such a file in the check too.

## Override a method

A call of a method that a subclass overrides uses the contract of the method in the declared class, because the object can be of either class. Each override in the checked files has to keep that contract:

```js
export class Shape {
  /**
   * @ensures result >= 0
   * @returns {number}
   */
  area() {
    return 0;
  }
}
export class Square extends Shape {
  constructor() {
    super();
    /** @type {number} */
    this.size = 1;
  }
  /**
   * @ensures result >= 0
   * @returns {number}
   */
  area() {
    return this.size > 0 ? this.size : 0;
  }
}
export class Holder {
  constructor() {
    /** @type {Shape} */
    this.shape = new Shape();
  }
  /**
   * @ensures result >= 0
   * @returns {number}
   */
  shapeArea() {
    return this.shape.area();
  }
}
```

`Holder.shapeArea` knows only `@ensures result >= 0`, and not that `Shape.area` returns `0`. With `@requires this.size >= 0` and `return this.size` in `Square.area`, the check fails with `Square.area overrides Shape.area, but needs more: the contract of Shape.area does not imply @requires this.size >= 0`.

What an override has to keep:

- **`@requires`.** It must hold wherever that of the base method does.
- **`@ensures`.** Each clause of the base method must hold for the code of the override. The contract of the override can say more or less.
- **`@writes` and `@reads`.** The override may change only the fields in the `@writes` of the base method, and without that tag none. It may read only the fields in the `@reads` of the base method, if there is one.

After the call, a field in `@writes` has an unknown value that fits the `@ensures`. The other fields keep theirs.

A call that runs one body for certain, such as `super.area()` or a call of a method that no subclass overrides, [runs the code of the method](aliasing-and-calls.md#follow-calls-between-methods) instead.

The same rules hold for a getter: a read such as `this.shape.area` knows only the `@ensures` of the getter in the class of `this.shape`.

**Limits.**

- **Without a call, the contracts are not compared.** If no checked method calls `area` on a `Shape`, one class can state `@ensures result === 1` and the other `@ensures result === 2`. `Shape.area` alone is verified for the objects that run it, and that says nothing about a `Square`.
- **Both methods need a contract.** Otherwise the call is rejected, as in `Shape.area is overridden in Square, where it has no contract. Give it one to check it against Shape.area`.
- **The call is also rejected** if the base method or an override can throw, if the subclass has an `@invariant` of its own, if the call leaves out an argument, or if the call is in a constructor.
- **A getter that overrides another one, or that a subclass overrides, cannot change a field,** so a cache such as `this.cached = ...` is rejected. `super.area` on a getter is rejected too.
