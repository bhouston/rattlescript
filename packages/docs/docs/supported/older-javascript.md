---
title: Older JavaScript constructs
sidebar_label: Older JavaScript
---

# Older JavaScript constructs

See [Unsupported features](../unsupported.md) for a quick list of alternatives.

## CommonJS

`require('./a.js')` loads a file when the call runs, and `module.exports = value` can export anything at any time, so a proof could not tell which function another file calls. Write `import` and `export`, whose names are fixed. Node.js runs such files as [ES modules](https://nodejs.org/api/esm.html).

With `--isolated`, the file is not rejected, because that mode does not follow the imports of functions.

<a id="for-in"></a>

## `for...in`

`for (const key in p)` visits the names of the fields of `p`, also those that `p` inherits and those that its type does not list, so nobody knows how often the loop runs. Name the fields that the code needs, as in `p.x + p.y`, or visit the object's own fields with [`Object.keys`](../vts/records.md#visit-the-keys-of-an-object):

```ts
/** @ensures result.length > 1 */
export function longKey(settings: Record<string, number>): string {
  for (const key of Object.keys(settings)) if (key.length > 1) return key;
  return 'none';
}
```

To visit the values of a plain record or dictionary, use `for...of` over `Object.values(o)` or `Object.entries(o)`. Check each value with `typeof`, because an extra field can have any type. For values of a known type, use an array and `for...of`:

```ts
/** @ensures result === xs.every((x) => x > 0) */
export function allPositive(xs: readonly number[]): boolean {
  for (const x of xs) if (!(x > 0)) return false;
  return true;
}
```

## `delete`

`delete p.x` removes a field, so an object no longer has the fields that its type lists. In an array, it makes a [hole](#arrays-with-holes). Make a new object without the field. If keys come and go, use a [`Map`](../vts/collections.md#use-map-and-set), which has a `delete` method:

```ts
/** @ensures !result */
export function forget(key: string): boolean {
  const seen = new Map<string, number>();
  seen.set(key, 1);
  seen.delete(key);
  return seen.has(key);
}
```

## `==` and `!=` between different types

If the types differ, `==` converts the values before it compares them, and for an object the conversion can run its `valueOf` or `toString` method. Convert one value yourself and use `===`:

```ts
import type { int } from '@verifyscript/core';

/** @ensures result === (text === String(n)) */
export function shows(text: string, n: int): boolean {
  return text === String(n);
}
```

A value of type `unknown` or `any` needs [a test of its type](values.md#values-of-any-type) first. TypeScript reports most of these comparisons too, as error `TS2367`.

`x == null` and `x != null` are supported, because they only ask whether `x` is `null` or `undefined`. So is `==` between two numbers, two strings, two booleans or two `bigint`s, where it means the same as `===`.

## `call`, `apply` and `bind`

`f.call(p, x)` and `f.apply(p, [x])` call `f` with `p` as `this`, and `f.bind(p)` makes a function that does so. Without [`this` in functions](#this-outside-a-class), they do nothing that a normal call does not do, and `apply` hides how many values a call passes. Write `f(x)`, and an arrow function such as `(x) => f(x, 1)` in place of `bind`.

A class can have methods of its own with these names.

## `this` outside a class

In a function that belongs to no class, each call decides what `this` is, so a contract could not say which fields it has. Take the object as a parameter:

```ts
/** @ensures Object.is(result, p.x) */
export function readX(p: { readonly x: number }): number {
  return p.x;
}
```

An arrow function in a method has the `this` of the method, so it is supported.

## Methods on a prototype

`Counter.prototype.next = function () { ... }` adds a method to a function that is used as a class. Any later code can add or replace one, so no place in the program says which methods an object has. A `class` lists its members in one place:

```ts
export class Scale {
  factor = 2;

  /** @ensures Object.is(result, x * this.factor) */
  apply(x: number): number {
    return x * this.factor;
  }
}
```

## Functions assigned to a field

A contract on `Scale.twice = function (n) { ... }` is rejected, because another assignment can replace the function. Write a static method, which has its contract in the class:

```ts
export class Scale {
  /** @ensures Object.is(result, n + n) */
  static twice(n: number): number {
    return n + n;
  }
}
```

A static method is rejected too if code in its file assigns to it.

## `arguments`

The one supported use is [forwarding the native object to a queue](values.md#forwarding-arguments) in a strict function.

`arguments` is an object with every value that a call passes. Its elements have the type `any`, and outside strict mode it can be another name for the parameters, so that `arguments[0] = 5` also changes the first one. Use named parameters:

```ts
/** @ensures result >= first && result >= second */
export function larger(first: bigint, second: bigint): bigint {
  return first > second ? first : second;
}
```

For any number of values, take a [readonly array](arrays.md).

## Arrays with holes

A hole is a position of an array that has no element: `[1, , 3]` has one, and `new Array(3)` has three. Reading it gives `undefined` and `length` counts it, but `map`, `forEach` and `every` skip it, and `find` does not:

```js
const xs = [1, , 3];
xs.length; // 3
xs[1]; // undefined
xs.every((x) => x !== undefined); // true
```

VerifyScript assumes that every element exists, also in the arrays that [callers pass](values.md#values-that-can-be-null-or-undefined). Write a value for every element, such as `[1, 0, 3]`. An assignment to `length` has to be proved not to make the array longer.

For a `const` initialized with `Array(n)` or `new Array(n)`, an immediately following `for` loop can fill each position in order. During the loop the checker permits indexed access only, and each read must be in the initialized prefix. It checks that the prefix reaches the allocated length on exit. For other uses of the constructor, write `[1, 2]`, or start with `[]` and [`push`](../vts/collections.md#build-an-array-with-push) the elements.

## Labels and the comma operator

A label lets `break` and `continue` leave several loops at once, and a proof about a loop has to know each way out of it. Move the inner loop to a function with a contract of its own, and use `return`:

```ts
/** @ensures result === xs.includes(x) */
export function contains(xs: readonly string[], x: string): boolean {
  for (const y of xs) if (y === x) return true;
  return false;
}
```

`a = 1, b = 2` puts several expressions in one statement, and only the last one gives the value. Write one statement for each.

## Changing the prototype of an object

`Object.create(p)`, `Object.setPrototypeOf(o, p)` and `o.__proto__ = p` choose the object from which another one inherits. Then the class of an object no longer tells which methods it has and which contracts they keep. Use `class`, `extends` and `new`.

`Object.create(Counter.prototype)` also makes a `Counter` without its constructor, so nothing gave its fields a value. For an object without inherited names, where `Object.create(null)` is often used, use a [`Map`](../vts/collections.md#use-map-and-set).

## Objects for numbers, strings and booleans

`new Number(1)`, `new String('a')` and `new Boolean(false)` make objects: `new Number(1) === 1` is false, and `new Boolean(false)` counts as true in a condition. Use the plain value. Without `new`, `Number(x)`, `String(x)` and `Boolean(x)` convert a value and make no object.

In JSDoc on JavaScript functions, TypeScript reads `{Number}`, `{String}` and `{Boolean}` as primitive types. Pass primitive values to those functions. In TypeScript source, use lowercase `number`, `string` and `boolean`. An annotation such as `a: Number` can admit an object.

## `eval` and `Function`

Both run a text as code, as in `eval('x + 1')` and `new Function('return 1')`. The checker never sees that code, and it can give another value to every name that it can reach: `eval` reaches the functions and variables around it, and the code of `Function` reaches global names, such as `Math`. Write the code as a function.

Comparisons such as `f instanceof Function`, and `Function` as a type, are supported.

**In code that is not checked,** they also stop checks:

- `eval` rejects every function of the file, and of the files that it is connected to by imports.
- `Function` does the same with `--isolated`, and if one of the files can run as a script, because it has no `import` or `export`. The functions of a script are global names. In other modules, it rejects only class methods in the same file and functions that use a built-in object.
- In a project file without a contract that no import connects with a checked file, both reject only the functions of scripts. VerifyScript [assumes](../verification.md#changes-to-built-ins-prototypes-and-methods) that the text changes no built-in.

## `with`

`with (p) { return x; }` reads `p.x` if `p` has a field `x` when the code runs, and the variable `x` otherwise, so nobody can say what a name means by reading the code. Write the object before each field:

```ts
/** @ensures Object.is(result, p.x + p.y) */
export function sum(p: { readonly x: number; readonly y: number }): number {
  return p.x + p.y;
}
```

JavaScript forbids `with` in strict mode and in modules, and TypeScript reports it in every file. It rejects the whole file, as `eval` does.
