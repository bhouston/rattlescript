---
title: 'Class syntax, parameters and invariants'
sidebar_label: 'Syntax and invariants'
---

# Class syntax, parameters and invariants

A class with contracts can use most TypeScript class syntax, optional parameters, private members and a class `@invariant`. This page lists what is accepted, what is rejected and what an invariant requires of a constructor, a method and a `throw`.

This page belongs to the guide to [class methods](../classes.md), which starts with a first example.

## TypeScript and class syntax

When checking contracts only, a type error in a direct assignment to another field can leave a simple numeric getter or reset checkable. The getter returns a field and checks `Object.is(result, this.field)`. The reset assigns a numeric literal and checks the assigned value. These proofs use no assumptions about the incoming values of other fields. The type error still blocks code that depends on the class.

Top-level functions in the same module keep the ordinary checker and its features. A class method can call a top-level helper only through the [isolated helper rules](aliasing-and-calls.md#follow-calls-between-methods). The checker uses `float64` for plain `number`, unless you pass `--safe-integer`, and allows ten seconds per solver query. In TypeScript, type annotations become JSDoc types, and `public`, `private`, `protected`, `readonly`, `override` and `abstract` are dropped, as are type arguments in expressions such as `new Map<string, number>()`. A method can also use a class that the file imports from another TypeScript or JavaScript file of the project, also through a re-export or with `import type`. `implements` has no effect at run time, so a class can have it, but a method does not know a contract that stands in the interface. A class can extend another class of the project, as described in [subclasses](inheritance.md#subclasses). Classes with decorators, static blocks or computed member names are reported as unsupported. A static field can have any initial value, such as `static readonly max = 60`. It runs when the module loads, so VerifyScript treats it like the value of a module constant that is not checked: a method cannot read it, and code in it that may replace a method or a built-in is reported. A class with only fields and getters can have an empty constructor with [numeric parameter properties](../unsupported.md#parameter-properties), such as `constructor(public width = 300) {}`. Optional fields, other parameter properties, and other TypeScript syntax inside a class, such as `as` casts or type parameters, are rejected. An optional field, an unsupported parameter property or a contract inside a static initializer still allows unrelated classes in the file to be checked. A method cannot use such a class either, nor one to which an interface of the same name adds members. `x!` works if `x` is an element of an array, and where the code uses the value at once, as in `this.next!.count`, `x! < 3` or `x!()`. It proves nothing: the index must be below the length, and an object that can be null must be shown to be there.

## Local variables

A method can read scalar data fields from a class instance with `const { width, height: h } = this.size;`. The method evaluates the object once and reads the fields in order. Give an accessor, a nested pattern or a default its own statement.

A local declared with `let v;` can get its first value in both arms of an `if`, as in `if (this.n > 0) v = 1; else v = 2;`. Each arm must assign one scalar of the same type. Reading the local before a value is available remains an error.

## Optional parameters

A parameter of a method can be optional, as in `step?: number`, `@param {number} [step]`, `@param {number=} step` or `@param {number|undefined} step`. A default in the tag, as in `[step=1]`, is only a comment:

- A default can read a numeric field of the receiver, as in `n = this.step`, or supply a string literal, as in `name = 'any'`. The contract reads the parameter after the default applies. A new object can take numeric literals or their quotient, as in `p = new Point(1 / 0)` in float64 mode, when its constructor has plain number parameters with defaults and only initializes fields.
- A number, bigint, boolean or string is `undefined` if the caller omits it, as in a function. A required or optional scalar can also admit `null`, as in `step: number | null` or `step?: number | null`. The method and its contract can test it, as in `step ?? 1` or `@ensures step === undefined || result === step`. A field with a declared numeric type cannot get such a parameter itself, also after a test. Store `step ?? this.step`.
- A getter can return a nullable number or string field, including a string literal union such as `?('x'|'y')`. Use `@ensures result === this.mode` for a nullable integer or string, or `@ensures Object.is(result, this.mode)` for a float that can be `NaN`. A setter can store a parameter of the same type and compare it to the field in the postcondition.
- A method can compare a field with a parameter or result by identity when TypeScript resolves the name to an object type or a union of object types. Examples include `AudioNode` with the DOM library and a declared `TypedArray` alias for `Uint8Array | Float32Array`. Declare or import the alias in the file. An empty interface such as `WebGLBuffer` still admits numbers, so the verifier cannot assume that `x === x` holds. A structural type such as `{length: number}` also accepts the empty string, so it cannot guarantee a truthy object.
- An object of a class can be `undefined` or `null`, as in `other?: Point`, `other: Point | null` or `other: Point | null = null`. The method and its contract can test it, as in `if (other) this.copy(other)`, `other?.x ?? 0` or `const from = other ?? this`. Every use is proved to happen only where there is an object.
- A synchronous method can also take `other?: Point | null` and distinguish the two missing values with `===`. It can take readonly collections of scalars such as `xs?: readonly number[]`, `names: ReadonlySet<string> | null` and `ids?: ReadonlyMap<string, number>`. Test for a missing collection before reading it or use `xs?.length ?? 0`. These forms are unsupported in constructors, overrides and calls from other checked methods.
- To make a new object if there is none, start the body with a default, as in `out ||= new Point();` or `out ??= new Point();`. It means the same as the parameter `out = new Point()`: the constructor may only store literals and its parameters, or `Number(x)` of one. No contract of the method can name `out`, and no statement before the default can.
- A method with any other optional parameter cannot have a contract, and no checked method can call it. The other methods of the class are still checked. For a class with an `@invariant`, it is reported, because every method has to keep the invariant.

## Class invariants

For a class with an `@invariant`, no constructor and no base class, VerifyScript checks that the field initializers establish each invariant. They must be numeric literals or closed arithmetic, and the check is reported as `Counter.constructor`. For a class with a constructor, VerifyScript runs the constructor on an object without fields, for any arguments of the `@param` types, and checks each invariant at the end. It must establish the invariant for every argument that its `@requires` allows. VerifyScript proves that `@requires` at each `new` in a checked method. The constructor of a class with a base class starts with `super(...)`, as described in [subclasses](inheritance.md#subclasses). If VerifyScript cannot check a constructor, such as one with a statement before `super(...)`, it reports that and still checks the methods. Every method may assume the invariant for its receiver and its arguments of that class on entry, and must restore it on exit. This includes methods and accessors without a contract of their own. VerifyScript reports each one that it cannot check. [Async methods](#async-methods) must also restore the invariant before yielding to other code. VerifyScript does not check an instance created by other code, such as `Object.create`, which remains an obligation for the caller, as in isolated mode. A store outside a checked method to a field that an invariant reads, such as in a `static` method, a function, the value of a constant or a class expression, stops the methods that use the invariant: `Cannot use the invariant of Counter, because field count is changed in line 9 of main.ts by code that is not checked`. VerifyScript looks for such a store in the files that it checks and those that they import, by the [rules of a project check](../tsconfig.md).

A write can also break the invariant of an object that the method does not know, and VerifyScript checks that no write does:

- **An object of a subclass.** If `Limited extends Counter` has `@invariant this.count <= this.max`, a method with the parameter `counter: Counter` may get a `Limited` object. So `counter.count = 100` is rejected, also in a method of `Counter` itself.
- **An object that holds the written one.** An invariant can read a field of a nested object, as in `@invariant this.k.n <= 5`. A method that gets just the nested object must keep the invariant too, so `reset(k) { k.n = 100; }` is rejected.
- **An array that two objects share.** An invariant can read an element or the length of an array, as in `@invariant this.xs[0] <= 5`. A method that changes an array parameter, or an array in a field of another class, must keep the invariant too. VerifyScript knows that two fields hold different arrays if every store in both is a new array, such as `[]`, `[...xs]` or `Array.from(xs)`. A store such as `this.xs = xs` or `Object.assign(this, options)` can share one. To copy an array, write `[...xs]`. The result of a method such as `xs.slice()` counts as an array that can be shared, because a class of the program can have a method with that name.

The counterexample calls the unknown object `another X`. State what the method needs in its `@requires`, as in `@requires v <= 5` for `k.n = v`. VerifyScript looks for the invariants in the files that you check and those that they import by a relative path, so check the files of a program together.

**A box with two corners.** An invariant that compares two nested objects, or a nested object with a field, holds only as long as no checked method changes the nested ones:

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

A method that sets `x` of any `Vector` is rejected here, also `Box` methods that set `this.min.x`, because the vector may be a corner of another box too. Keep the numbers in the box itself, as in `@invariant this.minX <= this.maxX`, store a new vector instead of changing the old one, as in `this.min = new Vector(x)`, or leave the invariant out and state the order in the `@requires` of the methods that need it. A constant limit, as in `@invariant this.min.x >= 0`, works if each method keeps it for the vectors that it changes.

## Private fields and methods

A field such as `#count` works like any other field, in TypeScript and in JavaScript, and so does a field with `private`. A contract and an invariant can name it:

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

Another object of the class has the field too, as in `other.#n`, and it can be the receiver itself. A private method such as `#total()` is called like another method of the class. These are rejected: `#n in other`, static private members, a private setter, and a name such as `#n` that both a class and one of its base classes or subclasses declare, because an object then has two fields with that name. Give one of them another name.

## `throw` in a method

A caller can catch the error and go on with the object. So the invariants of every object that the method can reach must hold where it throws, like where it returns.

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

- **Fields keep what was written.** Postconditions cover only returns, and nothing undoes the writes before a `throw`. A `catch` sees them.
- **A call that can throw needs a statement of its own.** `return this.next() + 1` is rejected if `next` can throw. Write `const n = this.next();` first. In a `try`, this holds for each call that writes a field and is followed by more work that can throw.
- **A constructor can throw,** and its object does not need its invariants then. It must not store that object in a field of another object before it throws.
- **Notifications** that the [application can replace](aliasing-and-calls.md#follow-calls-between-methods) cannot be used in a method with a `try`.

## Async methods

An `async` method is checked like an [async function](../supported/async.md), and it can also change the object. Other code can run at each `await`, and it can call methods of the same object. So two things hold there:

- **Each class `@invariant` has to hold at every `await`,** not only at the end. This includes the invariants of the other objects that the method can reach.
- **After the `await`, every field of every object can have another value.** The check knows only the declared type of each field and that the invariants hold. It forgets what the method wrote before the `await`, too.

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

- **`this.x = await e` writes the field after the wait,** so the check knows its value until the next `await`. A compound assignment such as `this.x += await e` reads `this.x` before evaluating `e` and writes the sum after the wait. This can overwrite a concurrent update. To add to the latest value, write `const value = await e; this.x += value;`. For a nested target such as `this.a.x` or an `await` inside another expression, give the awaited value a name first.
- **A postcondition reads fields of `this` and object parameters only in `old(...)`,** as in `@ensures result === old(this.count)`, because more code can run before the caller goes on. Write the whole path in it, as in `old(this.a.b)`. What the object keeps belongs in the `@invariant`. A scalar snapshot such as `@snapshot n = this.count` keeps the entry value across every wait. A snapshot of an object and `@preserves` are rejected because other code can change that object before the caller resumes.
- **Parameters and results** are numbers, bigints, booleans and strings. A parameter can also be an instance of a class. Like the fields of `this`, its fields can change during a wait. A promise of a scalar is a parameter if no checked method calls the method. An object result or a promise of an object would need to track who else can change the value before the caller reads it.
- **`await this.load(x)` runs the body of `load`,** like any call of a method. Without `await` or `return` the call is rejected, and so is a call from a method that is not `async`, a constructor or a getter.
- **Fields** can hold numbers, bigints, booleans, strings, class instances, maps and sets. At each `await`, VerifyScript forgets the size and entries of every map and set, including those shared by two fields. Check `this.items.has(key)` again after the wait. A method can also read the length of an array in a field. A wait can change its length and invalidate bounds used for indexing, so element access remains unsupported.
- **A write to a field that an invariant uses** has to be a write to `this`, as in `this.count = 1`. A path such as `this.b` may lead to another object after each wait. Checking only the object at entry and exit would miss an earlier write.
- **In a loop with an `await`,** repeat the class invariant in the `@invariant` of the loop, unless the loop runs a fixed number of times.
- **Use separate waits for method calls.** In `Promise.all([this.a(), this.b()])`, the second call can observe writes before the first wait in `a`. The check cannot yet separate those writes from later ones. A call to an async function with `@trusted` is rejected too, because its contract does not say which fields it can change before its first wait.
- **An async method cannot override another method or be overridden.** The check would need to prove the invariants of each subclass at every wait in the selected implementation.
