# Unsupported features

This page lists the features that VerifyScript leaves out by decision, with what to write instead for each.

| Feature                                                                                              | What to write                                      |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| [Enums](#enums)                                                                                      | A union of the values, and a constant for each one |
| [CommonJS](supported/older-javascript.md#commonjs)                                                   | `import` and `export`                              |
| [`for...in`](supported/older-javascript.md#for-in)                                                   | The names of the fields, `Object.keys` or an array |
| [`delete`](supported/older-javascript.md#delete)                                                     | A new object, or a `Map`                           |
| [`==` and `!=` between different types](supported/older-javascript.md#-and--between-different-types) | A conversion, and then `===`                       |
| [`call`, `apply` and `bind`](supported/older-javascript.md#call-apply-and-bind)                      | A normal call, or an arrow function                |
| [`this` outside a class](supported/older-javascript.md#this-outside-a-class)                         | A parameter                                        |
| [Methods on a prototype](supported/older-javascript.md#methods-on-a-prototype)                       | `class`                                            |
| [Functions assigned to a field](supported/older-javascript.md#functions-assigned-to-a-field)         | A static method or a function declaration          |
| [Parameter properties](#parameter-properties)                                                        | A field, and an assignment in the constructor      |
| [Namespaces](#namespaces)                                                                            | Declarations at the top level of a file            |
| [`arguments`](supported/older-javascript.md#arguments)                                               | Named parameters                                   |
| [Arrays with holes](supported/older-javascript.md#arrays-with-holes)                                 | An array with a value for every element            |
| [Labels and the comma operator](supported/older-javascript.md#labels-and-the-comma-operator)         | A function, and one statement for each expression  |
| [Objects that look like a class](#objects-that-look-like-a-class)                                    | `new`, or an interface                             |
| [Run-time changes](#changing-built-ins-prototypes-and-methods-at-run-time)                           | A function or a subclass with its own name         |
| [Names of built-ins](#names-of-built-ins)                                                            | Another name                                       |
| [Changing a prototype](supported/older-javascript.md#changing-the-prototype-of-an-object)            | `class`                                            |
| [`Proxy` and `Reflect`](#proxy-and-reflect)                                                          | A function or a class                              |
| [`new Number(1)`](supported/older-javascript.md#objects-for-numbers-strings-and-booleans)            | The plain value                                    |
| [`eval` and `Function`](supported/older-javascript.md#eval-and-function)                             | A function                                         |
| [`with`](supported/older-javascript.md#with)                                                         | The object before each field                       |

Checked code that uses one of these is rejected with a message that names it. Code that is not checked can use them, except that [`eval` and `Function`](supported/older-javascript.md#eval-and-function), [`with`](supported/older-javascript.md#with), [namespaces](#namespaces), [objects that look like a class](#objects-that-look-like-a-class) and [changes to built-ins](#changing-built-ins-prototypes-and-methods-at-run-time) also affect the code around them.

The sections below cover the TypeScript and class features. [Older JavaScript constructs](supported/older-javascript.md) covers the rest of the table. For everything else that is missing, see [Will it work on my code?](supported.md)

## Enums

`enum Level { Low, High }` declares a type and an object that TypeScript generates, so the code that a proof would rely on is not in your file. Write a union of the values, and a constant for each one:

```ts
type Level = 0 | 1;
const low = 0;
const high = 1;

/** @ensures result === (level === high ? 20 : 10) */
export function points(level: Level): number {
  return level === high ? 20 : 10;
}
```

The proof knows that a parameter with a [union type](supported/values.md#literal-types) has one of the listed values. The type of a numeric enum promises less: TypeScript accepts every value of type `number` for it, as in `const level: Level = n`.

**Details**

The declaration of an enum does not affect the rest of a `.ts` file. What counts is what checked code does with it:

- Using a value, such as `Level.High`, and converting with `as Level` are rejected.
- A parameter, result or local of a checked function cannot have the type of a numeric enum. The type of a string enum is accepted, and checked as any string.
- A class method can store and pass on a value of an enum type, but not compare it.

## Parameter properties

`constructor(private min: number) {}` declares a parameter, a field and an assignment at once. Declare the fields and write out the assignments:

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

**Details**

- A parameter property in a class with contracts rejects the methods of every class in the file.
- For a function that [takes an instance](classes/instances-in-functions.md#read-an-instance-in-a-function), it is an error to read that field. The other fields can be read.
- One form is accepted: a getter can use these fields in a class with only fields, getters and one empty constructor, without inheritance, type parameters or a contract on the constructor. Each parameter must be a non-optional parameter property of type `number`. You can give it a numeric literal as a default and omit the type, as in `constructor(public width = 300) {}`. The constructor assigns the property after field initializers run, so a getter that reads it during field initialization can read `undefined`.

## Namespaces

`namespace Tax { export const rate = 20n; }` puts declarations in an object that generated code fills, and several blocks with the same name are merged into it. Declare the members at the top level of a file, and import the file with `import * as Tax from './tax.js'` if you want the prefix. Functions can [call `Tax.f(x)`](supported/files.md#imports-and-exports) that way.

A namespace is reported even if no checked function uses it, so the command fails, but the functions beside it are still checked. A `declare namespace` is reported only where a checked function uses one of its values.

## Objects that look like a class

`const rate: Rate = { get: () => 3 }` puts an object literal where the type names a class. TypeScript accepts it, but its methods can do something else than the ones that the class declares, so a proof that relies on the contract of `Rate.get` would be wrong for it. Make the object with `new`:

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

**Details**

VerifyScript takes a value of a class type to be an object that this class or a subclass made. It rejects an object literal or a value of another type, such as an interface, in its place if a [checked method relies on the class](classes/rejected.md#objects-of-a-class), also in code that is not checked. It does not find an object that gets there in a less direct way, such as through `any`. See [what it assumes](verification.md#what-you-still-have-to-trust).

## Changing built-ins, prototypes and methods at run time

`Math.max = f`, `Array.prototype.every = f` and `Counter.prototype.next = f` replace code that a proof about a call relies on. Write a function with a name of its own, or a subclass.

**Details**

In the default mode and with `--isolated`, VerifyScript does two things:

- It rejects the statements that name what they change, such as those above, `Object.assign(Counter.prototype, methods)` and `Object.defineProperty(Math, 'max', { value: f })`. An error is reported for the functions and methods that [depend on the change](supported/files.md#code-that-is-not-checked).
- It assumes that nothing else changes a built-in or a method, such as `target[key] = f` or a call of `mixin(Array, methods)`.

Markers such as `Vector.prototype.isVector = true` change no method and are accepted. The verification guide has [the complete list](verification.md#changes-to-built-ins-prototypes-and-methods).

## Names of built-ins

`const Symbol = root.Symbol` and `import Map from './my-map.js'` give the name of a built-in object to something else. Choose another name, such as `NativeSymbol` or `OrderedMap`.

Class methods, and functions with `--isolated`, use built-ins by name, so such a declaration in their file is an error. A function can have the name `escape` or `unescape`, because no contract describes those two built-ins. In the default mode, a function that does not use the name is still checked.

## `Proxy` and `Reflect`

A `Proxy` runs code of the program each time something reads, writes or lists its fields, so `p.x === p.x` can be false and no proof could rely on the value of a field. `Reflect` does the same as normal syntax, with the name of the member as a value: `Reflect.get(p, key)` is `p[key]`. Write a function or a class, and read and write a member by its name, as in `p.x`.

## Report these features in your editor

TypeScript's [`erasableSyntaxOnly`](https://www.typescriptlang.org/tsconfig/#erasableSyntaxOnly) option reports enums, namespaces and parameter properties in your editor. It allows the forms that produce no code: `declare enum`, `declare namespace` and a namespace that contains only types. It does report `const enum`. VerifyScript itself does not read this option.
