---
title: Formal Verification of PixiJS
sidebar_label: PixiJS
---

# Formal Verification of PixiJS

[PixiJS](https://github.com/pixijs/pixijs) is a 2D rendering library for the web. A matrix multiplied by itself can give the wrong result, and a dot in a query string can make the resolver choose the wrong asset format.

The study tracks previously successful contract checks for **106 of 3,571 functions and methods**. The regular check confirms **30** of those contracts. The other 76 remain in the inventory and appear under **Missing** below.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) for the 106 tracked functions and methods

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   22 |                 8 |                 9 |              3 |    14 |         4 |      76 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/pixijs.git
cd pixijs
npm ci --ignore-scripts
NODE_OPTIONS=--max-old-space-size=4096 npm run verify -- check --review
```

The command exits with 77 diagnostics. The successful checks remain individually identifiable in the report. The [production inventory](https://github.com/bhouston/verifyscript/blob/main/studies/expansion/projects.json) counts functions and methods in `src`, including callbacks and private helpers. It excludes constructors, tests and declarations without a body.

On Node 26, run `node verifyscript.test.mjs` to check selected properties with 5,000 generated inputs each. These tests are separate from the proof count.

## Example contract

[`isNewlineCharacter`](https://github.com/bhouston/pixijs/blob/verifyscript-contracts/src/scene/text/utils/isNewlineCharacter.ts) recognizes a carriage return, a line feed and the pair CRLF. The proof rules out every other two-character string. It leaves the classification of other single characters open.

```ts
/**
 * @ensures implies(result, char.length === 1 || char.length === 2)
 * @ensures implies(result && char.length === 2, char === "\r\n")
 * @ensures implies(char === "\r\n" || char === "\n" || char === "\r", result)
 */
```

## Bugs found

| Bug                                                                                                                                   | Affected                                  |
| ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **A matrix multiplied by itself is wrong.** The method overwrites the input that it is still reading.                                 | `Matrix.append`, `Matrix.prepend`         |
| **A dot in a query string changes the asset format.** The resolver can then load a less preferred file.                               | `Resolver.resolve`, `Resolver.resolveUrl` |
| **An empty rectangle contains another one.** This happens after `math-extras` is imported, when the inner width vanishes in rounding. | `Rectangle.containsRect`                  |
| **Clearing a pool of mixed objects throws.** Only the first object is checked for a `destroy` method.                                 | `Pool.clear`                              |
| **Valid bounds are reported as invalid.** Near `1e308` the sum of the coordinates overflows.                                          | `Bounds.isValid`                          |

### Multiplying a matrix by itself gives a wrong matrix

**The contract.** The contracts on [`append` and `prepend`](https://github.com/bhouston/pixijs/blob/verifyscript-contracts/src/maths/matrix/Matrix.ts) hold only with the precondition `matrix !== this`. The documentation makes no such exception.

**The error.** `append` stores each new value in the matrix while it still needs the old one.

```js
import { Matrix } from 'pixi.js';

const m = new Matrix(1, 2, 3, 4, 5, 6);
m.clone().append(m); // 7, 10, 15, 22, 28, 40
m.append(m); // 7, 22, 15, 46, 28, 86
```

**The correct behavior.** Both calls give the first result. `appendFrom(m, m)` already does.

### An empty rectangle contains another rectangle

**The contract.** The [documentation for `containsRect`](https://github.com/pixijs/pixijs/blob/dev/src/maths/shapes/Rectangle.ts) says that a rectangle with zero area cannot contain anything. The fork states this as a contract on the method.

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

The [replacement method](https://github.com/pixijs/pixijs/blob/dev/src/math-extras/rectangleExtras.ts) compares edges without first checking whether the outer rectangle is empty. The inner rectangle has a positive width, but `1 + Number.EPSILON / 2` rounds to 1, so both right edges compare equal.

**The correct behavior.** The original method checks the outer dimensions first and returns `false`.

### A dot in a query string changes the asset format

**The contract.** The [resolver tests](https://github.com/bhouston/pixijs/blob/verifyscript-contracts/src/assets/resolver/__tests__/Resolver.test.ts) expect the file extension to survive a query string or fragment. We checked an excerpt of `getUrlExtension` under this temporary contract, with non-null assertions on the results of `pop` and `shift`. VerifyScript gave the result `"2"`.

```ts
/**
 * @requires url === 'https://example.com/bunny.webp?v=1.2'
 * @ensures result === 'webp'
 */
