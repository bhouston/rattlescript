# Class methods and isolated checks

This page shows a class with a contract, a method that changes fields and how to choose the checking mode, and lists the pages with the rules for each topic.

## Check a class in an ordinary module

Put JSDoc contracts on the methods of a top-level class in a JavaScript or TypeScript file and run `vsc check` on it. This is [counter.ts](https://github.com/bhouston/verifyscript/blob/main/examples/classes/counter.ts):

```ts
import type { int } from '@verifyscript/core';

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

VerifyScript reports `Counter.increment`. `old(this.count)` is the field value on entry. Without the precondition, `this.count += step` can leave the safe integer range, and the check fails with a counterexample. The same class in JavaScript uses `@param {int} step`, `@returns {int}` and `/** @type {int} */` on each field, as in [counter.js](https://github.com/bhouston/verifyscript/blob/main/examples/classes/counter.js).

- **Which classes are checked.** Any class whose JSDoc mentions `@requires`, `@ensures`, `@invariant`, `@snapshot`, `@reads`, `@writes` or `@preserves`. It goes to the method checker that [`--isolated`](#check-class-methods-in-isolation) uses too.
- **Methods** can update numeric or string fields and return a scalar or an object. A class can use most [TypeScript syntax](classes/rules.md#typescript-and-class-syntax) and [optional parameters](classes/rules.md#optional-parameters).
- **Calls.** A call to another method of the same class, such as `this.increment(step)`, expands the callee's body and checks its preconditions.
- **Aliases.** A parameter of the class type can be the receiver itself, so `copyFrom(other)` must be correct when `other === this`. Counterexamples report this case as `alias.this.other`.
- **Invariants.** The field initializers or the constructor must establish an `@invariant`. Every method may assume it on entry and must restore it on exit. See [class invariants](classes/rules.md#class-invariants).

## Choose a checking mode

Start with `vsc check` and the names of your files. It checks every top-level class that has a contract tag, and reads the other code of those files to find stores that can break a field type or an invariant. In a project, `vsc check` without file names reads the files with a contract and those that they import, by the [rules of a project check](tsconfig.md).

Use `--isolated` for JavaScript files that would otherwise fail the ordinary checker, such as Three.js sources. It checks only annotated functions and methods, and treats each file as a projection of those declarations. It assumes that every existing instance satisfies its class invariants, so it does not check field initializers, and checks a constructor only if it has a contract such as `@requires`. A function or method without a contract can break an invariant there unnoticed.

## Check class methods in isolation

Run `vsc check --isolated Point.js` or call `verify(['Point.js'], { isolated: true })` to check the JSDoc contracts in a larger JavaScript file.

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

This contract includes `point.swapFrom(point)`. If the method reads `p.x` again after the first write, the verifier finds a failure with `alias.this.p` set to true. It models identity between object arguments and the receiver, including transitive aliases. Use `@requires p !== this` only for APIs that disallow in-place use.

A mutating method can use local constants, write direct numeric fields of `this` with `=`, `+=`, `-=`, `*=` or `/=`, and return an object such as `this` or an output parameter. In a postcondition, `old(p.x)` means the value on entry. Use `Object.is` to check signed zero and NaN exactly.

**Limits.**

- Fields must be ordinary data properties with numeric or explicitly declared string values, and receiver fields must be writable.
- Proxies, direct nested assignments and direct assignments through parameters are outside this model.

## More on classes

- [Class syntax, parameters and invariants](classes/rules.md). TypeScript and class syntax, optional parameters, class invariants, private members, `throw` in a method and async methods.
- [Subclasses and overrides](classes/inheritance.md). What a subclass inherits and what an override has to keep.
- [Getters and setters](classes/accessors.md). Getters that are read as their expression, accessors with a contract, and methods that a module replaces.
- [Fields that hold strings, objects, collections or no value](classes/fields.md). Strings, object references, `Map` and `Set`, arrays of objects, and fields that can be `null` or `undefined`.
- [Aliasing and method calls](classes/aliasing-and-calls.md). Calls from one method to another, `@reads`, `@writes`, `@preserves`, notifications and private temporary objects.
- [Isolated checks of class methods](classes/isolated.md). Read-only methods, `switch`, branches and loops in a method, `@snapshot`, and tests for the fields that a proof assumes.
- [Instances of a class in functions](classes/instances-in-functions.md). What a checked function can read from an instance of a class.
- [Rejected methods and trusted fields](classes/rejected.md). When a method is rejected, which values fit a class type, and fields that are read before they are set.
- [Recipes for buffers, bit masks and Three.js](classes/recipes.md). Typed array views, bit masks, named numeric limits, array scans, layout arithmetic, update ranges and the Three.js checks.
