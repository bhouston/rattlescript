---
title: Verifying PixiJS with VerifyScript
sidebar_label: PixiJS
---

# Verifying PixiJS with VerifyScript

[PixiJS](https://github.com/pixijs/pixijs) is a 2D rendering library for the web that uses shapes such as rectangles to describe the space objects occupy. We verified contracts on **105 of 2,763 functions and methods** and found that a zero-width rectangle can contain another rectangle and that a dot in a query string can change the detected asset format.

## Bugs found

### An empty rectangle contains another rectangle

**The contract.** The [documentation for `containsRect`](https://github.com/pixijs/pixijs/blob/faa85b9db4656c4cfcca7ad21a2d0049b18ff85b/src/maths/shapes/Rectangle.ts#L786) says that a rectangle with zero area cannot contain anything. The fork states this as a contract on the method.

```ts
/** @ensures empty: implies(this.width <= 0 || this.height <= 0, !result) */
```

**The error.** After `math-extras` is imported, an empty rectangle contains another one.

```js
import { Rectangle } from 'pixi.js';

const outer = new Rectangle(1, 0, 0, 10);
const inner = new Rectangle(1, 1, Number.EPSILON / 2, 2);
outer.isEmpty(); // true
outer.containsRect(inner); // false

await import('pixi.js/math-extras');
outer.containsRect(inner); // true
```

The [replacement method](https://github.com/pixijs/pixijs/blob/faa85b9db4656c4cfcca7ad21a2d0049b18ff85b/src/math-extras/rectangleExtras.ts#L5-L12) compares edges without first checking whether the outer rectangle is empty. The inner rectangle has a positive width, but `1 + Number.EPSILON / 2` rounds to 1, so both right edges compare equal.

**The correct behavior.** The original method checks the outer dimensions first and returns `false`.

### A dot in a query string changes the asset format

**The contract.** The [resolver tests](https://github.com/bhouston/pixijs/blob/509912c9e6c0d426cb2ee24bb4c2655d8fde7fee/src/assets/resolver/__tests__/Resolver.test.ts#L884-L889) expect the file extension to survive a query string or fragment. We checked an excerpt of `getUrlExtension` under this temporary contract, with non-null assertions on the results of `pop` and `shift`. VerifyScript gave the result `"2"`.

```ts
/**
 * @requires url === 'https://example.com/bunny.webp?v=1.2'
 * @ensures result === 'webp'
 */
```

**The error.** The [format lookup](https://github.com/bhouston/pixijs/blob/509912c9e6c0d426cb2ee24bb4c2655d8fde7fee/src/assets/resolver/Resolver.ts#L864-L883) first splits the entire URL at dots. It discards the query and fragment only from the last piece. The unchanged resolver gives the same result in Node.

```ts
import { Resolver } from './src/assets/resolver/Resolver';

const resolver = new Resolver();
resolver.add({ alias: 'bunny', src: 'https://example.com/bunny.webp?v=1.2' });
resolver.resolve('bunny').format; // "2"
```

A fragment of `#frame.3` gives `"3"`. A query of `?abc=123` gives `"webp"`.

**The correct behavior.** The format is `"webp"`. Removing the query and fragment before looking for the final dot would keep both suffixes out of the format.

## How it was integrated

[The study branch](https://github.com/bhouston/pixijs/tree/rattlescript-contracts) adds contracts and number types, corrects types in four places and moves the compilation of generated code into a separate package. The [additional study contracts](https://github.com/bhouston/verifyscript/tree/main/studies/expansion/pixijs) live in VerifyScript. They add comments to [the study fork](https://github.com/bhouston/pixijs/tree/b7ab80e08d4137ff64292134b13bb4f835769ed6) without changing its implementation. The check uses `.configs/tsconfig.build.json` and exits with one diagnostic because `math-extras` can replace `Rectangle.containsRect`.

For finite point and corner coordinates, `isCornerWithinStroke` accepts a point exactly when its distance from the corner lies between `radius - strokeWidthInner` and `radius + strokeWidthOuter`, including both boundaries.

The canvas pool contract checks how `bucketKey` combines the width and height. It shifts the width left by 17 bits and the height by 2 bits, adds them, and must give zero for a zero-by-zero canvas. This establishes the encoding formula. It makes no claim that every pair of dimensions has a distinct key.

The contracts cover, among others, color conversion, shader and draw-state keys, markup detection, and exact equality and both sides of the tolerance threshold in `floatEqual`. For example, changing the red-channel shift from 16 to 17 bits breaks the 24-bit bound on `bgr2rgb`.

The denominator counts top-level functions and arrow functions, class methods, getters and setters in `src`. It excludes constructors, test files and declarations without a body.

PixiJS compiles without `strictNullChecks`. The fork corrects four places that failed under stricter null checks.

- `Bounds._rectangle`, `Transform.observer` and `UboBatch.data` can be empty, but their types did not say so. `UboBatch` also got two guards, which throw where the code throws today.
- `Pool.clear` looks only whether the first object has a `destroy` method and then calls it on every object. If a class gives `destroy` only to some of its objects, this throws and the pool is not cleared. The fork calls `destroy?.()`.

## Run it yourself

The following commands check the fork alone. The study count includes the additional contracts applied to the fork and checked with VerifyScript from this repository.

```sh
npm ci
npm run verify
```

## Limits to further coverage

The optional `math-extras` module can [replace `Rectangle.containsRect` at runtime](https://github.com/bhouston/verifyscript/issues/813). A proof about the original body would say nothing about the replacement. See [changes to methods at runtime](../unsupported.md#changing-built-ins-prototypes-and-methods-at-run-time).

Checking text and graphics helpers together with the project exposes similar concerns about replacements of `scale` and `destroy`. In the GPU bind group code, `mixLow` and `mixHigh` use `Math.imul` with floating-point arguments, which the checker cannot model. In `multiplyHexColors`, the solver reached its resource limit while checking integer arithmetic on the color channels.
