---
title: Verifying PixiJS with VerifyScript
sidebar_label: PixiJS
---

# Verifying PixiJS with VerifyScript

[PixiJS](https://github.com/pixijs/pixijs) is a 2D rendering library for the web. It uses shapes such as rectangles to describe the space objects occupy and to test whether they overlap.

We verified **103 of 2,763 functions and methods**. We found that a zero-width rectangle could contain another rectangle and that a dot in a query string could change the detected asset format.

## How it was integrated

We checked [the study branch](https://github.com/bhouston/pixijs/tree/rattlescript-contracts) with `.configs/tsconfig.build.json`. The fork adds contracts and number types and corrects types in four places. Run the following from the branch root.

```sh
npm ci
npm run verify
```

VerifyScript 0.0.20 reports 103 verified functions and methods and exits with one diagnostic because `math-extras` can replace `Rectangle.containsRect`. The [earlier fork revision](https://github.com/bhouston/pixijs/tree/509912c9e6c0d426cb2ee24bb4c2655d8fde7fee) verified 94 with the same diagnostic. The previous total of 99 included five contracts in a [separate patch](https://github.com/bhouston/verifyscript/blob/9d27becb/studies/projects/pixijs.patch). The fork now includes all five. [The first eight additions](https://github.com/bhouston/pixijs/pull/1) covered four of those helpers plus color conversion, shader and draw-state keys, and markup detection. [The ninth addition](https://github.com/bhouston/pixijs/pull/2) checks exact equality and both sides of the tolerance threshold in `floatEqual`. The new verifier handles the two side-effect imports in its file. The nine additions changed only comments in the library source.

The denominator counts top-level functions and arrow functions, class methods, getters and setters in `src`. It excludes constructors, test files and declarations without a body.

PixiJS compiles without `strictNullChecks`. The fork corrects four places that failed under stricter null checks.

- `Bounds._rectangle`, `Transform.observer` and `UboBatch.data` can be empty, but their types did not say so. `UboBatch` also got two guards, which throw where the code throws today.
- `Pool.clear` looks only whether the first object has a `destroy` method and then calls it on every object. If a class gives `destroy` only to some of its objects, this throws and the pool is not cleared. The fork calls `destroy?.()`.

## Checking the contracts

We made one deliberate implementation error in each of the nine newly checked functions in a temporary copy. Each produced a failed postcondition. For example, a change to the red-channel shift from 16 to 17 bits broke the 24-bit bound on `bgr2rgb`.

The regular check also verified [two methods that previously needed `--all`](https://github.com/bhouston/verifyscript/issues/923). Changing `UboBatch.clear` to leave `byteIndex` at 1 and `Transform.rotation` to return a constant zero broke both contracts.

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

### A dot in a query string changes the asset format

The [resolver tests](https://github.com/bhouston/pixijs/blob/509912c9e6c0d426cb2ee24bb4c2655d8fde7fee/src/assets/resolver/__tests__/Resolver.test.ts#L884-L889) expect the file extension to survive a query string or fragment. The [format lookup](https://github.com/bhouston/pixijs/blob/509912c9e6c0d426cb2ee24bb4c2655d8fde7fee/src/assets/resolver/Resolver.ts#L864-L883) first splits the entire URL at dots. It discards the query and fragment only from the last piece.

We checked an excerpt of `getUrlExtension` with non-null assertions on the results of `pop` and `shift`. Those calls always have a first or last item here because the separators are nonempty strings. VerifyScript gave the result `"2"` for this temporary contract.

```ts
/**
 * @requires url === 'https://example.com/bunny.webp?v=1.2'
 * @ensures result === 'webp'
 */
```

We reproduced the result in Node through the actual resolver, with no change to its implementation.

```ts
import { Resolver } from './src/assets/resolver/Resolver';

const resolver = new Resolver();
resolver.add({ alias: 'bunny', src: 'https://example.com/bunny.webp?v=1.2' });
resolver.resolve('bunny').format; // "2"
```

A fragment of `#frame.3` gives `"3"`. A query of `?abc=123` gives `"webp"`. Removing the query and fragment before looking for the final dot would keep both suffixes out of the format.

## Limits to further coverage

The fork also moves the compilation of generated code into a separate package. The check still rejects `Rectangle.containsRect`, which the optional `math-extras` module replaces. See [the breakdown of overridden methods and imports](https://github.com/bhouston/verifyscript/issues/813).
