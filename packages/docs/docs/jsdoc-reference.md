---
title: JSDoc Reference
description: Look up VerifyScript JSDoc tags by purpose, with syntax, placement rules and examples for functions, loops, classes and contract packs.
---

# JSDoc Reference

Use `@requires` for what callers must provide and `@ensures` for what a function promises on a normal return. Write each clause on its own line in a `/** ... */` comment immediately above the code it describes.

```js
/**
 * @param {readonly int[]} items
 * @param {int} index
 * @returns {int}
 * @requires 0 <= index && index < items.length
 * @ensures selected: result === items[index]
 */
export function lookup(items, index) {
  return items[index];
}
```

Save this as `lookup.js` and run `vsc lookup.js`. The name `selected` identifies the guarantee in diagnostics. In TypeScript, put the types in the signature and keep the same contract tags. See the [JSDoc guide](jsdoc.md) for a walkthrough.

## Functions and methods

| Tag and example            | Where it goes                                     | Meaning                                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@requires amount >= 0n`   | Function or method                                | Each [checked caller](jsdoc.md#check-calls-at-run-time) must establish the condition. The body can assume it.                                                                               |
| `@ensures result <= limit` | Function or method                                | Every normal return must satisfy the condition. Use `result` for the returned value. A [named clause](diagnostics.md#name-individual-guarantees) can start with a label such as `bounded:`. |
| `@snapshot dx = x - y`     | Function or method                                | Give a [scalar entry value](jsdoc.md#name-an-entry-value) a name for later snapshots and postconditions. [Methods](classes/isolated.md#name-an-entry-value) can also read fields.           |
| `@numeric int`             | Function or method                                | Treat plain `number` values as safe integers. Use `@numeric float64` for floating-point arithmetic. [Explicit numeric types](numbers.md#mix-integers-and-floats) take precedence.           |
| `@pure test`               | Function taking a callback named `test`           | The [callback](supported/functions.md#function-parameters) must return normally, have no side effects and give the same result for the same inputs.                                         |
| `@fresh`                   | Top-level function returning a `Date`             | Each [returned date](supported/dates.md#return-a-new-date) must be newly allocated and held only by the caller. Returning a date supplied by the caller violates this guarantee.            |
| `@trusted`                 | Top-level function with `@requires` or `@ensures` | [Assume the contract](contracts.md#trust-a-function-of-your-own) without checking the implementation. A false guarantee can invalidate proofs of callers.                                   |

You can also put `@requires` and `@ensures` on a [TypeScript callback type](vts/callbacks.md#define-your-own-callback-contract-in-typescript). For example, this contract lets the caller rely on a strict increase without specifying its size.

```ts
/** @ensures result > x */
type Step = (x: bigint) => bigint;

/** @ensures result >= start + 2n */
function twice(step: Step, start: bigint): bigint {
  return step(step(start));
}

function increment(x: bigint): bigint {
  return x + 1n;
}

