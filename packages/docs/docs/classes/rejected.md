---
title: 'Rejected methods and trusted fields'
sidebar_label: 'Rejected methods'
---

# Rejected methods and trusted fields

## When a method is rejected

VerifyScript reports a method or accessor that it cannot check, and still checks the others in the file. The message names the problem. Fix or remove every reported problem before you rely on a verified method of the same class, because a verified method is only as good as the rest of its class.

A rejected method stops other code in these cases:

- A method that calls it, directly or through other methods, is rejected with `Unverified callee`. The same goes for reading a rejected getter, creating an object with a rejected constructor and calling a function whose code VerifyScript cannot check.
- If its code may replace a method, the methods that use that one are rejected.
- If its code stores a value of another type in a field, as in `this.count = 'a'`, the methods that read the field are rejected.

With `--isolated`, one rejected function does not stop the other functions either, also after a TypeScript error in one of them.

These problems reject the whole file: `eval`, code that may replace a built-in object such as `Math`, CommonJS, a contract tag on a function with a mistake or in a place where nothing reads it, a syntax error, a class that is assigned or declared again, and a rejected member of a class with an [invariant about an array of records](recipes.md#check-interleaved-views-and-update-ranges).

### Stores that do not fit the type of a field

[Patterns that do not verify](../patterns.md) shows common stores of this kind and how to rewrite them. This section has the exact rules.

A checked method assumes that each field holds a value of its declared type and that the class `@invariant` holds. Code that is not checked, such as a rejected method or one without a contract, may break this. VerifyScript finds a store that TypeScript reports as a type error, with strict null checks, and rejects the methods that read the field:

```js
class Point {}
export class Node {
  constructor() {
    /** @type {Point} */
    this.point = new Point();
  }
  /** @ensures result */
  has() {
    return this.point !== null; // Error: Type 'null' is not assignable to type 'Point'
  }
  clear() {
    this.point = null;
  }
}
```

If `clear` may store `null`, declare the field as `{Point | null}`. Fix each type error. With `--isolated`, run `tsc` with `checkJs` too, since that mode does not report errors in code without a contract.

VerifyScript looks at all code of the files that it checks, also where a comment such as `@ts-ignore` or a cast such as `(p as any).x = null` hides the error. It follows a value through variables, patterns, object literals, `Object.assign`, the arguments and results of calls, and stores through an interface that an object of the class fits. A field that gets a copy of such a value, as in `this.total = this.options.size`, counts as one with a wrong value too, if the stored object has no `size` of the right type. An optional read such as `this.options?.size` can also give `undefined` if a hidden store gave `this.options` the value `null` or `undefined`. Use a default such as `this.options?.size ?? 0` if the destination needs a number. A copy of a member of an interface or of an object type, as in `this.total = box.size`, counts too if some code gives `size` a wrong value in any object that fits the type of `box`. It follows the copy through arrays, spreads, patterns, loops, a `Map` or a `Set`, callbacks and the results of functions, as in `for (const n of this.sizes) this.total = n` and `const o = { ...this.options }; this.total = o.size`. The check also covers a copy in an array, as in `this.sizes = [this.options.size]`, and a field whose object loses its size through a wider type, as in `const o: { size?: number } = this.options; o.size = undefined`. Any object that fits such a type counts there, also if the field never holds it. The value under a cast has to fit the field also where the cast is a member of a stored literal, as in `this.box = { size: {} as Size }`, or in the initial value of a field, as in `width: number = '12' as any`. If the value comes from other code with the type `unknown` or a wider type, test it instead, for example with `typeof` or `instanceof`. A cast that picks a part of a union can hide a wrong value too, so a copy of an element is rejected after `this.xs = v as number[]` with `v: number[] | string[]`. It is accepted in `if (typeof v[0] === 'number') this.xs = v as number[]` with a parameter `v`, and if the code directly before tests `typeof v[0] !== 'number'` and replaces every array of another type with a new one of numbers. Without a cast, copy the values: `for (const x of v) p.push(typeof x === 'number' ? x : x.x)`. TypeScript also accepts a `number[]` as a `(number | string)[]`. A method that reads the field `xs: number[]` is rejected if the array in it can also have such a name, as after `put(p.xs)` with `function put(w: (number | string)[])`, and if code stores a value of another type through that name. It is accepted if `put` only reads the array, stores only numbers in it, or gets a copy, as in `put([...p.xs])`. The check also follows indexed records and maps through wider types. For example, writing a string through a `Map<string, number | string>` can change a field of type `Map<string, number>`. It also rejects a method if code that is not checked can break an invariant that the method uses, by the rules of a [project check](../tsconfig.md#which-files-are-checked).

**Limits.**

- The code has to show that the object is of that class. A store through a `@typedef` of the class, a type parameter or an element of an array is not found.
- A wrong value passed through a parameter, as in `set(p, 'a')` with `function set(p, v) { p.x = v; }`, can escape the check. So can a store through a setter that keeps the value in another field, an index computed at run time, and a store in a file outside the run, such as one that only `await import('./store.js')` loads.
- A copy is not found if the code changes an array or an object through a second name, as in `const a = b; a.push(this.options.size); this.total = b[0]`, for a value whose wrong type only a function hides, and through more than four members, or more than two of an object from a package or of the type `any`. With `--isolated`, neither a field with a wrong value nor a copy of it is found if TypeScript reports no error. The check can treat different calls of the same function as using the same array.
- The result of a function with the type `() => void` can be any value, since TypeScript accepts `() => 5` for that type. So a store such as `this.name = f() ?? 'a'` counts as one with a wrong value. A result that the code ignores does no harm. Test the result with `typeof`, as in `if (typeof x === 'string') this.name = x`, or declare what the function returns. Such a value in a `Map` or a `Set` is not found.
- The checks trust untyped parameters, values from packages without type declarations, reads past the end of an array and some assertions.
- A primitive in a field of type `Object`, or of a class without members of its own such as `class Box {}`, is found directly, through a variable and as the result of a function. It is not found as an element of an array, as a default or through `Object.assign(this, …)`.
- A field without a declaration has to be declared if a pattern or a loop sets it, as in `[this.x] = xs`.
- A field with `!` that the constructor does not set, as in `size!: number`, may not be copied to another field. Give it an initializer.
- With overloads, each `return` has to fit the overload that the call uses. A function for each type avoids this.
- `Object.assign(this, patch)` with `patch: Partial<Shape>` counts as a store of a value that can be `undefined`. So does a spread, as in `this.options = { ...this.options, ...patch }`. Write each member that can be missing after it, as in `{ ...this.options, ...patch, size: patch.size ?? this.options.size }`, or give a default where the code reads it, as in `q.size ?? 1`. A check after the spread is enough too, if `undefined` does not pass it, as in `if (!Number.isInteger(c.size)) throw …` for `const c = { ...defaults, ...patch }`. It has to be in the same function and on every path to the store. Between the object and the store, the code may only read its members or copy it. `if (c.size < 0) throw …` is not enough, because `undefined` passes it. A member may be missing if the place that gets the object allows that, or does not have the member. With `exactOptionalPropertyTypes`, `Partial<Shape>` and `{ size?: number }` do not count, unless they name `undefined`. An interface, a class or another named object type with an optional member still counts, and so does `Pick` of one. A `Record<string, T>` counts if `T` does not fit a member before it. A template index signature counts for each name that matches the template. A spread of type `object` can replace any member.
- A write to `Point.prototype` counts only if the code calls a method on the prototype itself.
- With `--isolated`, VerifyScript looks only in the checked file and the files that declare its classes. For a field that holds a number, it also looks in the files that these import by a relative path, but there it finds only plain assignments such as `b.n = 'abc'`.
- A function that reads a field of a class, as in `function area(s: Shape) { return s.width; }`, is treated like a method. For an interface, an alias, a `@typedef` or an inline type, VerifyScript compares stores with the type of the parameter. It checks casts in object literals, as in `const s: Size = { width: 'a' as any }`, and writes to the keys that the function reads from a `Record` or a string index signature. A store through a wider type, as in `s.width = 'a'` with `s: { width: unknown }`, counts when VerifyScript can trace an object of the checked type to that store. A caller outside the project must check the value it passes. A store through an alias that the analysis cannot follow can go unnoticed. The same checks apply to inline numeric parameters of methods. A spread such as `{ width: 1, ...patch }` with `patch: Partial<Size>` can give an object of type `Size` an undefined `width`. This can stop the proof even if nobody passes that object to the function.

### Stores outside the range of a numeric type

For a field with a numeric type other than `float64`, such as `count: uint8`, TypeScript accepts every `number`. A method with a contract has to prove that each value it stores is in the range. Any other code that can store a value outside it stops the methods and functions that read the field, with a message such as `Field count is changed in line 9 of main.ts by code that is not checked, which can break the range of its type`.

In a class with contracts, a method without one can store a constant in the range, the length of an array, the result of a function with a contract, or a parameter, a field or a `const` variable whose declared type fits, as in `this.count = other.count`.

**Limits.**

- Every other value counts, such as `this.count++` or a parameter of type `number`. Outside classes with contracts, each store counts, except one of `0` or `1`.
- If a method with a contract stores a wrong value, that method is the error, and the methods that read the field can still be reported as verified.
- A caller that is not checked is assumed to pass a value of the declared type.
- With `--isolated`, VerifyScript does not look for these stores in code without a contract, and assumes that every field is in the range of its type. In a checked function or method, it refuses a write through a type such as `{ x: number }` if a class in the files of the run declares `x` with a narrower type and the value is not a constant that fits.

### A test that a call undoes

TypeScript accepts `if (this.g !== null) { this.clear(); this.f = this.g; }`, although `clear` can set `this.g` to `null` again. VerifyScript rejects such a store if code that can change the field runs after its first use in the function. Copy the field to a constant, and check and store that: `const g = this.g; if (g !== null) { this.clear(); this.f = g; }`.

A getter can also change the field. A property in an interface can be a getter that gives a different value on the next read, so copy it to a constant before the test. The same advice applies to a variable that another function can assign.

The rule is stricter for a store in a field of type `number`. After `if (this.last !== null)`, the store `this.shown = this.last` has to follow without a call, an operator that converts a value, a read of another field or a loop in between, because each of these can run other code. A constant has no such restriction:

```ts
export class Meter {
  private last: number | null = 0;
  private shown: number = 0;

  reset(): void {
    this.last = null;
  }

  show(): void {
    const last = this.last;
    if (last !== null) this.shown = last;
  }

  /** @ensures typeof result === 'number' */
  value(): number {
    return this.shown;
  }
}
```

**Limits.**

- The check covers a direct store and a field or variable passed directly to a function that stores its parameter in the same file. Returning the value or passing it in a more complex expression can still hide the change.

## Objects of a class

Where a type names a class, VerifyScript takes the value to be an object that this class or a subclass made with `new`. TypeScript also accepts an object literal or a value of another type with the same members, whose methods can do something else:

```ts
class Rate {
  /** @ensures result === 1 */
  get(): number {
    return 1;
  }
}
class Cart {
  /** @ensures result === 1 */
  read(rate: Rate): number {
    return rate.get();
  }
}
const total = new Cart().read({ get: () => 3 }); // Error: Rate is a class
```

VerifyScript reports such a literal, and a value of another type such as an interface or an unrelated class, wherever it stands for a `Rate`. It then checks no class in the file of `Cart`, because `Cart.read` relies on `Rate.get`. To fix it:

- Use `new Rate()`.
- Declare an `interface` or a record type if plain objects are meant.
- If you know that the value is an object of the class, test it with `priced instanceof Rate` or write `priced as Rate`.

A literal or another value is accepted if no checked method relies on the class, or if the checked methods only read fields that it gives a plain value and the class has no `@invariant`. This is common in tests, as in `box.contains({ x: 1, y: 2 })`.

**Limits.**

- `Readonly<Rate>` and an interface that extends `Rate` count as the class. `Partial<Rate>` and a `Pick` that leaves out a member accept plain objects, so a checked method cannot take a parameter of such a type.
- The code has to show the class that a subclass extends. An object of a class that extends `registry.Rate`, `make()` or a constant typed `typeof Rate` is no `Rate`, and neither is an object of a class with a class decorator, because the decorator can replace the class.
- VerifyScript usually trusts a cast. For a cast of a caught value, it also checks what the `try` block explicitly throws. For a type predicate such as `isRate(x)`, it compares the type of the argument with the asserted type.
- An object inside another value is found, as in `const line: { rate: Rate } = other`, and so is a property copied with `Object.assign` or set with `Object.defineProperty`.
- A value of type `any`, as from `JSON.parse`, `Reflect.construct` and a cast of a larger value, as in `other as { rate: Rate }`, are not found. See [what you still have to trust](../verification.md#what-you-still-have-to-trust).
- For a very large type, VerifyScript looks only at the first 2000 pairs of members and at 100 levels, and it stops earlier if TypeScript has to make more than 200,000 types for it.
- A default check looks at every file of the check, a project check also at [the other project files](../tsconfig.md#which-files-are-checked), and `--isolated` only at the checked file.

## Object types that a string or a number fits

TypeScript accepts a string for `{ length: number }` and a number for `{ toFixed(digits?: number): string }`. If a type has no required field, as `{ x?: number }` or `class Box {}`, a caller can pass any value to it through a variable of the type `{}`. VerifyScript does not take a value of such a type for an object:

- The value cannot be a condition in a method, because `''` and `0` are false. Compare it with `null` or `undefined`, as in `this.box !== null`.
- Two values cannot be compared with `===` in a method if the type accepts `NaN`, because `NaN` does not equal itself.
- If a function passes the value as `unknown` or `object`, the proof does not know that `typeof` gives `'object'`.

A required field that no string or number has, as in `{ kind: 'box'; x?: number }`, removes all three limits.

## Set a field before you read it

A field has no value until the constructor sets it. TypeScript reports only a direct read before that, so this class can hold `undefined` in a field of type `number`:

```js
export class Span {
  /** @param {number} start */
  constructor(start) {
    const span = this;
    this.next = span.start; // undefined
    this.start = start;
  }
}
```

VerifyScript follows the code that `new` runs, in its order: base classes, class fields, the constructor, and the methods, functions and callbacks that get `this` from them. If the check finds a read of a field before it is set, everything that relies on the class, a base class of it or one of its objects is rejected with `` `start` is read before the constructor sets it ``. Move `this.start = start` to the top, or give the field an initial value. If a value can be missing, add `undefined` to the type of the field.

Other code can get the new object while some of its fields are not set: a call such as `list.push(this)`, a store in another object, a callback that uses `this`, or a call such as `this.onInit()` of a function that came from outside, which gets the object as its own `this`. From then on, VerifyScript looks for every function that a call, a getter, a setter or a conversion can run, by its name and the type of its object. If such a function can read an unset field, or if the function cannot be found, VerifyScript refuses proofs that rely on fields of the class. It also follows the unset field into other objects that copy it. The message says `` `start` can be read before the constructor sets it ``.

```js
export class Task {
  /** @param {(task: Task) => number} rank */
  constructor(rank) {
    this.order = rank(this); // rank can read this.start
    this.start = 0;
  }
}
```

Set all fields first, and give the object to other code at the end of the constructor.

A helper function can spread the field into a new object early if the type of its parameter says that the field can be missing:

```js
/**
 * @param {{ options?: { size: number } }} object
 * @returns {{ size: number }}
 */
function withDefaults(object) {
  return { size: 1, ...object.options };
}

export class Shape {
  constructor() {
    /** @type {{ size: number }} */
    this.options = withDefaults(this);
    this.count = 0;
  }
  /** @ensures result === (this.count === 0) */
  isEmpty() {
    return this.count === 0;
  }
}
```

A spread adds nothing if the value is `undefined`. The other properties of the object have to give each field that the declared result requires, with no other spread and no calculated key after them. The type of the value has to give each of these fields too, or leave it out, but not make it optional. The constructor has to store the result directly in a field. The helper can also test the value or replace it, as in `object.options ?? { size: 1 }`.

A method can also read a field that the constructor leaves without a value:

```ts
export class Timer {
  start!: number; // set only in begin()
  begin(now: number): void {
    this.start = now;
  }
  /** @ensures Object.is(result, now - this.start) */
  elapsed(now: number): number {
    return now - this.start; // NaN before begin()
  }
}
```

VerifyScript rejects a method if its code or its contract reads a field that some path through the constructor may not set: `start can be undefined in a new Timer`. The other methods are checked, also one that only sets the field, such as `begin`. Give the field an initial value, or set it on every path of the constructor, for example in each arm of an `if`. If you add `undefined` to its type instead, a method can store the field and [compare it with `undefined`](fields.md#clear-a-cache-or-reset-an-optional-field), but not calculate with it.

**Limits.**

- A field counts as set if a function that certainly runs before the read sets it. The code has to call that function by its name, as a method of `this`, as a parameter of the function that runs, or through a field, a static method or a constant object that no other code writes to. A value that a callback, a helper function or a pattern such as `[this.x] = pair` stores does not count.
- In a method, the `@ensures` and the code below an unconditional store of the field can read it. So can a postcondition after a direct, unconditional call such as `this.set(0)` to a method of the same class that subclasses leave in place. An `old(...)` read still needs an entry value.
- A read that only tests the value, as in `if (this.cache === undefined)`, or passes it to the global `clearTimeout` or `clearInterval` is accepted in a constructor and in a method that it calls. It is not accepted in a method with a contract, in a class with an `@invariant`, or in a method that these call.
- An async function that the constructor calls can read a field below a statement such as `await ready;` or `const data = await load();` if no constructor sets the field. The statement has to run on every path to the read. A field that a constructor sets after the call still counts as read early, because the constructor can throw before it sets the field. After an `await` inside a larger expression or a `for await`, and in a `finally` block, any read still counts as early.
- An early read in a spread is not accepted if the constructor, the helper or the code that calls them has a contract, or if the class has an `@invariant`. It is also not accepted if the type of the value leaves out `undefined`, as with `any`, `object`, the class itself or an index signature.
- In a JavaScript file, a statement such as `this.start;`, or `Timer.prototype.start;` after the class, with a `@type` comment in front of it only declares the field, like `start: number;` in TypeScript. It gives no value, so the constructor still has to set the field.
- A field in a JavaScript file that has no `@type` and gets a number that can be `undefined`, such as an optional parameter, counts as a field that may not be set.
- A field that only an interface with the name of the class declares has to be declared in the class itself if its type is `any` or a union such as `number | undefined`, or if it comes from an index signature.
- `undefined!`, `null as any` and the like count as no value where a class field or a constructor stores them. In a method they count as a [value of another type](#stores-that-do-not-fit-the-type-of-a-field).
- With `interface Clock { start: number }`, a call such as `show(new Timer())` gives a `clock: Clock` that has no `start`. VerifyScript rejects a function or a method that reads the field through that type. It does not see an object inside a larger one, as where a `{ timer: Timer }` becomes a `{ timer: Clock }`.
- With `--isolated`, VerifyScript looks at the classes with contracts and at those whose members they use, in the checked file and the files that it imports. There, a field that the class neither declares nor sets with `this.x = value` is an input, which you can [check in a test](isolated.md#check-field-assumptions-in-library-tests).
- A function that comes from a parameter of the constructor, from an element of a list or a map, or from a package without a source cannot be found. So a call such as `emitter.on('change', this.update, this)` of a package has to come after the last field. After `Object.assign(this, options)`, a call such as `this.init()` has to come after it too, because `options` can have more members than its type says.
- A timer, `then` of a promise and `addEventListener` run their function after the constructor. `this.update.bind(this)` runs nothing.
- A function that uses the new object, such as `this.update = this.update.bind(this)`, can stay in a field of that object before the last field is set. Passing it to other code or storing it elsewhere has to come after the last field.

**Not found.** A proof can rely on a field that is `undefined` in these cases:

- code that replaces a method of a class under a key known only at run time, in an object of type `any`
- `undefined` copied from an optional member with `Object.assign(this, options)`, from an element that an array does not have, as in `this.start = times[3]`, or from a field that another object has not set
- code without a source, such as a package with only a `.d.ts` file, whose classes are trusted to set their fields
