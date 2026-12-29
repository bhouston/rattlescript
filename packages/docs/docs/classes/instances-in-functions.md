---
title: 'Instances of a class in functions'
sidebar_label: 'Instances in functions'
---

# Instances of a class in functions

A checked function can read the fields of an instance of a class, if each field is plain data. It cannot create an instance, return one or call its methods.

This page belongs to the guide to [class methods](../classes.md), which starts with a first example.

## Read an instance in a function

A checked function can take an instance of a class and read its fields, as it does for an [object of an interface](../rts/records.md#pass-a-record). The class does not need contracts. VerifyScript [reports a class](../supported/files.md#code-that-is-not-checked) with methods or accessors but without contracts in a file that it checks, and `import type` does not add the file of the class to the check:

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

The fields of base classes, a class as the type of a field or of the elements of an array, and object patterns such as `{ width }: View` work too. In JavaScript, an assignment to `this` in the constructor declares a field. A field without a declared type can be read if TypeScript infers `number`, `bigint`, `boolean` or `string` for it. A field with [an array](../rts/records.md#read-an-array-in-a-field) needs a declared type.

The function reads the value that a field has when it is called. No checked function changes an instance outside the methods of its class, so two parameters can be the same instance. A call from checked code has to prove the range of each field, such as `level: uint8`.

A field has to be plain data in every object of the class. These are errors where a function reads them, and other functions can still read the rest:

- **Getters, setters, methods and `accessor` fields,** and a field with a decorator, because reading it can run code. Pass the value of `view.pixels` as a parameter of its own.
- **A field that a new object may not have,** such as `width!: number`, `declare width: number`, `width: number = undefined!`, or one that the constructor deletes or only assigns in an `if`. Give it an initializer, assign it in the constructor outside of `if`, or add `undefined` to its type.
- **A field that a subclass or base class replaces** with an accessor or a method, or that a subclass declares again without a value. An abstract field and one that a built-in base class has too, such as `message` in a subclass of `Error`, count here.
- **[Parameter properties](../unsupported.md#parameter-properties).** Declare the field, and assign it in the constructor.

A class is rejected as a whole if its constructor returns a value, if it has a decorator, type arguments or a second declaration, or if its base class cannot be told, as for `extends mixin(Base)`. A class of a declaration file is trusted to have the fields that it declares, unless it writes `get width()`. Functions cannot create an instance, return one or call its methods, and `--isolated` does not read classes in the parameters of functions.
