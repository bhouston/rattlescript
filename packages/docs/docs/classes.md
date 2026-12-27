# Class methods and isolated checks

## Check a class in an ordinary module

A top-level class in a JavaScript or TypeScript file can carry JSDoc contracts on its methods. `rts check` checks them without `--isolated`. In [counter.ts](https://github.com/bhouston/rattlescript/blob/main/examples/classes/counter.ts), `old(this.count)` is the field value on entry.

```ts
import type { int } from '@rattlescript/core';

/** @invariant 0 <= this.count && this.count <= this.limit */
export class Counter {
  count: int = 0;
  readonly limit: int = 1000;

  /**
   * @requires 0 <= step && step <= this.limit - this.count
   * @ensures result === old(this.count) + step
   * @ensures this.count === result
   */
  increment(step: int): int {
    this.count += step;
    return this.count;
  }
}
```

RattleScript reports `Counter.increment`. Without the precondition, `this.count += step` can leave the safe integer range, and the check fails with a counterexample. The same class in JavaScript uses `@param {int} step`, `@returns {int}` and `/** @type {int} */` on each field, as in [counter.js](https://github.com/bhouston/rattlescript/blob/main/examples/classes/counter.js).

Any class whose JSDoc mentions `@requires`, `@ensures`, `@invariant`, `@snapshot`, `@reads`, `@writes` or `@preserves` goes to the isolated method checker described in the rest of this page. A method can update numeric or string fields and return either a scalar or an object. A call to another method of the same class, such as `this.increment(step)`, expands the callee's body and checks its preconditions. A parameter of the class type can be the receiver itself, so `copyFrom(other)` must be correct when `other === this`. Counterexamples report this case as `alias.this.other`.

Top-level functions in the same module keep the ordinary checker and its features. A class method can call a top-level helper only through the [isolated helper rules](#follow-calls-between-methods). The checker uses `float64` for plain `number`, unless you pass `--safe-integer`, and allows ten seconds per solver query. In TypeScript, type annotations become JSDoc types, and `public`, `private`, `protected`, `readonly`, `override` and `abstract` are dropped, as are type arguments in expressions such as `new Map<string, number>()`. A method can also use a class that the file imports from another TypeScript or JavaScript file of the project, also through a re-export or with `import type`. `implements` has no effect at run time, so a class can have it, but a method does not know a contract that stands in the interface. A class can extend another class of the project, as described in [subclasses](#subclasses). Classes with decorators, static blocks or computed member names are reported as unsupported. A static field can have any initial value, such as `static readonly max = 60`. It runs when the module loads, so RattleScript treats it like the value of a module constant that is not checked: a method cannot read it, and code in it that may replace a method or a built-in is reported. Optional fields, parameter properties such as `constructor(private x: int)`, and other TypeScript syntax inside a class, such as `as` casts or type parameters, are rejected. A method cannot use such a class either, nor one to which an interface of the same name adds members. `x!` works if `x` is an element of an array, and where the code uses the value at once, as in `this.next!.count`, `x! < 3` or `x!()`. It proves nothing: the index must be below the length, and an object that can be null must be shown to be there.

A parameter of a method can be optional, as in `step?: number`, `@param {number} [step]`, `@param {number=} step` or `@param {number|undefined} step`. A default in the tag, as in `[step=1]`, is only a comment:

- A number, bigint, boolean or string is `undefined` if the caller omits it, as in a function. The method and its contract can test it, as in `step ?? 1` or `@ensures step === undefined || result === step`. A field with a declared numeric type cannot get such a parameter itself, also after a test. Store `step ?? this.step`.
- An object of a class can be `undefined` or `null`, as in `other?: Point`, `other: Point | null` or `other: Point | null = null`, but not both. The method and its contract can test it, as in `if (other) this.copy(other)`, `other?.x ?? 0` or `const from = other ?? this`. Every use is proved to happen only where there is an object.
- To make a new object if there is none, start the body with a default, as in `out ||= new Point();` or `out ??= new Point();`. It means the same as the parameter `out = new Point()`: the constructor may only store literals and its parameters, or `Number(x)` of one. No contract of the method can name `out`, and no statement before the default can.
- A method with any other optional parameter cannot have a contract, and no checked method can call it. The other methods of the class are still checked. For a class with an `@invariant`, it is reported, because every method has to keep the invariant.

For a class with an `@invariant`, no constructor and no base class, RattleScript checks that the field initializers establish each invariant. They must be numeric literals or closed arithmetic, and the check is reported as `Counter.constructor`. For a class with a constructor, RattleScript runs the constructor on an object without fields, for any arguments of the `@param` types, and checks each invariant at the end. It must establish the invariant for every argument that its `@requires` allows. RattleScript proves that `@requires` at each `new` in a checked method. The constructor of a class with a base class starts with `super(...)`, as described in [subclasses](#subclasses). If RattleScript cannot check a constructor, such as one with a statement before `super(...)`, it reports that and still checks the methods. Every method may assume the invariant for its receiver and its arguments of that class on entry, and must restore it on exit. This includes methods and accessors without a contract of their own. RattleScript reports each one that it cannot check, such as an `async` method. RattleScript does not check an instance created by other code, such as `Object.create`, which remains an obligation for the caller, as in isolated mode. A store outside a checked method to a field that an invariant reads, such as in a `static` method, a function, the value of a constant or a class expression, stops the methods that use the invariant: `Cannot use the invariant of Counter, because field count is changed in line 9 of main.ts by code that is not checked`. RattleScript looks for such a store in the files that it checks and those that they import, by the [rules of a project check](tsconfig.md).

A write can also break the invariant of an object that the method does not know, and RattleScript checks that no write does:

- **An object of a subclass.** If `Limited extends Counter` has `@invariant this.count <= this.max`, a method with the parameter `counter: Counter` may get a `Limited` object. So `counter.count = 100` is rejected, also in a method of `Counter` itself.
- **An object that holds the written one.** An invariant can read a field of a nested object, as in `@invariant this.k.n <= 5`. A method that gets just the nested object must keep the invariant too, so `reset(k) { k.n = 100; }` is rejected.
- **An array that two objects share.** An invariant can read an element or the length of an array, as in `@invariant this.xs[0] <= 5`. A method that changes an array parameter, or an array in a field of another class, must keep the invariant too. RattleScript knows that two fields hold different arrays if every store in both is a new array, such as `[]`, `[...xs]` or `Array.from(xs)`. A store such as `this.xs = xs` or `Object.assign(this, options)` can share one. To copy an array, write `[...xs]`. The result of a method such as `xs.slice()` counts as an array that can be shared, because a class of the program can have a method with that name.

The counterexample calls the unknown object `another X`. State what the method needs in its `@requires`, as in `@requires v <= 5` for `k.n = v`. RattleScript looks for the invariants in the files that you check and those that they import by a relative path, so check the files of a program together.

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

`--isolated` checks only annotated functions and methods in JavaScript files, and treats each file as a projection of those declarations. It assumes that every existing instance satisfies its class invariants, so it does not check field initializers, and checks a constructor only if it has a contract such as `@requires`. A function or method without a contract can break an invariant there unnoticed. Use it for files that would otherwise fail the ordinary checker, such as Three.js sources.

### When a method is rejected

A method or accessor that RattleScript cannot check is reported, and the others in the file are still checked. With `--isolated`, this holds for functions too, also after a TypeScript error in one of them. A method that calls a rejected one, directly or through other methods, is rejected with `Unverified callee`. The same goes for reading a rejected getter, creating an object with a rejected constructor and calling a function whose code RattleScript cannot check.

The code of a rejected method still counts. If it may replace a method, the methods that use that one are rejected, and if it stores a value of another type in a field, as in `this.count = 'a'`, so are the methods that read the field. These problems reject the whole file: `eval`, code that may replace a built-in object such as `Math`, CommonJS, a contract tag on a function with a mistake or in a place where nothing reads it, a syntax error, a class that is assigned or declared again, and a rejected member of a class with an [invariant about an array of records](#check-interleaved-views-and-update-ranges).

The other methods still assume that each field holds a value of its declared type and that the class `@invariant` holds. Code that is not checked, such as a rejected method or one without a contract, may break this. RattleScript finds a store that TypeScript reports as a type error, with strict null checks, and rejects the methods that read the field. The code has to show that the object is of that class: a store through a `@typedef` of the class, a type parameter or an element of an array is not found. It looks at all code of the files that it checks, such as functions, top-level code and other classes, also where a comment such as `@ts-ignore` hides the error. RattleScript also rejects a method if code that is not checked can break an invariant that it uses, by the rules of a [project check](tsconfig.md#which-files-are-checked). With `--isolated`, RattleScript looks only in the checked file and the files that declare its classes. For a field that holds a number, it also looks in the files that these import by a relative path, but there it finds only plain assignments, such as `b.n = 'abc'`, and no patterns, such as `[b.n] = ['abc']`:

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

The error has to stand at the store, or where a variable that the value comes from gets its own value, as in `const o: { n: number } = { n: 'a' }; const { n } = o; p.x = n;`. In the constructor of a derived class in JavaScript, the value has to fit the type that the base class gives the field. If the value is the result of a function or a getter, as in `this.x = size()`, each `return` of that function has to fit its declared type, and so does the result of a function that it returns. With overloads, each `return` has to fit the overload that the call uses, also one that only a call by another overload reaches, as after `typeof a === 'string'`. A function for each type avoids this. A field with `!` that the constructor does not set, as in `size!: number`, may not be copied to another field: give it an initializer. The properties that `Object.assign(this, patch)` copies have to fit too, so `patch: Partial<Shape>` counts as a value that can be `undefined`. An array that a constant takes from a field, as in `const list = p.list; list[0] = 'a'`, counts as the field, except that a caller is trusted if the value is a parameter with several types and one of them fits: `list[0] = n` is accepted with `@param {number} [n]` and with `@param {number | Point} n`. RattleScript does not follow a value through an argument or a field of a result: `set(p, 'a')` with `function set(p, v) { p.x = v; }`, and `p.x = make().n`, leave the methods that read `x` verified. So do a store through a setter that keeps the value in another field, and a store in a file that is not part of the run, such as one that only `await import('./store.js')` loads. Fix each type error, and with `--isolated` run `tsc` with `checkJs` too, since that mode does not report errors in code without a contract.

A store through an interface or a type such as `{ size: number | null }` counts as well, if an object of the class or of a subclass fits that type and the value does not fit the field.

What TypeScript accepts is assumed to fit. Examples are a value of type `any`, such as an untyped parameter or a value from a package without type declarations, a read past the end of an array, a cast and `x!`. RattleScript reports one thing that TypeScript accepts: a number, a string or another primitive in a field of type `Object`, or of a class without members of its own, such as `class Box {}`. It finds the value directly, through a variable and as the result of a function, but not, among others, as an element of an array, as a default or through `Object.assign(this, …)`. A verified method is therefore only as good as the rest of its class: fix or remove every reported problem before you rely on it.

The same holds for a function that reads a field of a class, as in `function area(s: Shape) { return s.width; }`. Under an interface or a type such as `{ width: number }`, RattleScript does not look for such stores.

For a field with a numeric type other than `float64`, such as `count: uint8`, TypeScript accepts every `number`. A method with a contract has to prove that each value it stores is in the range. Any other code that can store a value outside it stops the methods that read the field: `Field count is changed in line 9 of main.ts by code that is not checked, which can break the range of its type`. In a class with contracts, a method without one can store a constant in the range, the length of an array, the result of a function with a contract, or a parameter, a field or a `const` variable whose declared type fits, as in `this.count = other.count`. Every other value counts, such as `this.count++` or a parameter of type `number`. Outside these classes, each store counts, except one of `0` or `1`. If a method with a contract stores a wrong value, that method is the error, and the methods that read the field can still be reported as verified. RattleScript still assumes that a caller that is not checked passes a value of the declared type. With `--isolated`, it does not look for these stores and assumes that every field is in the range of its type.

TypeScript also accepts `if (this.g !== null) { this.clear(); this.f = this.g; }`, although `clear` can set `this.g` to `null` again. RattleScript rejects a store like this one if code that can change the field runs after its first use in the function. Copy the field to a constant, and check and store that: `const g = this.g; if (g !== null) { this.clear(); this.f = g; }`. It finds only a value that the function itself stores, and not one that it returns or passes on after such a call.

### Subclasses

A class with contracts can extend another class of the project, in the same file or in one that it imports. The base class can have type arguments and can be abstract.

```ts
/** @invariant this.count >= 0 */
export class Counter {
  count: number;
  /** @requires start >= 0 */
  constructor(start: number) {
    this.count = start;
  }
  /** @ensures result >= 0 */
  get(): number {
    return this.count;
  }
}

export class Stepper extends Counter {
  step: number = 1;
  /** @requires start >= 1 */
  constructor(start: number) {
    super(start - 1);
  }
  /** @ensures result >= 0 */
  next(): number {
    return this.count + 1;
  }
}
```

RattleScript reports `Counter.constructor`, `Counter.get`, `Stepper.constructor` and `Stepper.next`. With `super(start - 2)` the check fails with `Precondition failed calling Counter.constructor`, because `Counter.get` relies on the invariant for a `Stepper` too.

- **Invariants are inherited.** An object of a subclass keeps the invariants of its base classes and its own. So every method, accessor and constructor of the subclass is checked, also without a contract, like those of a class that states an invariant itself.
- **Constructors.** `super(...)` has to be the first statement and the only such call. It runs the constructor of the base class with these arguments, which must meet its `@requires`. Then the fields of the subclass get their values, then the rest of the body runs, and then every invariant must hold. The arguments cannot use `this`. A base class without a constructor and without a base class of its own only gives its fields their values, if it is in the same file. A subclass needs a constructor that is written out, as in `constructor() { super(); }`, wherever one is checked or a method creates an object with `new`.
- **Inherited methods.** `this.get()` and `super.get()` run the method of the base class on the same object. Its class invariants must hold at the call.
- **Overridden methods.** A subclass can override a method or a getter if [both have a contract](#override-a-method). A subclass that replaces a field with an accessor, or an accessor with a field, stops the methods that use it, with a message such as `Counter.total is overridden in Stepper`. An abstract method cannot be called.
- **A field with the name of a field of the base class** is the same field. Its initializer runs after `super(...)` and replaces the value. Without an initializer, the field is `undefined` in a new object, and the methods that read it are [rejected](#set-a-field-before-you-read-it).
- **Base classes that are not found** are rejected with `Cannot resolve Error, the base class of …`: built-in classes such as `Error` and `Array`, classes of packages, and expressions such as `mixin(Base)`. A subclass must have a name and must name its base class directly, as in `class Stepper extends Counter`. If the base is a constant such as `const Base = Counter`, is in parentheses or is `ns.Counter`, a store in the subclass to a field that an invariant of the base class reads stops the use of that invariant.
- **A class expression or a class in a function** that can extend a class with an `@invariant` stops the use of that invariant, with `Cannot use the invariant of Counter, because a class expression may extend Counter …`, unless all its members are static. Only the members of a class at the top level of a file are checked. Declare the subclass there, as in `class Stepper extends Counter { … }`.

RattleScript looks for subclasses in the files that it checks and those that they import. A subclass in a file that only imports the checked one is not seen, so name that file in the check too. A check of a project without file names reads the files with a contract and those that they import, so it does not see a subclass in a file without a contract that none of them imports: it can override a method or break an inherited invariant, and the proofs of the base class do not hold for its objects.

In a check of named files, a subclass needs a contract tag of its own, on the class or on one member. Without one it is reported as `Unsupported top-level class`, like any class without a contract.

### Override a method

An object of a subclass can stand wherever its base class is declared. So a call of a method that a subclass overrides uses the contract of the method that the declared class has. If the declared class only inherits the method, the overrides in the other subclasses of its base class count too, because TypeScript accepts their objects there. Each override in the checked files then has to keep that contract:

```js
export class Shape {
  /**
   * @ensures result >= 0
   * @returns {number}
   */
  area() {
    return 0;
  }
}
export class Square extends Shape {
  constructor() {
    super();
    /** @type {number} */
    this.size = 1;
  }
  /**
   * @ensures result >= 0
   * @returns {number}
   */
  area() {
    return this.size > 0 ? this.size : 0;
  }
}
export class Holder {
  constructor() {
    /** @type {Shape} */
    this.shape = new Shape();
  }
  /**
   * @ensures result >= 0
   * @returns {number}
   */
  shapeArea() {
    return this.shape.area();
  }
}
```

`Holder.shapeArea` knows only `@ensures result >= 0`, and not that `Shape.area` returns `0`. With `@requires this.size >= 0` and `return this.size` in `Square.area`, the check fails with `Square.area overrides Shape.area, but needs more: the contract of Shape.area does not imply @requires this.size >= 0`. `Math.max(0, this.size)` fails too, because it is `NaN` if `size` is.

The rules for an override:

- **`@requires`.** It must hold wherever that of the base method does. The parameters must accept every value that those of the base method accept.
- **`@ensures`.** Each clause of the base method must hold for the code of the override. The contract of the override can say more or less.
- **`@writes` and `@reads`.** The override may change only the fields in the `@writes` of the base method, and without that tag none. It may read only the fields in the `@reads` of the base method, if there is one. List every field that an override changes, by its path, as in `@writes this.x, this.min.x`. A field of an object that the override makes itself, as in `const box = new Box(); box.x = 1;`, needs no tag. If the base method itself changes a field that it does not list, the calls are rejected.

If no checked method calls `area` on a `Shape`, the two contracts can differ. For example, one can state `@ensures result === 1` and the other `@ensures result === 2`. `Shape.area` alone is verified for the objects that run it, and that says nothing about a `Square`.

After a call, a field in `@writes` has an unknown value that fits the `@ensures`, where `old(this.x)` is the value before the call. The other fields keep theirs.

If the result is an object, the call knows only what the `@ensures` says about it. It can be a new object, but also `this`, an argument or any other object, so after `const r = this.shape.copy()`, the store `r.x = 1` can change `this.shape.x`. `@ensures result === this` says which object it is.

A call that runs one body for certain does not need this. Examples are `super.area()` and a call of a method that no subclass overrides. It [runs the code of the method](#follow-calls-between-methods).

RattleScript rejects the calls, and not the base method itself, in these cases:

- An override, or the base method, has no contract, as in `Shape.area is overridden in Square, where it has no contract. Give it one to check it against Shape.area`.
- An override is in a class expression, in a class inside a function, in a class with an unknown base class or in a file that is not checked, or is a field or an accessor.
- One method calls the same inherited method on objects of two classes, as in `Calls of this.square.area on objects of two classes are unsupported`.
- The subclass, or a class between it and the declared class, has an `@invariant` of its own. The caller does not know it.
- The base method or an override can throw.
- The call leaves out an argument, because the default of an override can differ.
- The call is in a constructor, or can lead back to the method that contains it, as in a tree whose nodes call the method of their children.
- The call is in a loop and can return a new object, in a method that can break the invariant of an object that it does not know.
- The result is a `readonly` array or can be `undefined`, or is a number, string or boolean that can be `null`.
- `@writes` lists a field that holds an object or an array.
- An argument, or the object of the call, is a private constant with `@scratch` or `@fixed`, directly or through another method or function. The proof of the override takes it for another object.

The same rules hold for a getter. A read such as `this.shape.area` then knows only the `@ensures` of the getter in the class of `this.shape`. These are the differences:

- A getter that overrides another one, or that a subclass overrides, cannot change a field, so a cache such as `this.cached = ...` is rejected.
- If the subclass declares only a setter, a read gives `undefined`, so it is rejected. A subclass that declares only the getter of a pair is accepted.
- A read in a contract, in `old(...)` or in a callback is rejected.
- `super.area` is rejected. Move the code to a method, which `super` can call.

### Private fields and methods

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

### Objects of a class

Where a type names a class, RattleScript takes the value to be an object that this class or a subclass made with `new`. TypeScript also accepts an object literal or a value of another type with the same members, whose methods can do something else:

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

RattleScript reports such a literal for a parameter, a field, a variable, an element of an array or a result, also with `as Rate` or in one arm of a conditional. `Readonly<Rate>` and an interface that extends `Rate` count as the class too. It then checks no class in the file of `Cart`, because `Cart.read` relies on `Rate.get`. Use `new Rate()`, or declare an `interface` or a record type if plain objects are meant.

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

If you know that the value is an object of the class, test it with `priced instanceof Rate` or write `priced as Rate`. RattleScript trusts such a cast.

A literal or another value is accepted if no checked method relies on the class, or if the checked methods only read fields that it gives a plain value and the class has no `@invariant`. This is common in tests, as in `box.contains({ x: 1, y: 2 })`. `Partial<Rate>` and a `Pick` that leaves out a member do not fit where a `Rate` is expected, so they accept plain objects. A checked method cannot take a parameter of such a type. A default check looks at every file of the check, and a project check also at [the other project files](tsconfig.md#which-files-are-checked), and `--isolated` only at the checked file.

Some ways to pass an object that the class did not make are not found: a value of type `any`, as from `JSON.parse`, an object with a property of the other type, as in `const line: { rate: Rate } = other`, a function that returns the other type, and an array given for an `Iterable<Rate>`. See [what you still have to trust](verification.md#what-you-still-have-to-trust).

### Read an instance in a function

A checked function can take an instance of a class and read its fields, as it does for an [object of an interface](rts.md#pass-a-record). The class does not need contracts. RattleScript [reports a class](supported.md#code-that-is-not-checked) with methods or accessors but without contracts in a file that it checks, and `import type` does not add the file of the class to the check:

```ts
// view.ts
export class View {
  readonly width: number;
  scale = 1;

  constructor(width: number) {
    this.width = width;
  }

  get pixels(): number {
    return this.width * this.scale;
  }
}

// layout.ts
import type { View } from './view.js';

/** @ensures Object.is(result, view.width * factor) */
export function scaled(view: View, factor: number): number {
  return view.width * factor;
}
```

The fields of base classes, a class as the type of a field or of the elements of an array, and object patterns such as `{ width }: View` work too. In JavaScript, an assignment to `this` in the constructor declares a field. A field without a declared type can be read if TypeScript infers `number`, `bigint`, `boolean` or `string` for it. A field with [an array](rts.md#read-an-array-in-a-field) needs a declared type.

The function reads the value that a field has when it is called. No checked function changes an instance outside the methods of its class, so two parameters can be the same instance. A call from checked code has to prove the range of each field, such as `level: uint8`.

A field has to be plain data in every object of the class. These are errors where a function reads them, and other functions can still read the rest:

- **Getters, setters, methods and `accessor` fields,** and a field with a decorator, because reading it can run code. Pass the value of `view.pixels` as a parameter of its own.
- **A field that a new object may not have,** such as `width!: number`, `declare width: number`, `width: number = undefined!`, or one that the constructor deletes or only assigns in an `if`. Give it an initializer, assign it in the constructor outside of `if`, or add `undefined` to its type.
- **A field that a subclass or base class replaces** with an accessor or a method, or that a subclass declares again without a value. An abstract field and one that a built-in base class has too, such as `message` in a subclass of `Error`, count here.
- **[Parameter properties](unsupported.md#parameter-properties).** Declare the field, and assign it in the constructor.

A class is rejected as a whole if its constructor returns a value, if it has a decorator, type arguments or a second declaration, or if its base class cannot be told, as for `extends mixin(Base)`. A class of a declaration file is trusted to have the fields that it declares, unless it writes `get width()`. Functions cannot create an instance, return one or call its methods, and `--isolated` does not read classes in the parameters of functions.

### Set a field before you read it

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

RattleScript looks for the common forms of this mistake. It follows the code that `new` runs, in its order:

- base classes, class fields and the constructor
- the methods, getters and setters that they use through `this`, `super` or a local name for `this`
- functions that get `this` or an object that holds it, also through `import * as`, an object, a list, another name, a default or a rest parameter
- local functions and classes, other constructors, and callbacks of built-in methods such as `forEach`
- `this` in a list, a `Map`, a static field or a variable of the module, and a local name that is `this` only in some cases

If it finds a field that can be read before it is set, everything that relies on the class, a base class of it or one of its objects is rejected with `` `start` is read before the constructor sets it ``. Move `this.start = start` to the top, or give the field an initial value. If a value can be missing, add `undefined` to the type of the field.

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

RattleScript rejects a method if its code or its contract reads a field that some path through the constructor may not set, as here, with an assignment only in an `if`, or in a subclass that declares the field again: `start can be undefined in a new Timer`. This includes a `@requires` about the field. The same holds for a field in a JavaScript file that has no `@type` and gets a number that can be `undefined`, such as an optional parameter. The other methods are checked, also one that only sets it, such as `begin`. If a statement of a method outside of `if` and loops stores the field, its `@ensures` and the code below that statement can read it. Give the field an initial value, or set it on every path, for example in each arm of an `if`. The same holds for a field that only an interface with the name of the class declares. If its type is `any` or a union such as `number | undefined`, or if it comes from an index signature, the class must declare the field itself. RattleScript follows statements of the constructor, `super(...)`, and methods and setters called on `this`. It does not count a value that a callback, a helper function or a pattern such as `[this.x] = pair` stores. If you add `undefined` to its type instead, a method can store the field and [compare it with `undefined`](#clear-a-cache-or-reset-an-optional-field), but not calculate with it.

In a constructor, a read that only tests the value is accepted, as in `if (this.cache === undefined)`. The same holds in a method that the constructor calls, but not in one with a contract, in a method of a class with an `@invariant`, or in one that such a method calls: a proof takes the field as set there. With `--isolated`, RattleScript looks at the classes with contracts and at those whose members they use, in the checked file and the files that it imports. There, a field that the class neither declares nor sets with `this.x = value` is an input, which you can [check in a test](#check-field-assumptions-in-library-tests).

**Other ways to read a field early are not found,** and a proof can then rely on a field that is `undefined`. Examples are:

- a function that gets `this` through `bind`, `apply` or `arguments`, through `call` if the function comes from a list, or as the second argument of `forEach`
- a function or an object whose type is `any`, as in `handlers.run = () => this.start; handlers.run()` with `handlers: any`
- a callback that another object keeps and calls before the constructor ends
- a function that calls itself with other arguments
- a key that is only known at run time
- code without a source, such as a package with only a `.d.ts` file. Its classes are trusted to set their fields.

Set each field at the top of the constructor, before `this` goes to other code.

**A value can hide that it is missing.** RattleScript treats `undefined!`, `null as any` and the like as no value where a class field or a constructor stores them. In a method they count as a [value of another type](#when-a-method-is-rejected).

**An interface can stand for such an object.** With `interface Clock { start: number }`, a call such as `show(new Timer())` gives a `clock: Clock` that has no `start`. RattleScript looks for the places where the code uses an object of a class as an interface or as a type such as `{ start: number }`: arguments, results, stores, casts, and elements of an array. It rejects a function or a method that reads the field through that type. It does not see an object inside a larger one, as where a `{ timer: Timer }` becomes a `{ timer: Clock }`.

RattleScript assumes that a constructor does none of these:

- call a method that other code replaces, through `Object.assign(this, options)` with `options: any`, in a subclass whose base class cannot be told, such as `class Slow extends mixin(Timer)`, or in a subclass of another object that it passes `this` to
- write a field through a setter that `Object.defineProperty` hides on the object
- copy `undefined` from an optional member with `Object.assign(this, options)`, from an element that an array does not have, as in `this.start = times[3]`, or from a field that another object has not set
- set a field that the class does not declare only with `this.start ??= value` in JavaScript

### `throw` in a method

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

With the write before the `throw`, the check fails with `The class invariant of Range can be broken where this throws`. Test first and write afterwards, or restore the fields in a [`catch` or `finally`](supported.md#try-catch-and-finally).

- **Fields keep what was written.** Postconditions cover only returns, and nothing undoes the writes before a `throw`. A `catch` sees them.
- **A call that can throw needs a statement of its own.** `return this.next() + 1` is rejected if `next` can throw. Write `const n = this.next();` first. In a `try`, this holds for each call that writes a field and is followed by more work that can throw.
- **A constructor can throw,** and its object does not need its invariants then. It must not store that object in a field of another object before it throws.
- **Notifications** that the [application can replace](#follow-calls-between-methods) cannot be used in a method with a `try`.

### Async methods

An `async` method is checked like an [async function](supported.md#async-functions), and it can also change the object. Other code can run at each `await`, and it can call methods of the same object. So two things hold there:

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

- **`this.x = await e` writes the field after the wait,** so the check knows its value until the next `await`. `this.x += await e`, `this.a.x = await e` and an `await` inside another expression are rejected. Give the value a name first: `const value = await e;`.
- **A postcondition reads `this` only in `old(...)`,** as in `@ensures result === old(this.count)`, because more code can run before the caller goes on. Write the whole path in it, as in `old(this.a.b)`. What the object keeps belongs in the `@invariant`. `@snapshot` and `@preserves` are rejected.
- **Parameters and results** are numbers, bigints, booleans and strings. A parameter can also be a promise of one, if no checked method calls the method.
- **`await this.load(x)` runs the body of `load`,** like any call of a method. Without `await` or `return` the call is rejected, and so is a call from a method that is not `async`, a constructor or a getter.
- **Fields** hold numbers, bigints, booleans, strings or objects of a class. A method that uses an array, a `Map` or a `Set` in a field is rejected if it is `async`.
- **A write to a field that an invariant uses** has to go through `this` or an object that the method makes.
- **In a loop with an `await`,** repeat the class invariant in the `@invariant` of the loop, unless the loop runs a fixed number of times.
- **These are rejected too:** `Promise.all`, a method that a subclass overrides or that overrides another one, and an async function with `@trusted`.

## Check class methods in isolation

Use `rts check --isolated Box.js` or `verify(['Box.js'], { isolated: true })` to check JSDoc contracts in a larger JavaScript file.

```js
/** @typedef {{ x: number }} Point */

class Box {
  /**
   * @param {Point} point
   * @return {boolean}
   * @ensures !result || this.min.x <= point.x
   * @ensures !result || point.x <= this.max.x
   */
  containsX(point) {
    return point.x >= this.min.x && point.x <= this.max.x;
  }
}
```

RattleScript reports `Box.containsX`. In a read-only method each distinct dotted path rooted at `this` or a named object parameter becomes a numeric input. Repeated reads of a path have the same value. The caller must supply stable numeric fields and valid intermediate objects. RattleScript checks the classes it can find, as described in [getters and replaced methods](#getters-setters-and-replaced-methods). A method that reads or writes a field through a class name that it cannot find is rejected, since the field could be a getter. Import the class with `import`, or with `/** @import { Point } from './Point.js' */` if only comments use it, or list the fields in a `@typedef` as above. A property that TypeScript's browser declarations give a type, such as `refDistance` of a `PannerNode`, needs no import and is assumed to be a plain numeric field. So is every field of a `@typedef`, of an `Object` or of a built-in type, and an object field that neither the class nor the rest of the module declares or stores. Aliases are not checked in a read-only method. Scalar parameters can use `number`, `bigint` or `boolean`. Methods must be synchronous instance methods with simple required parameters. Optional chaining is unsupported.

A mutating method can use local constants, write direct numeric fields of `this` with `=`, `+=`, `-=`, `*=` or `/=`, and return an object such as `this` or an output parameter. In a postcondition, `old(p.x)` means the value on entry. Use `Object.is` to check signed zero and NaN exactly.

```js
class Point {
  /**
   * @param {Point} p
   * @return {Point}
   * @ensures result === this
   * @ensures Object.is(this.x, old(p.y))
   * @ensures Object.is(this.y, old(p.x))
   */
  swapFrom(p) {
    const x = p.x;
    this.x = p.y;
    this.y = x;
    return this;
  }
}
```

This contract includes `point.swapFrom(point)`. Try reading `p.x` again after the first write. The verifier can then find a failure with `alias.this.p` set to true. It models identity between object arguments and the receiver, including transitive aliases. Use `@requires p !== this` only for APIs that disallow in-place use. Fields must be ordinary data properties with numeric or explicitly declared string values and writable receiver fields. Proxies, direct nested assignments, and direct assignments through parameters are outside this model.

A numeric `switch` can return one receiver field per case or assign a parameter to one field and break, followed by `return this`. Each case needs a distinct safe integer label. A throwing default creates a proof obligation that the selector matches a case. Branches can update different fields, change scalar locals and call other methods. RattleScript checks the selected path's preconditions and merges writes through aliases. Early returns must yield scalars of matching type or the same object identity. Fixed loops can repeat a single method call in order. Required numeric fields are defined, so a check such as `v.w !== undefined` covers only the numeric-field variant of an API.

A method can also contain the loops of a function. If the checker cannot infer what a loop preserves, write an [`@invariant` in a comment before it](jsdoc.md#loop-invariants-and-assertions). Add `@decreases` unless an integer counts up to an integer parameter, local, literal or array length.

```js
class Counter {
  constructor() {
    /** @type {int} */
    this.total = 0;
  }
  /**
   * @param {int} n
   * @return {void}
   * @requires 0 <= n && n <= 100
   * @requires 0 <= this.total && this.total <= 1000
   * @ensures this.total === old(this.total) + 2 * n
   */
  addPairs(n) {
    const start = this.total;
    /** @invariant 0 <= i && i <= n && this.total === start + 2 * i */
    for (let i = 0; i < n; i++) {
      this.total += 2;
    }
  }
}
```

After a loop, a field that the loop can write has only its declared type and what the invariant says, in every object. A method called in the loop counts too. If `other` can be `this`, a loop that writes `this.total` also forgets `other.total`. Other fields keep their values. The invariant runs with the loop, so it cannot use `old`. Keep an entry value in a `const`, as `start` above. The same holds for a class `@invariant`: if the loop writes a field that it uses, repeat it in the invariant of the loop. In a method with a loop, a write to such a field must go through `this`, a parameter, or a field path that the method does not replace.

Readonly arrays, local arrays, `Map` and `Set` work as in a function, but a method with a readonly array parameter cannot write an element or the length of an array. A loop without an `invariant` that runs a fixed number of times, at most 64, is checked iteration by iteration. For any other loop RattleScript guesses the bounds of the counter, as in a function, and a field that the loop writes keeps only its declared type.

## Check field assumptions in library tests

An ordinary object with its own writable data property `x` can accept `this.x = other.x` even when the receiver is nonextensible. If `x` comes from a prototype, the same assignment may need to create a new property and can throw in strict mode. Use `assertDataFields` in a test to check the actual instances before calling a verified method.

```js
import { assertDataFields } from '@rattlescript/core';

const point = Object.preventExtensions({ x: 2, y: 7 });
const source = point;
assertDataFields(source, { read: ['x', 'y'] });
assertDataFields(point, { write: ['x', 'y'] });
Point.prototype.swapFrom.call(point, source);
```

Both lists require own data properties. Reads allow read-only fields, while writes require writable fields. The helper throws a `TypeError` naming the first incompatible field. It examines descriptors without invoking getters or setters. Check value types and stability separately. Proxies are outside this guarantee because descriptor lookup itself can trigger a trap.

Use `--isolated` with `--assumptions` or `--evidence` to get these lists from a verified method. Both `verifyWithAssumptions` and `verifyWithEvidence` expose the same field requirements. For the `Point.swapFrom` example, bind both names even when they refer to the same object.

```js
import { verifyWithAssumptions } from '@rattlescript/core';

const report = await verifyWithAssumptions(['point.js'], { isolated: true });
const fields = report.assumptions.find((item) => item.name === 'Point.swapFrom')?.fields;
if (!fields) throw new Error('Field requirements unavailable');
const objects = { this: point, p: source };
for (const entry of fields) assertDataFields(objects[entry.root], entry);
```

Each entry groups the named data fields a method body may read or write across branches and inlined calls. Compound assignments appear in both lists. A nested path such as `this.min.x` requires checking `min` on `this` before checking `x` on `this.min`. Map each root to its instance explicitly. The lists exclude contracts, default argument evaluation and method lookup. Check those assumptions separately. An empty list means no modeled body field accesses. Missing `fields` means the information is unavailable, including for specialized buffer and indexed storage projections, scratch objects, null guards and notification callbacks.

## Copy and compare string fields

An isolated method can copy and compare opaque strings. Declare a parameter with `@param {string} order` or a field with `/** @type {string} */ this.order = order` in the constructor. For example, `@ensures this.order === old(other.order)` checks a copy even when the two receivers alias. A default such as `order = this.order` refers to a declared string field. Contracts see parameter values after defaults are applied. A numeric default may be arithmetic (`+`, `-`, `*`, `/`) over literals and numeric parameters to its left, such as `headLength = length * 0.2`. A default has to fit the type of its parameter, as in `b: uint8 = a + 1`. A caller that omits the argument gives no value that a `@requires` could restrict, so this check assumes only the `@requires` clauses before the first one that names the parameter or a later one. Write `@requires a < 255` as a clause of its own before `@requires b > a`, and not as `@requires a < 255 && b > a`. A call that omits the argument or passes `undefined` evaluates the default. Any other value, including `0`, is used as given. String fields can be compared, ordered and joined with `+`. [Other string operations](strings.md) work on parameters and locals. A string literal is a string that differs from every other literal, so `@ensures result === 'buffer'` checks `return 'buffer'` and `type === 'float' || type === 'int'` is an ordinary predicate. A method may return a string when its result type is `string`, a literal union or omitted.

A literal union such as `@param {('low'|'medium'|'high')} precision` restricts a parameter to the listed values. A field declared with `/** @type {('low'|'medium'|'high')} */` holds one of them on entry, and each store to it must be proved to stay inside the union. A declared union result is checked the same way. A call must pass a string that is proved to be one of the listed values. Unions with `null`, `string` or numbers and indexing remain unsupported in isolated methods. A field without a declaration is a number, and a contract that reads it is rejected if the class gives it a string, `null`, an array or another value that is plainly not a number. Plain functions support [more string operations](strings.md).

## Store and compare object references

A method can store an object in a field and state which object the field holds. Declare the field with an object type, such as `/** @type {Object} */ this.requestHeader = {}` in the constructor, and give the parameter the same type. A chainable setter `setRequestHeader(requestHeader) { this.requestHeader = requestHeader; return this; }` then satisfies `@ensures this.requestHeader === requestHeader` and `@ensures result === this`, and a method that returns the field satisfies `@ensures result === this.requestHeader`. `===` and `!==` compare identity only. Two parameters may be the same object, a new object differs from every existing one, and `old(this.options)` names the object a field held on entry. Later reads through the field, such as `this.header.size`, use the stored object.

The field type is never inferred, and `null`, `undefined` and nullable types are unsupported. The checker rejects a field that shares its name with an accessor or method of the class or of a base class, and a base class it cannot resolve. A read through another object that may alias the one written can see the store, unless a precondition such as `@requires this !== other` separates them. As with numeric fields, the assumption report lists the field as a writable own data property.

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

## Name an entry value

An isolated instance method can use `@snapshot name = expression` to name a scalar value before the first write. Later snapshots and postconditions may refer to it. The name must be fresh and cannot be used in executable code or preconditions.

```js
class Pair {
  /**
   * @snapshot sum = this.x + this.y
   * @ensures Object.is(this.x, sum)
   * @ensures result === this
   */
  accumulate() {
    this.x += this.y;
    return this;
  }
}
```

## Follow calls between methods

An isolated check starts at each tagged top-level function or instance method in the input files. When a method calls another method, RattleScript resolves the receiver from its JSDoc type, including local classes and imports from relative `.js` files, also with `@import`. An import can leave out the extension if [no tool could load another file](tsconfig.md#relative-imports). A class or a top-level helper is also found through re-exports from such files, such as `export * from './point.js'`, unless a file exports something else under that name or takes `export *` from a package. Use `@type {Point}` on a class field or its constructor assignment for an object member such as `this.start`.

```js
class Span {
  constructor(start, end) {
    /** @type {Point} */
    this.start = start;
    /** @type {Point} */
    this.end = end;
  }

  /**
   * @param {Point} target
   * @ensures result === target
   * @ensures Object.is(target.x, old(this.end.x) - old(this.start.x))
   */
  delta(target) {
    return target.subtract(this.end, this.start);
  }
}

class Point {
  /**
   * @param {Point} a
   * @param {Point} b
   */
  subtract(a, b) {
    this.x = a.x - b.x;
    return this;
  }
}
```

RattleScript expands the actual body of `subtract`, even though it has no contract. It checks callee preconditions against the state at each call, captures scalar arguments before writes, and follows object identities through chained returns. A callee's postconditions are checked separately when its file is an input. The caller does not assume them.

A call such as `super.copy(source)` runs the method of the nearest base class that has it, starting above the class that contains the call. The object stays the same, so a method that the base method calls on `this` can be an override. `super` works only in calls of methods, outside getters and contracts. Reading or writing `super.x` is unsupported.

An object of a subclass can be passed, stored or returned where its base class is declared, as when `LineCurve.copy` passes a `LineCurve` to `Curve.copy`. It is rejected if:

- The subclass overrides a field that the code uses through the base class, or a method or getter that cannot be [checked against that of the base class](#override-a-method).
- The subclass, the base class or a class between them has an `@invariant`. The code would not check the invariants that the subclass adds.
- The subclass or a class between them is in a file that the check does not search for overrides. Declare it in the checked file, or in one file with the base class and all classes above that.
- They are the classes of the elements of two arrays. Arrays need the same class.

A method can create an object with `new Point(x, y)`, or with `new this.constructor(x, y)` if no known class derives from its own. The class needs one constructor and `@param` types. RattleScript runs the constructor like a called method, and that of a [base class](#subclasses) where it calls `super(...)`. The new object differs from every other object, the `@requires` of the constructor must hold for the arguments, and the class invariants must hold when the constructor returns. Reading a field that the object can lack is an error, as is `old(result.x)` for an object that did not exist on entry.

A parameter can have a new object as its default, as in `getPoint(t, target = new Point())`. The method is checked for any object of the class, and each call that omits the argument gets a new one. The default takes no arguments, and its constructor may only store literals and its own parameters, which need numeric defaults. The class cannot have a base class or an `@invariant`, and the method can use only the fields that the constructor or a property initializer sets.

This mode assumes the declared implementations run with stable object references. It skips module initialization and unrelated code. Recursion, arbitrary control flow inside expanded methods and calls to user methods in contracts are unsupported. A leading undefined check on a required numeric parameter can be skipped because the argument is present and numeric. Each input file must have a contract. To replay a concrete failure like the in-place swap, run `rts check --isolated --gen-tests swap.test.mjs Point.js` on a named exported class. The test calls its prototype method on plain objects with numeric fields, reuses one object per alias group and saves `old(field)` values before the call. It bypasses constructors. Method calls inside the body, nested fields, missing identity information and unsupported predicates are skipped. Running the test imports the original module.

Isolated functions with a single return can reference module constants initialized with numeric literals, `Math.PI` and arithmetic. They and class methods can also read [lookup tables](supported.md#lookup-tables). A class method can call a top-level function of the same module or of a named relative import, and use its result. Each call checks the body of the function with these arguments, so its own `@ensures` is not needed. The function can have branches, local variables and loops, throw, and call other functions. Recursion and a call as a statement of its own, such as `log(x);`, are unsupported. Read-only calls on the right of short-circuit operators use the branch condition when checking preconditions. With `--isolated`, a JSDoc type can also refer to a class in a same-named sibling module, if the file neither imports nor declares the name. Fixed matrix cells require an explicit top-level length such as `@requires this.elements.length === 16` on a field that is either undeclared or declared `@type {Array<number>}`, and ordinary dense writable numeric storage. The field name carries no meaning; a field declared with another type, such as `Array<Point>`, is an object array instead. Aliases can share the same array. Array parameters use `Array<number>` with an explicit length and fixed numeric indices. Only supplied arrays meeting the shape contract are covered. A layout contract is rejected if the class creates or declares the field as another container, such as `new Float32Array(16)`, because a store could round the value. Fixed forward loops support cell copies and read-only searches with a bound of at most 64. A read-only search may also stop at a receiver field with a top-level upper bound such as `@requires this.count <= 2`. Both early success and early failure are supported. Declare the storage size separately, including nested array shapes such as `@requires this.views[0].planes.length === 6`. A guard such as `if (a !== b) b.update()` can prevent a second write to a shared object.

A method can also take an array of numbers, strings, booleans or bigints that it only reads, as `readonly number[]` or another of the [array types](rts.md#check-array-callbacks) for functions. A result needs a readonly type. An alias, such as `type Row = readonly number[]`, works for parameters and results. In JavaScript, declare it with `@typedef` in the file of the class.

## Read an array of objects in a method

A method can read an array of plain objects in a parameter and in a field of `this`, with these [forms of a function](rts.md#read-an-array-of-records): lengths, fields of elements, loops, searches with a callback, `map` to numbers, `filter`, and results such as `Item | undefined`. For another form, such as `[...this.items]`, use a function.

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

- Declare the array as `Item[]` or `readonly Item[]`, where `Item` is an interface or an object type without `extends`, type parameters and tagged unions. In JavaScript, use `@typedef`. A field needs its type at its declaration in the class of the method. Objects of a class need `Array<Item>`, and a method reads those only at a constant index below a stated length.
- The method, and every method that it calls, only reads the array and its elements. It also cannot change a field with the name of a field of the elements, such as `this.price` or `other.price`, because the array can hold that object. Move the change to a method without the array.
- Elements are assumed to have plain data fields, as a [record parameter](rts.md#pass-a-record). A class declaration at the top level of the same file with a getter of such a name, as in `get price()`, stops the check of the method, because its objects can be elements. RattleScript does not look for such a class in imported files, inside a function or in a class expression, nor for a getter in an object literal.
- Another method cannot call or override a method that reads the elements or has such an array as a parameter. A method or getter that uses only the length of the field has no such limit.
- A callback cannot read a field of `this`, as in `items.every((item) => item.price <= this.limit)`. Copy the field to a `const` before it.
- Elements of an array in a field cannot have a field with a numeric type such as `uint8` or a literal type such as `'a' | 'b'`, because nothing checks what other code stores there. A parameter can have them.
- A method that uses only the length of an array in a field can set that length, as in `this.items.length = 0`, and change other fields. A method that reads the elements, or that has such an array as a parameter, cannot change the length of any array.

## State-preserving notifications

Use `@requires preservesState( this.notify )` on an isolated method that calls `this.notify()` immediately before `return this`. The class must declare an empty synchronous zero-argument placeholder. A call of an empty method without this requirement is rejected. Every checked wrapper must repeat the same requirement on the same receiver.

This is a caller obligation. If the application replaces the placeholder, its callback must return normally, preserve the modeled state of all objects including aliases and captured inputs, and leave the relevant method bindings unchanged. RattleScript does not analyze the replacement. A callback that mutates a modeled field or throws invalidates this assumption. The checker rejects a missing declaration, calls with arguments, and notifications earlier in the method.

## Limit field access and notification writes

In isolated scalar method contracts, add `@reads this.x, other.y` and `@writes this.z` to limit numeric data accesses. Each omitted list is unrestricted. Use `none` to forbid a kind of access. Lists are checked against inferred paths through local aliases and expanded helpers. Permissions follow the reference used for access. Granting `this.x` does not grant `other.x`, even if these objects might alias. To prove another object's value is preserved, assert the postcondition and require disjointness if needed. The assumptions report shows both inferred fields and declared permissions. Unsupported summaries fail closed.

```js
class Point {
  notify() {
    const p = this;
    p.dirty = 1;
  }
  /** @param {number} n
   * @requires writesOnly(this.notify, this.dirty)
   * @reads none
   * @writes this.x, this.dirty
   * @ensures Object.is(this.x, n)
   */
  set(n) {
    this.x = n;
    this.notify();
    return this;
  }
}
```

Like a preserving notification, the replacement must accept every entry state, return normally, avoid reentry and preserve method bindings. It may write just the specified ordinary numeric field and must not read modeled data. The checker accepts empty placeholders or unconditional safe integer literal stores through the receiver or immutable receiver aliases. External installations must independently satisfy this obligation. Each invocation gives the authorized field a fresh arbitrary numeric value, including through aliases. Wrappers must repeat the same requirement.

## Protect live inputs across calls

Use `@preserves` to forbid stores to specific numeric slots by identity, including stores through other paths and temporary writes that restore the original value. Combine it with `@writes` to restrict the paths the body may use. An isolated class can give its numeric representation a class-level `@invariant`.

```js
/** @invariant this.lo <= this.hi */
class Span {
  /** @param {Span} target
   * @requires target !== this
   * @preserves this.lo, this.hi
   * @writes target.lo, target.hi
   * @ensures result === target
   * @ensures Object.is(target.lo, old(this.lo))
   * @ensures Object.is(target.hi, old(this.hi))
   */
  copyTo(target) {
    target.lo = this.lo;
    target.hi = this.hi;
    return target;
  }
}
```

Removing the disjointness requirement allows a store to reach the protected input. The checker expands helper bodies, including named imports, and applies their permissions to the actual paths at the call. Typed nested paths such as `target.center.x` are supported. Use ordinary stable reference fields and numeric data slots. The checker assumes invariants at entry for existing typed inputs and encountered typed members. It checks them on return and checks helper receiver and argument invariants at call boundaries. A supported inlined construction must establish its invariant. These obligations cover checked methods and their inlined code. External construction, unverified methods and arbitrary external aliases remain caller obligations.

## Verify private temporary objects

Some geometry methods reuse a vector across calls. Mark a private module declaration with `/** @scratch */ const temp = new Vector3();` when the constructor creates a distinct ordinary object and the reference stays private. Each verified entry starts with no initialized temporary fields. A call such as `temp.copy(point)` can initialize them. Subsequent inlined calls see those writes, including writes through a local alias of `temp`.

The checker rejects a read of a field that the call may not have written yet, direct exports and code in the file that returns the object or stores it in a property, a literal or a module variable. The annotation asserts that no caller input aliases the object, no function that receives it as an argument keeps it, and execution cannot reenter while the temporary is live. Isolated verification cannot establish these guarantees for the entire module. Audit helpers and callbacks before applying the annotation.

## Verify fixed-size Float64Array operations

In isolated float64 mode, use `@requires disjointFloat64(this.input, this.output)` to assume two stable, non-overlapping standard Float64Array views. The first is the input. At every return, all its elements must have the values they had at the start, whatever name or object the method writes through. Without a declared result type, the method returns the second. Exclude concurrent writes, resizing, detachment and custom accessors. Specify both lengths with literal equalities such as `@requires this.input.length === 6` and `@requires this.output.length === 3`.

The checker tracks each cell symbolically. A loop such as `for (let i = 0; i !== stride; ++i)` needs no invariant if it runs at most 64 times and literal equalities give the values that decide this. It cannot use `break` or `continue`. If a loop with an invariant writes a view, the invariant must also state the elements of the input, for example with `Object.is(this.input[0], first)` and `const first = this.input[0]` before the loop. Every index must be an integer inside the view. Numeric snapshots can describe intermediate expressions. A call to a method, also an inherited one, expands its body and checks its preconditions. See [LinearInterpolant](https://github.com/bhouston/three.js/blob/a0914b2f50fd79b16d3fdd4b7f34ac79e87580b7/src/math/interpolants/LinearInterpolant.js) for a complete contract.

A void method with one `@param {Float64Array} buffer` can write in place. Use a fixed length and offsets, then specify the destination and untouched cells with `old(buffer[i])` and literal indices. Iterations see earlier writes, including overlaps. The Three.js PropertyMixer contracts check all 15 cells for two three-component layouts.

Use `@requires float64View(this.array)` for one writable receiver view. Supply a fixed length, item size and index. A precondition such as `@requires this.normalized === false` can exclude a normalization branch. A postcondition such as `@ensures Object.is(this.array[0], old(this.array[0]))` checks that a write to a different vertex leaves the first component untouched.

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

With `@ensures Object.is(result, old(this.total))` the check fails, because the total changes with the quantity. The same rule applies to inherited getters and to reads through another object, such as `this.cart.total` or `other.total`. If a subclass overrides the getter, only [its contract](#override-a-method) says what a read gives.

RattleScript rejects a file when a name may not mean what its declaration says. It reports an error for:

- A getter that does anything else, such as updating a counter or calling a method.
- A getter that can give its result without reading a field, such as `get me() { return this; }`, on an object other than `this`. `null.me` throws, and the expression of the getter does not show that. Use a method instead.
- A comparison with `===` or `!==` of a value whose type has a name that can also mean a number, `null` or `undefined`, as with `@typedef {Inner | null} Data`. Write `Inner | null` at the parameter or field.
- A read such as `this.data.count` when the module gives `data` an object that RattleScript cannot identify. Examples are an untyped `this.data = data`, an untyped field that only holds `null`, a type such as `import('./inner.js').Inner`, and an object literal with a method or getter named `count`. Stores outside the class count too, as in `outer.data = new Inner()`. Declare the field with the name of a class that the module declares or imports.
- An assignment to a property that has a setter or a getter. Update the underlying field instead.
- A method, getter or setter that the module replaces by name, as in `this.total = () => 2` in a constructor, `Cart.prototype.total = ...` and `Object.assign(Cart.prototype, methods)`. For a method, a write to a property of that name on any other object counts too. For a getter or a setter, only a definition with `Object.defineProperty` does. `this.total = this.total.bind(this)` is allowed.
- A field that a checked method uses and a subclass overrides, and a method or getter if the two contracts [cannot be compared](#override-a-method). Only the code that uses the member is rejected. A class with an unknown base class, such as a parameter of a mixin, a `let` or the result of a call, counts as a subclass, whatever its type says. A `const` is followed to its value, so with `const X: typeof Shape = Counter`, a class that extends `X` is a subclass of `Counter`. A default check looks at the classes of every file of the check, and a project check also at those of [the other project files](tsconfig.md#which-files-are-checked). `--isolated` looks only in the files that it checks, the files that declare the class and its base classes, and the files that re-export them on the way.
- A field that a class and its base class declare with different types. A field keeps the type that its base class declares, also when a subclass assigns it without a type.
- A field whose `@type` stands anywhere else, such as in another method or inside an `if`, unless the class field or a top-level constructor assignment declares the same type or a union that includes it. Only a nested `@type {number}` needs no such declaration. A comment on `other.data = data` counts too, unless `other` has a type or a value that shows it is an object of an unrelated class. Declare the type of `other` if RattleScript cannot tell.
- A field that the module gives, by its name, a value of another type, as in `this.count = names` with `@param {Array<string>} names`, `this.visible++` in a `boolean` field or `this.sizes.push('a')` in an array of numbers. RattleScript compares the declared types itself, also those from other files, and uses the [type errors of TypeScript](#when-a-method-is-rejected). A check such as `if (typeof value === 'number')` does not narrow a declared type like `number | string`, but a cast does. A value stored through an object whose class is unknown, as in `data.count = names`, is accepted and assumed to fit the field. So is [whatever is stored under a calculated key](verification.md#what-you-still-have-to-trust), as in `Object.assign(this, options)`.
- A field of type `(Once|Repeat)` that is read as a number, unless each name is a constant with a numeric value, or a type for numbers. The constants can be in the same file or in one that it imports with a relative path. Import them with `import`, or with `/** @import { Once, Repeat } from './constants.js' */` if only comments use them.
- An object literal or a value of another type in place of an instance of a class, as described in [objects of a class](#objects-of-a-class). So is an instance of an unrelated class that the module stores in a field declared with a class, and an object literal or an instance of a class that it stores in a field that holds an array, a `Map` or a `Set`.
- A base class that cannot be resolved, such as a mixin call.
- A function or class that is assigned or declared a second time.
- A declaration that has the name of a JavaScript built-in, such as `String` or `Map`, including a type in a comment such as `@typedef {Q} Array`. A parameter or variable of a function without a contract can have such a name, unless a method calls that function or a type comment next to it uses the name.
- An assignment to a built-in or one of its members, as in `Math.max = ...` and `window.String = ...`.
- A [`with`](unsupported.md#with) statement.

These checks read the module and the classes it names, including writes that the module makes to an imported class. With `--isolated` they see writes made by the modules that re-export such a class on the way, and not those of other modules. A default check [looks for those too](supported.md#code-that-is-not-checked). Neither sees proxies.

Other ways to replace a built-in or a method, such as `target[key] = f`, are assumed not to happen. See [changes to built-ins, prototypes and methods](verification.md#changes-to-built-ins-prototypes-and-methods).

## Check numeric and boolean getters and setters

Annotate the accessor itself. A getter can use `@ensures Object.is(result, this.intensity * Math.PI)`. A setter takes a numeric parameter and specifies the updated field directly, for example `@ensures Object.is(this.intensity, power / Math.PI)`. Setters expose no `result`. RattleScript reports separate names such as `SpotLight.get.power` and `SpotLight.set.power`. A body can use the statements of a chainable method, such as constants, branches and field assignments, and it can write a field more than once. A setter needs no return. Other fields must be ordinary data properties.

A field is a number unless its declaration says otherwise. A field of type `bigint` holds an exact integer of any size, with the operators of a `bigint` in a function except `++` and `--`. Declare a flag with `/** @type {boolean} */` on the class field or on its constructor assignment. A getter can then use `@ensures result === this._reversedDepth`, and a setter can take `@param {boolean} value`. Booleans and numbers never mix: a getter documented as boolean that returns an undeclared field is rejected, as is storing a boolean in an undeclared field. Flags support `!`, `&&`, `||`, `===` and `!==`. A setter can guard a write, as in `if (value === true) this.version++;`. Specify both outcomes with `@ensures Object.is(this.version, value === true ? old(this.version) + 1 : old(this.version))`. Numbers compare with `<`, `>`, `<=`, `>=`, `===` and `!==` under binary64 rules, so a setter can count threshold crossings with `if (this._alphaTest > 0 !== value > 0) this.version++;` before `this._alphaTest = value;`. A later statement reads what an earlier one stored. Use `old(this._alphaTest)` for the entry value. Methods read and write declared boolean fields under the same rule. This does not model arbitrary property dispatch, proxies or chained accessors.

An accessor can read through another object, as in `get count() { return this.data.count; }` with `@ensures Object.is(result, this.data.count)`. Declare the object field with a class type such as `/** @type {InterleavedBuffer} */`. The class must be in the same file or imported, or, with `--isolated`, in a sibling module of the same name. It must have no base class and must declare the field as data, with a class field or a top-level constructor assignment and no accessor or method of that name. Otherwise the read could call another getter, and RattleScript rejects it with `Delegated read`. Declared boolean fields of another object are not supported.

An accessor can also read the length of an array field, as in `return this._instanceInfo.length - this._availableInstanceIds.length`. The field must be declared with an array type such as `/** @type {Array<number>} */`, or without a type by a declaration that creates an array literal, such as `this._instanceInfo = [];`. The length is a `uint32`, so `@ensures result >= 0` holds for a single length and fails for a difference of two. Elements, other array properties, calls and optional chaining are not modeled. The assumption report lists every step of a path under `fields` as an own data property. RattleScript assumes these fields hold ordinary objects and arrays that nothing redefines.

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

If RattleScript does not find the type, as in `{?Texture}` for a class of a package, a method can only compare the field with `null`, set it to `null` and copy it to a field that can be `null` too. The same goes for a name that can also mean a number or `null`.

The same goes for a result such as `{?Texture}`, `{Texture | undefined}` or `{?number}`. The method can return `null`, `undefined` or a field with such a type, if the result type lists each of the two that the field can hold. An empty body and `return;` return `undefined`. A contract can compare the result with `null` and `undefined`, but cannot use its value, not even a number. Other methods can call the method only as a statement. In a counterexample, `0` is `null`, `1` is `undefined` and any other number is a present value.

The existing `@requires this.listener === null` precondition still specializes a method to an absent collaborator.

## Verify layer masks and camera constants

Methods can use the [32-bit operators](numbers.md#32-bit-operators) and their compound assignments, also with locals and branches. A method with field permissions must write `this.mask = this.mask | bit` instead of `this.mask |= bit`. For example, `@ensures ((this.mask ^ old(this.mask)) & ~(1 << layer)) === 0` requires every other bit to stay unchanged. Signed results and unsigned results differ when bit 31 is set.

Isolated methods can reference named constants from relative JavaScript imports when the exported constant is a closed expression over numeric literals, `Math.PI`, parentheses and basic arithmetic. RattleScript reads the declaration without executing the module.

## Name numeric limits in contracts

Use `@requires uintRange(n, Uint32.MAX_VALUE)` for an unsigned 32-bit input or `@ensures Int16.MIN_VALUE <= result && result <= Int16.MAX_VALUE` for signed 16-bit bounds. RattleScript reserves these names in native `.rts` contract clauses, JavaScript contract comments and contract packs. They need no imports and create no runtime globals. A file whose contracts use a limit cannot declare or import a value with one of these names, such as a class called `Int32`, and neither can a global declaration file. Literal bounds still work.

| Names                                                 | Meaning of `MIN_VALUE` and `MAX_VALUE`                              |
| ----------------------------------------------------- | ------------------------------------------------------------------- |
| `Int8`, `Int16`, `Int32`, `Uint8`, `Uint16`, `Uint32` | Inclusive integer endpoints as numbers                              |
| `Int64`, `Uint64`                                     | Exact endpoints as bigint literals, for bigint expressions only     |
| `Float16`, `Float32`, `Float64`                       | Smallest positive subnormal and largest finite number, respectively |

Use `-Float64.MAX_VALUE` for the most negative finite double. A limit expands to a literal and does not change the arithmetic mode or round a value to that format. The usual restrictions on literals still apply. For example, `@range` and `@elements` accept safe integer bounds, including `Number.MAX_SAFE_INTEGER`.

## Prove dense array reductions

Four contract functions describe an array of floating-point numbers:

| Function                | Value                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `noNaN(array)`          | True if no element is `NaN`                                                                |
| `someAtLeast(array, k)` | True if an element is greater than or equal to `k`                                         |
| `firstMinimum(array)`   | The smallest element, or `Infinity` for an empty array. The first of equal elements counts |
| `firstMaximum(array)`   | The largest element, or `-Infinity` for an empty array. The first of equal elements counts |

For example, `@ensures result === someAtLeast(array, Uint16.MAX_VALUE)` describes a threshold test. RattleScript verifies it for a forward or a reverse scan that returns on a match. `@requires noNaN(array)` with `@ensures Object.is(result, firstMinimum(array))` describes a forward scan that keeps the smaller element. Because the first of equal elements counts, `Object.is` also fixes the sign of a zero result. Write `result === firstMinimum(array)` if the sign does not matter.

A scan for an extremum must visit the elements from first to last, and its accumulator must start with the first element at index 1 or with the value for an empty array at index 0. The argument must be the name of an array parameter or local whose elements are `number` in float64 mode, or `float64` or `float32`. Other preconditions, parameters and locals can be used as in any function. In TypeScript code, import these functions from `@rattlescript/core`. Array elements must be ordinary data properties, with no holes.

## Model receiver state

- A field typed with an inline numeric record such as `@type {{start:number,count:number}}` supports writes to its named properties. For a numeric type, such as `float64` or `uint8`, declare a class for the object.
- A method can write to the elements of a parameter such as `@param {Array<uint8>} a` at a constant index below a stated length. `Array<number>` and all numeric types work, and each write must fit the type. For a type other than `number`, the method must write to the array itself too, not only a method that it calls. In a field, use `Array<number>` or `Array<float64>`.
- Use `@returns {void}` on straight-line assignment methods and specify their final fields without `result`.
- A constructor can declare typed data descriptors in `Object.defineProperties(this, ...)`. Mark a private constant with `/** @fixed x y z */` to model its fields as the literal constructor arguments. Name one field per constructor argument. `@fixedXYZ` is a legacy alias for `@fixed x y z`. The checker requires a class without `extends` whose constructor body is exactly `this.x = x; this.y = y; this.z = z;` for the named fields and parameters, in order. Other members must be methods or static blocks that only set boolean prototype flags. Elsewhere in the module, the constant may only appear inside a function, as a field read such as `X.x` or as an argument to a method of `this` or of a `this` field. A method that receives the constant must not mutate or keep it. Verified call paths check this, but other callers rely on it as a trusted obligation.
- A requirement such as `@requires this.handler === null` allows the checker to skip a guarded branch beginning with `this.handler !== null`. Checked calls must preserve the restriction.

## Check bounded integer layout calculations

`@requires uintRange(n, Uint32.MAX_VALUE)` means that `n` is an integer in the inclusive range from zero to 4,294,967,295. The limit is a safe integer literal or a [named limit](#name-numeric-limits-in-contracts). A contract such as `@ensures result % 16 === 0`, together with `@ensures result >= n` and `@ensures result < n + 16`, proves minimal alignment.

As a whole precondition on a parameter of a function, `uintRange` also selects exact integer arithmetic. The parameter is a safe integer, and a result or an annotated local of type `number` must be one too. RattleScript proves that no operation on such integers leaves the safe range, in the body and in the contract. Declare `@returns {float64}` for a result that can be a fraction. A parameter without a range keeps its declared type.

Such a function can use everything else that a checked function can: other preconditions, locals, branches, loops, numeric constants of the module and imported numeric constants. A call checks the range of each argument and uses the body of the called function together with its guarantees. In isolated mode the called function must be in the same file and have a contract of its own.

Anywhere else in a contract, such as in a class invariant, on a field or on `result`, `uintRange` is an ordinary condition. In TypeScript code, import it from `@rattlescript/core`.

## Check interleaved views and update ranges

A single view can use `@requires float64View(this.data.array)` with fixed stride, offset, index and length. The checker recognizes a getter that directly returns this view. Verify the selected cells and unchanged neighbors with `old(this.data.array[0])` and other fixed indices.

For range lists, `@requires writableRanges(this.updateRanges)` assumes a stable ordinary extensible array with writable length, configurable entries and standard push semantics. Exclude holes, proxies and indexed setters. The contract can also name a getter of `this` that only returns the field. Appending also requires `this.updateRanges.length < Uint32.MAX_VALUE`. The contract `@ensures appendedRange(this.updateRanges, start, count)` checks an in-place append of one record with exact numeric fields and an unchanged prefix. The method can also contain branches, calls and loops with an invariant. A clear operation can specify `@ensures this.updateRanges.length === 0`.

For several pushes, specify the entire suffix with `@ensures appended(this.updateRanges, {start, count}, {start: next, count: size})` and require `this.updateRanges.length + 2 <= Uint32.MAX_VALUE`. Each record is an object literal with numeric fields, and one `push` can take several. The checker compares each field with `Object.is`, in sequence order. Field enumeration order is outside the contract. A method can change such an array only with `push`, `shift` and an assignment to `length`, or store a new array with `this.items = []`. It cannot read the elements. `appended`, `appendedRange` and `shifted` compare with the array at entry, so they work only in `@ensures`. Two fields can hold the same array unless a precondition such as `@requires this.a !== this.b` excludes it.

The [bounded queue](https://github.com/bhouston/rattlescript/blob/main/examples/isolated/queue.js) uses `@invariant boundedSequence(this.items, this.capacity)`. Download it and run `rts check --isolated queue.js`. The constructor takes a `validCapacity` integer from zero through 4,294,967,295 and creates a fresh empty array. Each method assumes the invariant at entry and must preserve it on exit. An append needs room for the entire suffix. A shift needs a nonempty queue. A clear resets the same array in place. A class with such an invariant needs a constructor, and every member needs a contract. Check the whole class for diagnostics before relying on its invariant.

This model assumes ordinary writable receiver fields and exclusive control of an extensible dense array with writable length, writable and configurable indexed data properties, and standard `push` and `shift`. Exclude proxies, inherited setters, subclass overrides and outside mutation. The verifier models lengths and capacity as exact integers and payloads as binary64 values. It does not enforce ownership at runtime.

## Check Three.js contracts

The [verification report](https://github.com/bhouston/rattlescript/blob/main/packages/three/threejs-formal-verification.md) records the counterexamples, fixes, proof assumptions and open issues.

The submodule pins the [annotated Three.js fork](https://github.com/bhouston/three.js/tree/a0914b2f50fd79b16d3fdd4b7f34ac79e87580b7). From a checkout with dependencies installed, run

```sh
git submodule update --init --depth 1 submodules/three.js
pnpm check:three
```

To check a single file and follow its method calls, run

```sh
pnpm rts check --isolated submodules/three.js/src/math/Vector3.js
```

The command discovers tagged JavaScript files throughout Three.js `src`, reports math and non-math counts separately, and compares verified names with the declarations carrying postconditions. The denominator counts top-level function declarations and methods of top-level classes, including static methods. It excludes constructors and nested functions. Getter and setter coverage is reported separately. A passing declaration establishes only its stated contracts under the documented assumptions.

For example, `Vector3.lengthSq` excludes NaN coordinates, checks the binary64 sum of squares and guarantees a nonnegative result. Overflow to infinity is allowed. `Vector3.crossVectors` specifies each component using the original inputs, even when an input is the destination. The interpolation checks distinguish endpoint behavior from the rounded calculation between endpoints. None of these guarantees a general error bound against real arithmetic.

For a declaration-level comparison, open `coverage/three/changes.md` after `pnpm check:three`. CI also publishes the `three-coverage` artifact. Its `results.json` records the fork revision, counts by file and directory, and the status of each inventoried declaration. The inventory includes constructors and static members as exclusions. For the eligible coverage percentage, divide verified declarations by all entries except exclusions.

Start with a missing contract. State a property that callers need, then verify the original method and deliberately break the implementation in a test copy. Check that the mutation fails for the expected reason. Count gains against the previous baseline before updating it. A wrapper proof, an adapted fixture and a runtime example each provide useful evidence without adding a directly verified declaration.
