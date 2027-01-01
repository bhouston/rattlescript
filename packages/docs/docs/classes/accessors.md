---
title: 'Getters and setters'
sidebar_label: 'Getters and setters'
---

# Getters and setters

## Getters, setters and replaced methods

If a getter is a single `return` of an expression over fields, a read of it means that expression. In this class, `this.total` in the contract and in the body both mean `this.quantity * this.price`:

```js
export class Cart {
  quantity = 1;
  price = 5;
  get total() {
    return this.quantity * this.price;
  }

  /**
   * @param {number} quantity
   * @returns {number}
   * @ensures Object.is(result, quantity * this.price)
   */
  setQuantity(quantity) {
    this.quantity = quantity;
    return this.total;
  }
}
```

With `@ensures Object.is(result, old(this.total))` the check fails, because the total changes with the quantity. The same rule applies to inherited getters and to reads through another object, such as `this.cart.total`. A getter that a subclass overrides follows [other rules](inheritance.md#override-a-method).

A getter with local constants before its `return` needs a postcondition, as in this getter for a cart with a field `discount`:

```js
/** @returns {number}
 * @ensures Object.is(result, this.quantity * this.price - this.discount)
 */
get total() {
  const cost = this.quantity * this.price;
  const reduced = cost - this.discount;
  return reduced;
}
```

A read in code then uses only the checked postcondition. In contracts, write the field expression directly. Such a getter cannot call a function, read another getter or write a field.

## Read a getter with an early return

A getter can compare fields and return a string literal on each path. The proof of `label` below uses the postcondition of `name`.

```js
export class Offset {
  /** @param {number} minutes */
  constructor(minutes) {
    /** @type {number} */
    this.minutes = minutes;
  }

  /**
   * @pure
   * @returns {string}
   * @ensures implies(this.minutes === 0, result === "UTC")
   */
  get name() {
    if (this.minutes === 0) return 'UTC';
    return 'other';
  }

  /**
   * @returns {string}
   * @ensures implies(this.minutes === 0, result === "UTC")
   */
  label() {
    return this.name;
  }
}
```

Keep each early return in an `if` without an `else`, followed by a final return.

**Limits.** VerifyScript rejects a read or a write when a name may not mean what its declaration says:

- **A getter with other statements or effects,** such as updating a counter or calling a method.
- **An assignment to a getter without a setter,** or to a setter that a subclass can override.
- **A read such as `this.data.count` of an object whose class is unknown.** Declare the field with the name of a class that the module declares or imports.
- **A method, getter or setter that the module replaces by name,** as in `this.total = () => 2` in a constructor, `Cart.prototype.total = ...` and `Object.assign(Cart.prototype, methods)`. `this.total = this.total.bind(this)` is allowed.
- **A member that a subclass overrides,** unless the two contracts [can be compared](inheritance.md#override-a-method).
- **A field with two types,** or a value of another type stored in a field, as in `this.count = names` with `@param {Array<string>} names`. See [when a method is rejected](rejected.md#when-a-method-is-rejected).
- **A name with two meanings,** such as a function or class that is declared a second time, or a declaration with the name of a built-in such as `Map`.

These checks read the checked files and [the other files of the check](../supported/files.md#code-that-is-not-checked). `--isolated` looks only in the files that it checks and those that declare the class and its base classes. What they cannot see is assumed not to happen, as listed under [what you still have to trust](../verification.md#what-you-still-have-to-trust).

## Check numeric and boolean getters and setters

Put the contract on the accessor itself. A getter can use `@ensures Object.is(result, this.intensity * Math.PI)`. A setter takes a parameter and specifies the updated field, as in `@ensures Object.is(this.intensity, power / Math.PI)`. VerifyScript reports separate names such as `SpotLight.get.power` and `SpotLight.set.power`.

In JavaScript, give the setter's parameter a type with `@param`. A static getter or setter can have a contract too, if its body uses neither `this` nor `super`.

The body can use constants, branches and field assignments. A later statement reads what an earlier one stored, and `old(this._alphaTest)` is the entry value.

- **Numbers.** A field is a number unless its declaration says otherwise.
- **Booleans.** Declare a flag with `/** @type {boolean} */` on the class field or on its constructor assignment. A getter can then use `@ensures result === this._reversedDepth`, and a setter can take `@param {boolean} value`.
- **Guarded writes.** For `if (value === true) this.version++;`, specify both outcomes: `@ensures Object.is(this.version, value === true ? old(this.version) + 1 : old(this.version))`.
- **Reads through another object.** An accessor can use `get count() { return this.data.count; }` with `@ensures Object.is(result, this.data.count)`. Declare the object field with a class type such as `/** @type {InterleavedBuffer} */`. If the class is not found or `count` could be a getter there, the read is rejected with `Delegated read`.
- **Array lengths.** An accessor can read the length of an array field. Declare the field with an array type such as `/** @type {Array<number>} */`. The length is a `uint32`, so `@ensures result >= 0` holds for a single length and fails for a difference of two.

**Limits.**

- Setters have no `result`.
- Booleans and numbers never mix: storing a boolean in an undeclared field is rejected.
- Elements of an array, calls and optional chaining are unsupported in an accessor.
- Fields are assumed to be ordinary data properties that nothing redefines. The [assumption report](isolated.md#check-field-assumptions-in-library-tests) lists them under `fields`.

## Call a setter or a static method

In isolated JavaScript, a statement such as `this.x = 1` calls a setter declared on the class, and a call such as `Turn.twice(this._x)` runs the static method declared on that class.

```js
export class Turn {
  constructor() {
    this._x = 0;
  }

  set x(value) {
    this._x = value;
  }

  /** @ensures this._x === 1 */
  reset() {
    this.x = 1;
  }

  /** @param {number} a
   * @returns {number}
   * @ensures Object.is(result, a + a) */
  static twice(a) {
    return a + a;
  }

  /** @returns {number}
   * @ensures Object.is(result, this._x + this._x) */
  double() {
    return Turn.twice(this._x);
  }
}
```

VerifyScript checks the preconditions of the setter and follows its stores.

**Limits.**

- A setter call is a direct assignment on `this` in an instance method.
- Declare the result of a static method with `@returns` if it cannot be inferred.
- A static method is rejected if it uses `super` or if a write may replace the method. It can use `this` only as in the next section.

## Read a static field

A method and its contract can read a static field through the name of the class. In a static method, `this` stands for the class too:

```js
export class Grid {
  /** @readonly */
  static size = 10;

  /**
   * @param {number} x
   * @returns {number}
   * @requires 0 <= x && x <= 1000
   * @ensures result >= x
   */
  static scale(x) {
    return x * this.size;
  }

  /**
   * @param {number} x
   * @returns {number}
   * @requires 0 <= x && x <= 1000
   * @ensures result >= x
   */
  static twice(x) {
    return this.scale(2 * x > 1000 ? x : 2 * x);
  }
}
```

**Limits.**

- The field needs a number, a string or a boolean as its initial value.
- Declare the field `static readonly` or `private static` in TypeScript, or with a `@readonly` tag. VerifyScript rejects a method that reads the field if any code of the program can write to it.
- In isolated JavaScript a class with no base or static members can also have a constant like `Scope.WORLD = "world";` immediately after it. Use an uppercase name and read it through the class. VerifyScript checks the files in the isolated run for other writes. Callers outside those files must leave the constant unchanged.
- If a subclass has its own `size`, `this.size` is rejected, because `Child.scale(1)` runs `scale` with the subclass as `this`. `Grid.size` always means this class.
- A static method can use `this` only in `this.name` and `this.name(...)`.
- VerifyScript assumes that the class, or a subclass, is the `this` of a static method. `Grid.scale.call({ size: 5 }, 1)` runs it with another object, and its contract can be false there. The same holds for instance methods.
- The limits for [hidden writes to a field](../verification.md#hidden-writes-to-a-field) hold for static fields too.
