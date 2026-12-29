---
title: 'Fields that hold strings, objects, collections or no value'
sidebar_label: 'Field types'
---

# Fields that hold strings, objects, collections or no value

A field is a number unless its declaration says otherwise. This page shows how to declare and use a field that holds a string, an object, a `Map` or a `Set`, an array of objects, or `null` or `undefined`.

This page belongs to the guide to [class methods](../classes.md), which starts with a first example.

## Copy and compare string fields

An isolated method can copy and compare opaque strings. Declare a parameter with `@param {string} order` or a field with `/** @type {string} */ this.order = order` in the constructor. For example, `@ensures this.order === old(other.order)` checks a copy even when the two receivers alias. A default such as `order = this.order` refers to a declared string field. Contracts see parameter values after defaults are applied. A numeric default may be arithmetic (`+`, `-`, `*`, `/`) over literals and numeric parameters to its left, such as `headLength = length * 0.2`. A default has to fit the type of its parameter, as in `b: uint8 = a + 1`. A caller that omits the argument gives no value that a `@requires` could restrict, so this check assumes only the `@requires` clauses before the first one that names the parameter or a later one. Write `@requires a < 255` as a clause of its own before `@requires b > a`, and not as `@requires a < 255 && b > a`. A call that omits the argument or passes `undefined` evaluates the default. Any other value, including `0`, is used as given. String fields can be compared, ordered and joined with `+`. [String methods](../strings.md) such as `trim()` and `slice(0, 1)` also work on string fields in a body or a contract. An initial constructor assignment such as `this.name = name` can take its type from a required `@param {string} name` when the constructor has only simple parameters without defaults. A string literal is a string that differs from every other literal, so `@ensures result === 'buffer'` checks `return 'buffer'` and `type === 'float' || type === 'int'` is an ordinary predicate. A method may return a string when its result type is `string`, a literal union or omitted.

A literal union such as `@param {('low'|'medium'|'high')} precision` restricts a parameter to the listed values. A field declared with `/** @type {('low'|'medium'|'high')} */` holds one of them on entry, and each store to it must be proved to stay inside the union. A declared union result is checked the same way. A call must pass a string that is proved to be one of the listed values. Unions with `null`, `string` or numbers and indexing remain unsupported in isolated methods. A field without a declaration is a number, and a contract that reads it is rejected if the class gives it a string, `null`, an array or another value that is plainly not a number. Plain functions support [more string operations](../strings.md).

## Store and compare object references

A method can store an object in a field and state which object the field holds. Declare the field with an object type, such as `/** @type {Object} */ this.requestHeader = {}` in the constructor, and give the parameter the same type. A chainable setter `setRequestHeader(requestHeader) { this.requestHeader = requestHeader; return this; }` then satisfies `@ensures this.requestHeader === requestHeader` and `@ensures result === this`, and a method that returns the field satisfies `@ensures result === this.requestHeader`. `===` and `!==` compare identity only. Two parameters may be the same object, a new object differs from every existing one, and `old(this.options)` names the object a field held on entry. Later reads through the field, such as `this.header.size`, use the stored object.

The field type is never inferred, and `null`, `undefined` and nullable types are unsupported. The checker rejects a field that shares its name with an accessor or method of the class or of a base class, and a base class it cannot resolve. A read through another object that may alias the one written can see the store, unless a precondition such as `@requires this !== other` separates them. As with numeric fields, the assumption report lists the field as a writable own data property.

A field declared as `Object<string, Attribute>` can be reset with `this.attributes = {}`. A contract can check that the replacement is fresh with `@ensures this.attributes !== old(this.attributes)`. This checks identity only. Reading and writing entries by key and looping over the keys remain unsupported.

The check of other stores to a field recognizes `if (Array.isArray(index)) { ... } else { this.index = index; }` for a parameter such as `Array<number> | Attribute`. The assignment must be the first statement of the `else` arm. The checker rejects reassignment of the parameter, a shadowed `Array`, or writes that could replace `Array.isArray`, including computed writes.

