---
title: Verifying PixiJS with VerifyScript
sidebar_label: PixiJS
---

# Verifying PixiJS with VerifyScript

[PixiJS](https://github.com/pixijs/pixijs) is a 2D rendering library for the web. It uses shapes such as rectangles to describe the space objects occupy and to test whether they overlap.

We added JSDoc contracts and verified **99 of 2,763 functions and methods**. A zero-width rectangle could contain another rectangle.

## How it was integrated

We checked [the study branch](https://github.com/bhouston/pixijs/tree/rattlescript-contracts) with `.configs/tsconfig.build.json`. The fork adds contracts and number types and corrects types in four places. Run the following from the branch root.

```sh
npm ci
npm run verify
```

## What the contracts cover

The branch verifies 94 functions and methods, including geometry helpers. The [five additional study contracts](https://github.com/bhouston/verifyscript/blob/main/studies/projects/pixijs.patch) bring the total to 99 without changing their implementations. For example, `removeUrlParams` must remove both `?` and `#` and preserve any URL containing neither.

PixiJS compiles without `strictNullChecks`. The fork corrects four places that failed under stricter null checks.

- `Bounds._rectangle`, `Transform.observer` and `UboBatch.data` can be empty, but their types did not say so. `UboBatch` also got two guards, which throw where the code throws today.
- `Pool.clear` looks only whether the first object has a `destroy` method and then calls it on every object. If a class gives `destroy` only to some of its objects, this throws and the pool is not cleared. The fork calls `destroy?.()`.

## Bugs found

### An empty rectangle contains another rectangle

The [documentation for `containsRect`](https://github.com/pixijs/pixijs/blob/faa85b9db4656c4cfcca7ad21a2d0049b18ff85b/src/maths/shapes/Rectangle.ts#L786) says that a rectangle with zero area cannot contain anything. The fork states this as a contract on the method.

```ts
/** @ensures empty: implies(this.width <= 0 || this.height <= 0, !result) */
```

```js
import { Rectangle } from 'pixi.js';

const outer = new Rectangle(1, 0, 0, 10);
const inner = new Rectangle(1, 1, Number.EPSILON / 2, 2);
outer.isEmpty(); // true
outer.containsRect(inner); // false

await import('pixi.js/math-extras');
outer.containsRect(inner); // true
```

The [replacement method](https://github.com/pixijs/pixijs/blob/faa85b9db4656c4cfcca7ad21a2d0049b18ff85b/src/math-extras/rectangleExtras.ts#L5-L12) compares edges without first checking whether the outer rectangle is empty. The inner rectangle has a positive width, but `1 + Number.EPSILON / 2` rounds to 1. Both right edges therefore compare equal. The original method checks the outer dimensions first and correctly returns `false`.

## Limits to further coverage

The fork also moves the compilation of generated code into a separate package. The check still rejects `Rectangle.containsRect`, which the optional `math-extras` module replaces. See [the breakdown of overridden methods and imports](https://github.com/bhouston/verifyscript/issues/813).
