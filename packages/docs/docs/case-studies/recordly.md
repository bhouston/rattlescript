---
title: Formal Verification of Recordly
sidebar_label: Recordly
---

# Formal Verification of Recordly

[Recordly](https://github.com/webadderallorg/Recordly) records the screen and turns the recording into a video with zooms, captions and cursor effects. We previously verified contracts on **205 of 2,827 functions and methods** in its export, preview, timeline, caption and cursor code. We found that Chinese captions get spaces between their words, that the timeline shows wrong times when zoomed in, and that a GIF that should play once plays twice.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 205 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   66 |               120 |                25 |              6 |   144 |        11 |      19 |

19 study proofs have no matching result in the review run.

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/Recordly.git
cd Recordly
npm ci --ignore-scripts
npm run verify
```

The full check stops during store analysis. All 42 generated checks passed separately. The table retains the most recent complete review.

## Example contract

[`clampMediaTimeToDuration`](https://github.com/bhouston/Recordly/blob/verifyscript-contracts/src/lib/mediaTiming.ts) keeps a time inside a video or an audio track. The preview and the export use it for the webcam, the background video and the sound. The contract says that the result is never negative or after the end, that a time inside the track stays the same, and what happens if the duration is unknown.

```ts
/**
 * @requires !Number.isNaN(targetTime)
 * @ensures notNegative: result >= 0
 * @ensures beforeStart: implies(targetTime <= 0, result === 0)
 * @ensures withinDuration: implies(duration !== undefined && duration !== null && Number.isFinite(duration) && duration >= 0, result <= duration)
 * @ensures keepsInside: implies(targetTime > 0 && duration !== undefined && duration !== null && Number.isFinite(duration) && targetTime <= duration, result === targetTime)
 * @ensures unknownDuration: implies(targetTime > 0 && (duration === undefined || duration === null || !Number.isFinite(duration)), result === targetTime)
 */
export function clampMediaTimeToDuration(targetTime: number, duration?: number | null): number {
  const safeTargetTime = Math.max(0, targetTime);
  if (!Number.isFinite(duration) || duration === null || duration === undefined) {
    return safeTargetTime;
  }

  return Math.max(0, Math.min(safeTargetTime, Math.max(0, duration)));
}
```

## Bugs found

| Bug                                                                                                                                                                                                                               | Affected                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| **Chinese captions get spaces between the words.** The words `今天`, `天气` and `很好` follow each other without a space, and the caption is `今天 天气 很好`. Japanese and other languages without spaces have the same problem. | `segmentCuesIntoPhrases` |
| **The ruler of the timeline shows wrong times.** With one mark every 250 ms, the marks at 0.25 and 0.75 seconds read `0:00.3` and `0:00.8`.                                                                                       | `formatTimeLabel`        |
| **A GIF without a loop plays twice.** For `loop: false`, the file says that the animation repeats once.                                                                                                                           | `getGifRepeat`           |
| **The box of an italic caption has the wrong size.** The older of the two video renderers measures the text in upright letters and draws it in italics.                                                                           | `renderCaptions`         |
| **A size just below one megabyte is shown as `1024.0 KB`.** 1,048,576 bytes are shown as `1.0 MB`.                                                                                                                                | `formatGifBytes`         |

### Chinese captions get spaces between the words

**The contract.** The parser of the captions sets `leadingSpace` on a word if a space comes before it, and leaves the field out otherwise. A test of the project says that Chinese words stay “without introducing spaces”. So a missing field means that there is no space.

**The error.** VerifyScript refutes this for the condition in [`segment.ts`](https://github.com/bhouston/Recordly/blob/verifyscript-contracts/electron/ipc/captions/segment.ts). It reads `word.leadingSpace !== false`, so a missing field counts as a space.

```ts
const words = [
  { text: '今天', startMs: 0, endMs: 500 },
  { text: '天气', startMs: 500, endMs: 1000 },
  { text: '很好', startMs: 1000, endMs: 1500 },
];

segmentCuesIntoPhrases([{ id: 'a', startMs: 0, endMs: 1500, text: '今天天气很好', words }], [])[0].text;
// '今天 天气 很好'
```

**The correct behavior.** `'今天天气很好'`. The app runs this step on every generated caption.

### The ruler of the timeline shows wrong times

**The contract.** [`formatTimeLabel`](https://github.com/bhouston/Recordly/blob/verifyscript-contracts/src/components/video-editor/timeline/core/time.ts) writes the time of a mark, and it gets the distance between two marks to choose the number of digits. The label has to give the time of its mark.

**The error.** VerifyScript refutes this for a distance of 250 ms. The function uses two digits only below 250 ms, so it rounds a quarter of a second to one digit.

```ts
calculateAxisScale(2000, 1600); // { intervalMs: 250, gridMs: 50 }
[0, 250, 500, 750, 1000].map((time) => formatTimeLabel(time, 250));
// ['0:00.0', '0:00.3', '0:00.5', '0:00.8', '0:01.0']
```

**The correct behavior.** `0:00.25` and `0:00.75`, with two digits for all marks of this ruler.

### A GIF without a loop plays twice

**The contract.** [`getGifRepeat`](https://github.com/bhouston/Recordly/blob/verifyscript-contracts/src/lib/exporter/gifExporterConfig.ts) gives the value for the option `repeat` of gif.js. Its documentation says that -1 means no repeat and 0 means forever.

**The error.** The function returns 1 for `loop: false`. The encoder of gif.js then writes a loop extension with the count 1. A player shows the animation, repeats it once and stops.

```ts
getGifRepeat(true); // 0, repeats forever
getGifRepeat(false); // 1, repeats once
```

**The correct behavior.** `getGifRepeat(false)` returns -1. The encoder then writes no loop extension, and the animation plays once. A test of the project expects the value 1 with the comment “play once”, so the intention is clear and only the value is wrong.

### The box of an italic caption has the wrong size

**The contract.** The renderer measures a caption to break its lines and to draw the box behind it. It has to measure with the font that it draws with.

**The error.** [`renderCaptions`](https://github.com/bhouston/Recordly/blob/verifyscript-contracts/src/lib/exporter/captionRenderer.ts) leaves the word `italic` out of the font for the measurement. The preview and the newer renderer include it. For the caption style `imanLuxury`:

```text
measure "Hello" with 700 30px "Playfair Display"
draw "Hello" with italic 700 30px "Playfair Display"
```

The function draws on a canvas, so we could write no contract for it.

**The correct behavior.** Both steps use the italic font, and the video has the same line breaks as the preview.

## Suspected bugs

| Suspected bug                                                                                                                                                                          | Affected                                       | Why we are not sure                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------- |
| A cut that lies after the end of the video adds time. `computeVideoSegments(5, [{ startMs: 8000, endMs: 9000 }])` starts with a segment from 0 to 8 seconds, although the video has 5. | `computeVideoSegments`                         | The editor may never store such a cut.                                                  |
| A pause that ffmpeg prints as `6.25e-05` seconds is read as 6.25 seconds.                                                                                                              | `parseSilenceIntervals`                        | ffmpeg writes such a number only for a pause that starts in the first 0.1 milliseconds. |
| With a microphone track and a mixed track, the export leaves out the mixed track and the sound of the video.                                                                           | `buildResolvedAudioPlan`                       | We did not see a recording with these two tracks.                                       |
| Two cuts that overlap are counted twice in the shift of the sound.                                                                                                                     | `computeTrimOffset`                            | The editor may prevent cuts that overlap.                                               |
| The platform name `darwin` counts as Windows, because it contains `win`.                                                                                                               | `normalizeLightningRuntimePlatform`            | The app passes only the names that a browser gives, such as `MacIntel`.                 |
| The timeline for the native export uses the length of the video stream in a case in which another function rejects it.                                                                 | `buildNativeStaticLayoutVideoTimelineSegments` | The case needs a file with a large difference between the two lengths.                  |
| The type of a file with a question mark in its name, such as `/a/what?.mp4`, is unknown.                                                                                               | `inferMimeType`                                | The function also gets URLs, where a question mark starts the parameters.               |

## Why coverage stops here

More than half of the functions are callbacks, or functions inside React hooks and other functions. Most of the others work with pixi.js objects, the canvas, the settings of the editor or asynchronous video decoders. The verified functions are the calculations on numbers, strings and small records: times, sizes, bitrates, zoom, captions and arguments for ffmpeg.

The table lists all 2,622 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                   | Functions | Example                               | Issue                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------ | --------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A callback, or a function inside or returned by another function                                             | 1,542     | `forEach` and `useCallback` callbacks | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                               |
| A type or function of Electron, pixi.js or another package                                                   | 238       | `AudioProcessorBase`                  | [#2203](https://github.com/bhouston/verifyscript/issues/2203), [#2451](https://github.com/bhouston/verifyscript/issues/2451), [#2198](https://github.com/bhouston/verifyscript/issues/2198)                                                                                                                               |
| Asynchronous functions                                                                                       | 236       | `prepareExportCursorAssets`           | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#2652](https://github.com/bhouston/verifyscript/issues/2652)                                                                                                                               |
| A type of the settings, the timeline or the export: a union, an optional or unknown field, or a generic type | 221       | `resolveSourceTrackGain`              | [#654](https://github.com/bhouston/verifyscript/issues/654), [#2666](https://github.com/bhouston/verifyscript/issues/2666), [#2410](https://github.com/bhouston/verifyscript/issues/2410), [#2411](https://github.com/bhouston/verifyscript/issues/2411), [#2460](https://github.com/bhouston/verifyscript/issues/2460)   |
| Arrays of objects, or an array as the result                                                                 | 72        | `buildNativeTrimSegments`             | [#598](https://github.com/bhouston/verifyscript/issues/598), [#2637](https://github.com/bhouston/verifyscript/issues/2637), [#2643](https://github.com/bhouston/verifyscript/issues/2643), [#2700](https://github.com/bhouston/verifyscript/issues/2700), [#3144](https://github.com/bhouston/verifyscript/issues/3144)   |
| A value of another module, or state of the module                                                            | 65        | `createAnimationState`                | [#2623](https://github.com/bhouston/verifyscript/issues/2623), [#2785](https://github.com/bhouston/verifyscript/issues/2785), [#2928](https://github.com/bhouston/verifyscript/issues/2928), [#3143](https://github.com/bhouston/verifyscript/issues/3143)                                                                |
| The canvas, the DOM, typed arrays and `process`                                                              | 54        | `renderArrow`                         | [#2245](https://github.com/bhouston/verifyscript/issues/2245), [#2662](https://github.com/bhouston/verifyscript/issues/2662), [#2776](https://github.com/bhouston/verifyscript/issues/2776), [#2627](https://github.com/bhouston/verifyscript/issues/2627), [#3140](https://github.com/bhouston/verifyscript/issues/3140) |
| A form of expression or loop, such as optional chaining or `new`                                             | 54        | `buildResolvedAudioPlan`              | [#2594](https://github.com/bhouston/verifyscript/issues/2594), [#2664](https://github.com/bhouston/verifyscript/issues/2664), [#2808](https://github.com/bhouston/verifyscript/issues/2808), [#3141](https://github.com/bhouston/verifyscript/issues/3141)                                                                |
| A default value of a parameter that is an object or is calculated                                            | 27        | `readStore`                           | [#2447](https://github.com/bhouston/verifyscript/issues/2447), [#2921](https://github.com/bhouston/verifyscript/issues/2921), [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2760](https://github.com/bhouston/verifyscript/issues/2760)                                                                |
| Arithmetic that the solver leaves undecided                                                                  | 23        | `getMp4ExportBitrate`                 | [#2549](https://github.com/bhouston/verifyscript/issues/2549), [#2552](https://github.com/bhouston/verifyscript/issues/2552)                                                                                                                                                                                              |
| A function as a parameter or result                                                                          | 21        | `watchChristmasIcons`                 | [#2576](https://github.com/bhouston/verifyscript/issues/2576), [#2419](https://github.com/bhouston/verifyscript/issues/2419), [#3142](https://github.com/bhouston/verifyscript/issues/3142)                                                                                                                               |
| JSX                                                                                                          | 19        | `PlaybackView`                        | [By design](../supported/files.md#jsx)                                                                                                                                                                                                                                                                                    |
| Forms of regular expressions, strings and URLs                                                               | 16        | `cueText`                             | [#2415](https://github.com/bhouston/verifyscript/issues/2415), [#2448](https://github.com/bhouston/verifyscript/issues/2448), [#2433](https://github.com/bhouston/verifyscript/issues/2433), [#2807](https://github.com/bhouston/verifyscript/issues/2807)                                                                |
| Maps, sets and dictionaries of objects                                                                       | 14        | `buildMetalFrames`                    | [#2195](https://github.com/bhouston/verifyscript/issues/2195), [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2752](https://github.com/bhouston/verifyscript/issues/2752)                                                                                                                               |
| A function in an object literal, or a function expression that a call receives                               | 7         | `hasOverlap`                          | [#2601](https://github.com/bhouston/verifyscript/issues/2601), [#2779](https://github.com/bhouston/verifyscript/issues/2779), [#2894](https://github.com/bhouston/verifyscript/issues/2894)                                                                                                                               |
| A method or field that other code may replace                                                                | 6         | `getRegionDisplaySpan`                | [By design](../verification.md#changes-to-built-ins-prototypes-and-methods)                                                                                                                                                                                                                                               |
| A file that reaches an import of JSON                                                                        | 4         | `routeMemoryTtlMs`                    | [#2202](https://github.com/bhouston/verifyscript/issues/2202)                                                                                                                                                                                                                                                             |
| An arrow function in a class field                                                                           | 2         | `PreviewFrameTexture`                 | [#2499](https://github.com/bhouston/verifyscript/issues/2499)                                                                                                                                                                                                                                                             |
| A file that reaches an import without a name                                                                 | 1         | `summarizeRendererAttempts`           | [#2500](https://github.com/bhouston/verifyscript/issues/2500)                                                                                                                                                                                                                                                             |

A function that calls a blocked function is in the row of that function. The type declarations of Electron and pixi.js contain errors that `tsc` skips and VerifyScript reports, which is why whole classes are in the second row.

VerifyScript also stops at an import of an SVG image or a web worker ([#3145](https://github.com/bhouston/verifyscript/issues/3145), [#3146](https://github.com/bhouston/verifyscript/issues/3146)). The branch gives these imports stand-ins, so they block no function there.

## Scope

The count covers all functions in the folders with the most calculation and parsing: `src/lib/exporter`, `src/lib/geometry`, `src/shared`, `src/components/video-editor/videoPlayback`, `src/components/video-editor/timeline`, `electron/ipc/captions`, `electron/ipc/cursor` and `electron/ipc/nativeVideoArgs`, and the files `src/components/video-editor/types.ts` and `src/lib/mediaTiming.ts`. We did not study the rest of the app: the other panels of the editor, the recorder, the settings, the cloud features, the other parts of the main process and the native code in Swift and C++. Tests are not counted. To find the blockers, we gave every function at the top level of a file and every class method a trivial contract in a copy of the branch.

[`vsc check --review`](../ai-agents.md#review-the-contract) looks at how much each contract states. 31 of the 205 contracts allow only one result for each permitted input, and 7 of these repeat the body of the function. 134 allow more than one result, because they state only a part of the behavior. The review gives no answer for the other 40. A `@requires` that is narrower than the types names a known limit, such as finite numbers or times below 10,000,000,000.

The branch rewrites some functions without a change of behavior. It names the types of some parameters and results, reads a group of a regular expression by its index, and replaces a callback with a loop. Stand-ins replace the images and a web worker while the check runs. The tests of the project give the same results before and after these changes. 19 tests fail both times, because they need the binary of ffmpeg or native helpers, and we installed the packages without their scripts.

[`src/verifyscript.test.mjs`](https://github.com/bhouston/Recordly/blob/verifyscript-contracts/src/verifyscript.test.mjs) states 42 properties of functions that VerifyScript does not prove, such as the parsers of captions and the conversion between cuts and clips. VerifyScript generates the inputs, and all properties hold for them.

We wrote each contract for a bug on the function itself or on a small model of its calculation. VerifyScript refuted it, and we confirmed each bug by calling the original function. For the box of an italic caption we recorded the calls on the canvas.

## Comparing check settings

All five checks stopped before the full report was available. The [store analysis profile](https://github.com/bhouston/verifyscript/issues/4157#issuecomment-8302693477) traces most of the work to checking copied values. Removing ambient declarations would change the type graph and omit targets.
