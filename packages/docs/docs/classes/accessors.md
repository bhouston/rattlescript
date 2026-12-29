---
title: 'Getters and setters'
sidebar_label: 'Getters and setters'
---

# Getters and setters

A getter that is a single `return` over fields is read as its expression. A getter or a setter can also have a contract of its own. This page gives the rules for both, and the cases where VerifyScript rejects a file because a name may not mean what its declaration says.

This page belongs to the guide to [class methods](../classes.md), which starts with a first example.

## Getters, setters and replaced methods

A read of a getter is replaced by the getter's own expression. The getter must be a single `return` of an expression over fields that calls nothing. In this class, `this.total` in the contract and in the body both mean `this.quantity * this.price`:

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

With `@ensures Object.is(result, old(this.total))` the check fails, because the total changes with the quantity. The same rule applies to inherited getters and to reads through another object, such as `this.cart.total` or `other.total`. If a subclass overrides the getter, only [its contract](inheritance.md#override-a-method) says what a read gives.

VerifyScript rejects a file when a name may not mean what its declaration says. It reports an error for:

- A getter that does anything else, such as updating a counter or calling a method.
- A getter that can give its result without reading a field, such as `get me() { return this; }`, on an object other than `this`. `null.me` throws, and the expression of the getter does not show that. Use a method instead.
- A comparison with `===` or `!==` of a value whose type has a name that can also mean a number, `null` or `undefined`, as with `@typedef {Inner | null} Data`. Write `Inner | null` at the parameter or field.
- A read such as `this.data.count` when the module gives `data` an object that VerifyScript cannot identify. Examples are an untyped `this.data = data`, an untyped field that only holds `null`, a type such as `import('./inner.js').Inner`, and an object literal with a method or getter named `count`. Stores outside the class count too, as in `outer.data = new Inner()`. Declare the field with the name of a class that the module declares or imports.
- An assignment to a getter without a setter, or to a setter that a subclass can override.
- A method, getter or setter that the module replaces by name, as in `this.total = () => 2` in a constructor, `Cart.prototype.total = ...` and `Object.assign(Cart.prototype, methods)`. For a method, a write to a property of that name on any other object counts too. In another file, one value does not count: an array, an object literal or a literal that a `const` with an object literal gets, as in `const modes = {}; modes.total = [1, 2]`. For a getter or a setter, only a definition with `Object.defineProperty` does. `this.total = this.total.bind(this)` is allowed.
- A field that a checked method uses and a subclass overrides, and a method or getter if the two contracts [cannot be compared](inheritance.md#override-a-method). Only the code that uses the member is rejected. A class with an unknown base class, such as a parameter of a mixin, a `let` or the result of a call, counts as a subclass, whatever its type says. A `const` is followed to its value, so with `const X: typeof Shape = Counter`, a class that extends `X` is a subclass of `Counter`. A default check looks at the classes of every file of the check, and a project check also at those of [the other project files](../tsconfig.md#which-files-are-checked). `--isolated` looks only in the files that it checks, the files that declare the class and its base classes, and the files that re-export them on the way.
- A field that a class and its base class declare with different types. A field keeps the type that its base class declares, also when a subclass assigns it without a type.
- A field whose `@type` stands anywhere else, such as in another method or inside an `if`, unless the class field or a top-level constructor assignment declares the same type or a union that includes it. Only a nested `@type {number}` needs no such declaration. A comment on `other.data = data` counts too, unless `other` has a type or a value that shows it is an object of an unrelated class. Declare the type of `other` if VerifyScript cannot tell.
- A field that the module gives, by its name, a value of another type, as in `this.count = names` with `@param {Array<string>} names`, `this.visible++` in a `boolean` field or `this.sizes.push('a')` in an array of numbers. VerifyScript compares the declared types itself, also those from other files, and uses the [type errors of TypeScript](rejected.md#when-a-method-is-rejected). A check such as `if (typeof value === 'number')` does not narrow a declared type like `number | string`, but a cast does. A value stored through an object whose class is unknown, as in `data.count = names`, is accepted and assumed to fit the field. So is [whatever is stored under a calculated key](../verification.md#what-you-still-have-to-trust), as in `Object.assign(this, options)`.
- A field of type `(Once|Repeat)` that is read as a number, unless each name is a constant with a numeric value, or a type for numbers. The constants can be in the same file or in one that it imports with a relative path. Import them with `import`, or with `/** @import { Once, Repeat } from './constants.js' */` if only comments use them.
- An object literal or a value of another type in place of an instance of a class, as described in [objects of a class](rejected.md#objects-of-a-class). So is an instance of an unrelated class that the module stores in a field declared with a class, and an object literal or an instance of a class that it stores in a field that holds an array, a `Map` or a `Set`.
- A base class that cannot be resolved, such as a mixin call.
- A function or class that is assigned or declared a second time.
- A declaration that has the name of a JavaScript built-in, such as `String` or `Map`, including a type in a comment such as `@typedef {Q} Array`. A parameter or variable of a function without a contract can have such a name, unless a method calls that function or a type comment next to it uses the name.
- An assignment to a built-in or one of its members, as in `Math.max = ...` and `window.String = ...`.
- A [`with`](../supported/older-javascript.md#with) statement.

These checks read the module and the classes it names, including writes that the module makes to an imported class. With `--isolated` they see writes made by the modules that re-export such a class on the way, and not those of other modules. A default check [looks for those too](../supported/files.md#code-that-is-not-checked). Neither sees proxies.

Other ways to replace a built-in or a method, such as `target[key] = f`, are assumed not to happen. See [changes to built-ins, prototypes and methods](../verification.md#changes-to-built-ins-prototypes-and-methods).

## Call a setter or a static method

In isolated JavaScript, a statement such as `this.x = 1` can call a setter declared on the class. VerifyScript checks its preconditions and follows its stores. A setter that takes a number can omit the parameter type when called this way. Give other setters a `@param` type. This support is limited to direct assignments on `this` in instance methods.

A call such as `Turn.twice(this._x)` uses the static method declared on that class. Declare its result with `@returns` if it cannot be inferred. The static method may have a contract of its own. VerifyScript rejects a static method that uses `this` or `super`, a name that shadows the class binding, and possible replacement of the method by a write.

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

## Check numeric and boolean getters and setters

Annotate the accessor itself. A getter can use `@ensures Object.is(result, this.intensity * Math.PI)`. A setter takes a numeric parameter and specifies the updated field directly, for example `@ensures Object.is(this.intensity, power / Math.PI)`. Setters expose no `result`. VerifyScript reports separate names such as `SpotLight.get.power` and `SpotLight.set.power`. A body can use the statements of a chainable method, such as constants, branches and field assignments, and it can write a field more than once. A setter needs no return. Other fields must be ordinary data properties.

A field is a number unless its declaration says otherwise. A field of type `bigint` holds an exact integer of any size, with the operators of a `bigint` in a function except `++` and `--`. Declare a flag with `/** @type {boolean} */` on the class field or on its constructor assignment. A getter can then use `@ensures result === this._reversedDepth`, and a setter can take `@param {boolean} value`. Booleans and numbers never mix: a getter documented as boolean that returns an undeclared field is rejected, as is storing a boolean in an undeclared field. Flags support `!`, `&&`, `||`, `===` and `!==`. A setter can guard a write, as in `if (value === true) this.version++;`. Specify both outcomes with `@ensures Object.is(this.version, value === true ? old(this.version) + 1 : old(this.version))`. Numbers compare with `<`, `>`, `<=`, `>=`, `===` and `!==` under binary64 rules, so a setter can count threshold crossings with `if (this._alphaTest > 0 !== value > 0) this.version++;` before `this._alphaTest = value;`. A later statement reads what an earlier one stored. Use `old(this._alphaTest)` for the entry value. Methods read and write declared boolean fields under the same rule. This does not model arbitrary property dispatch, proxies or chained accessors.

An accessor can read through another object, as in `get count() { return this.data.count; }` with `@ensures Object.is(result, this.data.count)`. Declare the object field with a class type such as `/** @type {InterleavedBuffer} */`. The class must be in the same file or imported, or, with `--isolated`, in a sibling module of the same name. It must have no base class and must declare the field as data, with a class field or a top-level constructor assignment and no accessor or method of that name. Otherwise the read could call another getter, and VerifyScript rejects it with `Delegated read`. Declared boolean fields of another object are not supported.

An accessor can also read the length of an array field, as in `return this._instanceInfo.length - this._availableInstanceIds.length`. The field must be declared with an array type such as `/** @type {Array<number>} */`, or without a type by a declaration that creates an array literal, such as `this._instanceInfo = [];`. The length is a `uint32`, so `@ensures result >= 0` holds for a single length and fails for a difference of two. Elements, other array properties, calls and optional chaining are not modeled. The assumption report lists every step of a path under `fields` as an own data property. VerifyScript assumes these fields hold ordinary objects and arrays that nothing redefines.
