---
title: Formal Verification of chroma.js
sidebar_label: chroma.js
---

# Formal Verification of chroma.js

[chroma.js](https://github.com/gka/chroma.js) converts, mixes and scales colors. We used VerifyScript to formally check contracts on **62 functions and methods** and found **2 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/chroma.js.git
cd chroma.js
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

[`hsvToRgb`](https://github.com/bhouston/chroma.js/blob/verifyscript-case-study/src/io/hsv/hsv2rgb.js) names the brightest and the darkest channel in each of the six sectors of the color wheel. The brightest one is the value of the color. These are two of its six clauses:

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

**The contract.** The documentation gives hues from 0 to 360 degrees. The converters from `hsv` and `hcg` first move the hue into that range, so [`wrapHue`](https://github.com/bhouston/chroma.js/blob/verifyscript-case-study/src/utils/index.js) promises a result of at least 0 and less than 360.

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

Public color functions accept numbers, arrays and objects. The arithmetic checks cover selected representations and special values such as black and white. A function such as `scale` also retains configuration across calls through a closure ([#491](https://github.com/bhouston/verifyscript/issues/491)). The `wrapHue` contract excludes negative hues above `-1e-13` and hues exceeding one turn.
