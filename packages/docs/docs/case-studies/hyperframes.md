---
title: Formal Verification of HyperFrames
sidebar_label: HyperFrames
---

# Formal Verification of HyperFrames

[HyperFrames](https://github.com/heygen-com/hyperframes) renders videos from HTML pages. We previously verified contracts on **480 of 9,565 functions and methods** in two of its folders and found that some animations that fade in are read as never visible, that a check of the timing misses repeated tweens, and that a bent volume curve can get louder than its own points.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 480 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|  253 |               164 |                22 |             26 |   341 |        28 |      63 |

63 study proofs have no matching result in the review run.

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/hyperframes.git
cd hyperframes
bun install --frozen-lockfile
bun run verify
```

The batch check did not finish. The table retains the previous review.

## Example contract

[`wrapLoopedSourceTime`](https://github.com/bhouston/hyperframes/blob/verifyscript-contracts/packages/parsers/src/mediaTiming.ts) gives the time in a media file that loops. The contract says that a time before the end of the file stays as it is, that a file without a loop changes nothing, and that a loop never goes back before the start of the used part.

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

**The error.** The parser gives each element of a staggered tween two keyframes. `restValue` in [`gsapParserAcorn.ts`](https://github.com/bhouston/hyperframes/blob/verifyscript-contracts/packages/parsers/src/gsapParserAcorn.ts) knows the value 1 for `opacity` and the scales, and gives 0 for all other properties.

```ts
parseGsapScript('const tl = gsap.timeline(); tl.from(".item", { autoAlpha: 0, duration: 1, stagger: 0.1 }, 0);');
// keyframes: autoAlpha 0 at 0%, autoAlpha 0 at 100%
```

**The correct behavior.** `autoAlpha` is 1 at 100%, as `opacity` is.

### The timing check ignores repeats

**The contract.** `timingMismatches` reports `timeline-exceeds-root-duration` if the timeline ends after the composition.

**The error.** In [`timingMismatches.ts`](https://github.com/bhouston/hyperframes/blob/verifyscript-contracts/packages/parsers/src/timingMismatches.ts), the end of a tween is its start plus its duration. A composition of 2 seconds with this tween gives no finding:

```ts
tl.to('#a', { x: 1, duration: 1, repeat: 2 }, 0); // ends at 3
```

A tween of 3 seconds without a repeat gives the finding with `timelineEnd: 3`.

**The correct behavior.** The same finding for both. A delay needs the same change.

### A keyframe cannot be added after a rounding error

**The contract.** `addKeyframeToScript` adds a keyframe if the durations of the steps add up to the duration of the tween.

**The error.** [`gsapObjectArrayTiming.ts`](https://github.com/bhouston/hyperframes/blob/verifyscript-contracts/packages/parsers/src/gsapObjectArrayTiming.ts) compares both numbers with a tolerance of `Number.EPSILON`. The sum 1.1 + 2.2 is 3.3000000000000003, and the difference to 3.3 is twice as large.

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

**The correct behavior.** The keyframe is added. `sameInstant` in [`timeSpans.ts`](https://github.com/bhouston/hyperframes/blob/verifyscript-contracts/packages/parsers/src/timeSpans.ts) of the same package compares times with a tolerance that grows with them.

### A click on an image with `scale-down` hits the wrong pixel

**The contract.** `mapPointToImagePixel` gives the pixel of an image under a point, or `null` beside the image.

**The error.** [`hitTest.ts`](https://github.com/bhouston/hyperframes/blob/verifyscript-contracts/packages/core/src/runtime/hitTest.ts) handles `cover`, `contain` and `none`, and treats every other value as `fill`.

```ts
const box = { left: 0, top: 0, width: 400, height: 300 };
mapPointToImagePixel(box, { width: 100, height: 100 }, 'scale-down', '50% 50%', { x: 10, y: 10 }); // { px: 2, py: 3 }
```

**The correct behavior.** `null`. The browser draws the small image in the middle of the box at its own size, as with `none`.

### A bent volume curve leaves its range

**The contract.** The comments on the curve promise that its progress never leaves the range from 0 to 1.

**The error.** `viaConic` in [`audioAutomation.ts`](https://github.com/bhouston/hyperframes/blob/verifyscript-contracts/packages/core/src/audioAutomation.ts) divides by the distance between the point that bends the curve and the edge 0.001. A point at 0 is first moved to 0.001. The distance is then a tiny negative number, and the curve gets the wrong weight.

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

Much of this code works on the page itself: it reads and changes elements, plays sound and draws with WebGL. The rest often edits the syntax tree of a script or HTML document. VerifyScript checks the calculations and text scanners below that level. Support for elements as parameters, for results without a written type and for more kinds of changing objects would extend coverage the most.

The table lists all 9,085 functions that are not verified. Each counts once, under the first message that VerifyScript reports for it with a contract. Callbacks and local functions without a message of their own count with the function around them. The last three rows are not limits of the language: these functions call a function from another row, need more than the solver decides, or have no claim that says more than their code.

| Limitation                                                                                                                                       | Functions | Example                      | Issue                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Elements, windows, events, media and WebGL objects as parameters, results or in the body                                                         | 1,124     | `countElements`              | [#2661](https://github.com/bhouston/verifyscript/issues/2661), [#2710](https://github.com/bhouston/verifyscript/issues/2710), [#2245](https://github.com/bhouston/verifyscript/issues/2245), [#2950](https://github.com/bhouston/verifyscript/issues/2950)                                                                                                                               |
| Parameters and results whose type is an intersection, a union of objects or an object with functions                                             | 786       | `writeMotionPathValue`       | [#2285](https://github.com/bhouston/verifyscript/issues/2285), [#2644](https://github.com/bhouston/verifyscript/issues/2644), [#2920](https://github.com/bhouston/verifyscript/issues/2920), [#3158](https://github.com/bhouston/verifyscript/issues/3158)                                                                                                                               |
| The check stops with an internal error, 700 of them in one function of `init.ts` with the functions inside it                                    | 708       | `parseFps`                   | [Issue closed](https://github.com/bhouston/verifyscript/issues/2274)                                                                                                                                                                                                                                                                                                                     |
| Arrays of objects or arrays that a function sorts, spreads, flattens, returns or assigns again, and iterables                                    | 690       | `fadedPoints`                | [#2636](https://github.com/bhouston/verifyscript/issues/2636), [#2637](https://github.com/bhouston/verifyscript/issues/2637), [#2642](https://github.com/bhouston/verifyscript/issues/2642), [#2792](https://github.com/bhouston/verifyscript/issues/2792), [#2797](https://github.com/bhouston/verifyscript/issues/2797), [#2540](https://github.com/bhouston/verifyscript/issues/2540) |
| Variables of a module, and constants that hold a map, a list or another object that code can change                                              | 653       | `requestBox`                 | [#2623](https://github.com/bhouston/verifyscript/issues/2623), [#2648](https://github.com/bhouston/verifyscript/issues/2648), [#2967](https://github.com/bhouston/verifyscript/issues/2967), [#3143](https://github.com/bhouston/verifyscript/issues/3143), On purpose for constants that other code can change                                                                          |
| Functions that change an object and also take arrays or optional parameters, return an object, or use two types with a field of the same name    | 497       | `addKeyframeToScript`        | [#2410](https://github.com/bhouston/verifyscript/issues/2410), [#2411](https://github.com/bhouston/verifyscript/issues/2411), [#2486](https://github.com/bhouston/verifyscript/issues/2486), [#2633](https://github.com/bhouston/verifyscript/issues/2633), [#2639](https://github.com/bhouston/verifyscript/issues/2639), [#2847](https://github.com/bhouston/verifyscript/issues/2847) |
| Functions that call a parameter that can change something, local functions that assign a variable, and array callbacks that call other functions | 431       | `createTimelinePostWait`     | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2419](https://github.com/bhouston/verifyscript/issues/2419), [#2576](https://github.com/bhouston/verifyscript/issues/2576), [#3142](https://github.com/bhouston/verifyscript/issues/3142)                                                                                                                                 |
| Maps and sets with objects as keys, with objects or arrays as values, or that a function changes or returns                                      | 387       | `collectTargetBindings`      | [#2560](https://github.com/bhouston/verifyscript/issues/2560), [#2561](https://github.com/bhouston/verifyscript/issues/2561), [#2562](https://github.com/bhouston/verifyscript/issues/2562), [#2631](https://github.com/bhouston/verifyscript/issues/2631)                                                                                                                               |
| Functions and classes of Node.js and other packages without a contract, such as the editor for source text                                       | 384       | `moveKeyframeInScript`       | On purpose                                                                                                                                                                                                                                                                                                                                                                               |
| Results without a written type that are an object or can be `null`                                                                               | 369       | `createPreviewSeek`          | [#2434](https://github.com/bhouston/verifyscript/issues/2434)                                                                                                                                                                                                                                                                                                                            |
| Async functions that return an object, take a function or await a value other than a checked call                                                | 284       | `waitForServedProxy`         | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#2600](https://github.com/bhouston/verifyscript/issues/2600), [#2652](https://github.com/bhouston/verifyscript/issues/2652)                                                                                                                               |
| Values of the type `unknown` or `any`, type predicates about objects, and JSON                                                                   | 241       | `gsapAnimationsToKeyframes`  | [#2645](https://github.com/bhouston/verifyscript/issues/2645), [#2619](https://github.com/bhouston/verifyscript/issues/2619), [#2665](https://github.com/bhouston/verifyscript/issues/2665), [#2806](https://github.com/bhouston/verifyscript/issues/2806), [#2807](https://github.com/bhouston/verifyscript/issues/2807)                                                                |
| Functions that use an import from the other package of the workspace                                                                             | 201       | `laneClipsOf`                | [#2204](https://github.com/bhouston/verifyscript/issues/2204)                                                                                                                                                                                                                                                                                                                            |
| Functions in a list, a map, a table with a written type or an argument of a call                                                                 | 195       | `analyze`                    | [#2601](https://github.com/bhouston/verifyscript/issues/2601), [#2602](https://github.com/bhouston/verifyscript/issues/2602)                                                                                                                                                                                                                                                             |
| Objects used as a dictionary, such as `Record<string, string>`                                                                                   | 193       | `summarizeFrames`            | [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2651](https://github.com/bhouston/verifyscript/issues/2651), [#2701](https://github.com/bhouston/verifyscript/issues/2701)                                                                                                                                                                                              |
| Default values that are a function, an object or a call                                                                                          | 182       | `isWithinProjectRoot`        | [#2447](https://github.com/bhouston/verifyscript/issues/2447), [#2532](https://github.com/bhouston/verifyscript/issues/2532), [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2760](https://github.com/bhouston/verifyscript/issues/2760)                                                                                                                               |
| Optional chaining on a value of the type `any` or on the result of a call                                                                        | 148       | `trimTrailingKeyframeSpans`  | [#2573](https://github.com/bhouston/verifyscript/issues/2573), [#2664](https://github.com/bhouston/verifyscript/issues/2664), [#3159](https://github.com/bhouston/verifyscript/issues/3159)                                                                                                                                                                                              |
| Regular expressions with the `g` flag in a constant, with a lazy part or with a lookahead, and `replace` with a function                         | 126       | `sanitizeCssValue`           | [#2468](https://github.com/bhouston/verifyscript/issues/2468), [#2622](https://github.com/bhouston/verifyscript/issues/2622), [#2735](https://github.com/bhouston/verifyscript/issues/2735), [#2834](https://github.com/bhouston/verifyscript/issues/2834)                                                                                                                               |
| Errors of a class of their own, and members of classes                                                                                           | 94        | `parseAutomation`            | [#2459](https://github.com/bhouston/verifyscript/issues/2459), [#3099](https://github.com/bhouston/verifyscript/issues/3099)                                                                                                                                                                                                                                                             |
| Typed arrays and buffers                                                                                                                         | 71        | `autocorrelation`            | [#3017](https://github.com/bhouston/verifyscript/issues/3017), [#3018](https://github.com/bhouston/verifyscript/issues/3018), [#3032](https://github.com/bhouston/verifyscript/issues/3032)                                                                                                                                                                                              |
| Generator functions, with the functions inside them                                                                                              | 57        | `localPeriods`               | [#2282](https://github.com/bhouston/verifyscript/issues/2282), [#2943](https://github.com/bhouston/verifyscript/issues/2943)                                                                                                                                                                                                                                                             |
| Other constructs, none of which stops more than 57 functions                                                                                     | 577       | `classifyTweenPropertyGroup` | Many different ones                                                                                                                                                                                                                                                                                                                                                                      |
| Functions that call a function that is not verified                                                                                              | 412       | `deriveCodecMapKey`          | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                              |
| Functions whose claim, range of numbers or index the solver does not decide                                                                      | 74        | `conicParam`                 | [#2433](https://github.com/bhouston/verifyscript/issues/2433), [#2653](https://github.com/bhouston/verifyscript/issues/2653)                                                                                                                                                                                                                                                             |
| Functions without a claim that says more than their code, and callbacks inside verified functions                                                | 201       | `currentSrcValue`            | Not a limitation                                                                                                                                                                                                                                                                                                                                                                         |

## Scope

We studied two folders: `packages/parsers/src`, which reads and edits compositions, and `packages/core/src`, which holds the calculations for time, sound and color and the code that runs in the preview. The total counts the functions of these folders. We did not study the rest of the project, such as the engine, the player, the studio, the command line and the cloud packages.

The contracts cover times and lengths of clips, the scanners for HTML, CSS and scripts, the settings of audio and colors, the choice of formats and fonts, and the tests of messages between the studio and the preview. Most of the 480 functions are small helpers. [`vsc check --review`](../ai-agents.md#review-the-contract) finds that 75 of the 480 contracts allow only one result for each permitted input, and 49 of these repeat the body of the function. Another 333 allow more than one result for some input. The review gives no answer for the other 72. The weakest contracts name the result only for a few exact texts, for functions that test a text with a regular expression.

A `@requires` clause limits some contracts to numbers of a usual size, such as times up to a billion seconds. The contract for the bent volume curve also excludes points at its edge, where the bug above is. Code without a contract calls functions with a `@requires` clause in 171 places, and nothing checks these calls.

The branch rewrites some code without a change in behavior:

- Parameters, locals and results that hold whole numbers have the type `int`, which is another name for `number`.
- The scanners in `htmlDocument.ts` and `selectorIdTokens.ts`, and `trimIdUnderscores`, read a character with `charAt` in place of an index.
- `findMagnitudeStart`, `parseReferenceOffset`, `familyStart` and `carriesLineHeight` test an index before they use it.
- `audioEqIds`, `activeAudioFxPresetIds` and `resolveCompositionDuration` use a plain loop.
- `hasLiteralNestedStart` returns a `boolean` in place of a type predicate, and its caller compares the start with `null`.
- `installAcceleratedCanvasTracker` names its field of `window` as a literal, and the motion blur sets the CSS filter with `setProperty` ([#3160](https://github.com/bhouston/verifyscript/issues/3160)).
- `unmarked`, `carriesLineHeight` and small helpers in `mediaProxy.ts`, `privatePath.ts` and the audio code name their result types.
- The functions in the tables `SUMMARY`, `CURVES` and `STYLE_VALUES` name the types of their parameters.

The tests of both packages give the same result with the contracts as without them: 2,820 tests of `packages/parsers` and 9,234 of `packages/core` pass, and 12 fail on our computer in both cases. One inline script is generated from the rewritten code. The branch regenerates it, also in the two expected pages of a test that contain it.

[`verifyscript.test.mjs`](https://github.com/bhouston/hyperframes/blob/verifyscript-contracts/verifyscript.test.mjs) calls 22 properties with generated inputs, mostly for functions that VerifyScript cannot verify. It finds no failure, which proves nothing.

## Comparing check settings

The [regular check](https://github.com/bhouston/verifyscript/actions/runs/53258978411) reached the five-hour limit with a 4 GiB heap. See [#4190](https://github.com/bhouston/verifyscript/issues/4190).
