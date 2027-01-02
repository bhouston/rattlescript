# Class methods and isolated checks

## Check a class in an ordinary module

Put JSDoc contracts on the methods of a top-level class and run `vsc check` on the file. This is [counter.ts](https://github.com/bhouston/verifyscript/blob/main/examples/classes/counter.ts):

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

VerifyScript reports `Counter.increment`. `old(this.count)` is the field value on entry. Without the precondition, `this.count += step` can leave the safe integer range, and the check fails with a counterexample. In JavaScript, write the types in JSDoc, as in [counter.js](https://github.com/bhouston/verifyscript/blob/main/examples/classes/counter.js).

- **Which classes are checked.** Any class whose JSDoc has a contract tag: `@requires`, `@ensures`, `@invariant`, `@snapshot`, `@reads`, `@writes` or `@preserves`.
- **Invariants.** The field initializers or the constructor must establish an `@invariant`. Every method may assume it on entry and must restore it on exit. See [class invariants](classes/rules.md#class-invariants).
- **Calls.** A call to another method of the same class, such as `this.increment(step)`, runs the body of that method and checks its preconditions.
- **Static calls.** Call a [private static method](classes/rules.md#call-a-private-static-method) through its declaring class, as in `Limits.#clamp(value)`.
- **Aliases.** A parameter of the class type can be the receiver itself, so `copyFrom(other)` must be correct when `other === this`. A counterexample reports this case as `alias.this.other`.

A class can use most [TypeScript syntax](classes/rules.md#typescript-and-class-syntax) and [optional parameters](classes/rules.md#optional-parameters).

## Update a field in a method or function

Both versions of `record` count even inputs. The method updates the receiver and the function updates its argument. Each switches on a local variable. If no case matches, the count stays the same.

```ts
export class Tally {
  count: bigint = 0n;

  /** @ensures this.count === old(this.count) + (x % 2n === 0n ? 1n : 0n) */
  record(x: bigint): void {
    const remainder = x % 2n;
    switch (remainder) {
      case 0n:
        this.count++;
        break;
    }
  }
}

/** @ensures t.count === old(t.count) + (x % 2n === 0n ? 1n : 0n) */
export function record(t: { count: bigint }, x: bigint): void {
  const remainder = x % 2n;
  switch (remainder) {
    case 0n:
      t.count++;
      break;
  }
}
```

VerifyScript proves both postconditions. Try replacing the conditional expression with `1n` in each contract. Both checks now fail for `x = -3n` because the remainder is `-1n` and the increment never runs.

## Choose a checking mode

Start with `vsc check` and the names of your files. It checks every top-level class that has a contract tag. It also reads the other code of those files to find stores that can break a field type or an invariant. Without file names, `vsc check` follows the [rules of a project check](tsconfig.md).

Use `--isolated` for JavaScript files that the ordinary checker rejects, such as Three.js sources. It checks only the functions and methods with a contract.

Isolated mode assumes that every existing instance satisfies its class invariants. It does not check field initializers, and it checks a constructor only if the constructor has a contract. A function or method without a contract can break an invariant there unnoticed.

## Check class methods in isolation

Run `vsc check --isolated Point.js` to check the JSDoc contracts in a larger JavaScript file.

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

The contract also covers `point.swapFrom(point)`. If the method reads `p.x` again after the first write, the check fails with `alias.this.p` set to true. Add `@requires p !== this` only if the API forbids in-place use.

A field is a number unless you [declare another type](classes/fields.md). In a postcondition, `old(p.x)` means the value on entry. Use `Object.is` to compare numbers, so that signed zero and NaN are checked exactly.

Fields must be ordinary writable data properties. Proxies are outside the model.

## More on classes

- [Class syntax, parameters and invariants](classes/rules.md): TypeScript syntax, optional parameters, invariants, private members, `throw` and async methods.
- [Subclasses and overrides](classes/inheritance.md): what a subclass inherits and what an override has to keep.
- [Getters and setters](classes/accessors.md): accessors, static methods and static fields.
- [Field types](classes/fields.md): strings, object references, `Map` and `Set`, arrays, and fields that can be `null` or `undefined`.
- [Aliasing and method calls](classes/aliasing-and-calls.md): calls between methods, `@reads`, `@writes`, `@preserves`, notifications and temporary objects.
- [Isolated checks](classes/isolated.md): read-only methods, functions with a class argument, loops in a method, `@snapshot`, and tests for the fields that a proof assumes.
- [Instances of a class in functions](classes/instances-in-functions.md): what a checked function can read from an instance.
- [Rejected methods and trusted fields](classes/rejected.md): why a method is rejected and what to do.
- [Recipes for buffers, bit masks and Three.js](classes/recipes.md).
