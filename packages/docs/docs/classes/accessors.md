---
title: 'Getters and setters'
sidebar_label: 'Getters and setters'
---

# Getters and setters

## Getters, setters and replaced methods

A read of a getter is replaced by the getter's own expression, if the getter is a single `return` of an expression over fields that calls nothing. In this class, `this.total` in the contract and in the body both mean `this.quantity * this.price`:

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

With `@ensures Object.is(result, old(this.total))` the check fails, because the total changes with the quantity. The same rule applies to inherited getters and to reads through another object, such as `this.cart.total` or `other.total`. See [overridden getters](inheritance.md#override-a-method) for the separate rules when a subclass overrides the getter.

A getter may also calculate local constants from plain fields before its `return`. Give it a postcondition as in this getter for a cart with a field `discount`:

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

In executable code outside callbacks, a read then uses only the checked postcondition, with the fields as they are at the read. If you save the result and then change the quantity, the saved total still describes the old quantity. Write the field expression directly in contracts. Each initializer and the returned expression can use direct field reads, earlier constants of the getter, numeric literals, parentheses, arithmetic and negation. They cannot call a function, read another getter or write a field.

## Read a getter with an early return

A getter can compare fields and return a string literal on each path. The proof of `label` below uses the postcondition of `name`. Changing the first return to `"GMT"` breaks the getter contract and prevents the proof of `label`.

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

Keep each early return in an `if` without an `else`, followed by a final return. Each test and return expression can use plain fields, earlier local constants, comparisons, arithmetic and literals. A getter that updates a field or calls a function cannot justify a read this way.

A JavaScript class can have a method named by a registered symbol such as `[Symbol.for("nodejs.util.inspect.custom")]`. That symbol cannot replace a method with a string name. Supply a string literal to the global `Symbol.for`.

**Limits.** VerifyScript rejects a file when a name may not mean what its declaration says:

- **A getter with other statements or effects,** such as updating a counter or calling a method.
- **A getter that gives its result without reading a field,** such as `get me() { return this; }`, on an object other than `this`. `null.me` throws, and the expression of the getter does not show that. Use a method instead.
- **An assignment to a getter without a setter,** or to a setter that a subclass can override.
- **A read such as `this.data.count` of an object that VerifyScript cannot identify.** Examples are an untyped `this.data = data`, an untyped field that only holds `null`, a type such as `import('./inner.js').Inner`, and an object literal with a method or getter named `count`. Stores outside the class count too, as in `outer.data = new Inner()`. Declare the field with the name of a class that the module declares or imports.
- **A method, getter or setter that the module replaces by name,** as in `this.total = () => 2` in a constructor, `Cart.prototype.total = ...` and `Object.assign(Cart.prototype, methods)`. For a method, a write to a property of that name on any other object counts too. In another file, one value does not count: an array, an object literal or a literal that a `const` with an object literal gets, as in `const modes = {}; modes.total = [1, 2]`. For a getter or a setter, only a definition with `Object.defineProperty` counts. `this.total = this.total.bind(this)` is allowed.
- **A member that a subclass overrides:** a field that a checked method uses, and a method or getter if the two contracts [cannot be compared](inheritance.md#override-a-method). Only the code that uses the member is rejected. A class with an unknown base class, such as a mixin call, a parameter of a mixin, a `let` or the result of a call, counts as a subclass, whatever its type says. A `const` is followed to its value.
- **A field with two types.** A class and its base class declare it with different types, or a `@type` in another method or inside an `if` differs from the type on the class field or the top-level constructor assignment. Only a nested `@type {number}` needs no such declaration. A comment on `other.data = data` counts too, unless the type or value of `other` shows an object of an unrelated class.
- **A value of another type stored in a field by its name,** as in `this.count = names` with `@param {Array<string>} names`, `this.visible++` in a `boolean` field or `this.sizes.push('a')` in an array of numbers. VerifyScript compares the declared types itself, also those from other files, and uses the [type errors of TypeScript](rejected.md#when-a-method-is-rejected). A check such as `if (typeof value === 'number')` does not narrow a declared type like `number | string`, but a cast does.
- **A value that is not an instance of the declared class,** as described in [objects of a class](rejected.md#objects-of-a-class). The same holds for an object literal or an instance of a class stored in a field that holds an array, a `Map` or a `Set`.
- **A field of type `(Once|Repeat)` that is read as a number,** unless each name is a constant with a numeric value, or a type for numbers. The constants can be in the same file or in one that it imports with a relative path. Import them with `import`, or with `/** @import { Once, Repeat } from './constants.js' */` if only comments use them.
- **A comparison with `===` or `!==` of a value whose type name can also mean a number, `null` or `undefined`,** as with `@typedef {Inner | null} Data`. Write `Inner | null` at the parameter or field.
- **A name with two meanings:** a function or class that is assigned or declared a second time, a declaration with the name of a JavaScript built-in such as `String` or `Map`, an assignment to a built-in or one of its members, and a [`with`](../supported/older-javascript.md#with) statement.

What these checks see:

- They read the module and the classes it names, including writes that the module makes to an imported class. A default check also looks in [the other files](../supported/files.md#code-that-is-not-checked), and a project check in [the other project files](../tsconfig.md#which-files-are-checked). `--isolated` looks only in the files that it checks, the files that declare the class and its base classes, and the files that re-export them on the way.
- A value stored through an object whose class is unknown, as in `data.count = names`, is assumed to fit the field. So is [whatever is stored under a calculated key](../verification.md#what-you-still-have-to-trust), as in `Object.assign(this, options)`.
- Proxies and other ways to replace a built-in or a method, such as `target[key] = f`, are assumed not to happen. See [changes to built-ins, prototypes and methods](../verification.md#changes-to-built-ins-prototypes-and-methods).

## Check numeric and boolean getters and setters

For a JavaScript setter with one parameter, `@type {number}` on the setter can state the input contract. The same applies to `string`, `boolean` and `bigint`. Callers must supply that type. TypeScript can still infer `any` for the parameter. Use `@param` to make the input type visible to TypeScript too. A parameter annotation takes precedence over a setter's `@type`.

Annotate the accessor itself. A static getter or setter can have a contract too, provided its body uses neither `this` nor `super`. A getter can use `@ensures Object.is(result, this.intensity * Math.PI)`. A setter takes a numeric parameter and specifies the updated field, as in `@ensures Object.is(this.intensity, power / Math.PI)`. VerifyScript reports separate names such as `SpotLight.get.power` and `SpotLight.set.power`.

A body can use the statements of a chainable method, such as constants, branches and field assignments, and it can write a field more than once. A later statement reads what an earlier one stored, and `old(this._alphaTest)` is the entry value.

- **Numbers.** A field is a number unless its declaration says otherwise. Numbers compare with `<`, `>`, `<=`, `>=`, `===` and `!==` under binary64 rules, so a setter can count threshold crossings with `if (this._alphaTest > 0 !== value > 0) this.version++;` before `this._alphaTest = value;`.
- **Bigints.** A field of type `bigint` holds an exact integer of any size, with the operators of a `bigint` in a function except `++` and `--`.
- **Booleans.** Declare a flag with `/** @type {boolean} */` on the class field or on its constructor assignment. A getter can then use `@ensures result === this._reversedDepth`, and a setter can take `@param {boolean} value`. Flags support `!`, `&&`, `||`, `===` and `!==`. Methods read and write declared boolean fields under the same rule.
- **Guarded writes.** A setter can guard a write, as in `if (value === true) this.version++;`. Specify both outcomes with `@ensures Object.is(this.version, value === true ? old(this.version) + 1 : old(this.version))`.
- **Reads through another object.** An accessor can use `get count() { return this.data.count; }` with `@ensures Object.is(result, this.data.count)`. Declare the object field with a class type such as `/** @type {InterleavedBuffer} */`.
- **Array lengths.** An accessor can read the length of an array field, as in `return this._instanceInfo.length - this._availableInstanceIds.length`. Declare the field with an array type such as `/** @type {Array<number>} */`, or create it with an array literal, as in `this._instanceInfo = [];`. The length is a `uint32`, so `@ensures result >= 0` holds for a single length and fails for a difference of two.

**Limits.**

- Setters expose no `result` and need no return.
- Booleans and numbers never mix: a getter documented as boolean that returns an undeclared field is rejected, as is storing a boolean in an undeclared field.
- For a read through another object, the class must be in the same file or imported, or, with `--isolated`, in a sibling module of the same name. It must have no base class and must declare the field as data, with a class field or a top-level constructor assignment and no accessor or method of that name. Otherwise the read could call another getter, and VerifyScript rejects it with `Delegated read`. Declared boolean fields of another object are not supported.
- Elements of an array, other array properties, calls and optional chaining are not modeled.
- Other fields must be ordinary data properties. The assumption report lists every step of a path under `fields` as an own data property, and VerifyScript assumes that these fields hold ordinary objects and arrays that nothing redefines.
- Arbitrary property dispatch, proxies and chained accessors are not modeled.

## Call a setter or a static method

In isolated JavaScript, a statement such as `this.x = 1` can call a setter declared on the class, and a call such as `Turn.twice(this._x)` uses the static method declared on that class.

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

VerifyScript checks the preconditions of the setter and follows its stores. The static method may have a contract of its own.

**Limits.**

- A setter call is a direct assignment on `this` in an instance method.
- A setter that takes a number can omit the parameter type when called this way. Give other setters a `@param` type.
- Declare the result of a static method with `@returns` if it cannot be inferred.
- A static method is rejected if it uses `super`, if a name shadows the class binding, or if a write may replace the method. It can use `this` only as in the next section. A computed write such as `counts[key] = 1` on a fresh `const counts = {}` cannot replace a static method.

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

- The field needs a number, a string or a boolean as its initial value, and so does each static field before it.
- Declare the field `static readonly` or `private static` in TypeScript, or with a `@readonly` tag. Otherwise code in another file can change it.
- VerifyScript rejects a method that reads the field if any code of the program can write to it, also through a cast or in a generic function such as `put(o, key, value)` with `o[key] = value`. A static method that a checked method calls has the same rule.
- `Child.scale(1)` runs `scale` with a subclass as `this`. If a subclass has its own `size`, VerifyScript rejects `this.size`, and the same holds for a call such as `this.scale(x)`. `Grid.size` and `Grid.scale(x)` always mean this class.
- A static method can use `this` only in `this.name` and `this.name(...)`. It cannot store in a field through `this`, pass `this` on or use `this[key]`.
- VerifyScript assumes that the class, or a subclass, is the `this` of a static method. `Grid.scale.call({ size: 5 }, 1)` and `{ size: 5, scale: Grid.scale }.scale(1)` run it with another object, and its contract can be false there. The same holds for instance methods. A method without a contract that writes through its own `this` can change `Grid` if code calls it with `Grid` as `this`, and VerifyScript does not find that.
- The limits for [hidden writes to a field](../verification.md#hidden-writes-to-a-field) hold for static fields too. VerifyScript does not see a write under a calculated key on a value of type `any`, as in `const o: any = Grid; o[key] = 5` and `for (const key in Grid) (Grid as any)[key] = 5`.
