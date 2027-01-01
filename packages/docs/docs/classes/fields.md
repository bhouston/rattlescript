---
title: 'Fields that hold strings, objects, collections or no value'
sidebar_label: 'Field types'
---

# Fields that hold strings, objects, collections or no value

VerifyScript treats a field as a number unless you declare another type. Declare the type on the class field or on its assignment in the constructor.

## Copy and compare string fields

Declare a string field with `/** @type {string} */ this.order = order` in the constructor, and a string parameter with `@param {string} order`. A method can then copy, compare and join strings, and call [string methods](../strings.md) such as `trim()` and `slice(0, 1)` in a body or a contract. For example, `@ensures this.order === old(other.order)` checks a copy even when `other` is `this`.

A literal union such as `/** @type {('low'|'medium'|'high')} */` restricts a field or a parameter to the listed values. Each store, result and argument of that type must be proved to be one of them.

**Limits.**

- In a TypeScript class, `ready = false` and `name = ''` declare a boolean and a string field. Every other field needs a type unless it holds a number.
- A contract cannot read an undeclared field that the class gives a string, `null`, an array or another value that is not a number.
- Unions of string literals with `null`, `string` or numbers are unsupported in isolated methods.

## Combine booleans with listed strings

A setting that is on, off or has a named mode can be declared as `boolean | "class_only"`, on a field, a parameter and a result:

```js
export class Settings {
  /** @type {boolean | "class_only"} */
  mode = false;

  /**
   * @param {boolean | "class_only"} value
   * @returns {void}
   * @ensures this.mode === value
   */
  setMode(value) {
    this.mode = value;
  }
}
```

Each store must be proved to be `true`, `false` or a listed string. With `this.mode = !!value`, the proof fails for `value = "class_only"`, because every string except `""` is truthy.

Before you use the value as a boolean or a string, test it with `typeof this.mode === 'boolean'` or `this.mode !== 'class_only'`.

## Clear a cache or reset an optional field

A field holds `null` or `undefined` only if its declaration says so, as in `/** @type {?Array<number>} */`, `/** @type {number|null} */` or `label?: number` in TypeScript. A method can then store the value, as in `this.cacheArcLengths = null`, and state the result with `@ensures this.cacheArcLengths === null`.

