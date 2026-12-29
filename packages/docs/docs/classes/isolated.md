---
title: 'Isolated checks of class methods'
sidebar_label: 'Isolated checks'
---

# Isolated checks of class methods

`vsc check --isolated` checks only the annotated functions and methods of a JavaScript file. This page covers read-only methods, branches and loops in a method, named entry values, and tests for the fields that a proof assumes. The first example of a method that changes fields is in [check class methods in isolation](../classes.md#check-class-methods-in-isolation).

This page belongs to the guide to [class methods](../classes.md), which starts with a first example.

## Check a function with a class argument

In isolated JavaScript, a top-level function can take an instance of a class from the file or a relative module. Use a named import or an `@import` comment for the class. A direct call to a named function imported from a relative JavaScript file runs the helper body, including its preconditions. For example, given a class `Point` with a numeric field `x` and a helper `clampX(x)` that returns `Math.min(x, 4)`, check this function with `--isolated --float64`.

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

These functions and their direct callers follow the rules of methods. Two parameters can be the same object. Use `@requires a !== b` to rule this out. An assignment changes the object of the caller, and `old(p.x)` names a field on entry. State the length before indexing a fixed-width array, as in `@requires m.elements.length === 16`. A postcondition such as `Object.is(m.elements[0], old(m.elements[0]))` checks that the entry is unchanged.

The helper must be a synchronous function declaration with an available body. A helper without a contract can leave a required numeric parameter unannotated. Each call must supply a number in that case. Recursive, generic, async and trusted helpers are unsupported here. As for methods, assume the module has loaded and the objects and functions have the declared meaning.

## Check a read-only method

Use `vsc check --isolated Box.js` or `verify(['Box.js'], { isolated: true })` to check JSDoc contracts in a larger JavaScript file.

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

VerifyScript reports `Box.containsX`. In a read-only method each distinct dotted path rooted at `this` or a named object parameter becomes a numeric input. Repeated reads of a path have the same value. The caller must supply stable numeric fields and valid intermediate objects. VerifyScript checks the classes it can find, as described in [getters and replaced methods](accessors.md#getters-setters-and-replaced-methods). A method that reads or writes a field through a class name that it cannot find is rejected, since the field could be a getter. Import the class with `import`, or with `/** @import { Point } from './Point.js' */` if only comments use it, or list the fields in a `@typedef` as above. A property that TypeScript's browser declarations give a type, such as `refDistance` of a `PannerNode`, needs no import and is assumed to be a plain numeric field. So is every field of a `@typedef`, of an `Object` or of a built-in type, and an object field that neither the class nor the rest of the module declares or stores. Aliases are not checked in a read-only method. Scalar parameters can use `number`, `bigint` or `boolean`. A synchronous method can also call a [setter or a static method of its class](accessors.md#call-a-setter-or-a-static-method). Optional chaining is unsupported.

## Use a plain object

In an isolated JavaScript method, give an options parameter an inline JSDoc type with required numeric fields. The caller must supply stable data properties. The checker rejects known accessors and considers aliases between the argument, other object parameters and the receiver.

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

For a result, write a fresh literal in the order of the declared fields. An isolated JavaScript function can return one too. Results and read-only `const` locals can have scalar fields such as numbers, strings and booleans. Use simple field names. A literal cannot stand in for a declared class instance. Inline record parameters and results on methods are for synchronous checks of the method itself. They do not support expanding a call from another method.

## Branches and loops in a method

A numeric `switch` can return one receiver field per case or assign a parameter to one field and break, followed by `return this`. Each case needs a distinct safe integer label. A throwing default creates a proof obligation that the selector matches a case. Branches can update different fields, change scalar locals and call other methods. VerifyScript checks the selected path's preconditions and merges writes through aliases. Early returns must yield scalars of matching type or the same object identity. Fixed loops can repeat a single method call in order. Required numeric fields are defined, so a check such as `v.w !== undefined` covers only the numeric-field variant of an API.

A method can also contain the loops of a function. If the checker cannot infer what a loop preserves, write an [`@invariant` in a comment before it](../jsdoc.md#loop-invariants-and-assertions). Add `@decreases` unless an integer counts up to an integer parameter, local, literal or array length.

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

Readonly arrays, local arrays, `Map` and `Set` work as in a function, but a method with a readonly array parameter cannot write an element or the length of an array. A loop without an `invariant` that runs a fixed number of times, at most 64, is checked iteration by iteration. For any other loop VerifyScript guesses the bounds of the counter, as in a function, and a field that the loop writes keeps only its declared type.

## Name an entry value

An isolated instance method can use `@snapshot name = expression` to name a scalar value before the first write. Later snapshots and preconditions can refer to it, and postconditions can use any snapshot. Use a fresh name and keep it out of executable code. When a precondition uses a snapshot, write the requirements that make the expression safe before the snapshot. For example, put `@requires d !== 0n` before `@snapshot q = n / d`, followed by `@requires q > 0n`. A call reads those values at the time of the call, including any earlier writes by the caller.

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

## Check field assumptions in library tests

An ordinary object with its own writable data property `x` can accept `this.x = other.x` even when the receiver is nonextensible. If `x` comes from a prototype, the same assignment may need to create a new property and can throw in strict mode. Use `assertDataFields` in a test to check the actual instances before calling a verified method.

```js
import { assertDataFields } from '@verifyscript/core';

const point = Object.preventExtensions({ x: 2, y: 7 });
const source = point;
assertDataFields(source, { read: ['x', 'y'] });
assertDataFields(point, { write: ['x', 'y'] });
Point.prototype.swapFrom.call(point, source);
```

Both lists require own data properties. Reads allow read-only fields, while writes require writable fields. The helper throws a `TypeError` naming the first incompatible field. It examines descriptors without invoking getters or setters. Check value types and stability separately. Proxies are outside this guarantee because descriptor lookup itself can trigger a trap.

Use `--isolated` with `--assumptions` or `--evidence` to get these lists from a verified method. Both `verifyWithAssumptions` and `verifyWithEvidence` expose the same field requirements. For the `Point.swapFrom` example, bind both names even when they refer to the same object.

```js
import { verifyWithAssumptions } from '@verifyscript/core';

const report = await verifyWithAssumptions(['point.js'], { isolated: true });
const fields = report.assumptions.find((item) => item.name === 'Point.swapFrom')?.fields;
if (!fields) throw new Error('Field requirements unavailable');
const objects = { this: point, p: source };
for (const entry of fields) assertDataFields(objects[entry.root], entry);
```

Each entry groups the named data fields a method body may read or write across branches and inlined calls. Compound assignments appear in both lists. A nested path such as `this.min.x` requires checking `min` on `this` before checking `x` on `this.min`. Map each root to its instance explicitly. The lists exclude contracts, default argument evaluation and method lookup. Check those assumptions separately. An empty list means no modeled body field accesses. Missing `fields` means the information is unavailable, including for specialized buffer and indexed storage projections, scratch objects, null guards and notification callbacks.
