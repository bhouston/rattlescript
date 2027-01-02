---
title: Formal Verification of chroma.js
sidebar_label: chroma.js
---

# Formal Verification of chroma.js

[chroma.js](https://github.com/gka/chroma.js) converts, mixes and scales colors. We verified contracts on **62 of 294 functions and methods** and found that mixing two ordinary colors in `hsv` or `hcg` can throw an error.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 62 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                62 |                 4 |              1 |    43 |        14 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/chroma.js.git
cd chroma.js
pnpm install --frozen-lockfile
pnpm verify
```

The batch review reproduced all 62 contract proofs.

## Example contract

[`hsvToRgb`](https://github.com/bhouston/chroma.js/blob/verifyscript-contracts/src/io/hsv/hsv2rgb.js) names the brightest and the darkest channel in each of the six sectors of the color wheel. The brightest one is the value of the color. These are two of its six clauses:

```js
/**
 * @requires 0 <= h && h < 360 && 0 <= s && s <= 1 && 0 <= v && v <= 1
 * @ensures sector0: implies(Math.floor(h / 60) === 0, result.length === 3 && Object.is(result[0], v * 255) && Object.is(result[2], v * 255 * (1 - s)))
 * @ensures sector1: implies(Math.floor(h / 60) === 1, result.length === 3 && Object.is(result[1], v * 255) && Object.is(result[2], v * 255 * (1 - s)))
 */
```

## Bugs found

| Bug                                                                                                                                                             | Affected                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Mixing two colors through red throws an error.** `chroma.mix('#ff8000', '#ff0080', 0.5, 'hsv')` throws `invalid rgb color`. The expected result is `#ff0000`. | `mix`, `Color.mix`, `scale`, `hsv`, `hcg` |
| **The grayness of a color can be more than 1.** `chroma('#ff1919').hcg()` ends with 1.0000000000000002. The documented range is 0 to 1.                         | `Color.hcg`                               |

### Mixing two colors through red throws an error

**The contract.** The documentation gives hues from 0 to 360 degrees. The converters from `hsv` and `hcg` first move the hue into that range, so [`wrapHue`](https://github.com/bhouston/chroma.js/blob/verifyscript-contracts/src/utils/index.js) promises a result of at least 0 and less than 360.

**The error.** VerifyScript shows a tiny negative hue, for which the result is 360. The hue plus 360 rounds to 360. Both converters choose one of six sectors by the hue, and 360 belongs to none of them. The channels stay `undefined`.

Ordinary colors reach this case. The hues of the two colors below lie 30.1 degrees on either side of red, and rounding puts their middle just below 0.

```js
chroma.mix('#ff8000', '#ff0080', 0.5, 'hsl').hex(); // '#ff0000'
chroma.mix('#ff8000', '#ff0080', 0.5, 'hsv').hex(); // Error: invalid rgb color
chroma.mix('#ff8000', '#ff0080', 0.5, 'hcg').hex(); // Error: invalid rgb color
chroma.scale(['#ff8000', '#ff0080']).mode('hsv').colors(3); // Error: invalid rgb color
chroma.hsv(-1e-14, 1, 1).hex(); // '#000000'
```

**The correct behavior.** All of these colors are red, `#ff0000`, as they are with `hsl` and `hsi`.

### The grayness of a color can be more than 1

**The contract.** The documentation of `color.hcg` says that chroma and grayness are within `0..1`.

**The error.** VerifyScript refutes the upper bound for red 255 and green and blue 25. The grayness is the smallest channel divided by 1 minus the chroma, and both are rounded. The error is in the last digit, so it matters only to code that checks the range.

```js
chroma('#ff1919').hcg(); // [0, 0.9019607843137255, 1.0000000000000002]
```

**The correct behavior.** The grayness is 1.

## Suspected bugs

| Suspected bug                                                                                                                                                                           | Affected                 | Why we are not sure                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hues of more than one turn give black or a wrong color.** `chroma.hsv(780, 1, 1)` and `chroma.hsl(780, 1, 0.5)` are black, and `chroma.hsl(-420, 1, 0.5)` is red in place of magenta. | `hsl`, `hsv`, `hcg`      | The documentation gives hues from 0 to 360. But `hsi` and CSS colors accept any number of turns, and an [open pull request](https://github.com/gka/chroma.js/pull/468) proposes the same for these three. |
| **Channels of `gl` are mixed up.** `chroma('#ff8000').get('gl.g')` returns 1, which is the red channel. `set('gl.g', 0)` changes red, and `gl.r` is an unknown channel.                 | `Color.get`, `Color.set` | The documentation lists red, green and blue as the channels of `gl`, but does not show them with `get` and `set`.                                                                                         |

## Why coverage stops here

Most public functions accept their arguments in several forms, such as three numbers, an array or an object. They take a rest parameter and pass it to a shared function that sorts out the form. With `--isolated`, VerifyScript cannot pass an array to an imported function, or check a function that has a rest parameter and calls an imported one. Support for both would extend coverage the most. The other large groups are closures, such as the one behind `chroma.scale`, and methods that the project adds to `Color.prototype`. The branch moves the calculations out of all three into functions with typed parameters.

The table lists all 232 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                | Functions | Example            | Issue                                                                                                                        |
| ----------------------------------------------------------------------------------------- | --------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Rest parameters together with calls of imported functions                                 | 65        | `rgb2hsl`          | [#1701](https://github.com/bhouston/verifyscript/issues/1701), [#1671](https://github.com/bhouston/verifyscript/issues/1671) |
| Closures that share variables, and the callbacks inside them                              | 58        | `scale`            | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                  |
| Methods assigned to a prototype                                                           | 35        | `Color.luminance`  | [On purpose](../supported/older-javascript.md#methods-on-a-prototype)                                                        |
| `Color` objects, whose constructor has a rest parameter and whose methods are added later | 30        | `average`          | [#1702](https://github.com/bhouston/verifyscript/issues/1702)                                                                |
| Type checks at run time, and values without one type                                      | 19        | `limits`           |                                                                                                                              |
| Arrays of arrays, and arrays that a variable replaces                                     | 18        | `multiplyMatrices` | [#1716](https://github.com/bhouston/verifyscript/issues/1716), [#1708](https://github.com/bhouston/verifyscript/issues/1708) |
| Module variables and objects that change, and a `Proxy`                                   | 7         | `setLabWhitePoint` | [#1719](https://github.com/bhouston/verifyscript/issues/1719)                                                                |

Floating-point arithmetic also limits what the contracts say. The solver often cannot decide that a product or a weighted sum of numbers from 0 to 1 stays in that range ([#1643](https://github.com/bhouston/verifyscript/issues/1643)). Calculations that depend on such a bound have no contract, such as the square root in the `lrgb` mode, the Bézier curves and the search for a color temperature.

Other limitations made us rewrite code or drop a claim:

- Isolated functions cannot call an imported default export ([#1673](https://github.com/bhouston/verifyscript/issues/1673)), an imported function with `@trusted` ([#1700](https://github.com/bhouston/verifyscript/issues/1700)) or an imported helper with a named clause ([#1679](https://github.com/bhouston/verifyscript/issues/1679)), and cannot return a tuple ([#1703](https://github.com/bhouston/verifyscript/issues/1703)).
- Destructuring is refused for functions and constants of `Math` ([#1705](https://github.com/bhouston/verifyscript/issues/1705)), for the array that a function returns ([#1706](https://github.com/bhouston/verifyscript/issues/1706)) and for exchanging two variables ([#1707](https://github.com/bhouston/verifyscript/issues/1707)).
- Nested constants ([#1704](https://github.com/bhouston/verifyscript/issues/1704)), a contract on an exported arrow function without a name ([#1717](https://github.com/bhouston/verifyscript/issues/1717)), a loop that counts up or down ([#1709](https://github.com/bhouston/verifyscript/issues/1709)) and an old `// @requires` note ([#1718](https://github.com/bhouston/verifyscript/issues/1718)) are refused.
- Correct claims about `Math.floor` of a product ([#1710](https://github.com/bhouston/verifyscript/issues/1710)), `Math.pow` of 1 ([#1646](https://github.com/bhouston/verifyscript/issues/1646)) and `parseInt` with base 16 ([#1711](https://github.com/bhouston/verifyscript/issues/1711)) fail with a model that cannot happen. Claims about `Math.cos` ([#1713](https://github.com/bhouston/verifyscript/issues/1713)), rounded array indexes ([#1714](https://github.com/bhouston/verifyscript/issues/1714)) and the ends of a curve ([#1715](https://github.com/bhouston/verifyscript/issues/1715)) stay undecided.

## Scope

We went through every function in `src`. Where functions share a form that VerifyScript rejects, we tried that form on a small example and not on each of them. The contracts cover the calculations behind the color conversions, hues and their distance, blend modes, contrast, luminance, color classes and the reading of CSS numbers.

Most verified functions are calculations that the branch moves out of a larger function. The public functions call them. The 2,841 tests of the project pass before and after these changes.

Many contracts state part of the behavior, such as the result for black and white, the sign or the value of one channel, and not the full formula. They assume inputs in the documented ranges. The contract of `wrapHue` leaves out negative hues above `-1e-13` and hues of more than one turn, because of the bugs above.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53259913938) verified 62 contracts in each of five runs on the same inputs. Modular checking split the work into separate batches. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
