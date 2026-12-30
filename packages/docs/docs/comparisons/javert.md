---
sidebar_label: JaVerT
---

# VerifyScript versus JaVerT

[JaVerT](https://gillianplatform.github.io/publications/javert.html) uses separation logic to reason about JavaScript objects, including property descriptors and prototype lookup, and this page checks the same property write in both tools.

## Check a property write

### JaVerT

The [JaVerT paper](https://web.ist.utl.pt/jose.fragoso/papers/javert.pdf#page=9) uses `DataProp` to describe an own data property with all three descriptor flags set. For `target.x = source.x` on distinct objects, the relevant parts of the heap assertions look like this.

```text
Before   DataProp(target, "x", 1) * DataProp(source, "x", 7)
After    DataProp(target, "x", 7) * DataProp(source, "x", 7)
```

The `*` separates the two pieces of the heap. The first assertion gives the assignment a writable property to update.

### VerifyScript

Use `old(other.x)` to refer to the value on entry. The [method contract](../classes.md#check-a-class-in-an-ordinary-module) states what the assignment writes, even when both names refer to the same object.

```ts
export class Point {
  x = 0;

  /** @ensures Object.is(this.x, old(other.x)) */
  copyFrom(other: Point): void {
    this.x = other.x;
  }
}
```

Save this as `point.ts` and run `vsc check --assumptions point.ts` to see which fields the proof expects to read or write. Use [`assertDataFields`](../classes/isolated.md#check-field-assumptions-in-library-tests) in a separate test to check whether an actual receiver accepts the write.

```ts
import { assertDataFields } from '@verifyscript/core';

const own = Object.preventExtensions({ x: 1 });
const inherited = Object.preventExtensions(Object.create({ x: 1 }));

assertDataFields(own, { write: ['x'] }); // passes
assertDataFields(inherited, { write: ['x'] }); // throws TypeError
```

Both objects read as `x === 1`. Only the first owns a writable field. Writing to the second would require creating a field on a nonextensible object.

## What carries over

The helper checks the current descriptor at runtime. VerifyScript has no general proof of prototype lookup or proxy behavior.
