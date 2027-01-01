---
title: 'Isolated checks of class methods'
sidebar_label: 'Isolated checks'
---

# Isolated checks of class methods

`vsc check --isolated` checks only annotated functions and methods in a JavaScript file.

The first example of a method that changes fields is in [check class methods in isolation](../classes.md#check-class-methods-in-isolation).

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

VerifyScript reports `Box.containsX`. In a read-only method, each distinct dotted path rooted at `this` or a named object parameter becomes a numeric input, and repeated reads of a path have the same value. The caller must supply stable numeric fields and valid intermediate objects.

**Limits.**

- A method that reads or writes a field through a class name that VerifyScript cannot find is rejected, since the field could be a getter. Import the class with `import`, or with `/** @import { Point } from './Point.js' */` if only comments use it, or list the fields in a `@typedef` as above. [Getters and replaced methods](accessors.md#getters-setters-and-replaced-methods) says which classes are found.
- These are assumed to be plain numeric fields: a property that TypeScript's browser declarations give a type, such as `refDistance` of a `PannerNode`, every field of a `@typedef`, of an `Object` or of a built-in type, and an object field that neither the class nor the rest of the module declares or stores.
- Aliases are not checked in a read-only method.
- Scalar parameters can use `number`, `bigint` or `boolean`.
- A synchronous method can call a [setter or a static method of its class](accessors.md#call-a-setter-or-a-static-method).
- Optional chaining is unsupported.

## Check a function with a class argument

A top-level function can take an instance of a class from the file or a relative module. Use a named import, a default import or an `@import` comment for the class. For example, given a class `Point` with a numeric field `x` and a helper `clampX(x)` that returns `Math.min(x, 4)`, check this function with `--isolated --float64`.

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

The call to `clampX` runs the body of the helper, including its preconditions. These functions and their direct callers follow the rules of methods: two parameters can be the same object unless `@requires a !== b` rules it out, an assignment changes the object of the caller, and `old(p.x)` names a field on entry. A call such as `reset(p);` changes `p` in the caller, and any other parameter that can be the same object.

A function can also read an array of such objects, if the file declares the class and the type is written as `Spot[]`:

```js
class Spot {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
}

/** @param {Spot[]} spots
 * @returns {boolean}
 * @ensures implies(spots.length === 0, result) */
export function noneLeft(spots) {
  for (let i = 0; i < spots.length; i++) {
    if (spots[i].x < 0) return false;
  }
  return true;
}
```

The [limits of such arrays in a method](fields.md#read-an-array-of-objects-in-a-method) apply. For an imported class, write `Array<Spot>`, which has no loops over the elements.

**Limits.**

- The helper must be a synchronous function declaration with an available body in a relative JavaScript file. Import it by name, as the default or with the whole module, as in `import * as tools from './tools.js'` and `tools.clampX(p.x)`. The class itself needs a name of its own: `tools.Point` and `tools['clampX']` are unsupported. Recursive, generic, async and trusted helpers are unsupported.
- A function with [`@trusted`](../contracts.md#trust-a-function-of-your-own) can take an object of a class. It is listed as trusted, and a check that calls it is an error.
- A helper without a contract can leave a required numeric parameter unannotated. Each call must then supply a number.
- State the length before indexing a fixed-width array, as in `@requires m.elements.length === 16`. A postcondition such as `Object.is(m.elements[0], old(m.elements[0]))` checks that the entry is unchanged.

A function can also call a static method through the imported class name, as in `Failure.invariant(id >= 0)`. The method checker follows the body of the static method. If it throws on a false condition, only the paths where the call returns need to establish the caller’s postcondition.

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

- If a function has only numbers, strings, booleans and objects of classes, the check runs the body of the helper instead. It then also knows what the contract of the helper does not say.
- Write a JSDoc type for each parameter of the helper. A helper without a contract is checked too, and its body says what it returns.
- The helper can be `@trusted`, but it cannot take or create an object of a class.
- A function that uses the contract of a helper cannot call another function of its own file that runs the body of a helper, or one without a contract.
- If you name only the file of the caller, the other file is checked only for the helpers that the check needs.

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

The checker considers aliases between the argument, other object parameters and the receiver. Results and read-only `const` locals can have scalar fields such as numbers, strings and booleans. An isolated JavaScript function can return such a literal too. A function without a class parameter can also [change a plain object](../vts/records.md#change-a-record) with scalar, object and array fields.

**Limits.**

- The caller must supply stable data properties. Known accessors are rejected.
- For a result, write a new literal in the order of the declared fields, with simple field names.
- A literal cannot stand in for an instance of a declared class.
- Another method cannot call a method with an inline record parameter or result.

## Branches and loops in a method

A method can contain branches, a numeric `switch`, early returns and the loops of a function. If the checker cannot infer what a loop preserves, write an [`@invariant` in a comment before it](../jsdoc.md#loop-invariants-and-assertions). Add `@decreases` unless an integer counts up to an integer parameter, local, literal or array length.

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

The invariant runs with the loop, so it cannot use `old`. Keep an entry value in a `const`, as `start` above. Branches can update different fields, change scalar locals and call other methods, and VerifyScript checks the preconditions of the selected path.

**Limits.**

- After a loop, a field that the loop or a method called in it can write has only its declared type and what the invariant says, in every object. If `other` can be `this`, a loop that writes `this.total` also forgets `other.total`.
- If the loop writes a field that a class `@invariant` uses, repeat that invariant in the invariant of the loop.
- In a method with a loop, a write to such a field must go through `this`, a parameter, or a field path that the method does not replace.
- A loop without an invariant that runs a fixed number of times, at most 64, is checked iteration by iteration. For any other loop without one, VerifyScript guesses the bounds of the counter, as in a function, and a field that the loop writes keeps only its declared type.
- Readonly arrays, local arrays, `Map` and `Set` work as in a function, but a method with a readonly array parameter cannot write an element or the length of an array.
- A `switch` on a receiver field, as in `switch (this.mode)`, accepts constant labels and a returning default.
- A numeric `switch` can return one receiver field per case, or assign a parameter to one field and break, followed by `return this`. Each case needs a distinct safe integer label. With a default that throws, VerifyScript has to prove that the selector matches a case.
- Early returns must yield scalars of matching type or the same object.
- Required numeric fields are defined, so a check such as `v.w !== undefined` covers only the numeric-field variant of an API.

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

**Limits.**

- Use a new name and keep it out of executable code.
- Write the requirements that make the expression safe before the snapshot. For example, put `@requires d !== 0n` before `@snapshot q = n / d`, followed by `@requires q > 0n`.
- A call reads those values at the time of the call, including any earlier writes by the caller.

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

Both lists require own data properties. Reads allow read-only fields, while writes require writable fields. The helper throws a `TypeError` that names the first incompatible field, and it examines descriptors without invoking getters or setters. If `x` came from a prototype instead, `this.x = other.x` may need to create a new property and can throw in strict mode on a nonextensible receiver.

Use `--isolated` with `--assumptions` or `--evidence` to get these lists from a verified method. `verifyWithAssumptions` and `verifyWithEvidence` expose the same field requirements. For the `Point.swapFrom` example, bind both names even when they refer to the same object.

```js
import { verifyWithAssumptions } from '@verifyscript/core';

const report = await verifyWithAssumptions(['point.js'], { isolated: true });
const fields = report.assumptions.find((item) => item.name === 'Point.swapFrom')?.fields;
if (!fields) throw new Error('Field requirements unavailable');
const objects = { this: point, p: source };
for (const entry of fields) assertDataFields(objects[entry.root], entry);
```

Each entry groups the named data fields that a method body may read or write across branches and inlined calls. Compound assignments appear in both lists.

**Limits.**

- Check value types and stability separately. Proxies are outside this guarantee, because descriptor lookup itself can trigger a trap.
- A nested path such as `this.min.x` requires checking `min` on `this` before checking `x` on `this.min`.
- The lists exclude contracts, default argument evaluation and method lookup.
- An empty list means that the body accesses no modeled field. Missing `fields` means that the information is unavailable, as for buffer and indexed storage, scratch objects, null guards and notification callbacks.
