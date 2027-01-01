# Library contracts

VerifyScript trusts contracts from imported packages, built-in APIs, `@trusted` functions, and Zod and Effect schemas. Audit these contracts because proofs can depend on them.

## Contracts of packages

VerifyScript reads the contracts of a package from its type declarations, in the same way that TypeScript reads its types. This is the `index.d.ts` of a package named `acme`.

```ts
/**
 * Whole boxes needed for a number of items.
 * @requires items >= 0n && size > 0n
 * @ensures enough: result * size >= items
 * @ensures tight: result * size < items + size
 */
export declare function boxes(items: bigint, size: bigint): bigint;
```

Import the function and call it. There is nothing to configure.

```ts
import { boxes } from 'acme';

/**
 * @requires items >= 0n
 * @ensures result * 12n >= items
 */
export function cartons(items: bigint): bigint {
  return boxes(items, 12n);
}

export function crates(items: bigint): bigint {
  return boxes(items, 40n);
}
```

```text
✓ cartons
  1 precondition, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
boxes.ts:12:10  Precondition failed calling acme.boxes
  12 |   return boxes(items, 40n);
     |          ^
  Solver model (may be abstract)  items = -1
1 verified, 1 diagnostics
```

The checker proves each `@requires` at every call and then assumes each `@ensures`. It never looks at the implementation in the package, so **the contract is trusted**. You also trust that the function does not run forever and changes nothing the checked code can see: not its arguments, not the DOM and not any other shared object. Do not write a contract for a function that sets `document.title`, for example. See [what you still have to trust](verification.md#what-you-still-have-to-trust).

### Where contracts come from

TypeScript finds the declarations, with the `moduleResolution`, `customConditions`, `moduleSuffixes`, `typeRoots` and other options of your [`tsconfig.json`](tsconfig.md). If a package has no contracts, describe the functions you use in a declaration file of your project.

```ts
// acme.d.ts
declare module 'acme' {
  /**
   * @requires items >= 0n && size > 0n
   * @ensures result * size >= items
   */
  export function boxes(items: bigint, size: bigint): bigint;
}
```

- The project includes this file like any other declaration file. Without a `tsconfig.json`, name it, as in `vsc check boxes.ts acme.d.ts`, or add `/// <reference path="./acme.d.ts" />` to the file that needs it.
- As in TypeScript, this declaration replaces the package's own. It cannot replace code that you check or the TypeScript source of a workspace package.
- [What is supported](#what-is-supported) lists what such a declaration can contain.
- With `node` in `types`, `existsSync` from `node:fs` has [a contract](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/node/README.md#functions-that-you-import). The other functions of Node.js modules have none, so an import such as `randomInt` from `node:crypto` is rejected until you describe it. Write the module name exactly as in the import. With `node` in `types`, `declare module 'node:crypto'` takes the place of what `@types/node` re-exports there. If `@types/node` declares the function in the same module, as it does in `crypto`, the function has several declarations and is rejected.

For an overloaded Node function, you can keep the original types and describe just the calls your project makes. Include a declaration file in the project with the module name prefixed by `verifyscript:` in place of any `node:` prefix. For example, if your code makes a call to `exec(command)` as a statement, this contract describes that call with its result discarded.

```ts
declare module 'verifyscript:child_process' {
  /** @requires true */
  export function exec(command: string): void;
}
```

This trusts the call to return or throw without changing the state of the program that the verifier tracks. The contract says nothing about the effects of the command or the safety of its text. One declaration must cover every checked call. A call with an options argument or callback does not match this example. A bundled contract takes precedence.

### Limit what is trusted

Every package is trusted by default. `--approved-contracts` names the only contracts to trust.

```sh
vsc check --approved-contracts es,acme boxes.ts
```

Using a function of any other package is an error:

```text
Cannot use boxes from 'acme': the contracts of acme are not approved
```

| Name in the list           | What it approves                                                       |
| -------------------------- | ---------------------------------------------------------------------- |
| `es`, `dom` or `node`      | A [pack](#contract-packs), and the files it references                 |
| A package or module name   | The contracts of that package or ambient module                        |
| The path of a `.d.ts` file | The contracts in that file                                             |
| The path of a source file  | The [`@trusted` functions](#trust-a-function-of-your-own) in that file |
| `none`                     | Nothing                                                                |

- Approve the package that contains the declaration. If `acme` exports a function of `acme-core`, that is `acme-core`, and the message names it.
- A package that is itself called `es`, `dom` or `node` can be approved only by the path of its declaration file.
- A path can be a [glob](cli-guide.md#name-files-with-globs), as in `--approved-contracts 'es,types/*.d.ts'`. It cannot contain a comma, so `{a,b}` does not work here.
- Approval loads nothing. An unapproved pack is not loaded, so code that needs it fails. An unapproved contract declaration in the project fails the check.
- Approval compares names and resolved paths only. Review the contents of a pack or package, and changes to it, separately.

### A package function may throw

A contract says which results are possible, not that there is one. The checker therefore treats a call to a package function like a call to a [function that may throw](supported/statements.md#functions-that-throw):

- The guarantees hold after the call, for the case that it returns. The code before the call and on other paths cannot rely on them.
- The report says `May throw` for each function that calls it, directly or through other functions.
- An assertion cannot call it, because a build erases assertions. Store the result in a `const` and use that in the assertion.

```text
An assertion cannot call acme.boxes, which may throw
```

The methods of [contract packs](#contract-packs) must return for every permitted call, so calling them does not add `May throw`.

### A function that gives a promise

The contract of a function that returns `Promise<T>` describes the value. This works for a package and for [a function of your own](#trust-a-function-of-your-own), so a wrapper can give `fetch` or a database call a contract:

```ts
/**
 * @trusted
 * @ensures result >= 0n
 */
async function loadPrice(id: string): Promise<bigint> {
  const response = await fetch('/prices/' + encodeURIComponent(id));
  const cents = BigInt(await response.text());
  if (cents < 0n) throw new RangeError('The price is negative');
  return cents;
}

/** @ensures result >= 500n */
export async function withShipping(id: string): Promise<bigint> {
  const price = await loadPrice(id);
  return price + 500n;
}
```

```text
✓ withShipping
  May throw. Its postconditions hold whenever it returns
? loadPrice is trusted, not checked
```

- **Only an [async function](supported/async.md) can call it,** with `await`, `return` or [`Promise.all`](supported/async.md#promiseall). A rejection throws at the `await`.
- **The objects that its caller got from outside can change while it runs,** by code that nothing checks. The caller forgets their contents at each `await`. A body that itself writes to a parameter is rejected. You trust that it does not change an array that the caller made, such as `ids` after `const ids = [1n, 2n]`.
- **In `Promise.all`, nothing after the call can read such an object,** because the call can change it at once. Read what you need into constants before. This also holds after the call of a checked function that calls it, and for `xs` and `o` in `Promise.all(xs.map((x) => load(x, o.id)))`.
- **`@ensures` of a package function reads the arguments as they are at the call.** For a function with `@trusted`, write `old(o.x)` for a field or an element.
- **The value** can be a number, a bigint, a boolean, a string, `null`, `undefined`, nothing, a `readonly` array of these, or an object whose type is written in place, as in `Promise<{ readonly status: number }>`. Other code can have the same array or object, so read it before the next `await`.

### An object of a class without contracts

A checked function can take an object of a class of a package that has no contracts, and call its methods:

```ts
import type { Decimal } from 'decimal.js';

/** @ensures implies(digits === 0, result) */
export function fits(value: Decimal, digits: number): boolean {
  return digits === 0 || value.precision() <= digits;
}
```

```text
✓ fits
  May throw. Its postconditions hold whenever it returns
```

VerifyScript trusts only the type of the result, and that the method does not run forever. Each call can give another value and can throw. Nothing says what a method changes, so these limits apply:

- The other parameters are numbers, strings, booleans, bigints or more objects whose methods the function calls. For another object or array, pass the values that the function needs.
- A method takes only such scalars, and gives one, `null` or nothing. The result can have the type `number | null`, but not `any` or `undefined`. A method with type parameters of its own, such as `get<T>(): T`, is unsupported, because the caller chooses the type of the result.
- A function that calls a method cannot read the fields of the object. A function that calls none can read them, as those of any object.
- A chain such as `value.plus(1).precision()` and a parameter that can be `null` or `undefined` are unsupported. So are async functions and class methods.
- A contract cannot call the methods.

### Your own code is not trusted

Only declaration files outside the code being checked are trusted, and the functions that you [mark with `@trusted`](#trust-a-function-of-your-own). The checker rejects an import that reaches the checked package by its own name or a `#` import, and a package that resolves to TypeScript source, as in some workspaces. Import such code by its relative path. A workspace package with built declarations is trusted like any other package, unless the same run checks files of that package.

## Contract packs

[Contract packs](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/README.md) describe built-in APIs such as `Math`, the DOM and Node's `Buffer`, as DefinitelyTyped describes their types. The settings that select types in TypeScript select the packs, in [`tsconfig.json`](tsconfig.md) or on the command line:

```sh
vsc check --lib es2022,dom --types node webgpu.vts buffer.vts
vsc build --lib es2022,dom --types node --outDir build webgpu.vts buffer.vts
```

| Pack                                                                                               | Loaded when                                           | Modeled subset                                                                          | Example                                                                                                    |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [es](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/es/index.d.ts)     | Always                                                | Math, Number, Date getters, typed arrays, ArrayBuffer and DataView                      | [Clamp a color adjustment](https://github.com/bhouston/verifyscript/blob/main/examples/platform/pixel.vts) |
| [dom](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/dom/index.d.ts)   | `lib` includes the DOM, which is the default of `tsc` | Elements, events, forms, layout, media, canvas, files, network, audio, WebGL and WebGPU | [Size a GPU binding](https://github.com/bhouston/verifyscript/blob/main/examples/platform/webgpu.vts)      |
| [node](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/node/index.d.ts) | `types` includes `node`, which needs `@types/node`    | Buffer reads, file stats, stream and socket counters, process, OS and heap measurements | [Read a 24-bit value](https://github.com/bhouston/verifyscript/blob/main/examples/platform/buffer.vts)     |

A [method contract](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/README.md#specify-allowed-method-arguments) declares the allowed arguments with `@requires` and the guarantees with `@ensures`, and the verifier checks each call. For example, [drawTriangle](https://github.com/bhouston/verifyscript/blob/main/examples/platform/draw.vts) verifies the viewport dimensions and drawing mode before issuing WebGL commands.

**Describe your own API.** Write the contracts in an ordinary `.d.ts`, `.d.mts` or `.d.cts` file, such as `sensor.d.ts`. The project includes it like any other declaration file, or you can name it: `vsc check read.ts sensor.d.ts`.

```ts
interface Sensor {
  /** @ensures 0 <= result && result <= 100 */
  read(): int;
}
```

- The file must declare globals, so it has no top-level `import` or `export`. It can also contain [`declare module`](#where-contracts-come-from) blocks.
- A declaration is read as a contract if it has a contract tag such as `@ensures` or `@range`, or uses a numeric type such as `int`. All other declarations are ordinary types.
- Contracts inside `declare global`, in a module augmentation, or on anything but a function in a `declare module` block are errors, because no import reads them.
- Only the documented subset is supported in contract declarations.
- A declaration cannot vouch for a function that you implement: its own contract is still checked.
- An inaccurate declaration can invalidate a proof. Review these assumptions as carefully as the code.

### Numeric declarations

Packs accept the same [numeric types](numbers.md#numeric-types-in-javascript) as JSDoc. For example, the Node pack models a byte read with a safe nonnegative offset, one byte of storage and a result in the range 0 through 255.

```ts
interface Buffer {
  readonly length: NonNegativeInteger;
  readonly [index: number]: uint8;

  /**
   * @reads 1
   * @encoding be
   */
  readUInt8(offset: NonNegativeInteger): uint8;
}
```

- The verifier checks that the offset leaves room for the read. The byte range and decoding rule are trusted.
- A narrower `@range` must fit the declared integer type. Keep additional constraints for operations such as GPU dispatch, where the portable limit is smaller than the full argument type.
- Use mixed mode for floating fields or methods that combine integers with floating-point values. The ES pack keeps plain `number` on intrinsics whose interpretation follows the caller's mode. Static method contracts using `@float64` and integer fields with explicit `@range` annotations remain supported.

## Trust a function of your own

Write `@trusted` in the JSDoc comment of a function that cannot be proved but whose callers need its contract. VerifyScript then assumes its contract at each call and does not read its body.

```ts
/**
 * @trusted
 * @ensures typeof date !== 'number' || !Number.isInteger(date) || Math.abs(date) > 8.64e15 || result.getTime() === date
 */
export function toDate(date: Date | number | string): Date {
  return Reflect.construct(Date, [date]);
}

/**
 * @requires Number.isInteger(start) && 0 <= start && start <= 1e15
 * @ensures result === start
 */
export function startTime(start: number): number {
  return toDate(start).getTime();
}
```

```text
✓ startTime
  May throw. Its postconditions hold whenever it returns
  1 precondition, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
? toDate is trusted, not checked
1 verified, 1 trusted, 0 diagnostics
```

A trusted function is never reported as verified, and does not change the exit code. The JSON report lists it in `trusted`, and [`--assumptions`](#audit-the-inputs-to-a-proof) lists it for each function whose proof can depend on it. With `--approved-contracts`, it counts only if its file is named:

```text
Cannot trust toDate: the contracts of dates.ts are not approved
```

**A wrong contract on a trusted function can make a false contract pass.** Keep the tag for the few functions that cannot be proved, make them small, and test them. Try the edge cases: with `Object.is(result.getTime(), date)`, the contract above would be false for `0.5` and for `-0`. [`vsc build --checked-exports`](jsdoc.md#check-calls-at-run-time) also tests the contract at run time. Add `--gen-tests contracts.test.mjs` to generate Node tests for exported trusted functions.

**What you trust.** The same things as for a [package function](#contracts-of-packages):

- Each `@ensures` and the declared result type hold whenever the function returns. It [may throw](#a-package-function-may-throw).
- It does not run forever, also when it calls the functions that call it.
- It changes nothing that checked code can see. This includes its arguments, a `Date` among them, and an array or object that it returned before. It does not keep an array or object that the caller changes later. It does not return an object that checked code changes later, unless the object is new.

VerifyScript still proves each `@requires` at every call, and reports a call for which it finds that no result could satisfy the contract. Two calls with the same arguments can have different results.

**Where the tag can stand**

- On a top-level function declaration with a body, or a `const` or [stable `let`](supported/functions.md#let-arrows) with an arrow function, in a TypeScript or JavaScript file.
- The function needs at least one `@requires` or `@ensures`, and a declared result type. In JavaScript, that is `@returns`. In TypeScript, write the type after the parameters, because a type in a comment has no effect there.
- `@decreases` on the function and `@assert` or `@invariant` in its body are errors, because nothing would check them.
- A synchronous instance method can have the tag. The field permissions below describe its effects.

**Trusted methods**

```ts
export class Counter {
  count: number = 0;

  /** @trusted
   * @reads none
   * @writes this.count
   * @ensures this.count === 0 */
  reset(): void {
    this.count = Number('0');
  }

  /** @ensures this.count === 0 */
  clear(): void {
    this.reset();
  }
}
```

VerifyScript lists `Counter.reset` as trusted and checks `Counter.clear`. At a call it checks the preconditions and class invariants, forgets the previous values of the fields listed in `@writes`, and assumes the invariants and postconditions on return. Use `old(this.count)` for an entry value. The implementation must respect its permissions and maintain invariants even if it throws.

Omitting `@writes` promises no visible writes. Omitting `@reads` allows any read. A field named in `@preserves` cannot also appear in `@writes`. Only direct scalar fields of `this` can change. Use required scalar parameters and a scalar or `void` result. Calls across files, calls through overrides and calls in methods with `try` are unsupported.

**Parameters and results**

- They need [types that a package function can have](#what-is-supported). A parameter can also be a `Date` or have [any type](supported/values.md#values-of-any-type), and the result can be a `Date`.
- The caller can read a returned `Date` and cannot change it, because other code can hold the same object. To use a setter, copy it, as in `const day = new Date(toDate(date))`, or add [`@fresh`](supported/dates.md#return-a-new-date) if each call makes a new object. Without a guarantee, the date can be invalid, so `getTime()` can be `NaN`.
- A type parameter can stand for a whole value, as in `same<T>(value: T): T`. For values that may include NaN, the contract can use `Object.is(result, value)`. A type parameter can also have a date constraint, as in `<D extends Date>(date: D | number): D`. See [Dates](supported/dates.md).
- The result can use an interface or a type alias for a record of `readonly` scalar fields, including optional fields. Use a single declaration without type parameters or inherited fields. Read a field directly with `getOptions().start ?? 0`, or save the result in a `const` to read several fields from the same call.
- The fields of the result can also be without `readonly`, and in JavaScript the type can be written in place, as in `@returns {{ x: number }}`. Then each `return` needs a new object, as in `return { x: p.x }`, with new objects in its fields too, because other code could change an object that it also has. The caller can read the fields and return the object.
- The result can declare an optional inline object such as `readonly locale?: { readonly start?: number }`. A caller can read the scalar fields beside it, but not the nested object.

**Parameters that the contract does not mention**

- Such a parameter can have other types too: a function, as in `context?: (value: Date) => Date`, a union with one, an object with fields that are not `readonly`, `unknown` or `any`.
- The proof knows nothing about it, so the contract has to hold for every value that TypeScript accepts there. TypeScript accepts any number for a name such as `uint8`. For an object, a call proves such a type only for the fields that are `readonly` and not optional.
- A call can pass any value of a supported type, a parameter of the caller such as `options`, a field of one such as `options.in`, a choice such as `options?.in || date`, or a new object of these, as in `{ in: options?.in }`. It can also pass [a checked function by its name](#pass-a-named-function) and [a function literal](#pass-a-function-literal) that changes nothing.
- A `Date`, array or collection that the caller makes itself is an error, except for a `Date` passed to a function returning a new `Date` with `@fresh`. So is an object that the caller [changes](vts/records.md#change-a-record), also inside a new object.

**The body**

- It can contain any code, also with `@ts-ignore`. TypeScript still reports the errors that no comment hides, except with `--isolated`.
- `eval`, and code that can replace a built-in object, such as `Math.abs = () => 5`, are errors with `--isolated` and in a file that has a class with contracts.
- A write to a field or an element of a parameter, as in `m.id = 9` or `m.items.push(x)`, is an error, unless the function gives the parameter another value. So is a write to an object of a module that a caller can have too, as in `items[0].id = 9` with `const items: Item[] = []`.
- So is a call of a built-in method or function that changes such an object, as in `date.setTime(0)`, `map.set(key, value)` or `Object.assign(m, { id: 9 })`, and a write through a local name, as in `const items = m.items; items.push(x)`.
- A call of a built-in function in a function that [gives a promise](#a-function-that-gives-a-promise) can change the fields of an object, as in `Reflect.set(m, 'id', 9)`, because the caller [forgets them at the `await`](supported/async.md). A caller cannot pass the result of a parse with a Zod schema to such a function. Changes of arrays, `Map`s and `Set`s are errors there too.
- The function can change a constant that no other code can get, such as a cache: `cache.set(key, value)` is accepted with `const cache = new Map()` if the file does not export it, pass it on or return it.
- A write in a function that it calls or in a callback, as in `dates.forEach((d) => d.setTime(0))`, is not found.

**Calls from a method.** A method can call a synchronous function declaration with `@trusted` in the same file.

- Supply every argument. The parameters and result must be `number`, `bigint`, `string` or `boolean`.
- The function's contract must stand on its own, without calls to other project functions.
- The method proves the preconditions and can use the postconditions on return. It also checks the class invariant if the call throws.
- The contract does not limit reads, so a method with `@reads` cannot rely on it.

### Pass a named function

A call can pass a function to a trusted function by its name, also the function that makes the call:

```ts
/**
 * @trusted
 * @ensures typeof result === 'boolean'
 */
function compareDeep(a: unknown, b: unknown, compare: Function): boolean {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => compare(x, b[i]));
}

/** @ensures !Object.is(a, b) || result */
export function isSame(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || compareDeep(a, b, isSame);
}
```

The function has to be a top-level function declaration, or a `const` with an arrow function. The trusted function can call it with any arguments, also with some that its types and its `@requires` rule out. So it can contain only code that changes nothing for any value:

- `return`, `if`, and a `const`, `let` or `var` for a value.
- Parameters, constants such as `1` or `'a'`, and choices with `? :`, `&&`, `||` and `??`.
- Tests with `===`, `!==`, `== null`, `typeof`, `!`, `Object.is` and `Array.isArray`.
- Calls of functions that follow these rules, and of trusted functions of the project whose contract allows any arguments: without `@requires`, overloads and `arguments`, and with parameters of type `unknown` or `any`. With `--isolated`, calls of trusted functions are errors here. A parameter for a function can also have a function type if the call passes a function by its name.

Other operators are errors, because `a < b` and `a + b` run the `valueOf` or `toString` of an object. So is a read such as `a.length`, because it can run a getter.

### Pass a function literal

A call can also pass an arrow function or a function expression to a trusted function:

```ts
/**
 * @trusted
 * @ensures typeof result === 'boolean'
 */
function someItem(items: unknown, test: (item: unknown) => unknown): boolean {
  return Array.isArray(items) && items.some((item) => test(item));
}

/** @ensures typeof result === 'boolean' */
export function contains(items: unknown, wanted: unknown): boolean {
  return someItem(items, (item) => item === wanted);
}
```

The trusted function can call it with any arguments, at any time, also after the call has returned. So its body follows [the rules for a named function](#pass-a-named-function). It can also:

- read a constant of the module, a `const`, or a parameter that no code assigns to, with a number, bigint, boolean or string,
- read a parameter of type `unknown` or `any` that no code assigns to,
- use `-` on a number that is written out, as in `() => -1`, or on such a name with a number,
- call functions that verify themselves. A parameter of type `unknown` or `any` takes every value that the literal can use. A parameter of type `number`, `bigint`, `boolean` or `string` takes only a constant such as `1` or `'a'`, or one of the names above whose type the parameter accepts. So `() => half(n)` is accepted for a parameter `n: number` of the caller, and `(x: number) => half(x)` is an error, because the trusted function can call the literal with any value.

Everything else is an error, and the message shows the code:

- A write, as in `count++` or `items.push(item)`, and a call of a function that could write.
- A `let`, a loop counter, an array, a collection, a `Date` or an object with a known type, because the trusted function could see another value later, change it or keep it.
- A call of a function with `@requires`, or with a parameter of another type, such as `uint8`, because nothing proves there what it needs.
- A cast such as `x as number` or `x!`, except to `unknown`, `any` or `const`.
- A name from a destructured parameter of the caller. Store the value in a `const` before the call and read that.
- `this`, `async`, a generator, destructuring, a rest parameter, a function inside the literal and an `@assert`.

Nothing is known of what the literal returns, so the contract of the trusted function cannot rely on its result type. TypeScript accepts `(x: any) => x` where it wants a function that returns a `number`.

## Selecting schema plugins

VerifyScript enables the bundled Zod and Effect readers by default. Limit them with `--schema-plugins` on the CLI or `schemaPlugins` in the Node API and TypeScript editor plugin.

| Enabled readers | CLI                           | API or editor setting              |
| --------------- | ----------------------------- | ---------------------------------- |
| Both            | `--schema-plugins zod,effect` | `schemaPlugins: ['zod', 'effect']` |
| Zod only        | `--schema-plugins zod`        | `schemaPlugins: ['zod']`           |
| Effect only     | `--schema-plugins effect`     | `schemaPlugins: ['effect']`        |
| Neither         | `--schema-plugins none`       | `schemaPlugins: []`                |

A proof that depends on a disabled schema receives a diagnostic. Enabling a reader lets VerifyScript interpret schema types. If you restrict trust with `--approved-contracts`, you must also approve the package to rely on runtime parsing or decoding.

## Zod schemas

VerifyScript reads the rules of a [Zod](https://zod.dev) schema from its source, so the rules need no second copy in a contract. VerifyScript rejects [transforms and other methods that change the value](#what-is-rejected).

```ts
import { z } from 'zod';

const Order = z.object({ total: z.number().positive(), quantity: z.number().int().min(1) });
type Order = z.infer<typeof Order>;

/** @ensures !(result < 0) */
export function unitPrice(input: unknown): number {
  const order = Order.parse(input);
  return order.total / order.quantity;
}

/** @ensures Number.isInteger(result) && result >= 1 */
export function quantity(order: Order): number {
  return order.quantity;
}
```

The schema is a top-level `const` of the checked file or of a file that it imports. A field can name another such schema. It gives its rules in these places:

| Place                                                                   | What the rules are                                                                                                    |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `Order.parse(input)`                                                    | Facts about the result. The call throws for other inputs, so the function [may throw](#a-package-function-may-throw). |
| `Order.safeParse(input)`                                                | Facts about `data` where `success` is true. The function may throw too.                                               |
| `await Order.parseAsync(input)`, `await Order.safeParseAsync(input)`    | The same facts, in an [async function](supported/async.md). A rejection is a throw.                                   |
| A parameter of type `z.infer<typeof Order>` or `z.output<typeof Order>` | Preconditions, like a written `@requires`. Each caller has to prove them.                                             |
| A result of such a type                                                 | Postconditions. The function has to prove the [facts](#rules-that-give-facts), and its callers rely on them.          |

```ts
/** @ensures result >= 0 */
export function total(input: unknown): number {
  const parsed = Order.safeParse(input);
  return parsed.success ? parsed.data.total : 0;
}

export function order(total: number): Order {
  return { total: total > 0 ? total : 1, quantity: 1 };
}
```

**Details**

- The result of `parse` can go into a `const` or a pattern such as `const { quantity } = Order.parse(input)`, and `Order.parse(input).quantity` works too. A local such as `const order = Order.parse(input) satisfies Order` keeps the rules. Parentheses, a non-null assertion or a compatible type assertion add no facts.
- A use of `data` after `safeParse` needs the check of `success`, also for an array, as in `parsed.success && parsed.data.items.length > 0`. `safeParse` may throw because a function in the schema or an accessor of the input can.
- The parameter type also works through a type alias, as an optional parameter and as the element of an array such as `readonly Order[]`. TypeScript accepts `quantity({ total: 1, quantity: 0 })`, and VerifyScript reports `Precondition failed calling quantity`.
- With `parseAsync`, the function of a `.refine` can be `async`. Other code can change the objects of the caller during the `await`, but not the result. `parseAsync` of a schema with a field `then` is rejected, because a promise calls `then` if it is a function.
- Optional fields need Zod 3, or Zod 4.0.6 or later. Earlier Zod 4 versions, including `zod/v4` in Zod 3.25, can accept an invalid value if a getter deletes the field while Zod reads it, or if other code removes it during the `await` of `parseAsync`.

### Rules that give facts

A rule gives a fact only where Zod 3 and Zod 4 enforce the same thing. Where they differ, the fact is what both guarantee.

| Schema                                                                                   | Fact about the value `x`                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `z.number()`                                                                             | `x` is not NaN. Zod 3 accepts `Infinity` and `-Infinity`, so add `.finite()` to exclude them.                                                                                                                        |
| `.int()`                                                                                 | `Number.isInteger(x)`. Zod 3 accepts integers beyond the safe range, so add `.safe()` or bounds to exclude them.                                                                                                     |
| `.positive()`, `.nonnegative()`, `.negative()`, `.nonpositive()`                         | `x > 0`, `x >= 0`, `x < 0`, `x <= 0`. As in Zod, `.nonnegative()` and `.nonpositive()` admit `-0`.                                                                                                                   |
| `.min(n)`, `.gte(n)`, `.max(n)`, `.lte(n)`, `.gt(n)`, `.lt(n)` on a number or a `bigint` | The comparison with `n`, which must be a literal such as `2`, `-0.5` or `10n`.                                                                                                                                       |
| `.finite()`                                                                              | `Number.isFinite(x)`.                                                                                                                                                                                                |
| `.safe()`                                                                                | `x` is between `Number.MIN_SAFE_INTEGER` and `Number.MAX_SAFE_INTEGER`. Zod 3 accepts fractions there.                                                                                                               |
| `z.bigint()` with `.positive()`, `.nonnegative()`, `.negative()`, `.nonpositive()`       | The comparison with `0n`.                                                                                                                                                                                            |
| `z.string()` with `.min(n)`, `.nonempty()`                                               | `x.length >= n`, or `x.length >= 1`.                                                                                                                                                                                 |
| `z.string()` with `.max(n)`                                                              | `x.length <= 2 * n`. Zod 4 counts code points, and `'😀😀'.length` is 4.                                                                                                                                             |
| `z.string()` with `.length(n)`                                                           | `n <= x.length && x.length <= 2 * n`, for the same reason.                                                                                                                                                           |
| `z.boolean()`                                                                            | None beyond the type.                                                                                                                                                                                                |
| `z.date()`                                                                               | `x instanceof Date`, and its time is not `NaN`. `.min(d)` and `.max(d)` are accepted and give no fact.                                                                                                               |
| `z.literal(v)` with a string, a `bigint`, a boolean or a number other than 0             | `x === v`.                                                                                                                                                                                                           |
| `z.enum(['a', 'b'])`, also with the name of a `const` list `as const`                    | `x === 'a' \|\| x === 'b'`.                                                                                                                                                                                          |
| `.optional()`, `.nullable()`, `.nullish()` on a scalar, an array or an object in a field | `x` is `undefined`, `null` or either, or it meets the rules before.                                                                                                                                                  |
| `.default(v)` with a literal, or `null` for a nullable scalar                            | `x === v`, or `x` meets the rules before. Zod 4 does not check a default, so `z.number().min(1).default(0)` can give 0.                                                                                              |
| `z.union([a, b])` and `a.or(b)` with scalars, `z.null()` and `z.undefined()`             | `x` meets the rules of a member. Test `typeof x` to use the rules of one kind.                                                                                                                                       |
| `z.array(s)` and `s.array()`                                                             | Each element meets the rules of `s`, a scalar or an object.                                                                                                                                                          |
| An array with `.min(n)`, `.nonempty()`, `.max(n)`, `.length(n)`                          | The comparison of `x.length` with `n`. Only the last rule for the least length and the last for the greatest count, because a later one replaces an earlier one in Zod 3. With `.default([])`, `x` can be empty too. |
| `z.object({ ... })` inside an object                                                     | The facts of its fields, as in `order.address.zip`.                                                                                                                                                                  |
| `.refine((o) => o.min <= o.max)` on an object                                            | The condition, see [below](#conditions-between-fields).                                                                                                                                                              |

- `z.coerce.number().min(1)`, and `coerce.number().min(1)` with an imported `coerce`, are read like `z.number().min(1)`. The rules hold for the value after the conversion.
- A message after the value keeps the fact, as in `.min(1, 'Too small')` and `.min(1, { message: 'Too small' })`.
- The facts are compared with every version of Zod from 3.11 to 3.25 and from 4.0 to 4.6. A schema of another version is an error, which says that its rules are untested. A newer patch release is read, and [`--assumptions`](#audit-the-inputs-to-a-proof) marks it as untested.

These rules are accepted and give no fact. The value keeps its type:

- `.multipleOf(n)` and `.step(n)`, which round in their own way.
- `.refine(...)` on a number, string, boolean or `bigint`.
- `.regex(...)`, `.startsWith(...)`, `.endsWith(...)` and `.includes(...)`.
- `.describe(...)`, `.meta(...)` and `.readonly()`.
- A rule whose limit is not a literal, as in `.min(limit)`, or that has other options.

### Conditions between fields

The function of `.refine` on an object gives a fact, if it is an arrow function with one parameter and one expression of type `boolean`:

```ts
const Range = z
  .object({ min: z.number(), max: z.number() })
  .refine((o) => o.min <= o.max, { message: 'min is above max', path: ['max'] });

/** @ensures !(result < 0) */
export function width(input: unknown): number {
  const { min, max } = Range.parse(input);
  return max - min;
}
```

- The expression can contain what an [array callback](vts/collections.md#check-array-callbacks) in a checked function can: the fields, constants of the module, comparisons, arithmetic and methods such as `every`.
- The parameter can be a pattern, as in `({ min, max }) => min <= max`.
- Each other function is an error, because it could change the object after the rules of its fields were checked. So are other options than a message and a path, such as `when`, which can skip the function.

### What is rejected

Everything else in a schema is an error where a function uses that field, and the message names the part. Other fields keep their facts.

```text
The schema method .transform() is unsupported. It can change the value or its type after the rules before it were checked
```

- **Methods that change the value or make another schema:** `.catch()`, `.transform()`, `.pipe()`, `.brand()`, `.superRefine(...)`, `z.record`, `z.tuple`, `z.lazy`, `.extend()`, `.partial()`, `.pick()`, `.passthrough()`, `.keyof()`, string methods such as `.trim()` and `.toLowerCase()`, and formats such as `.email()` and `.url()`.
- **`.refine(...)` on an array, a `Date` or an object that can be null or undefined.** Its function gets the object and can change it. Write it before `.optional()` or `.nullable()`.
- **`z.literal(0)`,** because Zod accepts `-0` for it.
- **`.default(...)` with another value than a literal, `null` or `[]`,** because Zod 4 does not check it. `.default([])` is rejected for Zod 4 before 4.1.7, which gives the same array at each parse.
- **Nested shapes.** An object in an array can be nullable but cannot be optional. An object that can be null or undefined cannot hold an array. An object or an array cannot be a member of a union, and an array cannot hold arrays.
- **A `Date` in an array, and `parseAsync` of a schema with `z.date`.** Zod 4 gives the `Date` of the input, not a copy, so other code can change it during an `await`. After `parse` in an async function, read the time into a constant before the next `await`, as in `const time = Order.parse(input).at.getTime();`.
- **A schema type in a field of another type,** as in `{ order: Order }`. Put that object in a schema too.
- **A pattern as a parameter of the type of a schema.**
- **A result that is an object of a schema with an array, a nullable object or an unread field.** For an array of scalars, declare the result as `readonly number[]`.
- **An element of an array from a parse that is in use at an `await`,** as in `const item = order.items[0]`, like [any other object that a local names](supported/async.md). The result of the parse and an object in it can be.
- **A number of a schema in [safe-integer mode](numbers.md).** It is a `float64`.
- **Schemas in class methods and `--isolated` checks,** which do not read them.

### What is trusted

For `parse` and the methods like it, VerifyScript trusts that the installed library enforces its rules. A parameter needs no such trust, because each checked caller proves the rules. Like any precondition, they are an assumption about callers that are not checked, which [`--checked-exports`](jsdoc.md#check-calls-at-run-time) tests when an exported function is called.

You trust that:

- **The input stays unchanged while Zod reads it.** This applies to getters on the input and to functions in the schema, such as a callback passed to `.refine()`. They must also leave any `Date` that Zod has already checked unchanged. For example, a getter for the first element of `[1, 2, 3]` can shorten the array to length 1 and return 1. Zod 4 can then accept it for `z.array(z.number().min(1))` and return an array of length 3 with two holes.
- **The schema is as it is written.** Code that changes a schema object after it is made, or that replaces `parse`, invalidates the proofs that use it.

With `--approved-contracts`, a function can use `parse` only if the list names `zod`. [`--assumptions`](#audit-the-inputs-to-a-proof) lists the schema of each `parse` that a proof depends on, with the package and its version. The `declaration` also has the text of each schema that the schema names:

```json
{
  "name": "Order.parse (order.ts)",
  "package": "zod@4.1.0",
  "file": "/project/order.ts",
  "line": 3,
  "column": 7,
  "declaration": "const Order = z.object({ total: z.number().positive(), quantity: z.number().int().min(1) });"
}
```

## Effect schemas

A schema of [Effect](https://effect.website/docs/schema/introduction/) 3 gives its rules in the same way as [one of Zod](#zod-schemas):

```ts
import { Schema } from 'effect';

const Order = Schema.Struct({
  total: Schema.Number.pipe(Schema.positive()),
  quantity: Schema.Number.pipe(Schema.int(), Schema.greaterThanOrEqualTo(1)),
});
type Order = typeof Order.Type;

/** @ensures result >= 1 */
export function quantity(input: unknown): number {
  return Schema.decodeUnknownSync(Order)(input).quantity;
}

export function order(total: number): Order {
  return { total: total > 0 ? total : 1, quantity: 1 };
}
```

- **`Schema.decodeUnknownSync(Order)(input)`** gives an object that meets the rules, or throws. Write both calls together or declare an unannotated top-level `const decode = Schema.decodeUnknownSync(Order)` and call `decode(input)` in the same file.
- **A parameter of type `typeof Order.Type`** or `Schema.Schema.Type<typeof Order>` has the rules as preconditions, and a result has them as postconditions.

An array can hold records and `null`, as in `Schema.Array(Schema.NullOr(Schema.Struct({ id: Schema.String })))` or Zod's `z.array(z.object({ id: z.string() }).nullable())`. A nonempty array may start with `null`. Test `items[0] !== null` before reading its fields. Rules on the fields hold for each present element.

### Rules that give facts in Effect

The rules stand in `.pipe(...)`, and all of them hold together.

| Schema                                                                                    | Fact about the value `x`                                                                           |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `Schema.Number`                                                                           | None beyond the type. Effect accepts `NaN`, `Infinity` and `-Infinity`.                            |
| `nonNaN()`, `finite()`                                                                    | `!Number.isNaN(x)`, `Number.isFinite(x)`.                                                          |
| `int()`                                                                                   | `Number.isSafeInteger(x)`.                                                                         |
| `greaterThan(n)`, `greaterThanOrEqualTo(n)`, `lessThan(n)`, `lessThanOrEqualTo(n)`        | The comparison with `n`, which must be a literal such as `2` or `-0.5`. `x` is not `NaN`.          |
| `between(a, b)`                                                                           | `x >= a && x <= b`.                                                                                |
| `positive()`, `nonNegative()`, `negative()`, `nonPositive()`                              | `x > 0`, `x >= 0`, `x < 0`, `x <= 0`.                                                              |
| `Schema.String` with `minLength(n)`, `maxLength(n)`                                       | `x.length >= n`, `x.length <= n`.                                                                  |
| `Schema.Boolean`                                                                          | None beyond the type.                                                                              |
| `Schema.Literal(a, b)` with strings, numbers other than 0, `bigint`s, booleans and `null` | `x === a \|\| x === b`.                                                                            |
| `Schema.Array(S)` with `minItems(n)`, `maxItems(n)`                                       | The comparison of `x.length` with `n`. Each element meets the rules of `S`, a scalar or an object. |
| `Schema.optional(S)`                                                                      | `x` is `undefined`, or it meets the rules of `S`.                                                  |
| `Schema.Union(A, B)` with scalars                                                         | `x` meets the rules of a member. Test `typeof x` to use the rules of one kind.                     |
| `Schema.Struct({ ... })` inside an object                                                 | The facts of its fields.                                                                           |

- `Schema.Int` gives the same safe integer check as `int()`, and `Schema.Positive` gives `x > 0`.
- A scalar from `Schema.NullOr(S)` is either `null` or a value of `S`.
- Each element of `Schema.NonEmptyArray(S)` meets the rules of `S`, and the length is at least one.
- `Schema.filter` after a `Struct` gives a [condition between its fields](#conditions-between-fields), as in `.pipe(Schema.filter((o) => o.min <= o.max))`. After a scalar it is accepted and gives no fact.
- A rule whose limit is not a literal gives no fact.
- A rule and `.annotations(...)` can have a `title`, a `description`, an `identifier` and a `message`, each with a text.
- The module can also come from `effect/Schema`, as in `import * as Schema from 'effect/Schema'`.
- The facts are compared with every version of Effect from 3.10 to 3.22. A schema of another version, such as Effect 4, is an error, which names the version. So is one of the package `@effect/schema`.

### What is rejected in Effect

Everything else is an error where a function uses that field, and the message names the part:

- **Other schemas and rules,** such as `Schema.NumberFromString`, `Schema.transform`, `Schema.optionalWith`, `Schema.brand` and `Schema.suspend`.
- **Other annotations.** With `decodingFallback`, `Schema.greaterThan(1, { decodingFallback: () => Either.right(-5) })` accepts 0 and gives -5.
- **Other decoders,** such as `Schema.decodeUnknownEither`, `Schema.decodeUnknownPromise` and `Schema.is`, a decoder with options, a mutable decoder binding or an imported decoder.
- **`Schema.Literal(0)`,** because Effect accepts `-0` for it.

The [limits of Zod schemas](#what-is-rejected) for arrays, objects that can be missing, results and safe-integer mode hold here too, and so does [what is trusted](#what-is-trusted). `--approved-contracts` names the package `effect`.

## Publish contracts

To give the users of your package contracts, put them in its type declarations. Users then [import the package](#contracts-of-packages) and need no other setup.

- `vsc build` writes the contracts of a `.vts` module into its `.d.ts` file. See [`.vts` modules](vts.md).
- `tsc` copies JSDoc comments into declaration files, unless `removeComments` is set. Use JSDoc tags for this. Contracts written as `requires(...)` calls are in the function body, which a declaration file does not have.

**Details**

- Start each comment on a line of its own before the declaration. TypeScript does not attach a comment that follows `{` or `;` on the same line, and the checker reports a contract there as an error.
- `int` and the other [numeric types](numbers.md) can appear in `@param` and `@returns`, or in `@type {int}` on the line before a record field. A `@type` with such a type in any other place of the declaration, or of a type that it uses, is an error.
- Plain `number` always means any number, whichever mode your project uses.

### What is supported

A contracted package function can narrow a readonly record by adding required scalar fields. For example, `isName(node: Token): node is Name` can establish that `node.text` is a string on the true branch. Pass a parameter directly to the guard. Both types must be interfaces, and the added fields must be declared as readonly `string`, `number`, `boolean` or `bigint`. The proof trusts the predicate along with the package contract.

| Declaration                                                                      | Status                                                                                                                                                            |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exported functions                                                               | Supported, with every [form of import and re-export](supported/files.md#imports-and-exports).                                                                     |
| Parameters                                                                       | Scalars (also optional or nullable), readonly records, readonly arrays of scalars, of `unknown` or of such records, `ReadonlyMap`, `ReadonlySet`.                 |
| Results                                                                          | Scalars (also nullable), arrays and record types written in place, such as `{ readonly low: bigint }`, and [promises](#a-function-that-gives-a-promise) of these. |
| Readonly record types                                                            | Supported, with `import type`.                                                                                                                                    |
| A function without `@requires` or `@ensures`                                     | Rejected. Its types do not say whether it can run forever or change something.                                                                                    |
| Generic or overloaded functions, callbacks, classes and constants                | Rejected.                                                                                                                                                         |
| Mutable array, `Set` and record parameters                                       | Rejected, because the function could change them.                                                                                                                 |
| Numeric enums                                                                    | Rejected, as in [your own code](unsupported.md#enums). Give the values in a tag, as in `@param {0 \| 1} level`.                                                   |
| Several declarations of one function, or a contract added by module augmentation | Rejected. The checker does not merge contracts.                                                                                                                   |
| Calls from class methods and with `--isolated`                                   | Rejected.                                                                                                                                                         |

If a function needs nothing, and you know that it changes nothing and does not run forever, say so with `@requires true`.

A misspelled tag or a contract that the checker cannot read is an error where a checked function uses the import. So is a call for which no result could satisfy the contract, if the solver finds that out:

```text
No result can satisfy the contract of acme.pick for this call
```

## Audit the inputs to a proof

`--assumptions` adds an `assumptions` entry to the JSON report for each verified function. `verifyWithAssumptions(paths, options)` from `@verifyscript/core` returns the same data in memory.

```sh
vsc check --assumptions --types node buffer.vts
```

For `readUInt24LE`, inspect the declarations for `Buffer.readUInt16LE` and `Buffer.readUInt8`, the length bound and the indexed byte range. A change from little-endian to big-endian in a pack changes this report even if the emitted JavaScript stays identical.

**What an entry holds**

- The source location, verification scope, effective numeric mode, default number sort, lowered parameters, reachable callees and trusted declarations with source text.
- For a function from a package, a `package` entry, such as `acme@1.2.0`, next to its file and line. A function with [`@trusted`](#trust-a-function-of-your-own) has only its file and line.
- A parameter with sort `number` assumes a safe integer. Array parameters require dense, stable elements. Isolated mode can represent fields as separate parameters.

**Limits**

- The inventory is conservative. All declared object field ranges enter the proof, and calls on unreachable branches can appear.
- The checker follows dependencies through private functions and proofs. Review each callee's own entry for its numeric policy.
- The report does not establish that a contract describes the runtime correctly, and does not list the verifier's internal arithmetic rules.