export function advance(start: bigint): bigint {
  return twice(increment, start);
}
```

## Loops and proof steps

| Tag and example               | Where it goes                                                             | Meaning                                                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@invariant 0 <= i && i <= n` | Before a loop                                                             | The condition must hold [before the first iteration and after each iteration](loop-invariants.md#write-an-invariant-and-a-measure). Repeat the tag for more conditions. |
| `@invariant sum >= 0n`        | Before a [`reduce` callback](loop-invariants.md#give-reduce-an-invariant) | State a property of the accumulator. You can also refer to the index and outer variables.                                                                               |
| `@decreases n - i`            | Before a loop                                                             | Give one nonnegative integer measure that decreases on every iteration.                                                                                                 |
| `@decreases n`                | On a recursive function                                                   | Give a measure that decreases on each recursive call. See [recursive functions](supported/functions.md).                                                                |
| `@assert i < n`               | Before a statement or a block’s closing brace                             | [Prove the condition at that point](jsdoc.md#loop-invariants-and-assertions). Later statements can use the fact.                                                        |
| `@lemma`                      | On a top-level function declaration                                       | Declare a [reusable proof](jsdoc.md#state-and-use-a-lemma). Its preconditions describe when the fact applies.                                                           |
| `@lemma ordered(xs, i, j)`    | Before a statement or a block’s closing brace                             | Check the lemma’s preconditions for those arguments and use its guarantees at that point.                                                                               |

In this loop, `i` can equal `n` when the loop ends. The stricter assertion holds inside the loop because the guard has already succeeded.

```js
/**
 * @param {int} n
 * @returns {int}
 * @requires 0 <= n && n <= 1000
 * @ensures result === n
 */
export function countTo(n) {
  let i = 0;
  /**
   * @invariant 0 <= i && i <= n
   * @decreases n - i
   */
  while (i < n) {
    /** @assert i < n */
    i++;
  }
  return i;
}
```

## Classes and fields

| Tag and example                 | Where it goes | Meaning                                                                                                                                                                                                                    |
| ------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@invariant this.lo <= this.hi` | On a class    | In an [ordinary module](classes.md#check-a-class-in-an-ordinary-module), initialization must establish the condition and methods must preserve it. [Isolated mode](classes.md#choose-a-checking-mode) assumes it on entry. |
| `@reads this.x, other.y`        | On a method   | Limit which numeric fields the method can read through the listed paths. Use `@reads none` to forbid reads.                                                                                                                |
| `@writes this.x, this.y`        | On a method   | Limit which numeric fields the method can write. Use `@writes none` to forbid writes.                                                                                                                                      |
| `@preserves this.x`             | On a method   | [Forbid writes to that location](classes/aliasing-and-calls.md#protect-live-inputs-across-calls), even through a different reference or if the original value is restored.                                                 |

Omitting `@reads` or `@writes` leaves that kind of access unrestricted. [Field permissions](classes/aliasing-and-calls.md#limit-field-access-and-notification-writes) follow the reference used for access. For example, `@writes target.x` allows a write through `target`. To protect `this.x`, the contract below also excludes the case where `target` is `this`.

```js
class Point {
  /**
   * @param {Point} target
   * @requires target !== this
   * @reads this.x
   * @writes target.x
   * @preserves this.x
   * @ensures Object.is(target.x, old(this.x))
   */
  copyX(target) {
    target.x = this.x;
  }
}
```

Check this JavaScript example with `vsc --isolated point.js`. For callbacks that notify callers of changes, see the special requirements [`preservesState(this.notify)`](classes/aliasing-and-calls.md#state-preserving-notifications) and [`writesOnly(this.notify, this.dirty)`](classes/aliasing-and-calls.md#limit-field-access-and-notification-writes).

### Private module constants

These tags go on a private `const` declaration outside the class. Check that callers cannot retain or modify the object in ways the contract excludes.

| Tag         | Example declaration                                      | Meaning                                                                                                                                                                                             |
| ----------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@scratch`  | `/** @scratch */ const temp = new Vector3();`            | Reuse a [private temporary](classes/aliasing-and-calls.md#verify-private-temporary-objects). Initialize its fields before reading them on each call. Callers must avoid reentry while it is in use. |
| `@fixed`    | `/** @fixed x y z */ const axis = new Vector3(1, 0, 0);` | Match each named field to a literal constructor argument in order. The [constructor and use restrictions](classes/fields.md#model-receiver-state) keep the values fixed.                            |
| `@fixedXYZ` | `/** @fixedXYZ */ const up = new Vector3(0, 1, 0);`      | Legacy spelling of `@fixed x y z`.                                                                                                                                                                  |

## Library contract packs

Use these tags in [contract pack declarations](contracts.md#contract-packs) for APIs whose behavior VerifyScript must trust. The same `@reads` spelling that limits field access on a class method specifies a byte count here.

| Tag and example   | Where it goes                                              | Meaning                                                                                                                                                                                      |
| ----------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@elements 0 255` | On an interface with a numeric index signature             | Every indexed element lies in the inclusive range. The interface needs a nonnegative `length`.                                                                                               |
| `@range 0 65535`  | On a readonly integer field or a byte reader               | Bound the field or return value, including both endpoints. The range must fit its declared type.                                                                                             |
| `@reads 2`        | On a byte reader                                           | Read two bytes at the supplied offset. Widths from 1 through 4 are supported.                                                                                                                |
| `@encoding le`    | On a byte reader with `@reads`                             | Decode 1, 2 or 4 bytes. Use `le` for little-endian, `be` for big-endian and `view` for `DataView` byte order.                                                                                |
| `@intrinsic`      | On a recognized built-in member such as `Number.isInteger` | Use the verifier’s built-in semantics. The name and signature must match a supported member of the [ES pack](https://github.com/bhouston/verifyscript/tree/main/packages/core/contracts/es). |
| `@float64`        | On a static method contract in a built-in pack             | Legacy marker that treats plain `number` in that signature as floating point. Prefer [explicit numeric types](contracts.md#numeric-declarations) for new declarations.                       |

For example, this excerpt from the [Node contract pack](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/node/buffer.d.ts) describes a two-byte read. The caller must leave room for both bytes. The pack supplies the byte order and result bounds.

```ts
interface Buffer {
  readonly [index: number]: uint8;
  readonly length: NonNegativeInteger;

  /**
   * @range 0 Uint16.MAX_VALUE
   * @reads 2
   * @encoding le
   */
  readUInt16LE(offset: NonNegativeInteger): int;
}
```

## JavaScript types and contract expressions

These common [JSDoc type tags](https://www.typescriptlang.org/docs/handbook/jsdoc-supported-types.html) describe the types used in JavaScript contracts. TypeScript functions usually supply these types in the signature.

| Example                                     | Purpose                                                                    |
| ------------------------------------------- | -------------------------------------------------------------------------- |
| `@param {int} index`                        | Give a parameter a [numeric type](numbers.md#numeric-types-in-javascript). |
| `@returns {boolean}`                        | Declare the return type. `@return` is also accepted.                       |
| `@type {uint8}`                             | Annotate a local variable or field.                                        |
| `@typedef {0 \| 1} Bit`                     | Name a type for reuse in other annotations.                                |
| `@property {number} x`                      | Declare a field in the comment of a `@typedef {object} Point`.             |
| `@import { int } from '@verifyscript/core'` | Import a type without a runtime dependency on the module.                  |

Inside a clause, `result` names the return value and `old(this.x)` refers to a field on entry. A parameter with a `number`, `bigint`, `boolean` or `string` always means its value at the call, even if the body assigns it, so `x` and `old(x)` are the same in `@ensures`. Use [`implies`](jsdoc.md#state-a-conditional-guarantee) for conditional guarantees and [`forall` or `exists`](jsdoc.md#prove-an-array-access-is-in-bounds) for a range of indexes. These expressions go inside a tag.

To compare a field or element with its value on entry, put the read inside `old`, as in `old(o.n)` or `old(b[0])`. VerifyScript refuses `old(o).n`, `old(b)[0]` and `old(this).n` because a reference to the whole object or array does not save its contents. If a field holds an object, `old(o.child)` gives the reference the field held on entry. Then `old(o.child).n` reads that object's **current** field, and `old(o.child.n)` reads its **entry** value.

You may see `@structural` in generated code. VerifyScript adds it internally when translating TypeScript object shapes for the class checker. In source, declare the interface or object type directly.

## Tag syntax

- Write one contract expression per tag. An expression can span several lines.
- Write tags in lowercase and follow them with a space, as in `@ensures result > 0`. A capital letter or a colon directly after the tag produces a warning.
- A named clause has a colon after its name, as in `@ensures positive: result > 0`. A failure then prints [`Postcondition failed [positive]`](diagnostics.md#name-individual-guarantees).
- A likely misspelling at the start of a JSDoc line, such as `@ensure`, `@Requires` or `@invariants`, is an error. Unrelated custom tags remain available.
- To mention a tag in the text of a comment, put it in a code span such as `` `@lemma name(a, b)` `` or in a fenced example. It then states nothing. A code span has to end on its line and every fence needs its closing one. Otherwise the tag counts as a real one, as it does anywhere in the text of a contract tag.
