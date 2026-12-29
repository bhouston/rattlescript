---
title: 'Subclasses and overrides'
sidebar_label: 'Subclasses and overrides'
---

# Subclasses and overrides

A class with contracts can extend another class of the project. A subclass keeps the invariants of its base classes, and an override has to keep the contract of the method that it replaces.

This page belongs to the guide to [class methods](../classes.md), which starts with a first example.

## Subclasses

A class with contracts can extend another class of the project, in the same file or in one that it imports. The base class can have type arguments and can be abstract.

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

- **Invariants are inherited.** An object of a subclass keeps the invariants of its base classes and its own. So every method, accessor and constructor of the subclass is checked, also without a contract, like those of a class that states an invariant itself.
- **Constructors.** `super(...)` has to be the first statement and the only such call. It runs the constructor of the base class with these arguments, which must meet its `@requires`. Then the fields of the subclass get their values, then the rest of the body runs, and then every invariant must hold. The arguments cannot use `this`. A base class without a constructor and without a base class of its own only gives its fields their values, if it is in the same file. A direct `new Derived(...)` or `super(...)` forwards the arguments through an implicit constructor when the subclass adds no instance fields or accessors and the chain has no invariants. The base constructor checks its preconditions and supplies defaults. Write the constructor explicitly, as in `constructor() { super(); }`, for classes with their own initializers or invariants.
- **Inherited methods.** `this.get()` and `super.get()` run the method of the base class on the same object. Its class invariants must hold at the call.
- **Overridden methods.** A subclass can override a method or a getter if [both have a contract](#override-a-method). A subclass that replaces a field with an accessor, or an accessor with a field, stops the methods that use it, with a message such as `Counter.total is overridden in Stepper`. An abstract method cannot be called.
- **A field with the name of a field of the base class** is the same field. Its initializer runs after `super(...)` and replaces the value. Without an initializer, the field is `undefined` in a new object, and the methods that read it are [rejected](rejected.md#set-a-field-before-you-read-it).
- **Base classes that are not found** are rejected with `Cannot resolve Error, the base class of …`: built-in classes such as `Error` and `Array`, classes of packages, and expressions such as `mixin(Base)`. A subclass must have a name and must name its base class directly, as in `class Stepper extends Counter`. If the base is a constant such as `const Base = Counter`, is in parentheses or is `ns.Counter`, a store in the subclass to a field that an invariant of the base class reads stops the use of that invariant.
- **A class expression or a class in a function** that can extend a class with an `@invariant` stops the use of that invariant, with `Cannot use the invariant of Counter, because a class expression may extend Counter …`, unless all its members are static. Only the members of a class at the top level of a file are checked. Declare the subclass there, as in `class Stepper extends Counter { … }`.

VerifyScript looks for subclasses in the files that it checks and those that they import. A subclass in a file that only imports the checked one is not seen, so name that file in the check too. A check of a project without file names reads the files with a contract and those that they import, so it does not see a subclass in a file without a contract that none of them imports: it can override a method or break an inherited invariant, and the proofs of the base class do not hold for its objects.

When looking for overrides or stores that could break an invariant, VerifyScript follows a simple mixin such as `const mix = function (X) { return class extends X {} }` to the argument in `extends mix(Base)`. The returned class can also extend `anotherMix(X)`. For a top-level `class Stepper extends registry.Base`, VerifyScript follows `const registry = { Base }` immediately before it. The same holds for `class Registry { static readonly Base = Counter }` followed by `class Stepper extends Registry.Base`. Intervening code could change the property through an alias. If the base remains unknown, the message names the expression in `extends`.

In a check of named files, a subclass needs a contract tag of its own, on the class or on one member. Without one it is reported as `Unsupported top-level class`, like any class without a contract.

## Override a method

An object of a subclass can stand wherever its base class is declared. So a call of a method that a subclass overrides uses the contract of the method that the declared class has. If the declared class only inherits the method, overrides in sibling classes count too. For example, if `M` and `D` extend `B`, a call on an `M` that inherits `B.v` also checks `D.v`. This rule applies even if a private field on `M` prevents a direct assignment of a `D` to an `M`. Each override in the checked files then has to keep that contract:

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

`Holder.shapeArea` knows only `@ensures result >= 0`, and not that `Shape.area` returns `0`. With `@requires this.size >= 0` and `return this.size` in `Square.area`, the check fails with `Square.area overrides Shape.area, but needs more: the contract of Shape.area does not imply @requires this.size >= 0`. `Math.max(0, this.size)` fails too, because it is `NaN` if `size` is.

The rules for an override:

- **`@requires`.** It must hold wherever that of the base method does. The parameters must accept every value that those of the base method accept.
- **`@ensures`.** Each clause of the base method must hold for the code of the override. The contract of the override can say more or less.
- **`@writes` and `@reads`.** The override may change only the fields in the `@writes` of the base method, and without that tag none. It may read only the fields in the `@reads` of the base method, if there is one. List every field that an override changes, by its path, as in `@writes this.x, this.min.x`. A field of an object that the override makes itself, as in `const box = new Box(); box.x = 1;`, needs no tag. If the base method itself changes a field that it does not list, the calls are rejected.

If no checked method calls `area` on a `Shape`, the two contracts can differ. For example, one can state `@ensures result === 1` and the other `@ensures result === 2`. `Shape.area` alone is verified for the objects that run it, and that says nothing about a `Square`.

After a call, a field in `@writes` has an unknown value that fits the `@ensures`, where `old(this.x)` is the value before the call. The other fields keep theirs.

If the result is an object, the call knows only what the `@ensures` says about it. It can be a new object, but also `this`, an argument or any other object, so after `const r = this.shape.copy()`, the store `r.x = 1` can change `this.shape.x`. `@ensures result === this` says which object it is.

A call that runs one body for certain does not need this. Examples are `super.area()` and a call of a method that no subclass overrides. It [runs the code of the method](aliasing-and-calls.md#follow-calls-between-methods).

VerifyScript rejects the calls, and not the base method itself, in these cases:

- An override, or the base method, has no contract, as in `Shape.area is overridden in Square, where it has no contract. Give it one to check it against Shape.area`.
- An override is in a class expression, in a class inside a function, in a class with an unknown base class or in a file that is not checked, or is a field or an accessor.
- One method calls the same inherited method on objects of two classes, as in `Calls of this.square.area on objects of two classes are unsupported`.
- The subclass, or a class between it and the declared class, has an `@invariant` of its own. The caller does not know it.
- The base method or an override can throw.
- The call leaves out an argument, because the default of an override can differ.
- The call is in a constructor, or can lead back to the method that contains it, as in a tree whose nodes call the method of their children.
- The call is in a loop and can return a new object, in a method that can break the invariant of an object that it does not know.
- The result is a `readonly` array or can be `undefined`, or is a number, string or boolean that can be `null`.
- `@writes` lists a field that holds an object or an array.
- An argument, or the object of the call, is a private constant with `@scratch` or `@fixed`, directly or through another method or function. The proof of the override takes it for another object.

The same rules hold for a getter. A read such as `this.shape.area` then knows only the `@ensures` of the getter in the class of `this.shape`. These are the differences:

- A getter that overrides another one, or that a subclass overrides, cannot change a field, so a cache such as `this.cached = ...` is rejected.
- If the subclass declares only a setter, a read gives `undefined`, so it is rejected. A subclass that declares only the getter of a pair is accepted.
- A read in a contract, in `old(...)` or in a callback is rejected.
- `super.area` is rejected. Move the code to a method, which `super` can call.
