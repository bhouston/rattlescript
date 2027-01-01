---
title: 'Fields that hold strings, objects, collections or no value'
sidebar_label: 'Field types'
---

# Fields that hold strings, objects, collections or no value

VerifyScript treats a field as a number unless you declare another type.

For a store such as `this.start = config.start` with `config` declared as `any` or `unknown`, declare the field type explicitly. A numeric conversion such as `+this.start` can produce a number even when the field holds an object.

## Copy and compare string fields

Declare a string field with `/** @type {string} */ this.order = order` in the constructor, and a string parameter with `@param {string} order`. A method can then copy, compare, order and join strings with `+`, and call [string methods](../strings.md) such as `trim()` and `slice(0, 1)` in a body or a contract. For example, `@ensures this.order === old(other.order)` checks a copy even when the two receivers alias.

A literal union such as `@param {('low'|'medium'|'high')} precision` restricts a parameter to the listed values. A field declared with `/** @type {('low'|'medium'|'high')} */` holds one of them on entry. Each store to the field, each result of a declared union type and each argument of a call must be proved to be one of the listed values.

**Limits.**

- A string literal differs from every other literal, so `@ensures result === 'buffer'` checks `return 'buffer'`.
- `this.name = name` in a constructor takes its type from a required `@param {string} name` only when the constructor has simple parameters without defaults.
- A contract cannot read an undeclared field that the class gives a string, `null`, an array or another value that is plainly not a number.
- In a TypeScript class, `ready = false` and `name = ''` declare a boolean and a string field. Every other field needs a type unless it holds a number.
- Unions of string literals with `null`, `string` or numbers, and indexing, are unsupported in isolated methods. Plain functions support [more string operations](../strings.md).
- A default such as `order = this.order` refers to a declared string field. A numeric default may be arithmetic (`+`, `-`, `*`, `/`) over literals and numeric parameters to its left, such as `headLength = length * 0.2`.
- A default has to fit the type of its parameter, as in `b: uint8 = a + 1`. This check assumes only the `@requires` clauses before the first one that names the parameter or a later one. So write `@requires a < 255` as a clause of its own before `@requires b > a`, and not as `@requires a < 255 && b > a`.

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

A caller must pass `true`, `false` or a listed string, and each store must be proved to be one of them. With `this.mode = !!value`, the proof fails for `value = "class_only"`, because every string except `""` is truthy.

`===`, `!==`, conditions and text need no test of the type. Before you use the value as a boolean or a string, test it with `typeof this.mode === 'boolean'` or `this.mode !== 'class_only'`. A store to the field of an object that can be the same one ends what a test has shown.

**Limits.** The union can list `boolean`, `true`, `false` and string literals. In a method, `null`, `undefined` and numbers cannot join it, and a parameter with such a type cannot be optional or have a default.

## Clear a cache or reset an optional field

A field holds `null` or `undefined` only if its declaration says so. Declare `/** @type {?Array<number>} */`, `/** @type {number|null} */` or `/** @type {number|undefined} */` on the class field or on its constructor assignment. In TypeScript, an optional field such as `label?: number` can hold `undefined` too, and needs a type. A method can then store the declared value, as in `this.cacheArcLengths = null`, and state the result with `@ensures this.cacheArcLengths === null`. A reset uses `this.bytesPerRow = undefined` and `@ensures this.bytesPerRow === undefined`.

A field declared `number|null` can also store a number. Compare it with `Object.is(this.rows, n)` and preserve it with `@ensures Object.is(this.rows, old(this.rows))`.

