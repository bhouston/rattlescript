# VerifyScript and JaVerT

When a method copies a coordinate, checking the value it assigns answers only half the question. Will JavaScript allow the assignment? [JaVerT’s 2018 verification toolchain](https://gillianplatform.github.io/publications/javert.html) gives developers a way to express why a property write succeeds. VerifyScript now provides [assertDataFields](../../packages/core/src/annotations.ts) to check a sufficient condition for ordinary objects in library tests.

## Two identical reads, two different writes

The vector fixture in [VerifyScript’s method tests](../../tests/methods.test.ts) uses `this.x = other.x`. Here is a strict-mode version of the operation that runs in Node.js.

```js
'use strict';

function copy(other) {
  this.x = other.x;
  return this;
}

const own = Object.preventExtensions({ x: 1 });
const inherited = Object.preventExtensions(Object.create({ x: 1 }));

copy.call(own, { x: 5 }); // own.x becomes 5
copy.call(inherited, { x: 5 }); // TypeError
```

Both receivers initially read as `x === 1`. Neither allows new properties. The first already owns a writable property. The second reads through its prototype, and assignment would have to create a property on the receiver. Even making the prototype’s property writable cannot fix this example. It already is writable.

[VerifyScript’s isolated mode](../../packages/docs/docs/classes.md#check-class-methods-in-isolation) assumes ordinary data properties and writable receiver fields. The second call violates those assumptions. A successful proof about the copied value therefore gives callers no assurance that this particular receiver is safe. Checking whether the two arguments refer to the same object would leave that question open, too. VerifyScript already [tracks aliases across writes](../../tests/alias.test.ts), including cases where several arguments refer to the receiver.

## What a richer object model costs

JaVerT uses separation logic to describe which parts of memory a proof needs. In the [paper’s object and prototype predicates](https://web.ist.utl.pt/jose.fragoso/papers/javert.pdf#page=8), a specification can record a property’s descriptor, including writability, and whether an object permits extensions. Its `Pi` predicate describes the search along a prototype chain, including missing properties before the match. These facts distinguish the two receivers before the assignment. This example illustrates what the logic can express. The authors’ [discussion of property writes](https://web.ist.utl.pt/jose.fragoso/papers/javert.pdf#page=26) covers specific cases, and we have not run this snippet through JaVerT.

That precision takes work. Developers must supply predicates describing the relevant objects and sometimes guide the verifier in expanding or rebuilding them. The [original tool targets ES5 strict mode](https://vtss.doc.ic.ac.uk/research/javascript.html). VerifyScript can check a modern class method in place, with a short postcondition such as `@ensures Object.is(this.x, old(other.x))`. For a library that controls construction of its vectors, documenting and testing a shared representation once could save that effort across many methods.

## Action items for VerifyScript

1. **Done** · **Clarify the receiver contract.** Document an own writable data property as a sufficient condition for this write on ordinary objects. Add a Node regression test covering both receivers above and an own read-only property. The [receiver tests](../../tests/data-fields.test.ts) exercise assignment on all three shapes.
2. **Done** · **Report which fields need write access.** Add opt-in metadata to isolated verification. Test that a wrapper calling `this.copy(other)` reports a write to `this.x` and a read of `other.x`, even when the arguments may alias. [Assumption reports](../../tests/assumptions.test.ts) now list ordinary data fields by object path. An absent `fields` entry means analysis was unavailable. The [Three.js regression](../../packages/three/scripts/check-three-regressions.ts) exercises `Vector2.copy` with a frozen source and an in-place copy.
3. **Done** · **Check those requirements in library tests.** Offer an optional helper for ordinary objects using `Object.getOwnPropertyDescriptor`. Accept the first receiver, flag the second as outside the supported shape, and reject accessors without invoking them. Keep proxies outside its guarantees. [assertDataFields](../../packages/core/src/annotations.ts) checks descriptors, and the [tests](../../tests/data-fields.test.ts) confirm that neither getter nor setter runs.
