# Unsupported features

RattleScript leaves the features on this page out on purpose. Checked code that uses one is rejected with a message that names it. Code that is not checked can use them, except that [`eval` and `Function`](supported/older-javascript.md#eval-and-function), [`with`](supported/older-javascript.md#with), [namespaces](#namespaces), [objects that look like a class](#objects-that-look-like-a-class) and [changes to built-ins](#changing-built-ins-prototypes-and-methods-at-run-time) also affect the code around them. For everything else that is missing, see [Will it work on my code?](supported.md)

| Feature                                                                                              | What to write                                      |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| [Arrays with holes](supported/older-javascript.md#arrays-with-holes)                                 | An array with a value for every element            |
| [`==` and `!=` between different types](supported/older-javascript.md#-and--between-different-types) | A conversion, and then `===`                       |
| [`arguments`](supported/older-javascript.md#arguments)                                               | Named parameters                                   |
| [`eval` and `Function`](supported/older-javascript.md#eval-and-function)                             | A function                                         |
| [`with`](supported/older-javascript.md#with)                                                         | The object before each field                       |
| [Enums](#enums)                                                                                      | A union of the values, and a constant for each one |
| [Namespaces](#namespaces)                                                                            | Declarations at the top level of a file            |
| [Parameter properties](#parameter-properties)                                                        | A field, and an assignment in the constructor      |
| [Objects that look like a class](#objects-that-look-like-a-class)                                    | `new`, or an interface                             |
| [Run-time changes](#changing-built-ins-prototypes-and-methods-at-run-time)                           | A function or a subclass with its own name         |
| [Methods on a prototype](supported/older-javascript.md#methods-on-a-prototype)                       | `class`                                            |
| [`this` outside a class](supported/older-javascript.md#this-outside-a-class)                         | A parameter                                        |
| [`call`, `apply` and `bind`](supported/older-javascript.md#call-apply-and-bind)                      | A normal call, or an arrow function                |
| [Names of built-ins](#names-of-built-ins)                                                            | Another name                                       |
| [`for...in`](supported/older-javascript.md#for-in)                                                   | The names of the fields, `Object.keys` or an array |
| [`delete`](supported/older-javascript.md#delete)                                                     | A new object, or a `Map`                           |
| [Changing a prototype](supported/older-javascript.md#changing-the-prototype-of-an-object)            | `class`                                            |
| [`Proxy` and `Reflect`](#proxy-and-reflect)                                                          | A function or a class                              |
| [Labels and the comma operator](supported/older-javascript.md#labels-and-the-comma-operator)         | A function, and one statement for each expression  |
| [`new Number(1)`](supported/older-javascript.md#objects-for-numbers-strings-and-booleans)            | The plain value                                    |
| [CommonJS](supported/older-javascript.md#commonjs)                                                   | `import` and `export`                              |

TypeScript's [`erasableSyntaxOnly`](https://www.typescriptlang.org/tsconfig/#erasableSyntaxOnly) option reports enums, namespaces and parameter properties in your editor. It allows the forms that produce no code: `declare enum`, `declare namespace` and a namespace that contains only types. It does report `const enum`. RattleScript itself does not read this option.

## Enums

`enum Level { Low, High }` declares a type and an object with its values.

- The type of a numeric enum promises little. TypeScript rejects `const level: Level = 7`, but it accepts every value of type `number`, as in `const level: Level = n`, even if `n` is 7.
- The object is code that TypeScript generates. It is not in your file, so you cannot see what a proof would rely on. For a numeric enum, it also has a field for each number, as in `Level[0]`.

Write a union of the values, and a constant for each one:

```ts
type Level = 0 | 1;
const low = 0;
const high = 1;

/** @ensures result === (level === high ? 20 : 10) */
export function points(level: Level): number {
  return level === high ? 20 : 10;
}
```

The proof knows that a parameter with a [union type](supported/values.md#literal-types) has one of the listed values.

The declaration of an enum does not affect the rest of a `.ts` file. What counts is what checked code does with it:

- Using a value, such as `Level.High`, and converting with `as Level` are rejected.
- A parameter, result or local of a checked function cannot have the type of a numeric enum. The type of a string enum is accepted, and checked as any string.
- A class method can store and pass on a value of an enum type, but not compare it.

## Namespaces

`namespace Tax { export const rate = 20n; }` puts declarations in an object.

TypeScript generates the code that fills this object. Several blocks with the same name, or a class or function with that name, are merged into one object, so its contents can be spread over a file. An ES module gives names a scope of their own without any generated code.

Declare the members at the top level of a file, and import the file with `import * as Tax from './tax.js'` if you want the prefix. Functions can [call `Tax.f(x)`](supported/files.md#imports-and-exports) that way.

A namespace is reported even if no checked function uses it, so the command fails, but the functions beside it are still checked. A `declare namespace` is reported only where a checked function uses one of its values.

## Parameter properties

`constructor(private min: number) {}` declares a parameter, a field and an assignment at once.

A getter can use these fields in a class with only fields, getters and one empty constructor, without inheritance, type parameters or a contract on the constructor. Each parameter must be a non-optional parameter property of type `number`. You can give it a numeric literal as a default and omit the type, as in `constructor(public width = 300) {}`. The constructor assigns the property after field initializers run. A getter that reads it during field initialization can therefore read `undefined`.

For other classes, declare the fields and write out the assignments.

```ts
export class Range {
  private readonly min: number;
  private readonly max: number;

  constructor(min: number, max: number) {
    this.min = min;
    this.max = max;
  }

  /** @ensures result === (this.min <= x && x <= this.max) */
  contains(x: number): boolean {
    return this.min <= x && x <= this.max;
  }
}
```

A parameter property in a class with contracts rejects the methods of every class in the file. For a function that [takes an instance](classes/instances-in-functions.md#read-an-instance-in-a-function), it is an error to read that field. The other fields can be read.

## Objects that look like a class

`const rate: Rate = { get: () => 3 }` puts an object literal where the type names a class.

TypeScript compares types by their members, so it accepts every object that has those of the class. The methods of such an object can do something else than the ones that the class declares. A proof that relies on the contract of `Rate.get` would be wrong for it.

RattleScript takes a value of a class type to be an object that this class or a subclass made. It rejects an object literal or a value of another type, such as an interface, in its place if a [checked method relies on the class](classes/rejected.md#objects-of-a-class), also in code that is not checked. It does not find an object that gets there in a less direct way, such as through `any`. The verification guide lists [what it assumes](verification.md#what-you-still-have-to-trust).

Make the object with `new`:

```ts
export class Rate {
  /** @ensures result === 1 */
  get(): number {
    return 1;
  }
}

export class Cart {
  /** @ensures result === 1 */
  read(rate: Rate): number {
    return rate.get();
  }
}

export const start = new Cart().read(new Rate());
```

If plain objects are meant, declare an interface with the fields that the method reads. It accepts an object literal:

```ts
interface Point {
  readonly x: number;
}

export class Box {
  min = 0;

  /** @ensures result === (this.min <= point.x) */
  contains(point: Point): boolean {
    return this.min <= point.x;
  }
}

export const inside = new Box().contains({ x: 1 });
```

## Changing built-ins, prototypes and methods at run time

`Math.max = f`, `Array.prototype.every = f` and `Counter.prototype.next = f` replace code while the program runs.

A proof about a call relies on what the called method does. Any code anywhere in the program could change that, and to exclude it, a checker would have to follow every value in the program.

RattleScript therefore does two things, in the default mode and with `--isolated`:

- It rejects the statements that name what they change, such as those above, `Object.assign(Counter.prototype, methods)` and `Object.defineProperty(Math, 'max', { value: f })`. An error is reported for the functions and methods that [depend on the change](supported/files.md#code-that-is-not-checked).
- It assumes that nothing else changes a built-in or a method, such as `target[key] = f` or a call of `mixin(Array, methods)`.

The verification guide has [the complete list](verification.md#changes-to-built-ins-prototypes-and-methods). Markers such as `Vector.prototype.isVector = true` change no method and are accepted.

Write a function with a name of its own, or a subclass.

## Names of built-ins

`const Symbol = root.Symbol` and `import Map from './my-map.js'` give the name of a built-in object to something else.

A reader cannot see which one `new Map()` means. Class methods, and functions with `--isolated`, use built-ins by name, so such a declaration in their file is an error. In the default mode, a function that does not use the name is still checked.

Choose another name, such as `NativeSymbol` or `OrderedMap`.

## `Proxy` and `Reflect`

A `Proxy` runs code of the program each time something reads, writes or lists its fields. `p.x === p.x` can be false for one. If checked code could make one, no proof could rely on the value of a field.

`Reflect` does the same as normal syntax, but with the name of the member as a value: `Reflect.get(p, key)` is `p[key]`. Read and write a member by its name, as in `p.x`.

## Older JavaScript

Holes in arrays, loose `==`, `arguments`, `eval`, `with`, methods on a prototype, `this` outside a class, `call`, `apply` and `bind`, `for...in`, `delete`, changes of a prototype, labels, the comma operator, `new Number(1)` and CommonJS are constructs that newer syntax replaced. The table above says what to write for each. [Older JavaScript constructs](supported/older-javascript.md) explains why each is left out, with an example, and says what `eval`, `Function`, `with` and CommonJS do to the checks of the code around them.
