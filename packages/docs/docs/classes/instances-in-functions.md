---
title: 'Instances of a class in functions'
sidebar_label: 'Instances in functions'
---

# Instances of a class in functions

A checked function can read the fields of a class instance. It can write to them if the class only holds data.

## Read an instance in a function

A checked function can take an instance of a class and read its fields, as it does for an [object of an interface](../vts/records.md#pass-a-record). The class does not need contracts.

```ts
// view.ts
export class View {
  readonly width: number;
  scale = 1;

  constructor(width: number) {
    this.width = width;
  }

  get pixels(): number {
    return this.width * this.scale;
  }
}

// layout.ts
import type { View } from './view.js';

/** @ensures Object.is(result, view.width * factor) */
export function scaled(view: View, factor: number): number {
  return view.width * factor;
}
```

Why use `Object.is` here? With `new View(0)` and `factor = Infinity`, the product is `NaN`. A postcondition using `===` would fail even though the function returns exactly that product. The same problem occurs when a function simply returns a numeric field.

```ts
export class Box {
  readonly value: number;

  constructor(value: number) {
    this.value = value;
  }
}

/** @ensures Object.is(result, box.value) */
export function read(box: Box): number {
  return box.value;
}
```

For `new Box(NaN)`, `Object.is` considers the two values equal. It also distinguishes `-0` from `+0`. If the contract requires strict equality, add a precondition such as `@requires !Number.isNaN(box.value)`.

The function reads the value that a field has when it is called. Two parameters can be the same instance. The fields of base classes and object patterns such as `{ width }: View` work too.

The object is assumed to be complete, so that its constructor has set each field. A class of a declaration file is trusted to have the fields that it declares.

**Limits.** A field has to be plain data in every object of the class. These are errors where a function reads them, and functions can still read the other fields:

- **Getters, setters and methods,** because reading one can run code. Pass the value of `view.pixels` as a parameter of its own.
- **A field that a new object may not have,** such as `width!: number` or one that the constructor only assigns in an `if`. Give it an initializer, assign it in the constructor outside of `if`, or add `undefined` to its type.
- **A field that a subclass or base class replaces** with an accessor or a method.
- **[Parameter properties](../unsupported.md#parameter-properties).** Declare the field, and assign it in the constructor.

Functions cannot create an instance, return one or call its methods. With `--isolated`, a function with a class parameter follows [other rules](isolated.md#check-a-function-with-a-class-argument).

## Change an instance in a function

A function can write to the fields of an instance, as to those of an [object of an interface](../vts/records.md#change-a-record), when its instance fields are public data.

```ts
// node.ts
export class GridNode {
  cost: number = 0;
  visited: boolean = false;
}

/** @ensures node.cost === 0 && !node.visited */
export function cleanNode(node: GridNode): void {
  node.cost = 0;
  node.visited = false;
}
```

Such a class can have a constructor. When the class also has public methods, use a function declaration with an explicit postcondition for the write. It has no accessor, private or protected member, type parameter or `@invariant`, and takes no part in inheritance. An instance of any other class is changed only by its methods, because a write from outside could break what they rely on. A function cannot change a field with a narrower numeric type, such as `uint8`.
