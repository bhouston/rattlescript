---
title: 'Rejected methods and trusted fields'
sidebar_label: 'Rejected methods'
---

# Rejected methods and trusted fields

VerifyScript reports a method that it cannot check and still checks the others. This page says when one problem stops other methods too, which values it takes to fit a field or a class type, and what it does not find.

This page belongs to the guide to [class methods](../classes.md), which starts with a first example.

## When a method is rejected

A method or accessor that VerifyScript cannot check is reported, and the others in the file are still checked. With `--isolated`, this holds for functions too, also after a TypeScript error in one of them. A method that calls a rejected one, directly or through other methods, is rejected with `Unverified callee`. The same goes for reading a rejected getter, creating an object with a rejected constructor and calling a function whose code VerifyScript cannot check.

The code of a rejected method still counts. If it may replace a method, the methods that use that one are rejected, and if it stores a value of another type in a field, as in `this.count = 'a'`, so are the methods that read the field. These problems reject the whole file: `eval`, code that may replace a built-in object such as `Math`, CommonJS, a contract tag on a function with a mistake or in a place where nothing reads it, a syntax error, a class that is assigned or declared again, and a rejected member of a class with an [invariant about an array of records](recipes.md#check-interleaved-views-and-update-ranges).

The other methods still assume that each field holds a value of its declared type and that the class `@invariant` holds. Code that is not checked, such as a rejected method or one without a contract, may break this. VerifyScript finds a store that TypeScript reports as a type error, with strict null checks, and rejects the methods that read the field. The code has to show that the object is of that class: a store through a `@typedef` of the class, a type parameter or an element of an array is not found. It looks at all code of the files that it checks, such as functions, top-level code and other classes, also where a comment such as `@ts-ignore` hides the error. VerifyScript also rejects a method if code that is not checked can break an invariant that it uses, by the rules of a [project check](../tsconfig.md#which-files-are-checked). With `--isolated`, VerifyScript looks only in the checked file and the files that declare its classes. For a field that holds a number, it also looks in the files that these import by a relative path, but there it finds only plain assignments, such as `b.n = 'abc'`, and no patterns, such as `[b.n] = ['abc']`:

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

If `clear` may store `null`, declare the field as `{Point | null}`. In a method with a contract, the solver proves that a value that can be `null`, or that has to be one of several literals, fits the field.

These count too: `mode += 'x'` for a field of type `'on' | 'off'`, and a store under a key of type `K extends keyof T`. A field without a declaration has to be declared if a pattern or a loop sets it, as in `[this.x] = xs`.

The error has to stand at the store, or where a variable that the value comes from gets its own value, as in `const o: { n: number } = { n: 'a' }; const { n } = o; p.x = n;`. In the constructor of a derived class in JavaScript, the value has to fit the type that the base class gives the field. If the value is the result of a function or a getter, as in `this.x = size()`, each `return` of that function has to fit its declared type, and so does the result of a function that it returns. With overloads, each `return` has to fit the overload that the call uses, also one that only a call by another overload reaches, as after `typeof a === 'string'`. A function for each type avoids this. A field with `!` that the constructor does not set, as in `size!: number`, may not be copied to another field: give it an initializer. VerifyScript follows such a value through variables, patterns, object literals, `Object.assign` and the arguments of a call. It also checks a literal index in a local array or rest parameter, an array literal spread into a call and the first parameter of an inline `forEach` callback on a literal array. Other callbacks and indices computed at run time can still hide the missing value. The properties that `Object.assign(this, patch)` copies have to fit too, so `patch: Partial<Shape>` counts as a value that can be `undefined`. An array that a constant takes from a field, as in `const list = p.list; list[0] = 'a'`, counts as the field, except that a caller is trusted if the value is a parameter with several types and one of them fits: `list[0] = n` is accepted with `@param {number} [n]` and with `@param {number | Point} n`. VerifyScript also checks a call in an object literal when the code reads the property back, as in `const o = { n: size() }; p.x = o.n`, `const { n } = { n: size() }; p.x = n` or `p.x = make().n` with `function make() { return { n: size() }; }`. A field read from an object literal passed to a parameter has to fit the declared field type. VerifyScript also checks results from callbacks passed directly to a function, overrides in derived classes and calls in field initializers. A wrong value passed through a parameter, as in `set(p, 'a')` with `function set(p, v) { p.x = v; }`, can still escape the check. So can a store through a setter that keeps the value in another field, or a store in a file outside the run, such as one that only `await import('./store.js')` loads. Fix each type error, and with `--isolated` run `tsc` with `checkJs` too, since that mode does not report errors in code without a contract.

A store through an interface or a type such as `{ size: number | null }` counts as well, if an object of the class or of a subclass fits that type and the value does not fit the field.

VerifyScript also checks the type before a direct cast on the receiver or value of a store, as in `(p as any).x = null` and `p.x = null as unknown as number`. It checks the string index type of a dictionary copied with `Object.assign`. A write to `Point.prototype` leaves the own fields of new points alone, but counts if the code calls a method on the prototype itself. For a function that reads a field through a named interface, stores through that same interface count too.

The checks still trust untyped parameters, values from packages without type declarations, reads past the end of an array and some assertions. VerifyScript also reports a number, a string or another primitive in a field of type `Object`, or of a class without members of its own, such as `class Box {}`. It finds the value directly, through a variable and as the result of a function, but not, among others, as an element of an array, as a default or through `Object.assign(this, …)`. A verified method is therefore only as good as the rest of its class: fix or remove every reported problem before you rely on it.

The same holds for a function that reads a field of a class, as in `function area(s: Shape) { return s.width; }`. Under an interface or a type such as `{ width: number }`, VerifyScript does not look for such stores in every class of the same shape. A caller outside the project must check the value it passes. For example, if `shape.clear()` sets `shape.width` to `null`, that object no longer meets the requirements of `area(s: { width: number })`, even if TypeScript accepts the call.

For a field with a numeric type other than `float64`, such as `count: uint8`, TypeScript accepts every `number`. A method with a contract has to prove that each value it stores is in the range. Any other code that can store a value outside it stops the methods and functions that read the field. For example, the check can report `Field count is changed in line 9 of main.ts by code that is not checked, which can break the range of its type`. In a class with contracts, a method without one can store a constant in the range, the length of an array, the result of a function with a contract, or a parameter, a field or a `const` variable whose declared type fits, as in `this.count = other.count`. Every other value counts, such as `this.count++` or a parameter of type `number`. Outside these classes, each store counts, except one of `0` or `1`. If a method with a contract stores a wrong value, that method is the error, and the methods that read the field can still be reported as verified. VerifyScript still assumes that a caller that is not checked passes a value of the declared type. With `--isolated`, it does not look for these stores and assumes that every field is in the range of its type.

TypeScript also accepts `if (this.g !== null) { this.clear(); this.f = this.g; }`, although `clear` can set `this.g` to `null` again. VerifyScript rejects a store like this one if code that can change the field runs after its first use in the function. Copy the field to a constant, and check and store that: `const g = this.g; if (g !== null) { this.clear(); this.f = g; }`. It finds only a value that the function itself stores, and not one that it returns or passes on after such a call.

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

VerifyScript reports such a literal for a parameter, a field, a variable, an element of an array or a result, also with `as Rate` or in one arm of a conditional. `Readonly<Rate>` and an interface that extends `Rate` count as the class too. It then checks no class in the file of `Cart`, because `Cart.read` relies on `Rate.get`. Use `new Rate()`, or declare an `interface` or a record type if plain objects are meant.

It reports a value of another type in the same way, such as one of an interface or of an unrelated class, also in an array, a `Map` or another generic type:

```ts
interface Priced {
  get(): number;
}
function total(cart: Cart, priced: Priced) {
  return cart.read(priced); // Error: Rate is a class
}
```

The code has to show the class that a subclass extends, because the type of `Base` in `const Base: typeof Rate = Other` can be wrong. An object of `class Fast extends Base` is then no `Rate`, and neither is one of a class that extends `registry.Rate` or `make()`. `new Base()` is no `Rate` either, also where the code gives `Other` to a parameter or a field of type `typeof Rate`. An object of a class with a class decorator does not count as one of its base class, because the decorator can replace the class.

If you know that the value is an object of the class, test it with `priced instanceof Rate` or write `priced as Rate`. VerifyScript usually trusts such a cast. For a cast of a caught value, it also checks what the corresponding `try` block explicitly throws. For a type predicate such as `isRate(x)`, it compares the type of the argument or its initializer with the asserted type.

A literal or another value is accepted if no checked method relies on the class, or if the checked methods only read fields that it gives a plain value and the class has no `@invariant`. This is common in tests, as in `box.contains({ x: 1, y: 2 })`. `Partial<Rate>` and a `Pick` that leaves out a member do not fit where a `Rate` is expected, so they accept plain objects. A checked method cannot take a parameter of such a type. A default check looks at every file of the check, and a project check also at [the other project files](../tsconfig.md#which-files-are-checked), and `--isolated` only at the checked file.

VerifyScript also finds an object inside another value, as in `const line: { rate: Rate } = other`, a function that returns the other type, and a field that a subclass declares again with another class. A second choice such as `object` in `{ rate: Rate } | object` does not prevent a check of `rate`. The check includes properties copied with `Object.assign` or set by a value descriptor with `Object.defineProperty`. If a static method returns `new this()`, the class that calls the method matters even when it copied the method from another class.

VerifyScript follows a chain of types from a scene to its layers and their groups. A generic type can also make a new type from its own argument in each step, as in `interface Page<T> { pages: Page<T[]> }`. At the second such step VerifyScript compares the arguments of matching generic types and stops expanding their members. This also checks a builder whose last step alone returns the type argument. For a very large type it looks only at the first 2000 pairs of members and at 100 levels, and it stops earlier if TypeScript has to make more than 200,000 types for it. A value of type `any`, as from `JSON.parse`, and `Reflect.construct` are not found, and neither is a cast of a larger value, as in `other as { rate: Rate }`. See [what you still have to trust](../verification.md#what-you-still-have-to-trust).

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

VerifyScript looks for the common forms of this mistake. It follows the code that `new` runs, in its order:

- base classes, class fields and the constructor
- the methods, getters and setters that they use through `this`, `super` or a local name for `this`
- functions that get `this` or an object that holds it, also through `import * as`, an object, a list, another name, a default or a rest parameter
- local functions and classes, other constructors, and callbacks of built-in methods such as `forEach` and `reduce`, including their receiver or initial value
- `this` in a list, a `Map`, a static field or a variable of the module, and a local name that is `this` only in some cases
- arguments supplied by `bind`, a list literal passed to `apply` or `Reflect.apply`, and reads through `arguments[0]`
- calls after a captured variable or a field has changed, and recursive calls that pass the object to a different parameter
- setters that `Object.assign` runs, and implicit calls such as `toString` in `'' + this`

If it finds a field that can be read before it is set, everything that relies on the class, a base class of it or one of its objects is rejected with `` `start` is read before the constructor sets it ``. Move `this.start = start` to the top, or give the field an initial value. If a value can be missing, add `undefined` to the type of the field.

A field also counts as set if a function that runs before the read sets it. The call has to certainly run that function. So the code calls it by its name, as a method of `this`, as a parameter of the function that runs, or through a field, a static method or a constant object that no other code writes to. After `Object.assign(this, options)` with a parameter, even an extra property that the type of `options` omits can replace a method. An argument of type `any` also gives no assurance that a particular field was set.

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

VerifyScript rejects a method if its code or its contract reads a field that some path through the constructor may not set, as here, with an assignment only in an `if`, or in a subclass that declares the field again: `start can be undefined in a new Timer`. This includes a `@requires` about the field. The same holds for a field in a JavaScript file that has no `@type` and gets a number that can be `undefined`, such as an optional parameter. The other methods are checked, also one that only sets it, such as `begin`. If a statement of a method outside of `if` and loops stores the field, its `@ensures` and the code below that statement can read it. A postcondition can also use a field set by a direct, unconditional call such as `this.set(0)`. The same class must declare the callee, its body must assign the field unconditionally, and subclasses must leave the callee in place. An `old(...)` read still needs an entry value. Give the field an initial value, or set it on every path, for example in each arm of an `if` or of `?:`. A setter can also skip a store after `if (this._y === value) return` when the constructor supplies a required numeric parameter or a numeric literal. Comparing two fields that may both be unset cannot establish that either holds a value. The same holds for a field that only an interface with the name of the class declares. If its type is `any` or a union such as `number | undefined`, or if it comes from an index signature, the class must declare the field itself. VerifyScript follows statements of the constructor, `super(...)`, and methods and setters called on `this`. A parameterless helper with only `@ensures true` can start with `if (this.field === undefined) return;` without making unrelated methods fail the early-read check. This exception requires an unchecked caller and a class without invariants. It does not count a value that a callback, a helper function or a pattern such as `[this.x] = pair` stores. If you add `undefined` to its type instead, a method can store the field and [compare it with `undefined`](fields.md#clear-a-cache-or-reset-an-optional-field), but not calculate with it.

In a constructor, a read that only tests the value is accepted, as in `if (this.cache === undefined)`. The same holds in a method that the constructor calls, but not in one with a contract, in a method of a class with an `@invariant`, or in one that such a method calls: a proof takes the field as set there. With `--isolated`, VerifyScript looks at the classes with contracts and at those whose members they use, in the checked file and the files that it imports. There, a field that the class neither declares nor sets with `this.x = value` is an input, which you can [check in a test](isolated.md#check-field-assumptions-in-library-tests).

**Other ways to read a field early are not found,** and a proof can then rely on a field that is `undefined`. Examples are:

- a function that gets `this` through an argument list built at run time, or through `call` if the function comes from a list
- a function or an object whose type is `any` that code accesses through several aliases
- a callback that another object keeps under a dynamic key and calls before the constructor ends
- recursion that changes a value inside another object or passes callbacks through several nested calls
- a key that is only known at run time
- code without a source, such as a package with only a `.d.ts` file. Its classes are trusted to set their fields.

Set each field at the top of the constructor, before `this` goes to other code.

**A value can hide that it is missing.** VerifyScript treats `undefined!`, `null as any` and the like as no value where a class field or a constructor stores them, including through a local constant. In a method they count as a [value of another type](#when-a-method-is-rejected).

**An interface can stand for such an object.** With `interface Clock { start: number }`, a call such as `show(new Timer())` gives a `clock: Clock` that has no `start`. VerifyScript looks for the places where the code uses an object of a class as an interface or as a type such as `{ start: number }`: arguments, results, stores, casts, and elements of an array. It rejects a function or a method that reads the field through that type. It does not see an object inside a larger one, as where a `{ timer: Timer }` becomes a `{ timer: Clock }`.

VerifyScript assumes that a constructor does none of these:

- call a method that other code replaces, in a subclass whose base class cannot be told, such as `class Slow extends mixin(Timer)`, or in a subclass of another object that it passes `this` to
- write a field through a setter that `Object.defineProperty` hides on the object
- copy `undefined` from an optional member with `Object.assign(this, options)`, from an element that an array does not have, as in `this.start = times[3]`, or from a field that another object has not set
- set a field that the class does not declare only with `this.start ??= value` in JavaScript