## Keep a Map or a Set in a field

A field can hold a `Map`, `Set`, `WeakMap` or `WeakSet`. Declare its type where the constructor creates it:

```js
class Layers {
  constructor() {
    /** @type {Set<number>} */
    this.dirty = new Set();
    /** @type {Map<string, string>} */
    this.names = new Map();
  }
  /**
   * @param {number} index
   * @ensures this.dirty.has(index)
   */
  touch(index) {
    this.dirty.add(index);
  }
  /**
   * @param {string} id
   * @param {string} name
   * @requires !this.names.has(id)
   * @ensures this.names.get(id) === name
   * @ensures this.names.size === old(this.names.size) + 1
   */
  register(id, name) {
    this.names.set(id, name);
  }
}
```

A method can read `size` and `has(k)`, call `set`, `add`, `delete` and `clear` as statements, and replace the map with `new Map()` without arguments. A contract can also read an entry with `get`:

- `this.names.get(k) === v` says that the key is there and that its value equals `v`. So `this.names.get(k) !== v` is true for a missing key. Use `has` to say whether a key is there. `v` cannot be `undefined`, and it cannot be another `get`.
- Keys compare as in JavaScript: `NaN` is one key, `0` and `-0` are one key, and objects compare by identity. The value `NaN` equals nothing, also not itself.
- `old(this.names.get(k) === v)` and `old(this.names.has(k))` read the map at entry. `old(this.names).has(k)` reads the map that the field held at entry as it is now.

Keys are `number`, a numeric type, `bigint`, `string` or a class that is found. Values are `number`, `float64`, `bigint`, `string` or such a class. A `boolean`, a numeric type with a range such as `uint8`, a literal union, a value that can be `null`, an array and another map are rejected as values, because code that is not checked can store something else. The size does not depend on the types. So a method can read `size`, call `clear` and replace the map also with other keys or values, and call `has` and `delete` if only the values are of another type. The keys of a `WeakMap` or `WeakSet` are objects, and these have no `size` or `clear`.

Two fields can hold the same map, also in two objects. After `this.names.set(k, v)`, a claim about `other.names` needs `@requires this.names !== other.names`. That holds for a `Map` and a `Set` too. Code that is not checked can also change the map between two calls of a method. So a method knows about its content only what its `@requires` says, and an `@invariant` can only compare a map, as in `this.names === null`. The other fields of the class can have an invariant.

After a loop that changes a map, only its `@invariant` says what any map contains. So repeat there what the method needs afterwards, such as `this.names.has(id)`.

Unsupported here are:

- `get` in code, the result of `delete`, and calls in a chain such as `this.names.set('a', 1).set('b', 2)`
- Iteration, `forEach`, `keys`, `values` and `entries`
- A map as an argument, a local, a result or a condition, so also a getter that returns it. A comparison of two maps, or of a map with `null`, is supported
- A map from anywhere else, as in `this.names = names` or `new Map(entries)`
- A method with a `ReadonlyMap` or `ReadonlySet` parameter that also changes a map in a field
- The `size` of an object without a known class in a method that changes a map in a field, because the object can be that map. Declare the type of the object as a class or a map
- A field for a `Map` where a file of the check, also one that no import connects with the class, has a class or a value that TypeScript accepts as a `Map` but that has another type, such as `class Quiet extends Map` or a package value of such a class. Its methods could do something else. A class with an unknown base class, such as a parameter of a mixin or a value of type `any`, counts too, and so does code that replaces a method, such as `m.set = f` or `Object.defineProperty(m, 'set', { value: f })`. The same holds for the other collections. With `--isolated`, only a class whose `extends` names `Map` is found, directly or through a variable of its file such as `const { Map: Base } = globalThis`, and a method that the checked file replaces

## Read a scalar array field

