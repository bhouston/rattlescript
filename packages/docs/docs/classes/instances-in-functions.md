---
title: 'Instances of a class in functions'
sidebar_label: 'Instances in functions'
---

# Instances of a class in functions

This page shows how a checked function reads the fields of an instance of a class, and lists the fields and classes that it cannot read. A function can also change an instance of a class that has only public fields.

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

The function reads the value that a field has when it is called. A call from checked code has to prove the range of each field, such as `level: uint8`. Two parameters can be the same instance.

- **What can be read.** The fields of base classes, a class as the type of a field or of the elements of an array, and object patterns such as `{ width }: View` work too.
- **Field declarations.** In JavaScript, an assignment to `this` in the constructor declares a field. A field without a declared type can be read if TypeScript infers `number`, `bigint`, `boolean` or `string` for it. A field with [an array](../vts/records.md#read-an-array-in-a-field) needs a declared type.
- **Files.** VerifyScript [reports a class](../supported/files.md#code-that-is-not-checked) with methods or accessors but without contracts in a file that it checks. `import type` does not add the file of the class to the check.
- **Declaration files.** A class of a declaration file is trusted to have the fields that it declares, unless it writes `get width()`.

**Limits.** A field has to be plain data in every object of the class. These are errors where a function reads them, and other functions can still read the rest:

- **Getters, setters, methods and `accessor` fields,** and a field with a decorator, because reading it can run code. Pass the value of `view.pixels` as a parameter of its own.
- **A field that a new object may not have,** such as `width!: number`, `declare width: number`, `width: number = undefined!`, or one that the constructor deletes or only assigns in an `if`. Give it an initializer, assign it in the constructor outside of `if`, or add `undefined` to its type.
- **A field that a subclass or base class replaces** with an accessor or a method, or that a subclass declares again without a value. An abstract field and one that a built-in base class has too, such as `message` in a subclass of `Error`, count here.
- **[Parameter properties](../unsupported.md#parameter-properties).** Declare the field, and assign it in the constructor.

A class is rejected as a whole if its constructor returns a value (other than [an instance that it got](rules.md#typescript-and-class-syntax)), if it has a decorator, type arguments or a second declaration, or if its base class cannot be told, as for `extends mixin(Base)`. Functions cannot create an instance, return one or call its methods. With `--isolated`, a function with a class parameter follows [other rules](isolated.md#check-a-function-with-a-class-argument).

## Change an instance in a function

A function can write to the fields of an instance, as to those of an [object of an interface](../vts/records.md#change-a-record), if the class only holds data:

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

Such a class has public fields and maybe a constructor. It has no method, accessor, private field, type parameter or `@invariant`, extends no class, and no other class of the program extends it. An instance of any other class is changed only by its methods, because a write from outside could break what they rely on. A function cannot change a field with a narrower numeric type, such as `uint8`, in an instance of any class.