Such a number field reads like any [value that can be missing](../supported/values.md#values-that-can-be-null-or-undefined). Use `this.rows ?? 0`, or test the field first, as in `if (this.rows !== null) return this.rows + 1`. A precondition can say that it has a value, and `!` then proves it at each use:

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

`this.box !== null`, `!this.box` and `this.box && this.box.size > 0` work as conditions too, and so does a constant, as in `const box = this.box; if (!box) return 0;`.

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

**Limits.**

- `null` and `undefined` do not equal each other, so a contract that says `=== undefined` fails when the body stores `null`.
- A field declared `number|null` cannot be the target of `+=` or `++`, or be copied directly to another field. Write `this.rows = this.rows + 1` after a test.
- A call or a store that can set the field to `null` ends what an earlier check of the field shows.
- For an object or an array that can be `null`, optional chaining, `??` and parameters are unsupported here.
- If VerifyScript does not find the type, as in `{?Texture}` for a class of a package, a method can only compare the field with `null`, set it to `null` and copy it to a field that can be `null` too.
- A result such as `{?Texture}`, `{Texture | undefined}` or `{?number}` can be `null`, `undefined` or a field with such a type, if the result type lists each of the two that the field can hold. A contract can compare the result with `null` and `undefined` but cannot use its value, and other methods can call the method only as a statement.
- A counterexample shows such a field as `this.rows.kind`: `0` is `null`, `1` is `undefined` and any other value is a present number.

## Read a nullable record

Declare the record both on the constructor parameter and where the constructor stores it. The non-null branch can read its numeric fields. In this example the other branch returns `NaN`, so the postcondition uses `Number.isNaN`.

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

A member of the record can itself be missing. For example, with `@type {{days: number | undefined}}`, the expression `this.values.days || 0` gives a number other than `NaN`. If the input is `NaN`, the fallback supplies zero. Changing the expression to `this.values.days ?? 0` would keep the `NaN`.

A method returning `string | null` can also select between a field of a class instance and `null`, as in `return this.invalid ? this.invalid.text : null`.

## Store and compare object references

Declare the field with an object type, such as `/** @type {Object} */ this.requestHeader = {}` in the constructor, and give the parameter the same type. A chainable setter `setRequestHeader(requestHeader) { this.requestHeader = requestHeader; return this; }` then satisfies `@ensures this.requestHeader === requestHeader` and `@ensures result === this`, and a method that returns the field satisfies `@ensures result === this.requestHeader`.

`===` and `!==` compare identity only. Two parameters may be the same object, a new object differs from every existing one, and `old(this.options)` names the object that a field held on entry. Later reads through the field, such as `this.header.size`, use the stored object.

**Limits.**

- The field type is never inferred.
- A field cannot share its name with an accessor or method of the class or of a base class.
- The code of a method cannot name a member with a `$`, as in `this.$total`. A parameter or a local can have such a name.
- A read through another object that may alias the one written can see the store, unless a precondition such as `@requires this !== other` separates them.
- A field of a TypeScript class can hold a named union of plain records, optionally with `null`. Check for null and test the tag before reading a scalar field that only some members have. The method cannot modify the fields of those records.
- A field declared as `Object<string, Attribute>` can be reset with `this.attributes = {}`, and `@ensures this.attributes !== old(this.attributes)` checks that the replacement is fresh. Reading and writing entries by key and looping over the keys are unsupported.
- For a parameter such as `Array<number> | Attribute`, store the other value with `if (Array.isArray(index)) { ... } else { this.index = index; }`. The assignment must be the first statement of the `else` arm.

## Compare numeric values of objects

A method can compare `+this < +other` when both objects have a checked `valueOf()` that returns a numeric field directly. For example, `@ensures Object.is(result, this.ts)` on `valueOf` lets the comparison method prove `@ensures result === (this.ts < other.ts)`. The check needs a class without inheritance or custom primitive conversion hooks. The verifier rejects this conversion when the checked files use `Symbol`, computed member names or computed writes that could affect it.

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

A method can read `size` and `has(k)`, call `set`, `add`, `delete` and `clear` as statements, and replace the map with `new Map()` without arguments. Code and contracts can also read an entry with `get`:

- `this.names.get(k)` is `undefined` for a missing key, so `this.names.get(k) === v` says that the key is there and that its value equals `v`. Use the result like any [value that can be `undefined`](../supported/values.md#values-that-can-be-null-or-undefined), as in `this.names.get(k) ?? 0`. A method can return it if its result type lists `undefined`, as in `number | undefined`.
- If the values are objects, only a contract can use `get`, in a comparison with an object. `v` cannot be `undefined` or another `get` then.
- `delete` gives whether the key was there, as in `if (this.names.delete(k))` or `return this.names.delete(k)`. Everything that JavaScript evaluates before it in the statement has to be a name or a constant, and the call cannot stand in an arm of `?:`, after `&&` or `||`, or in the condition of a loop.
- Keys compare as in JavaScript: `NaN` is one key, `0` and `-0` are one key, and objects compare by identity. The value `NaN` equals nothing, including itself.
- `old(this.names.get(k) === v)` and `old(this.names.has(k))` read the map at entry. `old(this.names).has(k)` reads the map that the field held at entry as it is now.

**Limits.**

- Keys are `number`, a numeric type, `bigint`, `string` or a class that is found. Values are `number`, `float64`, `bigint`, `string` or such a class. With other types, a method can still read `size`, call `clear` and replace the map, and call `has` and `delete` if only the value type differs.
- A `WeakMap` or `WeakSet` has object keys and no `size` or `clear`.
- Two fields can hold the same collection, also in two objects. After `this.names.set(k, v)`, a claim about `other.names` needs `@requires this.names !== other.names`.
- Code that is not checked can change the map between two calls. So a method knows about its content only what its `@requires` says, and a class `@invariant` can only compare a map, as in `this.names === null`.
- For a `Map` of class instances without invariants, `this.pools.forEach(pool => { pool.size = 0; })` can assign a numeric literal to one plain numeric field. The map keeps its entries. The checker forgets the previous values of that field on all objects because they could also be in the map.
- A typed field initializer such as `new Map<string, Entry>()` provides the key type for `has` even if the value type is a tagged union. Before a `push` to a companion array, prove its length is less than 4294967295.
- After a loop that changes a map, only the loop `@invariant` says what any map contains. Repeat there what the method needs afterwards, such as `this.names.has(id)`.
- Unsupported: the result of `set` and `add`, chained calls such as `this.names.set('a', 1).set('b', 2)`, iteration, `forEach`, `keys`, `values` and `entries`.
- A map stays in its field. It cannot be an argument, a local, a result or a condition, and it cannot come from elsewhere, as in `this.names = names` or `new Map(entries)`. It can be compared with another map or with `null`.
- A method that changes a map in a field cannot have a `ReadonlyMap` or `ReadonlySet` parameter, and cannot read the `size` of an object without a known class, because the object can be that map.
- A `Map` field is rejected if a checked file has a value that TypeScript accepts as a `Map` but whose methods could do something else, such as an object of `class Quiet extends Map` or of a class with an unknown base class, or if code replaces a method, as in `m.set = f`. The same holds for the other collections. With `--isolated`, only the checked file is searched.

## Read a scalar array field

A synchronous method can use a field declared as an array of numbers, strings, booleans or bigints like a read-only parameter. Calls such as `this.xs.some(x => x > 0)` and `this.xs.includes(y)` work in code and contracts. A method can return the field itself with a read-only result type, return a copy such as `this.xs.slice()`, or replace the field with `this.xs = []`. Later reads follow the new value, while `old(this.xs.length)` still measures the original array. A `const xs = this.xs` keeps the array that the field holds at that point.

**Limits.**

- A method that reads only the length can also store `[]` in the field of another object, as in `other.xs = []`, or call a method that does. Any other new value, such as `this.xs = [1]` or `this.xs = ys`, is unsupported.
- Writes through other references or callees and in-place updates such as `this.xs.push(y)` are unsupported with these reads. A single element such as `this.xs[0]` [can be read after `push`](#add-an-element-to-an-array-in-a-field).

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

An array has at most 4294967295 elements, so the method needs a precondition or a test that bounds the length. Two fields can hold the same array, and then both lengths change. To rule that out for fields declared as `Array<number>`, write `@requires this.xs !== this.ys`.

A synchronous method without checked callers or overrides can return an array of scalar values or `undefined`. Guard reads of the result, as in `@ensures implies(result !== undefined, result.length > limit)`.

If the elements are numbers, strings, booleans or bigints, the contract can also say what they are, as in `@ensures Object.is(this.scores[this.scores.length - 1], score)` after `this.scores.push(score)`. The elements before it stay the same. The index can be any whole number that is proved to be below the length, such as `0`, `i` or `this.scores.length - 1`.

A method can also remove the last element with `pop()` as a statement. The length then is one less, or still `0` if the array was empty. To use the element, read it first, as in `const last = this.scores[this.scores.length - 1]`.

The numbers in a pushed object literal must fit the declared types of its fields, such as `uint8`. The literal can leave out an optional field. An object of another type needs the same numeric types in its own fields, and has to declare the optional ones too.

**Limits.**

- The elements are unknown after a `push` of objects, or of values of a type such as `string | null`. A method that adds these, and every method that it calls, cannot read elements of arrays.
- A method that changes a length cannot use an element at a constant index of an array whose length is stated with `===`. State a limit instead, such as `@requires this.scores.length >= 2`.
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

The type can be `Float64Array`, `Float32Array`, `Int8Array`, `Uint8Array`, `Uint8ClampedArray`, `Int16Array`, `Uint16Array`, `Int32Array` or `Uint32Array`. VerifyScript knows the range of the elements and converts each value that the method stores, as JavaScript does. For example, storing `-1` in a `Uint8Array` gives `255`, and storing `NaN` gives `0`.

A method or a constructor can also make a new typed array, as in `this.items = new Uint32Array(n)`. Its elements are `0`. The method has to prove that `n` is an integer from 0.

**Two typed arrays can share memory,** even if they are different objects:

- After a write to one array, VerifyScript knows an element of another array of the same kind only if the arrays cannot share memory at that place. An array that the method made shares memory with no other array.
- After a write to one kind, such as `Uint8Array`, it knows only the range of the elements of the other kinds.

**Limits.**

- An index outside the array is an error, although JavaScript ignores such a write and reads `undefined`.
- An `@invariant` can use the length but not the elements.
- A statement such as `this.items.fill(value)` writes every element of a numeric typed array field. Start and end positions, `set`, `slice` and typed arrays of bigints are unsupported. `new Uint32Array(x)` needs a number for `x`, not an array or a buffer.
- Nothing may detach or resize the buffer, or change it from another thread.

## Read an array of objects in a method

A method can read an array of plain objects in a parameter and in a field of `this`, with these [forms of a function](../vts/collections.md#read-an-array-of-records): lengths, fields of elements, loops, searches with a callback, `map` to numbers, `filter`, and results such as `Item | undefined`.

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

A standalone synchronous method can take a rest parameter such as `...items: readonly Item[]`. A method can pass `[item]` or `[item, other]` to a constructor that only stores the array in a field of the same type. Use named parameters as elements. The caller can then prove the length of the stored array.

Declare the array as `Item[]` or `readonly Item[]`, where `Item` is an interface or an object type without `extends`, type parameters and tagged unions. In JavaScript, use `@typedef`. A field needs its type at its declaration in the class of the method. For another form, such as `[...this.items]`, use a function.

**Limits.**

- The method, and every method that it calls, only reads the array and its elements. It also cannot change a field with the name of a field of the elements, such as `this.price` or `other.price`, because the array can hold that object.
- Another method cannot call or override a method that reads the elements or has such an array as a parameter.
- A method that uses only the length of the field has neither limit. It can also make the array shorter, as in `this.items.length = 0`, and [add elements](#add-an-element-to-an-array-in-a-field).
- A new length has to be at most the old one, because a longer array has [holes](../supported/older-javascript.md#arrays-with-holes). This also holds for a field `length` of an object whose type is no class, because the object can be an array.
- A callback cannot read a field of `this`, as in `items.every((item) => item.price <= this.limit)`. Copy the field to a `const` before it.
- Elements of an array in a field cannot have a field with a numeric type such as `uint8` or a literal type such as `'a' | 'b'`. Elements of a parameter can.
- Elements are assumed to have plain data fields, as a [record parameter](../vts/records.md#pass-a-record). A class at the top level of the same file with a getter of such a name, as in `get price()`, stops the check of the method. VerifyScript does not look for such a getter elsewhere.
- Objects of a class need `Array<Item>`. In a field declared as `Array<Item>`, or as an array of scalars such as `number[]`, a method can read an element at an integer variable outside a loop. For `this.points[i]`, prove `0 <= i && i < this.points.length`. A method and its callees cannot mix these reads with fixed indices or writes to array cells.
- In JavaScript, a parameter such as `@param {Point[]} points` can also hold objects of a class of the same file, and follows the rules for plain objects above. The class cannot have a getter, or a subclass with one, for a field that the method reads. Its `@invariant` is not assumed for the elements.
- A parameter such as `@param {Array<Point>} points` supports an integer variable or fixed indices with a stated length such as `@requires points.length === 3`.
- Different positions can hold the same object. When copying points, require distinct destination objects and exclude aliases that would overwrite a later input.

## Model receiver state

These forms cover other kinds of state in a receiver.

- **Inline records.** A field typed with an inline numeric record such as `@type {{start:number,count:number}}` supports writes to its named properties. A property can also use `float64`, as in `@type {{x: float64, y: number}}`. For `float32`, `int` and range types such as `uint8`, initialize the record with an object literal and assign numeric literals that fit. The check considers stores by property name, including through aliases. Computed or reflective writes can prevent the proof. For computed values, declare a class for the object.
- **Array elements.** A method can write to the elements of a parameter such as `@param {Array<uint8>} a` at a constant index below a stated length. `Array<number>` and all numeric types work, and each write must fit the type. In a field, use `Array<number>` or `Array<float64>`.
- **Void methods.** Use `@returns {void}` on straight-line assignment methods and specify their final fields without `result`.
- **Absent collaborators.** A requirement such as `@requires this.handler === null` lets the checker skip a guarded branch that begins with `this.handler !== null`. Checked calls must preserve the restriction.
- **Typed descriptors.** A constructor can declare typed data descriptors in `Object.defineProperties(this, ...)`.
- **Fixed constants.** Mark a private constant with `/** @fixed x y z */` to model its fields as the literal constructor arguments, one field per argument.

**Limits.**

- On an `Array<float32>` parameter, even `a[0] = a[1] + a[1]` can fail because doubling a large finite value can overflow binary32. Bound the input magnitude below `2 ** 127` or round with `Math.fround(a[1] + a[1])`.
- For an element type other than `number`, the method must write to the array itself too, not only a method that it calls.
- `@fixed` needs a class without `extends` whose constructor body is exactly `this.x = x; this.y = y; this.z = z;` for the named fields and parameters, in order. Other members must be methods or static blocks that only set boolean prototype flags.
- Elsewhere in the module, a `@fixed` constant may only appear inside a function, as a field read such as `X.x` or as an argument to a method of `this` or of a `this` field. A method that receives it must not mutate or keep it. Verified call paths check this, and other callers are trusted to do the same.
