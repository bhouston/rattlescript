---
title: 'Class syntax, parameters and invariants'
sidebar_label: 'Syntax and invariants'
---

# Class syntax, parameters and invariants

## TypeScript and class syntax

A class can use type annotations, which become JSDoc types, and `public`, `private`, `protected`, `readonly`, `override`, `abstract` and type arguments in expressions such as `new Map<string, number>()`, which are dropped. A class can [extend another class](inheritance.md#subclasses) of the project. A method can use a class that the file imports from another TypeScript or JavaScript file of the project, also through a re-export or with `import type`.

A method that returns an object literal on every path can use a local or imported type alias such as `type Model = { name: string }` for its result. A local alias must declare the object directly, with required fields of type `string`, `boolean`, `number` or `bigint`. An imported alias can also describe these fields through a schema. For example, a method that returns `{ name }` can check `@ensures result.name === name`.

Top-level functions in the same module keep the ordinary checker and its features. Plain `number` is `float64` unless you pass `--safe-integer`, and each solver query gets ten seconds.

**Limits.**

- **`implements`** is accepted, but a method does not know a contract that stands in the interface.
- **Decorators, static blocks and computed member names** are reported as unsupported.
- **A static field** can have any initial value, but a method can [read it](accessors.md#read-a-static-field) only if it starts as a number, a string or a boolean and never changes, as in `static readonly max = 60`. Code in it that may replace a method or a built-in is reported.
- **A constructor that returns a value** rejects the class, except for `return this` and for a parameter that is already an instance: `if (x instanceof Point) return x;` as a statement of its own, before any use of `this`, in a project whose code does not mention `Symbol.hasInstance`. The parameter keeps its value in the whole constructor. Checked code can use the objects of such a class, but not `new Point(...)`, because the result can be an object that other code holds. The methods of a subclass are rejected, because `new Child(point)` gives a `Point`.
- **[Parameter properties](../unsupported.md#parameter-properties)** work only as numeric ones in the empty constructor of a class with only fields and getters, such as `constructor(public width = 300) {}`.
- **Optional fields, other parameter properties, `as` casts and type parameters** inside a class are rejected. Unrelated classes in the file are still checked. A method cannot use the rejected class, nor one to which an interface of the same name adds members.
- **`x!`** works if `x` is an element of an array, and where the code uses the value at once, as in `this.next!.count`, `x! < 3` or `x!()`. It proves nothing: the index must be below the length, and an object that can be null must be shown to be there.
- **A top-level helper** can be called from a method only through the [isolated helper rules](aliasing-and-calls.md#follow-calls-between-methods).
- **A type error** in a direct assignment to another field blocks code that depends on the class. When checking contracts only, a getter that returns a field and checks `Object.is(result, this.field)` stays checkable, as does a reset that assigns a numeric literal and checks the assigned value.

## Optional parameters

A parameter of a method can be optional, as in `step?: number`, `@param {number} [step]`, `@param {number=} step` or `@param {number|undefined} step`. The method and its contract can test it, as in `step ?? 1` or `@ensures step === undefined || result === step`. A default in the tag, as in `[step=1]`, is only a comment.

- **Scalars.** A number, bigint, boolean or string is `undefined` if the caller omits it. A required or optional scalar can also admit `null`, as in `step: number | null` or `step?: number | null`.
- **Defaults.** A default can read a numeric field of the receiver, as in `n = this.step`, or supply a string literal, as in `name = 'any'`. The contract reads the parameter after the default applies.
- **Objects of a class** can be `undefined` or `null`, as in `other?: Point`, `other: Point | null` or `other: Point | null = null`. Test them as in `if (other) this.copy(other)`, `other?.x ?? 0` or `const from = other ?? this`. Every use is proved to happen only where there is an object. A synchronous method can take `other?: Point | null` and distinguish the two missing values with `===`.
- **Readonly collections of scalars** can be optional in a synchronous method, as in `xs?: readonly number[]`, `names: ReadonlySet<string> | null` and `ids?: ReadonlyMap<string, number>`. Test for a missing collection before reading it or use `xs?.length ?? 0`.
- **A new object if there is none.** Start the body with `out ||= new Point();` or `out ??= new Point();`, which means the same as the parameter `out = new Point()`. A default object can take numeric literals or their quotient, as in `p = new Point(1 / 0)` in float64 mode, when its constructor has plain number parameters with defaults and only initializes fields.
- **Nullable fields in accessors.** A getter can return a nullable number or string field, including a string literal union such as `?('x'|'y')`. Use `@ensures result === this.mode` for a nullable integer or string, or `@ensures Object.is(result, this.mode)` for a float that can be `NaN`. A setter can store a parameter of the same type and compare it to the field in the postcondition.
- **Identity.** A method can compare a field with a parameter or result by identity when TypeScript resolves the name to an object type or a union of object types. Examples are `AudioNode` with the DOM library and a declared `TypedArray` alias for `Uint8Array | Float32Array`. Declare or import the alias in the file.

**Limits.**

- A field with a declared numeric type cannot get an optional or nullable parameter itself, also after a test. Store `step ?? this.step`.
- `other?: Point | null` and optional readonly collections are unsupported in constructors, overrides and calls from other checked methods.
- With `out ||= new Point()`, the constructor may only store literals and its parameters, or `Number(x)` of one. No contract of the method can name `out`, and no statement before the default can.
- An empty interface such as `WebGLBuffer` still admits numbers, so the verifier cannot assume that `x === x` holds. A structural type such as `{length: number}` also accepts the empty string, so it cannot guarantee a truthy object.
- A method with any other optional parameter cannot have a contract, and no checked method can call it. The other methods of the class are still checked. In a class with an `@invariant`, it is reported, because every method has to keep the invariant.

## Class invariants

Every constructor must establish each class `@invariant`. Every method may assume it for its receiver and its arguments of that class on entry, and must restore it on exit. This includes methods and accessors without a contract of their own, and VerifyScript reports each one that it cannot check.

- **Without a constructor or a base class,** the field initializers must establish each invariant. They must be numeric literals or closed arithmetic. The check is reported as `Counter.constructor`.
- **With a constructor,** VerifyScript runs it on an object without fields, for any arguments of the `@param` types that its `@requires` allows, and checks each invariant at the end. It proves that `@requires` at each `new` in a checked method.
- **With a base class,** the constructor starts with `super(...)`, as described in [subclasses](inheritance.md#subclasses).
- **[Async methods](#async-methods)** must also restore the invariant before yielding to other code.

**Objects that the method does not know.** A write can also break the invariant of another object, and VerifyScript checks that no write does:

- **An object of a subclass.** If `Limited extends Counter` has `@invariant this.count <= this.max`, a method with the parameter `counter: Counter` may get a `Limited` object. So `counter.count = 100` is rejected, also in a method of `Counter` itself.
- **An object that holds the written one.** An invariant can read a field of a nested object, as in `@invariant this.k.n <= 5`. A method that gets just the nested object must keep the invariant too, so `reset(k) { k.n = 100; }` is rejected.
- **An array that two objects share.** An invariant can read an element or the length of an array, as in `@invariant this.xs[0] <= 5`. A method that changes an array parameter, or an array in a field of another class, must keep the invariant too. Two fields hold different arrays if every store in both is a new array, such as `[]`, `[...xs]` or `Array.from(xs)`. A store such as `this.xs = xs`, `Object.assign(this, options)` or the result of a method such as `xs.slice()` can share one.

The counterexample calls the unknown object `another X`. State what the method needs in its `@requires`, as in `@requires v <= 5` for `k.n = v`.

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

A method that sets `x` of any `Vector` is rejected here, also a `Box` method that sets `this.min.x`, because the vector may be a corner of another box too. Keep the numbers in the box itself, as in `@invariant this.minX <= this.maxX`, store a new vector, as in `this.min = new Vector(x)`, or leave the invariant out and state the order in the `@requires` of the methods that need it. A constant limit, as in `@invariant this.min.x >= 0`, works if each method keeps it for the vectors that it changes.

**Limits.**

- A constructor that VerifyScript cannot check, such as one with a statement before `super(...)`, is reported, and the methods are still checked.
- An instance created by other code, such as `Object.create`, is not checked. It remains an obligation for the caller, as in isolated mode.
- A store outside a checked method to a field that an invariant reads, such as in a `static` method, a function, the value of a constant or a class expression, stops the methods that use the invariant: `Cannot use the invariant of Counter, because field count is changed in line 9 of main.ts by code that is not checked`.
- VerifyScript looks for such stores in the files that it checks and those that they import, by the [rules of a project check](../tsconfig.md). It looks for invariants in the files that you check and those that they import by a relative path, so check the files of a program together.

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

Another object of the class has the field too, as in `other.#n`, and it can be the receiver itself. A private method such as `#total()` is called like another method of the class.

**Limits.**

- `#n in other`, static private members and a private setter are rejected.
- A name such as `#n` that both a class and one of its base classes or subclasses declare is rejected, because an object then has two fields with that name. Give one of them another name.

## Local variables

A method can read scalar data fields from a class instance with `const { width, height: h } = this.size;`. The method evaluates the object once and reads the fields in order.

A local declared with `let v;` can get its first value in both arms of an `if`, as in `if (this.n > 0) v = 1; else v = 2;`. For several locals, initialize the same names once in each arm, in the same order. A later assignment can read a value set earlier in the arm.

A method can return an assignment to a scalar field on the receiver, as in `return (this.size = size)`. The right side runs once. The method stores its value and returns it.

**Limits.**

- Give an accessor, a nested pattern or a default in a destructuring its own statement.
- Each arm of the `if` must assign one scalar of the same type. Reading the local before a value is available is an error.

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

- **Fields keep what was written.** Postconditions cover only returns, and nothing undoes the writes before a `throw`. A `catch` sees them.
- **A call that can throw needs a statement of its own.** `return this.next() + 1` is rejected if `next` can throw. Write `const n = this.next();` first. In a `try`, this holds for each call that writes a field and is followed by more work that can throw.
- **A constructor can throw.** Its object does not need its invariants then. It must not store that object in a field of another object before it throws. Set fields before giving other code the object, for example by saving `this` in a module variable or passing a callback that uses `this` to `then`. A throw in the constructor or a helper can leave an unset field visible through that reference. VerifyScript rejects proofs that read the missing field even if every normal return sets it. The check follows explicit `throw` statements in available code and can miss implicit exceptions.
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

A method without `await` that returns no promise and no result of a call has run to its end when the call returns. No other code runs in between. Its postcondition describes the state when the call returns its promise, not the state when a caller that awaits the promise goes on:

```ts
interface Item {
  id: number;
  name: string;
}

export class Store {
  count = 0;

  /**
   * @requires Number.isSafeInteger(this.count + 1)
   * @ensures this.count >= old(this.count)
   */
  async add(item: Item): Promise<void> {
    this.count += 1;
  }

  /** @ensures result.length === 0 */
  async all(): Promise<Item[]> {
    return [];
  }
}
```

After `await store.add(item)`, other code can have changed `store.count` again, so `this.count >= old(this.count)` need not hold there. A checked method that waits for such a call forgets the fields like at any other `await`.

**Limits.** Those on postconditions, parameters, snapshots and elements of arrays are for a method that waits.

- **`this.x = await e` writes the field after the wait,** so the check knows its value until the next `await`. `this.x += await e` reads `this.x` before the wait and can overwrite a concurrent update, so write `const value = await e; this.x += value;`. For a nested target such as `this.a.x` or an `await` inside another expression, give the awaited value a name first.
- **A postcondition reads fields of `this` and object parameters only in `old(...)`,** as in `@ensures result === old(this.count)`, because more code can run before the caller goes on. Write the whole path in it, as in `old(this.a.b)`. What the object keeps belongs in the `@invariant`.
- **Snapshots.** A scalar snapshot such as `@snapshot n = this.count` keeps the entry value across every wait. A snapshot of an object and `@preserves` are rejected.
- **Parameters and results** are numbers, bigints, booleans and strings. A parameter can also be an instance of a class, whose fields can change during a wait. A promise of a scalar is a parameter if no checked method calls the method. A result that is one object is not supported. A method without `await` can also take plain objects and arrays of them, and return a new array of new plain objects or of its object parameters, as in `return [item]`. With an object parameter in the array, the contract can use only `result.length`, because other code can change the object before the caller goes on.
- **`await this.load(x)` runs the body of `load`,** like any call of a method. Without `await` or `return` the call is rejected, and so is a call from a method that is not `async`, a constructor or a getter.
- **Fields** can hold numbers, bigints, booleans, strings, class instances, maps and sets. At each `await`, VerifyScript forgets the size and entries of every map and set, so check `this.items.has(key)` again after the wait. A method can read the length of an array in a field, but not its elements, because a wait can change the length.
- **A write to a field that an invariant uses** has to be a write to `this`, as in `this.count = 1`. A path such as `this.b` may lead to another object after each wait.
- **In a loop with an `await`,** repeat the class invariant in the `@invariant` of the loop, unless the loop runs a fixed number of times.
- **Use separate waits for method calls.** In `Promise.all([this.a(), this.b()])`, the second call can observe writes before the first wait in `a`, so it is not supported. A call to an async function with `@trusted` is rejected too, because its contract does not say which fields it can change before its first wait.
- **An async method cannot override another method or be overridden.**