```

**The error.** The [format lookup](https://github.com/bhouston/pixijs/blob/verifyscript-contracts/src/assets/resolver/Resolver.ts) first splits the entire URL at dots. It discards the query and fragment only from the last piece. The unchanged resolver gives the same result in Node.

```ts
import { Resolver } from './src/assets/resolver/Resolver';

const resolver = new Resolver();
resolver.add({ alias: 'bunny', src: 'https://example.com/bunny.webp?v=1.2' });
resolver.resolve('bunny').format; // "2"
```

The wrong format also affects which file is loaded. With `webp` preferred over `png`, the resolver picks `b.png` over `b.webp?v=1.2`, but picks `b.webp?v=12` as it should.

A fragment of `#frame.3` gives `"3"`. A query of `?abc=123` gives `"webp"`.

**The correct behavior.** The format is `"webp"`. Removing the query and fragment before looking for the final dot would keep both suffixes out of the format.

## How it was integrated

[The study branch](https://github.com/bhouston/pixijs/tree/verifyscript-contracts) adds contracts and number types, adjusts four types and moves the compilation of generated code into a separate package. The check uses `.configs/tsconfig.build.json`.

For finite point and corner coordinates, `isCornerWithinStroke` accepts a point exactly when its distance from the corner lies between `radius - strokeWidthInner` and `radius + strokeWidthOuter`, including both boundaries.

The [text splitter](https://github.com/bhouston/pixijs/blob/verifyscript-contracts/src/scene/text/utils/canvasTextSplit.ts) imports its newline predicate from a separate module. The predicate needs no renderer or browser environment. Keeping its body independent lets the checker prove it without loading the text renderer’s dependency graph.

The canvas pool contract checks how `bucketKey` combines the width and height. It shifts the width left by 17 bits and the height by 2 bits, adds them, and must give zero for a zero-by-zero canvas. This establishes the encoding formula. It makes no claim that every pair of dimensions has a distinct key.

The contracts cover, among others, color conversion, shader and draw-state keys, markup detection, and exact equality and both sides of the tolerance threshold in `floatEqual`. For example, changing the red-channel shift from 16 to 17 bits breaks the 24-bit bound on `bgr2rgb`.

PixiJS compiles without `strictNullChecks`. The fork corrects four places that failed under stricter null checks.

- `Bounds._rectangle`, `Transform.observer` and `UboBatch.data` can be empty, but their types did not say so. `UboBatch` also got two guards, which throw where the code throws today.
- `Pool.clear` looks only whether the first object has a `destroy` method and then calls it on every object. If a class gives `destroy` only to some of its objects, this throws and the pool is not cleared. The fork calls `destroy?.()`.

## Why coverage stops here

The check reports 76 field-write diagnostics. Some attribute a write on one object to a field of an unrelated object ([#3108](https://github.com/bhouston/verifyscript/issues/3108)). The remaining diagnostic concerns replacement of `Rectangle.containsRect` by a plugin.

The regular check leaves 3,541 functions and methods without a proof, including the 76 missing results. The table gives examples of obstacles to wider coverage. A function can encounter more than one.

| Limitation                                                                                                                                           | Example                        | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A type error that only `strictNullChecks` reports, in the function, in its class or in a class or type that it uses                                  | `Graphics.clear`               | [by design](../tsconfig.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Methods and fields that other code replaces, defines as an accessor or gives to an object literal, also in a class that the method uses              | `ColorMatrixFilter.brightness` | [by design](../verification.md#changes-to-built-ins-prototypes-and-methods)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Methods with an optional or generic object as a parameter, methods of classes with maps or arrays of objects, and constants or instances in a method | `Matrix.apply`                 | [#2281](https://github.com/bhouston/verifyscript/issues/2281), [#2304](https://github.com/bhouston/verifyscript/issues/2304), [#2605](https://github.com/bhouston/verifyscript/issues/2605), [#2610](https://github.com/bhouston/verifyscript/issues/2610), [#2611](https://github.com/bhouston/verifyscript/issues/2611), [#2614](https://github.com/bhouston/verifyscript/issues/2614), [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2687](https://github.com/bhouston/verifyscript/issues/2687), [#2688](https://github.com/bhouston/verifyscript/issues/2688) |
| Functions that change an array, a tuple or an instance of a class in a way that is not supported                                                     | `removeItems`                  | [#1628](https://github.com/bhouston/verifyscript/issues/1628), [#2360](https://github.com/bhouston/verifyscript/issues/2360), [#2410](https://github.com/bhouston/verifyscript/issues/2410), [#2411](https://github.com/bhouston/verifyscript/issues/2411), [#2682](https://github.com/bhouston/verifyscript/issues/2682), [#2683](https://github.com/bhouston/verifyscript/issues/2683), [#2684](https://github.com/bhouston/verifyscript/issues/2684)                                                                                                                               |
| Module variables that change, and tables, sets and caches of a module with unknown contents                                                          | `isNewline`                    | [#2362](https://github.com/bhouston/verifyscript/issues/2362), [#2541](https://github.com/bhouston/verifyscript/issues/2541), [#2553](https://github.com/bhouston/verifyscript/issues/2553), [#2623](https://github.com/bhouston/verifyscript/issues/2623), [#2685](https://github.com/bhouston/verifyscript/issues/2685), [#2686](https://github.com/bhouston/verifyscript/issues/2686)                                                                                                                                                                                              |
| Regular expressions with groups or lookahead, the parts of a match, and a fraction in a text                                                         | `Point.toString`               | [#2426](https://github.com/bhouston/verifyscript/issues/2426), [#2432](https://github.com/bhouston/verifyscript/issues/2432), [#2433](https://github.com/bhouston/verifyscript/issues/2433), [#2564](https://github.com/bhouston/verifyscript/issues/2564)                                                                                                                                                                                                                                                                                                                            |
| Dictionaries, values of the type `any`, unions with arrays, and results without a written type                                                       | `checkDataUrl`                 | [#2434](https://github.com/bhouston/verifyscript/issues/2434), [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2642](https://github.com/bhouston/verifyscript/issues/2642), [#2643](https://github.com/bhouston/verifyscript/issues/2643), [#2651](https://github.com/bhouston/verifyscript/issues/2651), [#2678](https://github.com/bhouston/verifyscript/issues/2678), [#2679](https://github.com/bhouston/verifyscript/issues/2679), [#2680](https://github.com/bhouston/verifyscript/issues/2680)                                                                |
| Calls of a function that is not verified for one of the other reasons                                                                                | `multiplyColors`               | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| DOM, WebGL and WebGPU objects, workers, and typed arrays as elements or results                                                                      | `parseSVGFloatAttribute`       | [#2140](https://github.com/bhouston/verifyscript/issues/2140), [#2451](https://github.com/bhouston/verifyscript/issues/2451), [#2661](https://github.com/bhouston/verifyscript/issues/2661), [#2689](https://github.com/bhouston/verifyscript/issues/2689)                                                                                                                                                                                                                                                                                                                            |
| Loops that change two variables, lists without an element type, array patterns, and defaults that read a global object                               | `reversePoints`                | [#2531](https://github.com/bhouston/verifyscript/issues/2531), [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2681](https://github.com/bhouston/verifyscript/issues/2681)                                                                                                                                                                                                                                                                                                                                                                                           |
| Enums, `for...in` and the `Array` constructor                                                                                                        | `mapJoin`                      | By design for [enums](../unsupported.md#enums), [`for...in`](../supported/older-javascript.md#for-in) and [arrays with holes](../supported/older-javascript.md#arrays-with-holes)                                                                                                                                                                                                                                                                                                                                                                                                     |
| A function as a parameter, and calls of a method, `new` or `instanceof` with a class of the project                                                  | `getCharacterGroups`           | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2495](https://github.com/bhouston/verifyscript/issues/2495), [#2594](https://github.com/bhouston/verifyscript/issues/2594), [#2635](https://github.com/bhouston/verifyscript/issues/2635)                                                                                                                                                                                                                                                                                                                              |
| Asynchronous functions with an object as the result, and functions that return a promise                                                             | `loadImageBitmap`              | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2600](https://github.com/bhouston/verifyscript/issues/2600)                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Arithmetic on whole numbers and text searches that the solver leaves undecided                                                                       | `isConvex`                     | [#2690](https://github.com/bhouston/verifyscript/issues/2690)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

The study does not count `Rectangle.containsRect` as verified. The optional `math-extras` module replaces it at run time, and a proof about the original body would say nothing about the replacement. See [changes to methods at run time](../unsupported.md#changing-built-ins-prototypes-and-methods-at-run-time).

In a project that loads the types of Node.js, a parameter of the type `string | string[]` is refused ([#2678](https://github.com/bhouston/verifyscript/issues/2678)), which stops `checkDataUrl`. The same function verifies without these types.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258158011) verified 29 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 21 core proofs conditional. The trial predates the separate newline helper. The study branch proves that helper without losing any of the 29 proofs reproduced in the trial. See [how to interpret these checks](index.md#comparing-check-settings).
