---
sidebar_label: JaVerT
---

# VerifyScript versus JaVerT

[JaVerT](https://gillianplatform.github.io/publications/javert.html) uses separation logic to reason about JavaScript objects. Its specifications can describe property descriptors, prototype lookup and whether an object permits new properties.

## Check a property write

### JaVerT

The [JaVerT paper](https://web.ist.utl.pt/jose.fragoso/papers/javert.pdf#page=9) uses `DataProp` to describe an own data property with all three descriptor flags set. For `target.x = source.x` on distinct objects, the relevant parts of the heap assertions look like this.

```text
Before   DataProp(target, "x", 1) * DataProp(source, "x", 7)
After    DataProp(target, "x", 7) * DataProp(source, "x", 7)
```

The `*` separates the two pieces of the heap. The first assertion gives the assignment a writable property to update. An inherited `x` would fail that precondition even if reading it returned 1.

### VerifyScript

For a method that assigns `this.x = other.x`, there are two questions.

1. **Which value gets written?** In VerifyScript, specify `@ensures Object.is(this.x, old(other.x))` and [check the method in isolation](../classes.md#check-class-methods-in-isolation). Use `--assumptions` to see which fields the proof expects to read or write.
2. **Can the receiver accept that write?** Use [`assertDataFields`](../classes/isolated.md#check-field-assumptions-in-library-tests) in a test on the actual object.

```js
import { assertDataFields } from '@verifyscript/core';

const own = Object.preventExtensions({ x: 1 });
const inherited = Object.preventExtensions(Object.create({ x: 1 }));

assertDataFields(own, { write: ['x'] }); // passes
assertDataFields(inherited, { write: ['x'] }); // throws TypeError
```

Both objects read as `x === 1`. Only the first owns a writable field. Writing to the second would require creating a field on a nonextensible object. The helper checks the current descriptor at runtime. VerifyScript has no general proof of prototype lookup or proxy behavior.