A synchronous method can use a field declared as an array of numbers, strings, booleans or bigints like a read-only parameter. Calls such as `this.xs.some(x => x > 0)` and `this.xs.includes(y)` work in code and contracts. A method can return the field itself with a read-only result type or return a copy such as `this.xs.slice()`. The method can replace the field with an empty array using `this.xs = []`. Later reads follow the new value, while `old(this.xs.length)` still measures the original array. Writes through other references or callees and in-place updates such as `this.xs.push(y)` are unsupported with these reads.

## Read an array of objects in a method

A method can read an array of plain objects in a parameter and in a field of `this`, with these [forms of a function](../vts/collections.md#read-an-array-of-records): lengths, fields of elements, loops, searches with a callback, `map` to numbers, `filter`, and results such as `Item | undefined`. For another form, such as `[...this.items]`, use a function.

```ts
export interface Item {
  readonly id: number;
  readonly price: number;
}

export class Cart {
  items: Item[] = [];

  /** @ensures result === undefined || result.id === id */
  find(items: readonly Item[], id: number): Item | undefined {
    return items.find((item) => item.id === id);
  }

  /**
   * @requires this.items.length > 0
   * @ensures Object.is(result, this.items[0].price)
   */
  first(): number {
    return this.items[0]!.price;
  }
}
```

- Declare the array as `Item[]` or `readonly Item[]`, where `Item` is an interface or an object type without `extends`, type parameters and tagged unions. In JavaScript, use `@typedef`. A field needs its type at its declaration in the class of the method. Objects of a class need `Array<Item>`. In a field declared as `Array<Item>` or `Array<number>`, a method can read an element at an integer variable outside a loop. For `this.points[i]`, prove `0 <= i && i < this.points.length`. Different positions can hold the same object. A method and its callees cannot mix these reads with fixed indices or writes to array cells. Fixed indices still need a stated length. An object array parameter such as `@param {Array<Point>} points` also supports an integer variable with a stated length such as `@requires points.length === 3`. Prove bounds for each index. When copying points, require distinct destination objects and exclude aliases that would overwrite a later input. Inputs can share a reference.
- The method, and every method that it calls, only reads the array and its elements. It also cannot change a field with the name of a field of the elements, such as `this.price` or `other.price`, because the array can hold that object. Move the change to a method without the array.
- Elements are assumed to have plain data fields, as a [record parameter](../vts/records.md#pass-a-record). A class declaration at the top level of the same file with a getter of such a name, as in `get price()`, stops the check of the method, because its objects can be elements. VerifyScript does not look for such a class in imported files, inside a function or in a class expression, nor for a getter in an object literal.
- Another method cannot call or override a method that reads the elements or has such an array as a parameter. A method or getter that uses only the length of the field has no such limit.
- A callback cannot read a field of `this`, as in `items.every((item) => item.price <= this.limit)`. Copy the field to a `const` before it.
- Elements of an array in a field cannot have a field with a numeric type such as `uint8` or a literal type such as `'a' | 'b'`, because nothing checks what other code stores there. A parameter can have them.
- A method that uses only the length of an array in a field can set that length, as in `this.items.length = 0`, and change other fields. A method that reads the elements, or that has such an array as a parameter, cannot change the length of any array.

## Clear a cache or reset an optional field

A field holds `null` or `undefined` only if its declaration says so. Declare `/** @type {?Array<number>} */`, `/** @type {number|null} */` or `/** @type {number|undefined} */` on the class field or on its constructor assignment. A method can then store the declared value, as in `this.cacheArcLengths = null`, and state the result with `@ensures this.cacheArcLengths === null`. A reset uses `this.bytesPerRow = undefined` and `@ensures this.bytesPerRow === undefined`.

`null` and `undefined` equal only themselves under `===` and `Object.is`. Neither equals the other or any number, so a contract that says `=== undefined` fails when the body stores `null`. A field declared `number|null` can also store a number. Compare it with `Object.is(this.rows, n)` and preserve it with `@ensures Object.is(this.rows, old(this.rows))`. Counterexamples list the field's tag as `this.rows.kind`: `0` is `null`, `1` is `undefined` and any other value is a present number.

A field declared `number|null` is never a number. Arithmetic, ordering, truthiness and a local copy are rejected, even behind a guard. Storing `null` in an undeclared field is rejected, as is storing a value the declaration omits.

A field that holds an object of a class or an array, or `null`, can be declared as `{?Box}` or `{Box | null}`. Check it before you use the object:

```js
class Box {
  constructor() {
    /** @type {number} */
    this.size = 1;
  }
}
class Holder {
  constructor() {
    /** @type {?Box} */
    this.box = null;
  }
  /** @returns {number}
   * @ensures this.box === null || Object.is(result, this.box.size) */
  boxSize() {
    return this.box ? this.box.size : 0;
  }
}
```

`this.box !== null`, `!this.box` and `this.box && this.box.size > 0` in a condition work too, and so does a constant, as in `const box = this.box; if (!box) return 0;`. A call or a store in between that can set the field to `null` ends what the check shows. A method can store `null`, an object or the value of another such field in it. `this.box !== undefined` is true, since the constructor has to set the field. Optional chaining, `??` and parameters that can be `null` are not supported.

A result can be `null` too. Write `@returns {?Box}`, and check the result of a call as you check a field:

```js
  /** @returns {?Box}
   * @ensures result === this.box */
  current() {
    return this.box;
  }
  /** @returns {number}
   * @ensures this.box === null || Object.is(result, this.box.size) */
  currentSize() {
    const box = this.current();
    return box === null ? 0 : box.size;
  }
```

A method with `@returns {Box}` has to prove that its result is not `null`.

If VerifyScript does not find the type, as in `{?Texture}` for a class of a package, a method can only compare the field with `null`, set it to `null` and copy it to a field that can be `null` too. The same goes for a name that can also mean a number or `null`.

The same goes for a result such as `{?Texture}`, `{Texture | undefined}` or `{?number}`. The method can return `null`, `undefined` or a field with such a type, if the result type lists each of the two that the field can hold. An empty body and `return;` return `undefined`. A contract can compare the result with `null` and `undefined`, but cannot use its value, not even a number. Other methods can call the method only as a statement. In a counterexample, `0` is `null`, `1` is `undefined` and any other number is a present value.

The existing `@requires this.listener === null` precondition still specializes a method to an absent collaborator.

## Model receiver state

- A field typed with an inline numeric record such as `@type {{start:number,count:number}}` supports writes to its named properties. A property can also use `float64`, as in `@type {{x: float64, y: number}}`. For a range such as `uint8`, declare a class for the object.
- A method can write to the elements of a parameter such as `@param {Array<uint8>} a` at a constant index below a stated length. `Array<number>` and all numeric types work, and each write must fit the type. For a type other than `number`, the method must write to the array itself too, not only a method that it calls. In a field, use `Array<number>` or `Array<float64>`. On an `Array<float32>` parameter, even `a[0] = a[1] + a[1]` can fail because doubling a large finite value can overflow binary32. Bound the input magnitude below `2 ** 127` or explicitly round with `Math.fround(a[1] + a[1])`.
- Use `@returns {void}` on straight-line assignment methods and specify their final fields without `result`.
- A constructor can declare typed data descriptors in `Object.defineProperties(this, ...)`. Mark a private constant with `/** @fixed x y z */` to model its fields as the literal constructor arguments. Name one field per constructor argument. `@fixedXYZ` is a legacy alias for `@fixed x y z`. The checker requires a class without `extends` whose constructor body is exactly `this.x = x; this.y = y; this.z = z;` for the named fields and parameters, in order. Other members must be methods or static blocks that only set boolean prototype flags. Elsewhere in the module, the constant may only appear inside a function, as a field read such as `X.x` or as an argument to a method of `this` or of a `this` field. A method that receives the constant must not mutate or keep it. Verified call paths check this, but other callers rely on it as a trusted obligation.
- A requirement such as `@requires this.handler === null` allows the checker to skip a guarded branch beginning with `this.handler !== null`. Checked calls must preserve the restriction.
