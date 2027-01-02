# Library contracts

VerifyScript trusts the contracts of imported packages, built-in APIs, `@trusted` functions, and Zod and Effect schemas. It does not check them against the code, and a wrong one can make a false contract pass. Review them as carefully as your own code.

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

The checker proves each `@requires` at every call and then assumes each `@ensures`. It never looks at the implementation in the package, so **the contract is trusted**. You also trust that the function does not run forever and changes nothing the checked code can see: not its arguments, not the DOM and not any other shared object. So do not write a contract for a function that sets `document.title`. See [what you still have to trust](verification.md#what-you-still-have-to-trust).

### Where contracts come from

TypeScript finds the declarations, with the options of your [`tsconfig.json`](tsconfig.md). If a package has no contracts, describe the functions you use in a declaration file of your project.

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

- The project includes this file like any other declaration file. Without a `tsconfig.json`, name it, as in `vsc check boxes.ts acme.d.ts`.
- As in TypeScript, this declaration replaces the package's own. It cannot replace code that you check or the TypeScript source of a workspace package.
- [What is supported](#what-is-supported) lists what such a declaration can contain.
- Most functions of Node.js modules have no contract, so an import such as `randomInt` from `node:crypto` is rejected until you describe it. Write the module name exactly as in the import.

For an overloaded Node function, you can keep the original types and describe only the calls that your project makes. Prefix the module name with `verifyscript:` in place of any `node:` prefix. This contract describes a call of `exec(command)` as a statement:

```ts
declare module 'verifyscript:child_process' {
  /** @requires true */
  export function exec(command: string): void;
}
```

You then trust that the call returns or throws without changing anything that the verifier tracks. The contract says nothing about what the command does. One declaration must cover every checked call.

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
- A path can be a [glob](cli-guide.md#name-files-with-globs), as in `--approved-contracts 'es,types/*.d.ts'`.
- An unapproved pack is not loaded, so code that needs it fails.
- **Approval compares names and paths only.** Review the contents of a pack or package, and changes to it, separately.

### A package function may throw

The checker treats a call to a package function like a call to a [function that may throw](supported/statements.md#functions-that-throw):

- The guarantees hold after the call, if it returns.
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
- **Objects that the caller got from outside can change while it runs.** The caller forgets their contents at each `await`. See [async functions](supported/async.md).
- **You trust that it does not change an array or object that the caller made.** A body that writes to a parameter is rejected.
- **The value** can be a scalar, `null`, `undefined`, nothing, a `readonly` array of these, or an object whose type is written in place, as in `Promise<{ readonly status: number }>`.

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

- The methods and the function take only numbers, strings, booleans, bigints and more such objects. A method can give a scalar, `null` or nothing.
- A function that calls a method cannot read the fields of the receiver.
- A method of a class such as `Node` can also give `Node | null` when the class has no type parameters or base class. Compare the call with `null` directly or save its result in a `const` just before the final `return`. For a saved result, all data fields must be required, readonly scalars. The return can test these fields and choose a value, as in `return first !== null && first.kind === kind ? first : null`. Another call could change those fields.
- A chain such as `value.plus(1).precision()`, a parameter that can be `null` or `undefined`, async functions and class methods are unsupported.
- A contract cannot call the methods.

### Your own code is not trusted

Only declaration files outside the code being checked are trusted, and the functions that you [mark with `@trusted`](#trust-a-function-of-your-own). The checker rejects an import that reaches the checked package by its own name or a `#` import, and a package that resolves to TypeScript source, as in some workspaces. Import such code by its relative path.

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

**Describe your own API.** Write the contracts in an ordinary `.d.ts`, `.d.mts` or `.d.cts` file, such as `sensor.d.ts`. The project includes it like any other declaration file, or you can name it: `vsc check read.ts sensor.d.ts`.

```ts
interface Sensor {
  /** @ensures 0 <= result && result <= 100 */
  read(): int;
}
```

- The file must declare globals, so it has no top-level `import` or `export`. It can also contain [`declare module`](#where-contracts-come-from) blocks.
- A declaration is read as a contract if it has a contract tag such as `@ensures` or `@range`, or uses a numeric type such as `int`. All other declarations are ordinary types.
- A declaration cannot vouch for a function that you implement: its own contract is still checked.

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

The verifier checks that the offset leaves room for the read. The byte range and the decoding rule are trusted.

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

A trusted function is never reported as verified, and does not change the exit code. The JSON report lists it in `trusted`, and [`--assumptions`](#audit-the-inputs-to-a-proof) lists it for each function whose proof can depend on it. With `--approved-contracts`, it counts only if its file is named.

**A wrong contract on a trusted function can make a false contract pass.** Keep the tag for the few functions that cannot be proved, make them small, and test them. [`vsc build --checked-exports`](jsdoc.md#check-calls-at-run-time) tests the contract at run time, and `--gen-tests contracts.test.mjs` generates Node tests for exported trusted functions.

**What you trust.** The same things as for a [package function](#contracts-of-packages):

- Each `@ensures` and the declared result type hold whenever the function returns. It [may throw](#a-package-function-may-throw).
- It does not run forever, also when it calls the functions that call it.
- It changes nothing that checked code can see. This includes its arguments and an array or object that it returned before. It does not keep an array or object that the caller changes later.

VerifyScript still proves each `@requires` at every call. Two calls with the same arguments can have different results.

**Where the tag can stand**

- On a top-level function declaration with a body, or a `const` or [stable `let`](supported/functions.md#let-arrows) with an arrow function, in a TypeScript or JavaScript file.
- The function needs at least one `@requires` or `@ensures`, and a declared result type. In JavaScript, that is `@returns`.
- `@decreases` on the function and `@assert` or `@invariant` in its body are errors, because nothing would check them.
- Parameters and results need [types that a package function can have](#what-is-supported). They can also be a `Date`, and a parameter can have [any type](supported/values.md#values-of-any-type).
- A parameter that the contract does not mention can have other types too, such as a function or `unknown`. The proof knows nothing about it, so the contract has to hold for every value that TypeScript accepts there.

**The body** can contain any code, also with `@ts-ignore`. VerifyScript rejects a direct write to a parameter in it, as in `m.id = 9`, `m.items.push(x)` or `date.setTime(0)`. It does not find a write in a function that the body calls or in a callback, so you trust that there is none.

**Arguments.** A `Date`, array or collection that the caller makes itself is an error, except for a `Date` passed to a function returning a new `Date` with `@fresh`. So is an object that the caller [changes](vts/records.md#change-a-record), also inside a new object.

**A returned `Date` or object** can be read but not changed by the caller, because other code can hold the same object. To use a setter on a `Date`, copy it, as in `const day = new Date(toDate(date))`, or add [`@fresh`](supported/dates.md#return-a-new-date) if each call makes a new object.

**Trusted methods.** A synchronous instance method can have the tag. `@reads` and `@writes` describe its effects:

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

VerifyScript lists `Counter.reset` as trusted and checks `Counter.clear`. At the call it forgets the values of the fields listed in `@writes` and assumes the invariants and postconditions on return. You trust that the method writes no other field and keeps the class invariants, also if it throws. Omitting `@writes` promises no visible writes. Only direct scalar fields of `this` can change. Use required scalar parameters and a scalar or `void` result.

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

- `return`, `if`, local variables, parameters and constants,
- choices with `? :`, `&&`, `||` and `??`,
- tests with `===`, `!==`, `== null`, `typeof`, `!`, `Object.is` and `Array.isArray`,
- calls of functions that follow these rules.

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

The trusted function can call it with any arguments, at any time, also after the call has returned. So its body follows [the rules for a named function](#pass-a-named-function). It can also read a constant or a parameter that no code assigns to, if the value is a scalar or has the type `unknown` or `any`.

Everything else is an error, and the message shows the code. Examples are a write such as `count++` or `items.push(item)`, a read of a `let`, an array or an object, and a call of a function with `@requires`.

Nothing is known of what the literal returns, so the contract of the trusted function cannot rely on its result type.

## Selecting schema plugins

VerifyScript reads Zod and Effect schemas by default. Limit this with `--schema-plugins` on the CLI or `schemaPlugins` in the Node API and the TypeScript editor plugin.

| Enabled readers | CLI                           | API or editor setting              |
| --------------- | ----------------------------- | ---------------------------------- |
| Both            | `--schema-plugins zod,effect` | `schemaPlugins: ['zod', 'effect']` |
| Zod only        | `--schema-plugins zod`        | `schemaPlugins: ['zod']`           |
| Effect only     | `--schema-plugins effect`     | `schemaPlugins: ['effect']`        |
| Neither         | `--schema-plugins none`       | `schemaPlugins: []`                |

A proof that depends on a disabled schema gets a diagnostic. With `--approved-contracts`, also approve the package `zod` or `effect` to rely on `parse` or a decoder.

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

- A use of `data` after `safeParse` needs the check of `success`.
- TypeScript accepts `quantity({ total: 1, quantity: 0 })`, and VerifyScript reports `Precondition failed calling quantity`.
- Optional fields need Zod 3, or Zod 4.0.6 or later.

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

- `z.coerce.number().min(1)` is read like `z.number().min(1)`. The rules hold for the value after the conversion.
- A message after the value keeps the fact, as in `.min(1, 'Too small')`.
- The facts are tested with Zod 3.11 to 3.25 and 4.0 to 4.6. A schema of another version is an error.

These rules are accepted and give no fact: `.multipleOf(n)`, `.step(n)`, `.refine(...)` on a scalar, `.regex(...)`, `.startsWith(...)`, `.endsWith(...)`, `.includes(...)`, `.describe(...)`, `.meta(...)`, `.readonly()`, and a rule whose limit is not a literal, as in `.min(limit)`.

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

The expression can contain what an [array callback](vts/collections.md#check-array-callbacks) in a checked function can. Any other function is an error, because it could change the object after the rules of its fields were checked.

### What is rejected

Everything else in a schema is an error where a function uses that field, and the message names the part. Other fields keep their facts.

```text
The schema method .transform() is unsupported. It can change the value or its type after the rules before it were checked
```

- **Methods that change the value or make another schema,** such as `.catch()`, `.transform()`, `.pipe()`, `.brand()`, `.superRefine(...)`, `z.record`, `z.tuple`, `z.lazy`, `.extend()`, `.partial()`, `.pick()`, `.passthrough()`, string methods such as `.trim()`, and formats such as `.email()`.
- **`.refine(...)` on an array, a `Date` or an object that can be null or undefined.** Write it before `.optional()` or `.nullable()`.
- **`z.literal(0)`,** because Zod accepts `-0` for it.
- **`.default(...)` with another value than a literal, `null` or `[]`,** because Zod 4 does not check it.
- **Deeply nested shapes,** such as an array of arrays, or an object or an array as a member of a union.
- **A `Date` in an array, and `parseAsync` of a schema with `z.date`.**
- **A schema type in a field of another type,** as in `{ order: Order }`. Put that object in a schema too.
- **A number of a schema in [safe-integer mode](numbers.md).** It is a `float64`.
- **Schemas in class methods and `--isolated` checks,** which do not read them.

### What is trusted

For `parse` and the methods like it, VerifyScript trusts that the installed library enforces its rules. A parameter needs no such trust, because each checked caller proves the rules.

You trust that:

- **The input stays unchanged while Zod reads it.** A getter on the input, or a function in the schema such as a callback of `.refine()`, must not change the input.
- **The schema is as it is written.** Code that changes a schema object after it is made, or that replaces `parse`, invalidates the proofs that use it.

With `--approved-contracts`, a function can use `parse` only if the list names `zod`. [`--assumptions`](#audit-the-inputs-to-a-proof) lists the schema of each `parse` that a proof depends on, with the package and its version.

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

- **`Schema.decodeUnknownSync(Order)(input)`** gives an object that meets the rules, or throws.
- **A parameter of type `typeof Order.Type`** or `Schema.Schema.Type<typeof Order>` has the rules as preconditions, and a result has them as postconditions.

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
- The module can also come from `effect/Schema`, as in `import * as Schema from 'effect/Schema'`.
- `Schema.filter` after a `Struct` gives a [condition between its fields](#conditions-between-fields). After a scalar it is accepted and gives no fact.
- A rule whose limit is not a literal gives no fact.
- Decoder and validation rules are tested with Effect 3.10 to 3.22. They are unavailable for other versions and for the package `@effect/schema`.

### Effect 4 input records

A project check can use the TypeScript fields of an Effect 4 parameter declared as `typeof S.Type` or a simple alias. Use a top-level `const` and a direct `Schema.Struct` call. Use named, readonly fields. They can hold strings, numbers or booleans, including optional and nullable values. A required field can itself be a closed Struct. A missing optional field must not expose an inherited member such as `toString`.

```ts
import * as Schema from 'effect/Schema';

const Job = Schema.Struct({ id: Schema.String, attempts: Schema.Int, name: Schema.optional(Schema.String) });
type Job = typeof Job.Type;

/** @ensures result === (job.attempts > 0) */
export function started(job: Job): boolean {
  return job.attempts > 0;
}
```

Use the built-in `Pick` to select fields. You can intersect the parameter type with a type literal that adds distinct readonly scalar fields.

```ts
/** @ensures job.title !== undefined || result === job.id */
export function display(job: Pick<Job, 'id'> & { readonly title?: string }): string {
  return job.title ?? job.id;
}
```

The proof uses only the declared record type. For example, `job.attempts` has type `number`, so a claim that it is always an integer can fail with `0.5`. A union of string literals is checked over all strings. A counterexample can therefore contain a string outside the union. A readonly string array can be present if the function never reads it.

The checker rejects accessors, incompatible writes and fields that a constructor can expose before initialization. Optional nested objects, schema results and decoder calls remain outside this support.

### What is rejected in Effect

Everything else is an error where a function uses that field, and the message names the part:

- **Other schemas and rules,** such as `Schema.NumberFromString`, `Schema.transform`, `Schema.optionalWith`, `Schema.brand` and `Schema.suspend`.
- **Annotations other than a `title`, a `description`, an `identifier` and a `message`,** such as `decodingFallback`.
- **Other decoders,** such as `Schema.decodeUnknownEither`, `Schema.decodeUnknownPromise` and `Schema.is`, and a decoder with options.
- **`Schema.Literal(0)`,** because Effect accepts `-0` for it.

The [limits of Zod schemas](#what-is-rejected) for arrays, objects that can be missing, results and safe-integer mode hold here too, and so does [what is trusted](#what-is-trusted). `--approved-contracts` names the package `effect`.

## Publish contracts

To give the users of your package contracts, put them in its type declarations. Users then [import the package](#contracts-of-packages) and need no other setup.

- `vsc build` writes the contracts of a `.vts` module into its `.d.ts` file. See [`.vts` modules](vts.md).
- `tsc` copies JSDoc comments into declaration files, unless `removeComments` is set. Use JSDoc tags for this. Contracts written as `requires(...)` calls are in the function body, which a declaration file does not have.

Start each comment on a line of its own before the declaration. Plain `number` in a published contract always means any number, whichever mode the project of the user has.

### What is supported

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

A misspelled tag or a contract that the checker cannot read is an error where a checked function uses the import.

## Audit the inputs to a proof

`--assumptions` adds an `assumptions` entry to the JSON report for each verified function. `verifyWithAssumptions(paths, options)` from `@verifyscript/core` returns the same data in memory.

```sh
vsc check --assumptions --types node buffer.vts
```

Each entry has the source location, the numeric mode, the functions that the proof can reach and the trusted declarations with their source text. A function from a package has a `package` entry, such as `acme@1.2.0`.

The list is conservative: it can include calls on branches that are never reached. It does not show that a contract describes the runtime correctly, and it does not list the verifier's own arithmetic rules.