A number field that can be missing reads like any [value that can be missing](../supported/values.md#values-that-can-be-null-or-undefined). Use `this.rows ?? 0`, or test the field first. A precondition can say that it has a value:

```ts
export class Slot {
  start: number | undefined;

  /**
   * @requires this.start !== undefined
   * @ensures Object.is(result, now - this.start!)
   */
  elapsed(now: number): number {
    return now - this.start!;
  }
}
```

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

`this.box !== null`, `!this.box` and `this.box && this.box.size > 0` work as conditions too. A result can be `null` with `@returns {?Box}`. A method with `@returns {Box}` has to prove that its result is not `null`.

**Limits.**

- `null` and `undefined` do not equal each other, so a contract that says `=== undefined` fails when the body stores `null`.
- A field declared `number|null` cannot be the target of `+=` or `++`. Write `this.rows = this.rows + 1` after a test.
- A call or a store that can set the field to `null` ends what an earlier test of the field shows.
- For an object or an array that can be `null`, optional chaining, `??` and parameters are unsupported here.
- If VerifyScript does not find the class, as in `{?Texture}` for a class of a package, a method can only compare the field with `null`, set it to `null` and copy it to a field that can be `null` too.
- A counterexample shows such a field as `this.rows.kind`: `0` is `null`, `1` is `undefined` and any other value is a present number.

## Read a nullable record

Declare the record type both on the constructor parameter and where the constructor stores it. The non-null branch can read its numeric fields.

```js
export class Moment {
  /** @param {{year: number, month: number} | null} fields */
  constructor(fields) {
    /** @type {{year: number, month: number} | null} */
    this.fields = fields;
  }

  /**
   * @returns {number}
   * @ensures implies(this.fields === null, Number.isNaN(result))
   */
  year() {
    return this.fields !== null ? this.fields.year : NaN;
  }
}
```

A field of a TypeScript class can hold a named union of plain records, optionally with `null`. Check for null and test the tag before reading a scalar field that only some members have. The method cannot modify the fields of those records.

## Store and compare object references

Declare the field with an object type, such as `/** @type {Object} */ this.requestHeader = {}` in the constructor, and give the parameter the same type. A chainable setter `setRequestHeader(requestHeader) { this.requestHeader = requestHeader; return this; }` then satisfies `@ensures this.requestHeader === requestHeader` and `@ensures result === this`.

`===` and `!==` compare identity. Two parameters may be the same object, a new object differs from every existing one, and `old(this.options)` names the object that a field held on entry.

**Limits.**

- The field type is never inferred.
- A read through another object that may be the one written can see the store, unless a precondition such as `@requires this !== other` separates them.
- A field declared as `Object<string, Attribute>` can be reset with `this.attributes = {}`. Reading and writing entries by key are unsupported.

## Compare numeric values of objects

A method can compare `+this < +other` when both objects have a checked `valueOf()` that returns a numeric field directly. For example, `@ensures Object.is(result, this.ts)` on `valueOf` lets the comparison method prove `@ensures result === (this.ts < other.ts)`. The class cannot have a base class.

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

A method can read `size`, `has(k)` and `get(k)`, call `set`, `add`, `delete` and `clear` as statements, and replace the map with `new Map()`.

- `this.names.get(k)` is `undefined` for a missing key. Use it like any [value that can be `undefined`](../supported/values.md#values-that-can-be-null-or-undefined), as in `this.names.get(k) ?? 0`.
- `delete` gives whether the key was there, as in `if (this.names.delete(k))`.
- Keys compare as in JavaScript: `NaN` is one key, `0` and `-0` are one key, and objects compare by identity.
- `old(this.names.has(k))` reads the map at entry.

**Limits.**

- Keys are numbers, bigints, strings or objects of a class that is found. Values are the same kinds.
- Two fields can hold the same collection. After `this.names.set(k, v)`, a claim about `other.names` needs `@requires this.names !== other.names`.
- Code that is not checked can change the map between two calls. So a method knows about its content only what its `@requires` says, and a class `@invariant` cannot describe the content.
- After a loop that changes a map, only the loop `@invariant` says what the map contains.
- A map stays in its field. It cannot be an argument, a local or a result, and it cannot come from elsewhere, as in `this.names = names` or `new Map(entries)`.
- For a `Map` of class instances without invariants, `this.pools.forEach(pool => { pool.size = 0; })` can assign a numeric literal to one plain numeric field. The map keeps its entries. The checker forgets the previous values of that field on all objects because they could also be in the map.
- A typed field initializer such as `new Map<string, Entry>()` provides the key type for `has` even if the value type is a tagged union. Before a `push` to a companion array, prove its length is less than 4294967295.
- A method can return `this.names.keys().next().value` for a Map with string keys. An empty Map gives `undefined`. A nonempty Map can have a key of a different type through an alias, so only the empty case is known.
- For an optional array result from `this.map.get(key)`, a missing key gives `undefined`. The verifier does not track the elements of this result.
- Unsupported: the result of `set` and `add`, iteration, other uses of `forEach` and `keys`, and calls to `values` and `entries`.

## Read a scalar array field

A synchronous method can use a field declared as an array of numbers, strings, booleans or bigints like a read-only parameter. Calls such as `this.xs.some(x => x > 0)` and `this.xs.includes(y)` work in code and contracts. A method can return a copy such as `this.xs.slice()`, or replace the field with `this.xs = []`.

A method with these reads cannot change the array in place, as in `this.xs.push(y)`, or store another value than `[]`.

A synchronous method without checked callers or overrides can return an array of scalar values or `undefined`. Guard reads of the result, as in `@ensures implies(result !== undefined, result.length > limit)`.

## Add an element to an array in a field

A method can add elements to an array in a field with `push` as a statement. The contract can say how the length changes:

```ts
interface Item {
  id: number;
  score: number;
}

export class Best {
  items: Item[] = [];

  /**
   * @requires this.items.length < 1000
   * @ensures this.items.length === old(this.items.length) + 1
   */
  add(item: Item): void {
    this.items.push(item);
  }
}
```

An array has at most 4294967295 elements, so the method needs a precondition or a test that bounds the length. Two fields can hold the same array, and then both lengths change. Rule that out with `@requires this.xs !== this.ys`.

If the elements are numbers, strings, booleans or bigints, the contract can also name them, as in `@ensures Object.is(this.scores[this.scores.length - 1], score)` after `this.scores.push(score)`. The elements before it stay the same.

A method can also remove the last element with `pop()` as a statement.

**Limits.**

- The elements are unknown after a `push` of objects. A method that adds objects cannot read elements of arrays.
- A loop can read a scalar array field at a calculated index. Prove the index in bounds from the loop invariant. For a binary search, use `low + ((high - low) >>> 1)`. The sum in `(low + high) >>> 1` wraps at 2³² and can give an index below `low`.
- The method cannot have a parameter that is a read-only array, because it can be the array in the field.
- The result of `push` or `pop`, a spread such as `push(...xs)`, and other methods that change an array, such as `shift`, are unsupported.

## Use a typed array in a field

A method can read and write the elements of a typed array in a field, at any index that it proves to be in bounds:

```ts
export class Lengths {
  used = 0;
  items = new Uint32Array(16);

  /**
   * @requires Number.isSafeInteger(this.used) && 0 <= this.used && this.used < this.items.length
   * @ensures this.items[old(this.used)] === length >>> 0
   * @ensures this.used === old(this.used) + 1
   */
  add(length: number): void {
    this.items[this.used] = length;
    this.used += 1;
  }

  /**
   * @requires Number.isSafeInteger(i) && 0 <= i && i < this.items.length
   * @ensures result >= 0
   */
  at(i: number): number {
    return this.items[i];
  }
}
```

The type can be `Float64Array`, `Float32Array`, `Int8Array`, `Uint8Array`, `Uint8ClampedArray`, `Int16Array`, `Uint16Array`, `Int32Array` or `Uint32Array`. VerifyScript knows the range of the elements and converts each stored value as JavaScript does. For example, storing `-1` in a `Uint8Array` gives `255`.

A method or a constructor can also make a new typed array, as in `this.items = new Uint32Array(n)`. The method has to prove that `n` is an integer from 0.

In a TypeScript class, a declaration such as `private readonly low = new Uint32Array(4)` can establish `this.low.length === 4` as a checked class invariant. This requires a literal length, a contract on every method and a class without a base, an explicit constructor or a written invariant. As with a written invariant, callers outside the checked program must preserve the length.

Two typed arrays can share memory. After a write to one array, VerifyScript knows an element of another array only if the two cannot share memory at that place. An array that the method made shares memory with no other array.

**Limits.**

- An index outside the array is an error, although JavaScript ignores such a write and reads `undefined`.
- An `@invariant` can use the length but not the elements.
- A statement such as `this.items.fill(value)` writes every element of a numeric typed array field. Start and end positions, `set`, `slice` and typed arrays of bigints are unsupported. `new Uint32Array(x)` needs a number for `x`, not an array or a buffer.
- VerifyScript assumes that nothing detaches or resizes the buffer, or changes it from another thread.

## Read an array of objects in a method

A method can read an array of plain objects in a parameter and in a field of `this`, with the same [forms as a function](../vts/collections.md#read-an-array-of-records): lengths, fields of elements, loops, searches with a callback, `map` to numbers, `filter`, and results such as `Item | undefined`.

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

Declare the array as `Item[]` or `readonly Item[]`, where `Item` is an interface or an object type. In JavaScript, use `@typedef`. For objects of a class, write `Array<Item>`.

**Limits.**

- The method, and every method that it calls, only reads the array and its elements. It also cannot change a field with the name of a field of the elements, such as `this.price`, because the array can hold that object.
- Another method cannot call or override a method that reads the elements.
- A method that uses only the length has neither limit. It can also make the array shorter, as in `this.items.length = 0`, and [add elements](#add-an-element-to-an-array-in-a-field).
- A callback cannot read a field of `this`. Copy the field to a `const` before it.
- Elements are assumed to have plain data fields, as a [record parameter](../vts/records.md#pass-a-record). VerifyScript looks for a getter of such a name only in the classes at the top level of the same file.
- Different positions can hold the same object.
- In JavaScript, a parameter such as `@param {Point[]} points` can hold objects of a class of the same file. The `@invariant` of that class is not assumed for the elements.

A standalone synchronous method can take a rest parameter such as `...items: readonly Item[]`. A method can pass `[item]` or `[item, other]` to a constructor that only stores the array in a field of the same type. Use named parameters as elements. The caller can then prove the length of the stored array.

## Model receiver state

These forms cover other kinds of state in a receiver.

- **Inline records.** A field typed with an inline numeric record such as `@type {{start:number,count:number}}` supports writes to its named properties.
- **Array elements.** A method can write to the elements of a parameter such as `@param {Array<uint8>} a` at a constant index below a stated length. Each write must fit the type. In a field, use `Array<number>` or `Array<float64>`.
- **Void methods.** Use `@returns {void}` and specify the final fields without `result`.
- **Absent collaborators.** A requirement such as `@requires this.handler === null` lets the checker skip a branch that begins with `this.handler !== null`.
- **Fixed constants.** Mark a private constant with `/** @fixed x y z */` to model its fields as the literal constructor arguments, one field per argument. The class needs a constructor whose body is exactly `this.x = x; this.y = y; this.z = z;`. A method that receives the constant must not change or keep it. Verified call paths check this, and other callers are trusted to do the same.
