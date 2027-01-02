---
title: Formal Verification of Anime.js
sidebar_label: Anime.js
---

# Formal Verification of Anime.js

[Anime.js](https://github.com/juliangarnier/anime) is a JavaScript animation library. We used VerifyScript to formally check contracts on **91 functions and methods** and found **12 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/anime.git
cd anime
npm ci
npm run verify
```

## Example contract

[`turnsTo`](https://github.com/bhouston/anime/blob/verifyscript-case-study/src/timer/timer.js) decides in which direction an animation plays after a turn. The contract says that the direction changes if the animation plays once or does not alternate. The `@requires` clause excludes endless loops because [some never reverse](#endless-alternating-animations-do-not-reverse).

```js
/**
 * The direction after a turn, an even number of alternate iterations ends in the direction it started in
 * @param  {boolean} reversed
 * @param  {boolean} alternate
 * @param  {number} count
 * @param  {number} duration
 * @return {boolean}
 * @requires duration >= 1 && Number.isInteger(count) && 1 <= count && count <= 1e9
 * @ensures single: implies(count === 1, result !== reversed)
 * @ensures plain: implies(!alternate, result !== reversed)
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                  | Affected                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| **Random numbers leave a range with decimal limits.** `random(0.5, 1.5)` can return 0 or 2, and `random(0, 1.25, 1)` returns up to 1.3.                                                                                              | `utils.random`, `utils.createSeededRandom`                                                      |
| **Endless alternating animations do not reverse.** With `loop: true`, `alternate: true` and a duration of 1000 ms, `reverse()` keeps playing forward. With 999 ms it works.                                                          | `Timer.reverse`, `Timer.alternate`, `Timer.reversed`, `JSAnimation.reverse`, `Timeline.reverse` |
| **A loop of -1 ends at once in the version for the Web Animations API.** The documentation says that it repeats forever.                                                                                                             | `waapi.animate`                                                                                 |
| **A stagger range along an axis from the last element is infinite.** `stagger([0, 100], { grid: [5, 1], axis: 'x', from: 'last' })` gives `Infinity` four times and 0 ([known](https://github.com/juliangarnier/anime/issues/1216)). | `stagger`                                                                                       |
| **A draggable object with a size gets wrong bounds.** An object of 50 by 20 in a container of 400 by 300 can move from -50 to 400, and not from 0 to 350.                                                                            | `createDraggable`                                                                               |
| **A scramble with the seed 0 is not reproducible.** Two runs show different characters. The seed 1 works.                                                                                                                            | `scrambleText`                                                                                  |
| **A small number with a two-digit exponent changes a value with several numbers.** An animation to `'6.12323e-17px 5px'` ends at `0.6123237px 5px`.                                                                                  | `animate`                                                                                       |
| **The progress of a draggable that fills its container is `NaN`.** A scroll observer without a distance has the progress 0.                                                                                                          | `Draggable.progressX`, `Draggable.progressY`                                                    |
| **A hue of 600 degrees or more, or below -240 degrees, gives a wrong color.** `hsl(720, 100%, 50%)` becomes black and not red. This needs unusual input.                                                                             | `animate`, `utils.parseColor`                                                                   |
| **An ease with empty parentheses does not reach the target.** With `ease: 'out()'` the value stays at its start, and `'out'` works. This needs unusual input.                                                                        | `animate`                                                                                       |
| **Short paths cannot be morphed.** The function throws for two paths of 2 pixels each. This needs unusual input.                                                                                                                     | `svg.morphTo`                                                                                   |
| **An animation to an angle in gradians jumps.** Halfway to `'100grad'`, the rotation is `0deg`, and halfway to `'90deg'` it is `45deg`. This needs unusual input.                                                                    | `animate`                                                                                       |

### Random numbers leave a range with decimal limits

**The contract.** The comment of [`random`](https://github.com/bhouston/anime/blob/verifyscript-case-study/src/utils/random.js) calls the maximum “inclusive”. So every number has to be between the two limits:

```text
@ensures inRange: min <= result && result <= max
Counterexample  draw = 1.11e-308, min = -1.43e-308, max = -1.29e-308, m = 1, $result = -1
```

**The error.** The code adds one step to the width of the range and rounds down. This is right only if both limits are multiples of the step. The step is 1 unless the caller asks for decimals.

```js
random(0.5, 1.5); // 0, 1 or 2
random(0, 0.5); // 0 or 1
random(0, 1.25, 1); // up to 1.3
```

**The correct behavior.** The only whole number from 0.5 to 1.5 is 1, and the largest number with one decimal up to 1.25 is 1.2.

### Endless alternating animations do not reverse

**The contract.** `reverse()` plays an animation backward. For an endless loop, there is no last iteration, so the direction always changes:

```text
@ensures endless: result === !reversed
Counterexample  reversed = false, alternate = true, count = Infinity, duration = 1, $result = false
```

**The error.** An alternating animation with an even number of iterations ends in the direction it started in, so [`alternate`](https://github.com/bhouston/anime/blob/verifyscript-case-study/src/timer/timer.js) keeps the direction for it. For an endless loop, the code uses the number of iterations that fit in 1,000,000,000,000 ms. Whether that number is even depends on the duration.

```js
const target = { x: 0 };
const animation = animate(target, {
  x: 100,
  loop: true,
  alternate: true,
  duration: 1000,
  ease: 'linear',
  autoplay: false,
});
animation.seek(250); // x is 25
animation.reverse();
animation.reversed; // false, and x is 35 after another 100 ms
```

**The correct behavior.** `reversed` is `true` and `x` is about 15 after another 100 ms. This is what a duration of 999 ms gives.

### A loop of -1 ends at once

**The contract.** The documentation of [`waapi.animate`](https://github.com/bhouston/anime/blob/verifyscript-case-study/src/waapi/waapi.js) lists `-1` beside `Infinity` and `true`, as “Repeat indefinitely”.

```text
@ensures endless: implies(loop === -1, result === Infinity)
Counterexample  loop = -1, $result = 0
```

**The error.** The code adds 1 to the number of loops, so the browser gets 0 iterations.

```js
const animation = waapi.animate('#square', { opacity: 0, loop: -1, duration: 100 });
animation.animations[0].effect.getTiming().iterations; // 0
animation.animations[0].playState; // 'finished'
```

**The correct behavior.** The animation repeats forever, as `animate` does with the same parameters.

### A draggable object gets wrong bounds

**The contract.** [`createDraggable`](https://github.com/bhouston/anime/blob/verifyscript-case-study/src/draggable/draggable.js) also accepts a plain object with `x`, `y`, `width` and `height`. The library then builds the box that `getBoundingClientRect` returns for an element. Its left side cannot be to the right of its right side:

```text
@ensures horizontal: result.left <= result.right
Counterexample  x = 0, y = 0, width = 1, height = 0, $result.left = 1, $result.right = 0
```

**The error.** The two sides are exchanged: `right` is `x`, and `left` is `x + width`.

```js
// #container has 400 by 300 pixels
const box = { x: 0, y: 0, width: 50, height: 20 };
createDraggable(box, { container: '#container', trigger: '#trigger' }).containerBounds;
// top 0, right 400, bottom 280, left -50
```

**The correct behavior.** An element of the same size gets top 0, right 350, bottom 280 and left 0.

### A large hue gives a wrong color

**The contract.** A hue is an angle, so 720 degrees is the same color as 0 degrees. In a full turn, the function that calculates one color channel must return its upper value in a third of the circle:

```text
@ensures upper: implies(2 + 1 / 6 <= t && t < 2 + 1 / 2, result === q)
Counterexample  p = 0, q = 1, t = 2.1666666666666665, $result = 0
```

**The error.** [`hue2rgb`](https://github.com/bhouston/anime/blob/verifyscript-case-study/src/core/colors.js) adds or subtracts one turn at most.

```js
utils.parseColor('hsl(720, 100%, 50%)'); // [0, 0, 0, 1]
utils.parseColor('hsl(660, 100%, 50%)'); // [0, 0, 255, 1]
utils.parseColor('hsl(-400, 100%, 50%)'); // [255, -170, -680, 1]
```

**The correct behavior.** The colors are red `[255, 0, 0, 1]`, magenta `[255, 0, 255, 1]` and `[255, 0, 170, 1]`. Chrome shows `hsl(720, 100%, 50%)` as red.

## Suspected bugs

| Suspected bug                                                                                                                                           | Affected         | Why we are not sure                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **A short scramble does not reveal its text step by step.** With a duration of 200 ms, the text “hello world” is still scrambled after 80% of the time. | `scrambleText`   | The default time for a character to settle is 300 ms. The documentation does not say what happens if the whole duration is shorter. |
| **An ease with a first point at 0% has no value at 0.** `linear(0, '0.5 0%', 1)(0)` is `NaN`.                                                           | `linear`         | An animation does not show it.                                                                                                      |
| **Points that go back give a jump.** `linear(0, '0.2 80%', 0.5, 1)` goes from 0.2 at 80% to 0.715 at 81%.                                               | `linear`         | The percentages are not in order. CSS corrects such a list, but the documentation does not promise it.                              |
| **An irregular ease with a fractional length has no end.** `irregular(2.5, 1, 1)(1)` is `NaN`.                                                          | `irregular`      | The length is a number of steps, so a fraction may not be valid.                                                                    |
| **Very large numbers overflow.** `utils.round(1e300, 10)` is `Infinity`.                                                                                | `utils.round`    | This needs extreme numbers.                                                                                                         |
| **A range without a width has no result.** `utils.mapRange(5, 0, 0, 0, 10)` is `Infinity`.                                                              | `utils.mapRange` | No value is right for this input.                                                                                                   |
| **An empty list of values throws an unclear error.** `utils.snap(3, [])` throws “Reduce of empty array with no initial value”.                          | `utils.snap`     | An empty list may not be valid input.                                                                                               |

## Why coverage stops here

A tween can hold a callback, and an easing function can close over settings. The helper proofs leave the captured state of functions such as `stagger` unchecked ([#491](https://github.com/bhouston/verifyscript/issues/491)). Isolated checks also have limited information about constants imported from other modules ([#2216](https://github.com/bhouston/verifyscript/issues/2216)).
