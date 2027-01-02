---
title: Formal Verification of Recordly
sidebar_label: Recordly
---

# Formal Verification of Recordly

[Recordly](https://github.com/webadderallorg/Recordly) records the screen and turns the recording into a video with zooms, captions and cursor effects. We used VerifyScript to formally check contracts on **205 functions and methods** and found **5 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/Recordly.git
cd Recordly
npm ci --ignore-scripts
npm run verify
```

## Example contract

[`clampMediaTimeToDuration`](https://github.com/bhouston/Recordly/blob/verifyscript-case-study/src/lib/mediaTiming.ts) keeps a time inside a video or an audio track. The preview and the export use it for the webcam, the background video and the sound. The contract says that the result is never negative or after the end, that a time inside the track stays the same, and what happens if the duration is unknown.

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

**The error.** VerifyScript refutes this for the condition in [`segment.ts`](https://github.com/bhouston/Recordly/blob/verifyscript-case-study/electron/ipc/captions/segment.ts). It reads `word.leadingSpace !== false`, so a missing field counts as a space.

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

**The contract.** [`formatTimeLabel`](https://github.com/bhouston/Recordly/blob/verifyscript-case-study/src/components/video-editor/timeline/core/time.ts) writes the time of a mark, and it gets the distance between two marks to choose the number of digits. The label has to give the time of its mark.

**The error.** VerifyScript refutes this for a distance of 250 ms. The function uses two digits only below 250 ms, so it rounds a quarter of a second to one digit.

```ts
calculateAxisScale(2000, 1600); // { intervalMs: 250, gridMs: 50 }
[0, 250, 500, 750, 1000].map((time) => formatTimeLabel(time, 250));
// ['0:00.0', '0:00.3', '0:00.5', '0:00.8', '0:01.0']
```

**The correct behavior.** `0:00.25` and `0:00.75`, with two digits for all marks of this ruler.

### A GIF without a loop plays twice

**The contract.** [`getGifRepeat`](https://github.com/bhouston/Recordly/blob/verifyscript-case-study/src/lib/exporter/gifExporterConfig.ts) gives the value for the option `repeat` of gif.js. Its documentation says that -1 means no repeat and 0 means forever.

**The error.** The function returns 1 for `loop: false`. The encoder of gif.js then writes a loop extension with the count 1. A player shows the animation, repeats it once and stops.

```ts
getGifRepeat(true); // 0, repeats forever
getGifRepeat(false); // 1, repeats once
```

**The correct behavior.** `getGifRepeat(false)` returns -1. The encoder then writes no loop extension, and the animation plays once. A test of the project expects the value 1 with the comment “play once”, so the intention is clear and only the value is wrong.

### The box of an italic caption has the wrong size

**The contract.** The renderer measures a caption to break its lines and to draw the box behind it. It has to measure with the font that it draws with.

**The error.** [`renderCaptions`](https://github.com/bhouston/Recordly/blob/verifyscript-case-study/src/lib/exporter/captionRenderer.ts) leaves the word `italic` out of the font for the measurement. The preview and the newer renderer include it. For the caption style `imanLuxury`:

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

The study selects exporter, geometry, playback, timeline and Electron helpers. Calculations for time, bitrates, captions and command arguments leave the canvas and asynchronous decoders unchecked. React hooks retain editor state in callbacks ([#491](https://github.com/bhouston/verifyscript/issues/491)). Constructing trim segments also requires operations on arrays of records ([#598](https://github.com/bhouston/verifyscript/issues/598)).
