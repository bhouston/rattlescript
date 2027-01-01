---
title: 'Class syntax, parameters and invariants'
sidebar_label: 'Syntax and invariants'
---

# Class syntax, parameters and invariants

## TypeScript and class syntax

A checked class can use type annotations, `public`, `private`, `protected`, `readonly`, `override` and `abstract`. It can [extend another class](inheritance.md#subclasses) of the project, and its methods can use classes that the file imports from other files of the project.

Top-level functions in the same module keep the ordinary checker and its features.

**Limits.**

- **`implements`** is accepted, but a method does not know a contract that stands in the interface.
- **Decorators, static blocks and computed member names** are reported as unsupported.
- **Optional fields, `as` casts and type parameters** inside a class are rejected. Unrelated classes in the file are still checked.
- **[Parameter properties](../unsupported.md#parameter-properties)** work only as numeric ones in an empty constructor of a class with only fields and getters, such as `constructor(public width = 300) {}`.
- **A constructor that returns a value** rejects the class, except for `return this` and for `if (x instanceof Point) return x;` as the first statement. Checked code can use the objects of such a class, but not `new Point(...)`.
- **A static field** can be [read](accessors.md#read-a-static-field) only if it starts as a number, a string or a boolean and never changes.
- **`x!` proves nothing.** The index must be proved to be below the length, and an object that can be null must be proved to be there.

## Arrow functions in instance fields

A contract on a field can describe the arrow function that initializes it.

```ts
export class Counter {
  /** @ensures same: Object.is(result, step) */
  next = (step: number): number => step;
}
```

The report names this function `Counter.next`. The proof covers the initializer. It cannot use `this`, `super`, private fields or captured bindings. A write that could replace the field in the file stops the check. The contract does not justify a later call through an arbitrary instance.

## Optional parameters

A parameter of a method can be optional, as in `step?: number` or `@param {number} [step]`. The method and its contract can test it, as in `step ?? 1` or `@ensures step === undefined || result === step`. A default in the tag, as in `[step=1]`, is only a comment.

- **Scalars.** A number, bigint, boolean or string can be optional or admit `null`, as in `step?: number | null`.
- **Defaults.** A default can read a numeric field of the receiver, as in `n = this.step`, or supply a string literal. The contract reads the parameter after the default applies.
- **Objects of a class** can be `undefined` or `null`, as in `other?: Point` or `other: Point | null`. Test them as in `if (other) this.copy(other)`, `other?.x ?? 0` or `const from = other ?? this`. Every use is proved to happen only where there is an object.
- **Readonly collections of scalars** can be optional in a synchronous method, as in `xs?: readonly number[]`. Test for a missing collection before reading it, or use `xs?.length ?? 0`.
- **A new object if there is none.** Start the body with `out ||= new Point();` or `out ??= new Point();`, which means the same as the parameter `out = new Point()`.

**Limits.**

- A field with a declared numeric type cannot get an optional or nullable parameter itself, also after a test. Store `step ?? this.step`.
- `other?: Point | null` and optional readonly collections are unsupported in constructors, overrides and calls from other checked methods.
- A method with any other optional parameter cannot have a contract, and no checked method can call it. In a class with an `@invariant` it is reported, because every method has to keep the invariant.

## Class invariants

Every constructor must establish each class `@invariant`. Every method may assume it on entry, for its receiver and its arguments of that class, and must restore it on exit. This includes methods and accessors without a contract of their own. VerifyScript reports each one that it cannot check.

- **Without a constructor,** the field initializers must establish each invariant. The check is reported as `Counter.constructor`.
- **With a constructor,** the invariants must hold at its end for all arguments that its `@requires` allows. Each `new` in a checked method must prove that `@requires`.
- **With a base class,** the constructor starts with `super(...)`, as described in [subclasses](inheritance.md#subclasses).
- **[Async methods](#async-methods)** must also restore the invariant before each `await`.

**A write can break the invariant of another object.** VerifyScript checks that no write does:

- **An object of a subclass.** If `Limited extends Counter` has `@invariant this.count <= this.max`, a method with the parameter `counter: Counter` may get a `Limited` object. So `counter.count = 100` is rejected.
- **An object that holds the written one.** With `@invariant this.k.n <= 5`, a method that gets only the nested object must keep the invariant too, so `reset(k) { k.n = 100; }` is rejected.
- **An array that two objects share.** With `@invariant this.xs[0] <= 5`, a method that changes an array parameter must keep the invariant too, unless every store to the field is a new array such as `[]` or `[...xs]`.

The counterexample calls the unknown object `another X`. State what the method needs in its `@requires`, as in `@requires v <= 5` for `k.n = v`.

**An invariant that compares two nested objects** holds only as long as no checked method changes the nested ones:

```js
/** @invariant this.min.x <= this.max.x */
class Box {
  constructor() {
    /** @type {Vector} */
    this.min = new Vector();
    /** @type {Vector} */
    this.max = new Vector();
  }
}
```

A method that sets `x` of any `Vector` is rejected here, because the vector may be a corner of a box. Keep the numbers in the box itself, as in `@invariant this.minX <= this.maxX`, or state the order in the `@requires` of the methods that need it.

**Limits.**

- An instance created by other code, such as `Object.create`, is not checked. The caller has to make sure that it meets the invariant.
- A store outside a checked method to a field that an invariant reads stops the methods that use the invariant: `Cannot use the invariant of Counter, because field count is changed in line 9 of main.ts by code that is not checked`.
- VerifyScript looks for such stores in the files that it checks and those that they import, so check the files of a program together.

## Private fields and methods

A field such as `#count` or one with `private` works like any other field. A contract and an invariant can name it:

```ts
export class Counter {
  #n: bigint;
  constructor() {
    this.#n = 0n;
  }
  /** @ensures this.#n === k */
  set(k: bigint): void {
    this.#n = k;
  }
}
```

A private method such as `#total()` is called like another method of the class.

## Call a private static method

Use the name of the declaring class to call a private static helper. Both methods below exclude `NaN` because `Math.max(0, NaN)` returns `NaN`, which fails the comparison.

```ts
export class Limits {
  /**
   * @requires !Number.isNaN(value)
   * @ensures result >= 0
   */
  static #clamp(value: number): number {
    return Math.max(0, value);
  }

  /**
   * @requires !Number.isNaN(value)
   * @ensures result >= 0
   */
  static limit(value: number): number {
    return Limits.#clamp(value);
  }
}
```

VerifyScript checks both `Limits.#clamp` and `Limits.limit`. Replacing `Limits.#clamp(value)` with `this.#clamp(value)` fails the check. A subclass can inherit `limit`, but calling it on the subclass would give `this` a receiver without the private method.

**Limits.** `#n in other`, static private fields and a private setter are rejected. So is a name such as `#n` that both a class and one of its base classes or subclasses declare.

## Local variables

A method can read scalar fields with `const { width, height: h } = this.size;`. For a typed array, renaming a field with `const { low: a } = this;` preserves the element type. Before reading `a[0]`, prove that the array has an element, for instance with `@requires this.low.length > 0`. A TypeScript non-null assertion on `a[0]!` does not prove that bound.

A local declared with `let v;` can get its first value in both arms of an `if`, as in `if (this.n > 0) v = 1; else v = 2;`. For several locals, initialize the same names once in each arm, in the same order. A later assignment can read a value set earlier in the arm.

A method can return an assignment to a scalar field on the receiver, as in `return (this.size = size)`. The right side runs once. The method stores its value and returns it.

## `throw` in a method

A caller can catch the error and go on with the object. So the invariants of every object that the method can reach must hold where it throws, as they do where it returns.

```js
/** @invariant this.low <= this.high */
export class Range {
  low = 0;
  high = 0;

  /**
   * @param {number} n
   * @requires !Number.isNaN(n)
   * @ensures this.low === n
   */
  setLow(n) {
    if (n > this.high) throw new RangeError('n');
    this.low = n;
  }
}
```

With the write before the `throw`, the check fails with `The class invariant of Range can be broken where this throws`. Test first and write afterwards, or restore the fields in a [`catch` or `finally`](../supported/statements.md#try-catch-and-finally).

**Limits.**

- **Fields keep what was written.** Postconditions cover only returns, and nothing undoes the writes before a `throw`.
- **A call that can throw needs a statement of its own.** `return this.next() + 1` is rejected if `next` can throw. Write `const n = this.next();` first.
- **A constructor can throw.** Its object does not need its invariants then, but the constructor must not hand the object to other code before it throws.
- **Implicit exceptions can be missed.** The check follows explicit `throw` statements in the code that it reads.

## Async methods

An `async` method is checked like an [async function](../supported/async.md). Other code can run at each `await`, and it can call methods of the same object. So two things hold there:

- **Each class `@invariant` has to hold at every `await`,** not only at the end.
- **After the `await`, every field of every object can have another value.** The check knows only the declared type of each field and that the invariants hold.

```ts
/** @invariant 0 <= this.used && this.used <= this.limit */
export class Quota {
  used: number = 0;
  limit: number = 10;

  /** @requires amount >= 0 */
  async take(amount: number, saved: Promise<bigint>): Promise<boolean> {
    if (this.used + amount > this.limit) return false;
    await saved;
    this.used += amount;
    return true;
  }
}
```

```text
✗ Quota.take
  Precondition failed calling Quota invariant at exit
```

Two calls can both pass the test before one of them adds its amount. Write `this.used += amount` before the `await`, or repeat the test after it.

**Limits.**

- **A postcondition reads fields only in `old(...)`,** as in `@ensures result === old(this.count)`, because more code can run before the caller goes on. What the object keeps belongs in the `@invariant`.
- **`this.x += await e` reads `this.x` before the wait** and can overwrite a concurrent update. Write `const value = await e; this.x += value;`.
- **Parameters and results** are numbers, bigints, booleans and strings. A parameter can also be an instance of a class.
- **Fields** can hold numbers, bigints, booleans, strings, class instances, maps and sets. Check `this.items.has(key)` again after each wait. A method can read the length of an array in a field, but not its elements.
- **In a loop with an `await`,** repeat the class invariant in the `@invariant` of the loop, unless the loop runs a fixed number of times.
- **`Promise.all([this.a(), this.b()])` is not supported.** Use separate waits for method calls.
- **An async method cannot override another method or be overridden.**
