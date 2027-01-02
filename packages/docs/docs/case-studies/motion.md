---
title: Formal Verification of Motion
sidebar_label: Motion
---

# Formal Verification of Motion

[Motion](https://github.com/motiondivision/motion), formerly Framer Motion, animates web pages, with springs, gestures, scroll effects and layout animations for React and plain JavaScript. We previously verified contracts on **115 of 2,447 functions and methods** and found that the easings `circIn` and `circOut` are swapped for `opacity` and other values that the browser animates, that a drop shadow with an `rgba()` color does not fade out, and that a repeated sequence with two elements plays the second one wrong.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 115 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   34 |                26 |                 2 |              6 |    50 |         2 |      55 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/motion.git
cd motion
yarn install --immutable
yarn verify
```

The batch review reproduced 60 of the 115 contract proofs and left 55 unmatched.

## Example contract

[`setAxisDelta`](https://github.com/bhouston/motion/blob/verifyscript-contracts/packages/motion-dom/src/projection/geometry/delta-calc.ts) calculates how to move and scale an element so that it covers its old place, which is the start of a layout animation. The contract says that the scale is never `NaN`, also for an element without a size, and that changes too small to see become no change.

```ts
/**
 * @ensures notANumber: !Number.isNaN(delta.scale)
 * @ensures scaleSnaps: delta.scale === 1 || delta.scale < 1 - 0.0001 || delta.scale > 1 + 0.0001
 * @ensures translateSnaps: delta.translate === 0 || Math.abs(delta.translate) > 0.01
 * @ensures keepsOrigin: Object.is(delta.origin, origin)
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                                                            | Affected                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| **`circIn` and `circOut` are swapped in browser animations.** Halfway through a fade from 0 to 1 with `circIn`, the opacity is 0.863. The easing function gives 0.134, and `x` follows it. With `circOut` the opacity is 0.135 and has to be 0.866.                                                                            | `animate`, `motion` components                         |
| **A drop shadow with an `rgba()` color does not animate to `none`.** The filter `drop-shadow(0 0 10px rgba(0, 0, 0, 0.5))` keeps its full shadow until the end. A `blur` fades evenly. ([known](https://github.com/motiondivision/motion/pull/4217))                                                                           | `animate`, `motion` components                         |
| **A repeated sequence plays the second element of a segment wrong.** With two elements, `x: [0, 100]`, a linear easing and `repeat: 1`, the first element is at 25 pixels after a quarter of a second and the second one at 75. ([known](https://github.com/motiondivision/motion/pull/4217))                                  | `animate`                                              |
| **`useTransform` with a scroll value can crash the React tree.** `useTransform(scrollYProgress, [1, 0], [1, 0])` on `opacity` throws, because the browser needs offsets that go up from 0 to 1. The ranges `[-0.5, 1]` and `[0, 1.5]` throw too.                                                                               | `useTransform`                                         |
| **A spring ignores `visualDuration` if it is the only duration option.** With `visualDuration` 2 and 0.1, the spring from 0 to 100 is at 34.0 after 100 ms and at 115.3 after 400 ms. With `bounce: 0`, the option works. ([known](https://github.com/motiondivision/motion/pull/4217))                                        | `spring`, `animate`                                    |
| **Setting the time of a repeated or delayed timeline runs callbacks backwards.** With `repeat: 2` and a callback at 0.5, setting `time` to 1.2 calls the callback with the direction -1. The same happens with a delay of 1 second.                                                                                            | `animate`                                              |
| **`skewX` and `skewY` are swapped if they come from the CSS of an element.** An element with `transform: skewX(20deg)` that animates to `skewX: 40` is at 20 degrees halfway. The correct angle is 30.                                                                                                                         | `animate`, `motion` components                         |
| **The scale of a rotated element is read wrong.** An element with `transform: rotate(60deg)` that animates to `rotate: 90, scale: 1.5` has the scale 1.0 halfway. The correct scale is 1.25.                                                                                                                                   | `animate`, `motion` components                         |
| **Dragging does not move an element with a position in `rem`.** With `style={{ x: '2rem' }}`, or with a `calc()` value, the element stays where it is. A number and a percentage work. ([known](https://github.com/motiondivision/motion/issues/424))                                                                          | `motion` components with `drag`                        |
| **`useMotionTemplate` loses the number 0.** The hook turns `blur(${0}px)` into `blur(px)`, which is not valid CSS. A motion value of 0 gives `blur(0px)`.                                                                                                                                                                      | `useMotionTemplate`                                    |
| **`transformViewBoxPoint` moves too little if the shape of the SVG and its `viewBox` differ.** In an SVG of 400 by 200 pixels with `viewBox="0 0 100 100"`, a drag of 50 by 50 pixels moves the element by 25 by 50.                                                                                                           | `transformViewBoxPoint`                                |
| **A list that starts with zero and a comma counts as zero.** An animation of `viewBox` from `0,0,100,100` to `0,0,50,50` starts at `0,0,0,0`, and a `stroke-dasharray` of `0,10` starts at `0, 0`.                                                                                                                             | `animate`                                              |
| **A descending input range mixes up a list of easings.** `transform(150, [200, 100, 0], [0, 100, 200], { ease: [p => p * p, p => p] })` returns 50. The input is halfway between 200 and 100, where the first easing applies, so the correct result is 25. ([known](https://github.com/motiondivision/motion/issues/4187))     | `transform`, `interpolate`, `mapValue`, `useTransform` |
| **A short list of easings throws if two keyframes are equal.** `keyframes({ keyframes: [0, 0, 100], ease: ['easeIn'], duration: 100 }).next(75)` throws “ease is not a function”. With the keyframes 0, 50 and 100, the missing easing is linear. ([known](https://github.com/motiondivision/motion/pull/4217))                | `keyframes`                                            |
| **A finished animation with repeats plays back too little.** After `repeat: 2` with a duration of 0.2 seconds, a negative `speed` plays one of the three iterations back, in 217 ms. The animation of `opacity` takes 617 ms. This needs a replay after the end. ([known](https://github.com/motiondivision/motion/pull/4217)) | `animate`                                              |
| **A repeated spring without damping gives `NaN`.** `animate(x, [0, 100], { type: 'spring', damping: 0, stiffness: 100, repeat: 1 })` sets the value to `NaN`. Such a spring never ends, so this is an unusual use.                                                                                                             | `animate`                                              |
| **Hues of more than one extra turn give wrong colors.** `mix('hsl(720, 100%, 50%)', '#000')(0)` returns `rgba(0, 0, 0, 1)`. A hue of 720 is red, `rgba(255, 0, 0, 1)`. Such hues are unusual. ([known](https://github.com/motiondivision/motion/pull/4217))                                                                    | `mix`, `animate`                                       |

### `circIn` and `circOut` are swapped in browser animations

**The contract.** An easing that starts slowly lies below the straight line from start to end. Both control points of its curve have to be below this line, and above it for an easing that ends slowly.

**The error.** VerifyScript refutes this for the control points in [`supportedWaapiEasing`](https://github.com/bhouston/motion/blob/verifyscript-contracts/packages/motion-dom/src/animation/waapi/easing/supported.ts). Each of the two names has the curve of the other. Motion uses this table for the values that the browser animates, such as `opacity`, and its own functions for the others.

```ts
animate(element, { opacity: [0, 1] }, { duration: 1, ease: 'circIn' });
// after 0.5 s: 0.863
animate(element, { x: [0, 100] }, { duration: 1, ease: 'circIn' });
// after 0.5 s: 13.4 pixels
```

**The correct behavior.** The opacity is 0.134 after half a second.

### A drop shadow with an `rgba()` color does not animate to `none`

**The contract.** To animate a filter to `none`, Motion builds the same filter with neutral values. The function that splits the filter has to return each filter function as a whole.

**The error.** The regular expression in [`filter.ts`](https://github.com/bhouston/motion/blob/verifyscript-contracts/packages/motion-dom/src/value/types/complex/filter.ts) ends a function at the first closing parenthesis. VerifyScript finds a `drop-shadow` that contains another one. The result has one parenthesis too few, and the browser rejects it.

```ts
getAnimatableNone('filter', 'drop-shadow(0 0 10px rgba(0, 0, 0, 0.5)) blur(5px)');
// 'drop-shadow(0 0 10px rgba(0, 0, 0, 0.5) blur(0px)'
```

**The correct behavior.** The filter keeps both parentheses after the color, and the shadow fades out.

### A repeated sequence plays the second element of a segment wrong

**The contract.** Each element of a segment gets the same number of keyframes, which is their number in one play times the number of plays.

**The error.** VerifyScript refutes this for the second element. [`createAnimationsFromSequence`](https://github.com/bhouston/motion/blob/verifyscript-contracts/packages/framer-motion/src/animation/sequence/create.ts) appends the repeated keyframes to an array that all elements of the segment share. The second element therefore repeats keyframes that already contain the repeats of the first.

```ts
animate([[[first, second], { x: [0, 100] }, { duration: 1, repeat: 1, ease: 'linear' }]]);
// after 0.25 s: first at 25 pixels, second at 75 pixels
```

**The correct behavior.** Both elements are at 25 pixels.

### `useTransform` with a scroll value can crash the React tree

**The contract.** The browser accepts keyframes only if their offsets lie between 0 and 1 and never go down.

**The error.** For `opacity` and a scroll value, [`useTransform`](https://github.com/bhouston/motion/blob/verifyscript-contracts/packages/framer-motion/src/value/use-transform.ts) hands its input range to the browser as offsets, and does not check it. VerifyScript finds a range that goes down. The error is thrown while React attaches the element, so React removes the whole tree.

```tsx
const { scrollYProgress } = useScroll();
const opacity = useTransform(scrollYProgress, [1, 0], [1, 0]);
return <motion.div style={{ opacity }} />;
// TypeError: Offsets must be monotonically non-decreasing
```

**The correct behavior.** The opacity equals the scroll progress. For a value that the browser does not animate, `useTransform` accepts the same ranges.

### `skewX` and `skewY` are swapped if they come from the CSS of an element

**The contract.** CSS defines `skewX(t)` as `matrix(1, 0, tan(t), 1, 0, 0)`. The angle that Motion reads from this matrix has to be `t`.

**The error.** In [`parse-transform.ts`](https://github.com/bhouston/motion/blob/verifyscript-contracts/packages/motion-dom/src/render/dom/parse-transform.ts), `skewX` reads the second number of the matrix and `skewY` the third. VerifyScript refutes the contract for every angle except 0. For a matrix in three dimensions, the same file reads the right numbers. The unit tests for the matrix in two dimensions have the same mistake: they call `matrix(1, 0.577350, 0, 1, 0, 0)` a `skewX`.

```ts
// CSS: transform: skewX(20deg)
animate(element, { skewX: 40 }, { duration: 1, ease: 'linear' });
// after 0.5 s: skewX(20deg)
```

**The correct behavior.** The element is at 30 degrees after half a second.

## Suspected bugs

| Suspected bug                                                                                                                                                                | Affected                            | Why we are not sure                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The direction lock can choose the smaller movement.** With `dragDirectionLock`, a first movement of 40 pixels to the right and 12 down locks the drag to `y`.              | `motion` components with `drag`     | The documentation says that the first detected axis wins, and both are detected at once.                                                                        |
| **A shared layout animation loses the unit of `borderRadius`.** From `1rem` to `2rem`, the corners are about 1 pixel round during the animation, and then jump to 32 pixels. | `motion` components with `layoutId` | A maintainer [said in 2022](https://github.com/motiondivision/motion/issues/1413) that text values are not supported here. Pixels and percentages work as text. |
| **A shared layout animation from `0px` to `50%` corners jumps.** The corners are round at once. From the number 0 they change smoothly.                                      | `motion` components with `layoutId` | A comment in the code says that some units cannot be mixed.                                                                                                     |
| **An arc bulges half as far as its documentation says.** A `strength` of 1 has to give an arc as high as the distance, and the arc is half as high.                          | `arc`                               | A unit test expects half of the distance.                                                                                                                       |
| **An element with a small negative rotation spins almost a full turn.** From the CSS `rotate(-10deg)`, an animation to 0 starts at 350 degrees.                              | `animate`, `motion` components      | A comment in the code says that the angle goes from 0 to 360.                                                                                                   |
| **`steps` can be one step late.** `steps(100)(0.29)` returns 0.28, because the product is rounded.                                                                           | `steps`                             | It needs a product that the computer rounds to just below a whole number.                                                                                       |
| **Equal input values at the start use the second output.** `transform(-1, [0, 0, 1], [5, 6, 7])` returns 6, although 5 is the output for the first value.                    | `transform`, `interpolate`          | The documentation does not describe equal input values.                                                                                                         |
| **A mix of two units starts in the wrong one.** `mix('100px', '10rem')(0)` returns `100rem`.                                                                                 | `mix`                               | Motion converts the units of an element before it mixes them.                                                                                                   |

## Why coverage stops here

Motion consists mostly of objects that change over time. Motion values, layout nodes and animations refer to each other, hold callbacks and write to page elements. Almost half of its functions are inside another function. Support for closures would extend coverage the most, followed by objects that hold functions or refer to other objects of their own type.

The table lists all 2,332 functions that are not verified. Some have more than one blocker, and the table counts them once. VerifyScript always checks with the option `strict`, and the project compiles without it. The type errors that remain with `strict` stop many functions too. For these, the table names the blocker that is left without the errors.

| Limitation                                                                                                                           | Functions | Example               | Issue                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------ | --------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function, and callbacks                                                                                     | 1,092     | `isLead`              | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                            |
| Methods of a class if the project replaces a method or an accessor with this name on an object                                       | 280       | `MotionValue.get`     | [on purpose](../verification.md#changes-to-built-ins-prototypes-and-methods)                                                                                                                                                                                                                                                                                                           |
| Objects that hold functions, elements, instances or objects of their own type, such as motion values, nodes and options              | 178       | `motionValue`         | [#491](https://github.com/bhouston/verifyscript/issues/491), [#1901](https://github.com/bhouston/verifyscript/issues/1901), [#1902](https://github.com/bhouston/verifyscript/issues/1902), [#2194](https://github.com/bhouston/verifyscript/issues/2194), [#2198](https://github.com/bhouston/verifyscript/issues/2198)                                                                |
| Methods in an object literal, and functions in a class field or in a call at the top of a module                                     | 136       | `alpha.transform`     | [#1575](https://github.com/bhouston/verifyscript/issues/1575), [#1841](https://github.com/bhouston/verifyscript/issues/1841)                                                                                                                                                                                                                                                           |
| A function as a parameter, a result or a local, if its calls can change something                                                    | 105       | `mirrorEasing`        | [#491](https://github.com/bhouston/verifyscript/issues/491), [#1929](https://github.com/bhouston/verifyscript/issues/1929)                                                                                                                                                                                                                                                             |
| DOM objects as parameters, results and globals                                                                                       | 103       | `measureViewportBox`  | [#1637](https://github.com/bhouston/verifyscript/issues/1637), [#1858](https://github.com/bhouston/verifyscript/issues/1858), [#1860](https://github.com/bhouston/verifyscript/issues/1860), [#2152](https://github.com/bhouston/verifyscript/issues/2152)                                                                                                                             |
| Module variables that change, and tables and imported constants with unknown contents                                                | 90        | `isHeavy`             | [#1581](https://github.com/bhouston/verifyscript/issues/1581), [#1719](https://github.com/bhouston/verifyscript/issues/1719), [#1876](https://github.com/bhouston/verifyscript/issues/1876), [#2166](https://github.com/bhouston/verifyscript/issues/2166), [#2216](https://github.com/bhouston/verifyscript/issues/2216)                                                              |
| Unions of object types, texts and tuples, and results with an object literal type or an intersection type                            | 55        | `getEasingForSegment` | [#654](https://github.com/bhouston/verifyscript/issues/654), [#1898](https://github.com/bhouston/verifyscript/issues/1898), [#1927](https://github.com/bhouston/verifyscript/issues/1927), [#2197](https://github.com/bhouston/verifyscript/issues/2197)                                                                                                                               |
| Methods of classes with optional members, or with fields that hold functions, nodes and dictionaries                                 | 54        | `NodeStack.add`       | [#1723](https://github.com/bhouston/verifyscript/issues/1723), [#1901](https://github.com/bhouston/verifyscript/issues/1901), [#1902](https://github.com/bhouston/verifyscript/issues/1902)                                                                                                                                                                                            |
| Syntax: optional chaining, array patterns and rest in parameters, defaults that call a function, and locals without an initial value | 51        | `moveItem`            | [#823](https://github.com/bhouston/verifyscript/issues/823), [#1491](https://github.com/bhouston/verifyscript/issues/1491), [#1897](https://github.com/bhouston/verifyscript/issues/1897), [#2407](https://github.com/bhouston/verifyscript/issues/2407), [#2409](https://github.com/bhouston/verifyscript/issues/2409), [#2412](https://github.com/bhouston/verifyscript/issues/2412) |
| Arrays of values of different types, and functions that change an array parameter                                                    | 47        | `fillOffset`          | [#598](https://github.com/bhouston/verifyscript/issues/598), [#1583](https://github.com/bhouston/verifyscript/issues/1583), [#1844](https://github.com/bhouston/verifyscript/issues/1844)                                                                                                                                                                                              |
| React components and hooks, which contain JSX or call imported functions without a contract                                          | 39        | `usePresence`         | [#491](https://github.com/bhouston/verifyscript/issues/491), by design for imported packages                                                                                                                                                                                                                                                                                           |
| Functions that change an object and have a parameter with a default value, or two objects with the same field names                  | 33        | `applyBoxDelta`       | [#2410](https://github.com/bhouston/verifyscript/issues/2410), [#2411](https://github.com/bhouston/verifyscript/issues/2411)                                                                                                                                                                                                                                                           |
| Values of the type `any` or `unknown`, index signatures, the `in` operator and `for...in`                                            | 30        | `isMotionValue`       | [#2012](https://github.com/bhouston/verifyscript/issues/2012), [#2013](https://github.com/bhouston/verifyscript/issues/2013), [#2195](https://github.com/bhouston/verifyscript/issues/2195), [on purpose](../supported/older-javascript.md#for-in) for `for...in`                                                                                                                      |
| Calls of a function that is not verified for one of the other reasons                                                                | 12        | `transform`           | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                            |
| Numbers: the remainder of a fraction, a fraction as text, the arguments of `Math.atan2` and undecided formulas                       | 10        | `wrap`                | [#1577](https://github.com/bhouston/verifyscript/issues/1577), [#1715](https://github.com/bhouston/verifyscript/issues/1715), [#1848](https://github.com/bhouston/verifyscript/issues/1848), [#2408](https://github.com/bhouston/verifyscript/issues/2408)                                                                                                                             |
| Type errors that only the option `strict` reports, and types of a package that have an error or cannot be found                      | 8         | `hasOwnSpace`         | [#2203](https://github.com/bhouston/verifyscript/issues/2203), [on purpose](../tsconfig.md) for `strict`                                                                                                                                                                                                                                                                               |
| Promises as parameters or results                                                                                                    | 6         | `fetchFeature`        | [#1660](https://github.com/bhouston/verifyscript/issues/1660)                                                                                                                                                                                                                                                                                                                          |
| Groups in a regular expression                                                                                                       | 3         | `camelToDash`         | [#1586](https://github.com/bhouston/verifyscript/issues/1586), [#1943](https://github.com/bhouston/verifyscript/issues/1943)                                                                                                                                                                                                                                                           |

Other limitations made us rewrite code or drop a claim:

- A project that writes a property named `test` to a function object stops the check of every `/pattern/.test(text)` ([#2414](https://github.com/bhouston/verifyscript/issues/2414)). The branch gives the object that holds this property a name first.
- The flag `u` of a regular expression is not supported ([#2415](https://github.com/bhouston/verifyscript/issues/2415)). The branch leaves it out of two patterns that mean the same without it.
- `(a + b) / 2` is undecided, and `(a + b) * 0.5` verifies ([#1849](https://github.com/bhouston/verifyscript/issues/1849)).
- `x ** 2` is not known to be at least 0 ([#1906](https://github.com/bhouston/verifyscript/issues/1906)), so the calculation of a distance multiplies `x` by itself.
- A chained assignment such as `red = green = blue = lightness` has to become separate statements ([#2409](https://github.com/bhouston/verifyscript/issues/2409)).
- `parseFloat` is not supported in the callback of an array method ([#2413](https://github.com/bhouston/verifyscript/issues/2413)).
- An upper limit for a product is undecided, so the contracts of colors and mixed numbers state the exact values at the ends, and not the whole range.

## Scope

The total covers the `src` folders of the published packages `motion-utils`, `motion-dom`, `framer-motion` and `motion`. It includes the 25 functions of `jest.setup.tsx`, which is in one of these folders. It leaves out tests, examples and build scripts. We tried every function in the four packages.

The contracts cover clamping, progress and mixing of numbers, Bezier curves, springs, the geometry of layout animations, drag constraints, scroll positions, colors, tests of text values, and the sorting and repeating of sequences. [`vsc check --review`](../ai-agents.md#review-the-contract) replaces each function with a trivial one, such as one that returns 0. The contracts of 26 of the 115 functions allow such a replacement, because they state only part of the behavior. The review gives no answer for 2 others.

Some verified functions are calculations that the branch moves out of a larger function, and the original functions call them. The unit tests of the project give the same results before and after these changes, with 3,132 passed and 10 skipped. We did not run its Cypress and Playwright tests.

The contract for a bug often looks at the calculation alone, in a small model. We confirmed each bug by calling the original library, in Node or in Chrome with a hardware GPU.

## Comparing check settings

The configuration trial on separate workers ([regular](https://github.com/bhouston/verifyscript/actions/runs/53268440664), [modular](https://github.com/bhouston/verifyscript/actions/runs/53268443033), [no external aliases](https://github.com/bhouston/verifyscript/actions/runs/53268445791), [stable globals](https://github.com/bhouston/verifyscript/actions/runs/53268448099), [both](https://github.com/bhouston/verifyscript/actions/runs/53268450630)) verified 60 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 34 core proofs conditional. The checker linked unrelated minimum and maximum fields to a drag control value from a callback with a void return type. Increasing the worker budget to 8 GiB allowed the checks to finish. See [#3418](https://github.com/bhouston/verifyscript/issues/3418). See [how to interpret these checks](index.md#comparing-check-settings).
