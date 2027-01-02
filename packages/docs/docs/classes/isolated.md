---
title: 'Isolated checks of class methods'
sidebar_label: 'Isolated checks'
---

# Isolated checks of class methods

`vsc check --isolated` checks only the functions and methods with a contract in JavaScript or [erasable TypeScript](../config.md#check-erasable-typescript). Start with the [method that changes fields](../classes.md#check-class-methods-in-isolation).

## Check a read-only method

Run `vsc check --isolated Box.js`.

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

VerifyScript reports `Box.containsX`. In a read-only method, each path such as `this.min.x` or `point.x` is a numeric input, and repeated reads of a path have the same value.

**Limits.**

- A method that reads a field through a class name that VerifyScript cannot find is rejected, since the field could be a getter. Import the class with `import` or `/** @import { Point } from './Point.js' */`, or list the fields in a `@typedef` as above.
- The fields of a `@typedef`, of an `Object` or of a built-in type are assumed to be plain numeric fields that do not change between two reads.
- Scalar parameters can use `number`, `bigint` or `boolean`.
- Optional chaining is unsupported.

## Check a function with a class argument

A top-level function can take an instance of a class from the file or a relative module. Import the class by name, as the default or with an `@import` comment. For example, given a class `Point` with a numeric field `x` and a helper `clampX(x)` that returns `Math.min(x, 4)`, check this function with `--isolated --float64`.

```js
/** @import { Point } from './point.js' */
import { clampX } from './point.js';

/** @param {Point} p
 * @returns {number}
 * @ensures Object.is(result, Math.min(p.x, 4)) */
export function readX(p) {
  return clampX(p.x);
}
```

The call to `clampX` runs the body of the helper and checks its preconditions. These functions follow the rules of methods: two parameters can be the same object unless `@requires a !== b` rules it out, an assignment changes the object of the caller, and `old(p.x)` names a field on entry.

A function can also read an array of such objects, under the [limits of such arrays in a method](fields.md#read-an-array-of-objects-in-a-method).

**Limits.**

- The helper must be a synchronous function declaration in a relative JavaScript file or an explicitly selected erasable TypeScript file. Recursive, generic, async and trusted helpers are unsupported.
- State the length before indexing a fixed-width array, as in `@requires m.elements.length === 16`.

## Call an imported helper

A function can pass an array or a function to a helper from another file. The check then uses the contract of the helper, and proves it too.

```js
import { first } from './first.js';

/** @param {readonly number[]} xs
 * @returns {number}
 * @requires xs.length > 0
 * @ensures Object.is(result, xs[0]) */
export function head(xs) {
  return first(xs);
}
```

Write a JSDoc type for each parameter of the helper. A helper without a contract is checked too, and its body says what it returns.

If the function has only numbers, strings, booleans and objects of classes, the check runs the body of the helper instead, as in the section above.

## Use a plain object

Give an options parameter an inline JSDoc type with required numeric fields. A result can have such a type too.

```js
class Point {
  constructor() {
    this.x = 0;
  }

  /**
   * @param {{x: number}} options
   * @ensures Object.is(this.x, options.x)
   */
  setFrom(options) {
    this.x = options.x;
  }

  /**
   * @returns {{x: number}}
   * @ensures Object.is(result.x, this.x)
   */
  toJSON() {
    const data = { x: this.x };
    return { x: data.x };
  }
}
```

The argument can be the same object as another parameter or the receiver, and the check covers that.

**Limits.**

- The caller must supply plain data properties.
- For a result, write a new literal in the order of the declared fields.
- A literal cannot stand in for an instance of a declared class.
- Another method cannot call a method with an inline record parameter or result.

## Branches and loops in a method

A method can contain branches, a numeric `switch`, early returns and the loops of a function. If the checker cannot infer what a loop preserves, write an [`@invariant` in a comment before it](../jsdoc.md#loop-invariants-and-assertions).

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

The invariant cannot use `old`. Keep an entry value in a `const`, as `start` above.

**Limits.**

- After a loop, a field that the loop can write has only its declared type and what the invariant says, in every object. If `other` can be `this`, a loop that writes `this.total` also forgets `other.total`.
- If the loop writes a field that a class `@invariant` uses, repeat that invariant in the invariant of the loop.
- A method with a readonly array parameter cannot write an element or the length of an array.
- Early returns must yield scalars of matching type or the same object.
- A `switch` on a receiver field, as in `switch (this.mode)`, accepts constant labels and a returning default.

## Name an entry value

Use `@snapshot name = expression` on an isolated instance method to name a scalar value before the first write. Later snapshots and preconditions can refer to it, and postconditions can use any snapshot.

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

Write the requirements that make the expression safe before the snapshot. For example, put `@requires d !== 0n` before `@snapshot q = n / d`.

## Check field assumptions in library tests

A proof assumes that each field it writes is the object's own writable data property. Use `assertDataFields` in a test to check the actual instances before calling a verified method.

```js
import { assertDataFields } from '@verifyscript/core';

const point = Object.preventExtensions({ x: 2, y: 7 });
const source = point;
assertDataFields(source, { read: ['x', 'y'] });
assertDataFields(point, { write: ['x', 'y'] });
Point.prototype.swapFrom.call(point, source);
```

Both lists require own data properties, and `write` also requires them to be writable. The helper throws a `TypeError` that names the first field that does not fit. It does not call getters or setters.

Use `--isolated` with `--assumptions` to get these lists from a verified method, or call `verifyWithAssumptions`:

```js
import { verifyWithAssumptions } from '@verifyscript/core';

const report = await verifyWithAssumptions(['point.js'], { isolated: true });
const fields = report.assumptions.find((item) => item.name === 'Point.swapFrom')?.fields;
if (!fields) throw new Error('Field requirements unavailable');
const objects = { this: point, p: source };
for (const entry of fields) assertDataFields(objects[entry.root], entry);
```

**Limits.**

- The helper does not check the types of the values. Proxies are outside this guarantee.
- For a nested path such as `this.min.x`, check `min` on `this` before `x` on `this.min`.
- Missing `fields` means that the information is unavailable, as for buffers, scratch objects and notification callbacks.
