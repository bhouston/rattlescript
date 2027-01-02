---
title: Formal Verification of PixiJS
sidebar_label: PixiJS
---

# Formal Verification of PixiJS

[PixiJS](https://github.com/pixijs/pixijs) is a 2D rendering library for the web. We used VerifyScript to formally check contracts on **106 functions and methods** and found **5 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/pixijs.git
cd pixijs
npm ci --ignore-scripts
npm run verify
```

## Example contract

[`isNewlineCharacter`](https://github.com/bhouston/pixijs/blob/verifyscript-case-study/src/scene/text/utils/isNewlineCharacter.ts) recognizes a carriage return, a line feed and the pair CRLF. The proof rules out every other two-character string. It leaves the classification of other single characters open.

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

**The contract.** The contracts on [`append` and `prepend`](https://github.com/bhouston/pixijs/blob/verifyscript-case-study/src/maths/matrix/Matrix.ts) hold only with the precondition `matrix !== this`. The documentation makes no such exception.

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

**The contract.** The [resolver tests](https://github.com/bhouston/pixijs/blob/verifyscript-case-study/src/assets/resolver/__tests__/Resolver.test.ts) expect the file extension to survive a query string or fragment. We checked an excerpt of `getUrlExtension` under this temporary contract, with non-null assertions on the results of `pop` and `shift`. VerifyScript gave the result `"2"`.

```ts
/**
 * @requires url === 'https://example.com/bunny.webp?v=1.2'
 * @ensures result === 'webp'
 */
```

**The error.** The [format lookup](https://github.com/bhouston/pixijs/blob/verifyscript-case-study/src/assets/resolver/Resolver.ts) first splits the entire URL at dots. It discards the query and fragment only from the last piece. The unchanged resolver gives the same result in Node.

```ts
import { Resolver } from './src/assets/resolver/Resolver';

const resolver = new Resolver();
resolver.add({ alias: 'bunny', src: 'https://example.com/bunny.webp?v=1.2' });
resolver.resolve('bunny').format; // "2"
```

The wrong format also affects which file is loaded. With `webp` preferred over `png`, the resolver picks `b.png` over `b.webp?v=1.2`, but picks `b.webp?v=12` as it should.

A fragment of `#frame.3` gives `"3"`. A query of `?abc=123` gives `"webp"`.

**The correct behavior.** The format is `"webp"`. Removing the query and fragment before looking for the final dot would keep both suffixes out of the format.

## Why coverage stops here

The command reports 29 verified declarations and 76 diagnostics. The type check at `Pool.clear` flags a call to a possibly missing `destroy` method. Testing the first object does not establish that the others implement it. The error also blocks checks of three pool getters.

Field-write diagnostics can attribute a change on one object to an unrelated object ([#3108](https://github.com/bhouston/verifyscript/issues/3108)). A plugin can also replace `Rectangle.containsRect`. A contract on the original method cannot describe an arbitrary replacement.
