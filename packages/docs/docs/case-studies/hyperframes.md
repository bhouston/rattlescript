---
title: Formal Verification of HyperFrames
sidebar_label: HyperFrames
---

# Formal Verification of HyperFrames

[HyperFrames](https://github.com/heygen-com/hyperframes) renders videos from HTML pages. We used VerifyScript to formally check contracts on **480 functions and methods** and found **15 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/hyperframes.git
cd hyperframes
bun install --frozen-lockfile
bun run verify
```

## Example contract

[`wrapLoopedSourceTime`](https://github.com/bhouston/hyperframes/blob/verifyscript-case-study/packages/parsers/src/mediaTiming.ts) gives the time in a media file that loops. The contract says that a time before the end of the file stays as it is, that a file without a loop changes nothing, and that a loop never goes back before the start of the used part.

```ts
/**
 * @requires Math.abs(target) <= 1e9 && 0 <= mediaStart && mediaStart <= 1e9 && 0 <= sourceDuration && sourceDuration <= 1e9
 * @ensures implies(target < sourceDuration, result === target)
 * @ensures implies(sourceDuration <= mediaStart, result === target)
 * @ensures implies(target >= sourceDuration && sourceDuration > mediaStart, result >= mediaStart)
 */
export function wrapLoopedSourceTime(target: number, mediaStart: number, sourceDuration: number): number {
  const loopLength = sourceDuration - mediaStart;
  return loopLength > 0 && target >= sourceDuration ? mediaStart + ((target - mediaStart) % loopLength) : target;
}
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                       | Affected                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| **A tween from `autoAlpha: 0` gets keyframes that never show the element.** `tl.from(".item", { autoAlpha: 0, stagger: 0.1 })` is read as 0% and 100% with `autoAlpha: 0`. `opacity` ends at 1.                                                                           | `parseGsapScript`                             |
| **The timing check ignores the repeats of a tween.** A tween of 1 second with `repeat: 2` in a composition of 2 seconds gives no finding, although it ends at 3. A tween of 3 seconds gives `timeline-exceeds-root-duration`.                                             | `timingMismatches`                            |
| **The timing check ignores the delay of a tween.** A tween with `delay: 2` that starts together with its clip at 2 seconds is reported as `tween-outside-window` from 0 to 1. A tween that ends at 5 in a composition of 2 seconds is not reported.                       | `timingMismatches`                            |
| **A keyframe cannot be added if the durations of the steps add up with a rounding error.** With steps of 1.1 and 2.2 seconds and a duration of 3.3, the script stays unchanged. With 1, 2 and 3 it works. ([known](https://github.com/heygen-com/hyperframes/pull/11095)) | `addKeyframeToScript`, `moveKeyframeInScript` |
| **A click on an image with `object-fit: scale-down` hits the wrong pixel.** An image of 100 by 100 pixels in a box of 400 by 300 is drawn in the middle at its own size. A click at 10, 10 beside it gives pixel 2, 3, as for `fill`. `none` gives no pixel.              | `mapPointToImagePixel`                        |
| **The title of a storyboard frame such as “Beat 1.1” starts with the rest of the number.** `## Beat 1.1 — The hook` has the title `1 — The hook`.                                                                                                                         | `parseStoryboard`                             |
| **Durations in a storyboard are read wrong without a warning.** `500ms` gives 500 seconds, `.5s` gives 5, and `1m 30s` and `1:30` give 1.                                                                                                                                 | `parseStoryboard`                             |
| **An audio curve that is pulled to the lowest value runs outside its range.** A volume that falls from 1 to 0 with `viaY: 0` first rises to 1.12. With `viaY: 0.002` it stays between both.                                                                               | `shapeProgress`, `sampleAutomationLane`       |
| **Null offsets of an imported transition remove its duration.** With `duration: 1, inOffset: null, outOffset: null` the transition lasts 0 seconds. Without the two fields it lasts 1.                                                                                    | `parseTimelineImport`                         |
| **A fragment in a Figma link becomes a part of the node id.** `…/design/AbC123/Name?node-id=12-34#567890` gives the node `12:34#567890`.                                                                                                                                  | `parseFigmaRef`                               |
| **A rotation in turns, radians or gradians does not turn.** `rotateBy("0.25turn", 5)` gives `0.25turn`. `10deg` gives `calc(10deg + 5deg)`. This needs a style in another unit than degrees.                                                                              | `rotateBy`                                    |
| **Tags after an empty comment `<!-->` are not found.** `<!--><img src="a.png">` gives 0 tags. This needs an unusual comment.                                                                                                                                              | `scanHtmlOpeningTags`                         |
| **A clip start with a tiny offset cannot be read again.** The offset `0.1 + 0.2 - 0.3` is written as `intro + 5.551115123125783e-17`. Reading it gives `invalid-start`.                                                                                                   | `writeClipTiming`                             |
| **A font size of 0 hides the font family.** `font: 0/0 a` and `font: 0 Arial` give no family. `0px Arial` gives `Arial`.                                                                                                                                                  | `fontShorthandFamilies`, `parseFontShorthand` |
| **Names of built-in object members count as known names.** `mapEase("constructor")` gives the function `Object` as the ease, and `normalizeResolutionFlag("constructor")` gives it as the resolution. Other unknown names give `none` and `undefined`.                    | `mapEase`, `normalizeResolutionFlag`          |

### A fade from `autoAlpha: 0` never becomes visible

**The contract.** A tween with `from` ends at the normal state of the element. For `autoAlpha`, the opacity of GSAP that also sets the visibility, this is 1. The table `CSS_IDENTITY` of the same package has this value.

**The error.** The parser gives each element of a staggered tween two keyframes. `restValue` in [`gsapParserAcorn.ts`](https://github.com/bhouston/hyperframes/blob/verifyscript-case-study/packages/parsers/src/gsapParserAcorn.ts) knows the value 1 for `opacity` and the scales, and gives 0 for all other properties.

```ts
parseGsapScript('const tl = gsap.timeline(); tl.from(".item", { autoAlpha: 0, duration: 1, stagger: 0.1 }, 0);');
// keyframes: autoAlpha 0 at 0%, autoAlpha 0 at 100%
```

**The correct behavior.** `autoAlpha` is 1 at 100%, as `opacity` is.

### The timing check ignores repeats

**The contract.** `timingMismatches` reports `timeline-exceeds-root-duration` if the timeline ends after the composition.

**The error.** In [`timingMismatches.ts`](https://github.com/bhouston/hyperframes/blob/verifyscript-case-study/packages/parsers/src/timingMismatches.ts), the end of a tween is its start plus its duration. A composition of 2 seconds with this tween gives no finding:

```ts
tl.to('#a', { x: 1, duration: 1, repeat: 2 }, 0); // ends at 3
```

A tween of 3 seconds without a repeat gives the finding with `timelineEnd: 3`.

**The correct behavior.** The same finding for both. A delay needs the same change.

### A keyframe cannot be added after a rounding error

**The contract.** `addKeyframeToScript` adds a keyframe if the durations of the steps add up to the duration of the tween.

**The error.** [`gsapObjectArrayTiming.ts`](https://github.com/bhouston/hyperframes/blob/verifyscript-case-study/packages/parsers/src/gsapObjectArrayTiming.ts) compares both numbers with a tolerance of `Number.EPSILON`. The sum 1.1 + 2.2 is 3.3000000000000003, and the difference to 3.3 is twice as large.

```ts
tl.to(
  '#a',
  {
    keyframes: [
      { x: 10, duration: 1.1 },
      { x: 20, duration: 2.2 },
    ],
    duration: 3.3,
  },
  0,
);
```

A new keyframe at 60% leaves this script unchanged. With 1, 2 and 3 seconds it is added.

**The correct behavior.** The keyframe is added. `sameInstant` in [`timeSpans.ts`](https://github.com/bhouston/hyperframes/blob/verifyscript-case-study/packages/parsers/src/timeSpans.ts) of the same package compares times with a tolerance that grows with them.

### A click on an image with `scale-down` hits the wrong pixel

**The contract.** `mapPointToImagePixel` gives the pixel of an image under a point, or `null` beside the image.

**The error.** [`hitTest.ts`](https://github.com/bhouston/hyperframes/blob/verifyscript-case-study/packages/core/src/runtime/hitTest.ts) handles `cover`, `contain` and `none`, and treats every other value as `fill`.

```ts
const box = { left: 0, top: 0, width: 400, height: 300 };
mapPointToImagePixel(box, { width: 100, height: 100 }, 'scale-down', '50% 50%', { x: 10, y: 10 }); // { px: 2, py: 3 }
```

**The correct behavior.** `null`. The browser draws the small image in the middle of the box at its own size, as with `none`.

### A bent volume curve leaves its range

**The contract.** The comments on the curve promise that its progress never leaves the range from 0 to 1.

**The error.** `viaConic` in [`audioAutomation.ts`](https://github.com/bhouston/hyperframes/blob/verifyscript-case-study/packages/core/src/audioAutomation.ts) divides by the distance between the point that bends the curve and the edge 0.001. A point at 0 is first moved to 0.001. The distance is then a tiny negative number, and the curve gets the wrong weight.

```ts
const lane = {
  target: 'volume',
  points: [
    { t: 0, v: 1, viaX: 0.5, viaY: 0 },
    { t: 1, v: 0 },
  ],
};
sampleAutomationLane(lane, 0.25); // 1.12425
```

VerifyScript proves that the weight of the curve is in its range only for points above 0.0011.

**The correct behavior.** A value from 0 to 1. With `viaY: 0.002`, the result is 0.9995.

## Suspected bugs

| Suspected bug                                                                                                                                                                           | Affected                                                 | Why we are not sure                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Keyframes come back at other times from a GSAP animation.** Keyframes at 0 and 2 seconds become a `set` at 0 and a `to` from 0 to 2. Back as keyframes, both are at 0.                | `gsapAnimationsToKeyframes`, `keyframesToGsapAnimations` | A test of the project expects the start of a tween as the time of its keyframe.                                                    |
| **A volume curve that starts before its clip loses its first part.** With 0 at −1 second and 1 at 1 second, the volume at 0 is 0. The line between both has 0.5 there.                  | `normaliseEnvelope`                                      | The comment says that times before the clip move to 0. It does not say what the volume is there.                                   |
| **A link to a branch of a Figma file gives the key of the main file.** `…/design/AbC123/branch/XyZ789/Name` gives `AbC123`. Figma uses `XyZ789` as the key of the branch.               | `parseFigmaRef`                                          | A [pull request](https://github.com/heygen-com/hyperframes/pull/6863) that reads the key of the branch was closed without a merge. |
| **The spread of a Figma shadow is missing in the HTML.** A drop shadow with `spread: 8` and `radius: 4` gives `box-shadow: 0px 2px 4px` and the color.                                  | `nodeToHtml`                                             | The function may leave out properties on purpose. The project does not list what it supports.                                      |
| **A placeholder with a digit counts as a file name.** `__IMG__` is a placeholder, `__IMG1__` is not.                                                                                    | `isUnresolvedAssetPlaceholder`, `isUnresolvedAssetPath`  | The comment describes the shape only as `__UPPER__`.                                                                               |
| **A short text does not fit if the start size is below the smallest size.** `fitTextFontSize("Hi", { baseFontSize: 30 })` gives 42 pixels and `fits: false`, and measures nothing.      | `fitTextFontSize`                                        | The two sizes may count as a wrong combination of options.                                                                         |
| **The facts of one media file can be used for another file with the same name.** A lookup of `/preview/sub/a.mp4` finds the entry of `/a.mp4` if the map has no entry for `/sub/a.mp4`. | `lookupCodecMapEntry`                                    | The function does not know the prefix of the route, and the map may always have all files.                                         |

## Why coverage stops here

The proofs cover selected calculations for playback and layout. Some time inputs are bounded at one billion seconds. The bent volume curve excludes its edge points. Handling `createTimelinePostWait` also requires reasoning about callbacks that retain timeline state ([#491](https://github.com/bhouston/verifyscript/issues/491)).
