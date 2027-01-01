# DOM contracts

The [browser declarations](index.d.ts) are loaded when `lib` in `tsconfig.json` or `--lib` includes `dom`. Pass each platform object as a parameter. Keep the modeled fields stable for the duration of the call, including live collections, layout measurements and network state. Only use fields available in the target browser. Reading most fields of a `Window` or `Location` of another origin throws, so pass one of the same origin. Another tab can change `localStorage` at any time, so read `Storage.length` once and pass the number.

A function can read [`AbortSignal.aborted`](https://dom.spec.whatwg.org/#dom-abortsignal-aborted) on a parameter that stays unchanged during the call. A [new controller](https://dom.spec.whatwg.org/#dom-abortcontroller-abortcontroller) in a local constant starts with `signal.aborted === false`. Only direct reads of that flag are supported on this local.

The [NodeList](https://dom.spec.whatwg.org/#interface-nodelist) length bound also applies to `NodeListOf<T>`. An optional `HTMLElement` field of a parameter exposes only its presence. A nullable [EventTarget](https://dom.spec.whatwg.org/#interface-eventtarget) can be tested with `instanceof Element`. On a nullable [SVGPathElement](https://svgwg.org/svg2-draft/paths.html#InterfaceSVGPathElement), check for null before calling [`getTotalLength()`](https://svgwg.org/svg2-draft/types.html#__svg__SVGGeometryElement__getTotalLength). The proof allows any floating-point result or a throw.

A function can return [`new Response(text, { status: 404 })`](https://fetch.spec.whatwg.org/#dom-response) and check `result.status`. The default is 200. Use a literal integer from 200 to 599 and omit the body or use null for 204, 205 and 304.

A local constant can hold a [detached HTML element](https://dom.spec.whatwg.org/#dom-document-createelement) created with a plain tag name and no options. Code can set `textContent`, `id`, `className` and `title` to strings. Return the element or null and compare the result directly with null.

Read [`Request.method` and `RequestInit.method`](https://fetch.spec.whatwg.org/#request-class) on parameters. The latter can be absent. Code and contracts can use `has` with one string literal on [Headers](https://fetch.spec.whatwg.org/#dom-headers-has), [FormData](https://xhr.spec.whatwg.org/#dom-formdata-has) and [URLSearchParams](https://url.spec.whatwg.org/#dom-urlsearchparams-has). Use a valid HTTP field name for headers. The answer stays the same while the object stays unchanged.

The global [`crypto.randomUUID()`](https://www.w3.org/TR/webcrypto-2/#Crypto-method-randomUUID) gives a fresh string with no uniqueness guarantee in a proof. String fields such as `hostname` can be read directly on [`new URL(text)`](https://url.spec.whatwg.org/#dom-url-url). Invalid addresses can throw. Both [`atob`](https://html.spec.whatwg.org/multipage/webappapis.html#dom-atob) and [`decodeURI`](https://tc39.es/ecma262/#sec-decodeuri-encodeduri) return an empty string on empty input. Only the result type is known for other inputs, which can also throw.

## Fields

| File                            | Specification                                                                                                                                                                          | Coverage                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [dom](dom.d.ts)                 | [DOM](https://dom.spec.whatwg.org/), [CSSOM View](https://drafts.csswg.org/cssom-view/), [Selection](https://w3c.github.io/selection-api/)                                             | The `Node` interface, with `nodeType`, parents, children and siblings. Class lists, styles and other collections, text lengths, range and selection offsets, element layout, `id`, `className`, `title` and `innerText`, and states such as `isConnected` and `inert`. `hidden` is missing because it can be the string [`"until-found"`](https://html.spec.whatwg.org/multipage/interaction.html#dom-hidden), although TypeScript declares it as a boolean. |
| [events](events.d.ts)           | [Pointer Events](https://w3c.github.io/pointerevents/), [UI Events](https://w3c.github.io/uievents/), [Touch Events](https://w3c.github.io/touch-events/)                              | Mouse, pointer, wheel, drag, keyboard, touch, progress, close, error, animation and transition events, with modifier keys, `type`, `key`, `code`, `pointerType` and flags such as `bubbles`                                                                                                                                                                                                                                                                  |
| [geometry](geometry.d.ts)       | [Geometry Interfaces](https://drafts.csswg.org/geometry/)                                                                                                                              | Points, rectangles and matrices                                                                                                                                                                                                                                                                                                                                                                                                                              |
| [observers](observers.d.ts)     | [Intersection Observer](https://w3c.github.io/IntersectionObserver/), [Resize Observer](https://drafts.csswg.org/resize-observer/)                                                     | Visible ratio, entry time and box sizes                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [forms](forms.d.ts)             | [HTML forms](https://html.spec.whatwg.org/multipage/forms.html)                                                                                                                        | Input, textarea, select, option, progress and meter values and limits, `value`, `name` and other text, `validity`, `options` and `labels`, and states such as `checked`, `disabled` and `required`                                                                                                                                                                                                                                                           |
| [tables](tables.d.ts)           | [HTML tables](https://html.spec.whatwg.org/multipage/tables.html), [lists](https://html.spec.whatwg.org/multipage/grouping-content.html)                                               | Row and cell positions, spans and list numbers                                                                                                                                                                                                                                                                                                                                                                                                               |
| [window](window.d.ts)           | [CSSOM View](https://drafts.csswg.org/cssom-view/), [HTML](https://html.spec.whatwg.org/multipage/)                                                                                    | Window, screen and visual viewport sizes, `document`, `location`, `navigator` and other objects of a `Window`, storage and history lengths, processor and touch point counts                                                                                                                                                                                                                                                                                 |
| [media](media.d.ts)             | [HTML media](https://html.spec.whatwg.org/multipage/media.html), [Media Source](https://w3c.github.io/media-source/)                                                                   | Image and video sizes, playback position, volume, ready states, flags such as `paused` and `muted`, buffered ranges and cues                                                                                                                                                                                                                                                                                                                                 |
| [canvas](canvas.d.ts)           | [HTML canvas](https://html.spec.whatwg.org/multipage/canvas.html)                                                                                                                      | Canvas and image dimensions, text metrics, paths, rectangles and transforms                                                                                                                                                                                                                                                                                                                                                                                  |
| [network](network.d.ts)         | [File API](https://w3c.github.io/FileAPI/), [WebSockets](https://websockets.spec.whatwg.org/), [Streams](https://streams.spec.whatwg.org/), [WebRTC](https://w3c.github.io/webrtc-pc/) | File names, types and sizes, the parts of a `URL`, parameter counts, status codes, connection states, queued bytes and stream high water marks                                                                                                                                                                                                                                                                                                               |
| [performance](performance.d.ts) | [High Resolution Time](https://w3c.github.io/hr-time/), [Resource Timing](https://w3c.github.io/resource-timing/)                                                                      | Clock samples, entry times and transfer sizes                                                                                                                                                                                                                                                                                                                                                                                                                |
| [webaudio](webaudio.d.ts)       | [Web Audio](https://webaudio.github.io/web-audio-api/)                                                                                                                                 | Sample rates, buffer sizes, channel counts, analyser and panner settings                                                                                                                                                                                                                                                                                                                                                                                     |
| [webcodecs](webcodecs.d.ts)     | [WebCodecs](https://w3c.github.io/webcodecs/)                                                                                                                                          | Frame sizes, timestamps, chunk lengths and queue sizes                                                                                                                                                                                                                                                                                                                                                                                                       |
| [devices](devices.d.ts)         | [Gamepad](https://w3c.github.io/gamepad/), [Geolocation](https://w3c.github.io/geolocation/)                                                                                           | Button values, coordinates and error codes                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [indexeddb](indexeddb.d.ts)     | [Indexed Database](https://w3c.github.io/IndexedDB/)                                                                                                                                   | Database versions                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [css](css.d.ts)                 | [CSSOM](https://drafts.csswg.org/cssom/)                                                                                                                                               | Style and rule counts and unit values                                                                                                                                                                                                                                                                                                                                                                                                                        |

The bounds follow the Web IDL types.

- `double` and `float` fields exclude NaN and infinities. `unrestricted double` fields such as `DOMRect.width`, `HTMLMediaElement.duration` and `HTMLInputElement.valueAsNumber` allow them.
- A smaller range is used only when the specification guarantees it for every object. For example, `maxLength` is at least -1, `colSpan` is 1 through 1,000 and `volume` is 0 through 1. A script can construct an event with any value, so `PointerEvent.pressure` is only known to be finite.
- Layout offsets can be negative. Range endpoints can refer to different containers, so a larger start offset than end offset is possible.
- For 64-bit fields such as file sizes and offscreen canvas dimensions, callers must supply JavaScript safe integers.
- A boolean field is `true` or `false`, and nothing relates it to another field. For example, `Range.collapsed` says nothing about the two offsets.
- A string field can have any text, also when TypeScript lists its values, as for `document.visibilityState`. Compare it with the value you need.
- A field such as `element.classList` or `window.location` holds another interface of the pack, so `element.childNodes.length` works. Nothing relates `element.children` to `element.childNodes`, or the objects of two parameters.
- A field that can be `null`, such as `element.parentElement`, `element.textContent` or `input.selectionStart`, needs a comparison with `null` before it is used. TypeScript declares `document.body`, `document.head`, `document.documentElement` and `document.location` without `null`, but the [specification](https://html.spec.whatwg.org/multipage/dom.html#dom-document-body) allows it, so the pack does too.
- Boolean, string, object and nullable fields are included only if the current stable Chrome, Firefox and Safari all have them, according to [MDN's compatibility data](https://github.com/mdn/browser-compat-data). In a browser without a field, it reads as `undefined`. Some numeric fields are not in all three: `Touch` and `TouchList`, `BlobEvent.timecode`, `PerformanceResourceTiming.responseStatus`, `drawingBufferFormat` and `GPUSupportedLimits.maxImmediateSize`. Check that the target browser has them.
- `node.nodeType` is from 1 through 11 on every type of node. The constants, such as `node.TEXT_NODE`, are on `Node` only. A class or interface named `Node` in your code keeps its own meaning.
- Constants such as `event.DOM_DELTA_LINE` and `socket.OPEN` have exact values.
- An interface repeats the element layout, event and playback members that it inherits.
- An interface with floating fields needs the default numeric mode. `--safe-integer` accepts the interfaces whose fields are all integers.

The [textarea example](../../../../examples/platform/textarea.vts) counts the characters a user can still type. Without the check for -1, the count could be negative.

## Methods

```text
// Seconds of media available after the current position.
export function bufferedAhead(buffered: TimeRanges, media: HTMLMediaElement): float64
  ensures result >= 0;
{
  if (buffered.length === 0) return 0;
  const ahead = buffered.end(buffered.length - 1) - media.currentTime;
  return ahead > 0 ? ahead : 0;
}
```

`TimeRanges.start` and `end` require an index below `length`. Without the test for an empty range, the call fails the check.

Event handlers can call `preventDefault`, `stopPropagation` and `stopImmediatePropagation`. The pack also covers `performance.now`, `hasAttribute`, `hasChildNodes`, `DOMTokenList.contains`, `URLSearchParams.has`, `getPropertyValue`, `substringData`, `hasPointerCapture`, timer cancellation, and calls such as `disconnect` that release a resource. Each [`performance.now()`](https://www.w3.org/TR/hr-time-3/#dom-performance-now) call has a fresh finite, nonnegative result. Nothing relates two samples.

A verified call must keep every modeled field unchanged. The pack leaves out methods that can change one, such as `pause`, `scrollTo`, `focus`, `setSelectionRange` and `WebSocket.close`. It also leaves out fields that can change while a script runs, such as `AudioContext.currentTime`, `AudioParam.value`, [`HTMLImageElement.complete`](https://html.spec.whatwg.org/multipage/embedded-content.html#dom-img-complete), `Document.cookie` and `lastModified`, `buffered`, `played` and `seekable` of a media element, which are [computed at each read](https://html.spec.whatwg.org/multipage/media.html#dom-media-buffered), fields that a method in the pack changes: [`defaultPrevented`](https://dom.spec.whatwg.org/#dom-event-defaultprevented), `returnValue`, `cancelBubble`, `MediaStreamTrack.readyState`, and [`XMLHttpRequest.responseText`](https://xhr.spec.whatwg.org/#the-responsetext-attribute), which can throw, as can `Window.localStorage`, `Window.sessionStorage` and `SourceBuffer.buffered`.

Code can still read a field that the pack leaves out if TypeScript declares it as a number, a string or a boolean, or as one of these or `null`. The proof knows only that type. Each read gives a value of its own and can throw, and a contract cannot name the field.

### An element that can be null

A parameter can have a type such as `HTMLElement | null`. Compare it with `null`, or test it as in `if (!element)`, before the function uses it. The function can then pass it to one that takes an `HTMLElement`. A parameter that can be `undefined` is unsupported.

### Selectors

`element.matches('button.primary, [data-open="true"]')` works in code and in a contract. With a literal text of names, classes, IDs and attributes the call cannot throw, and the answer stays the same until something changes the page. With `--isolated`, the method is unsupported. With any other selector, such as a variable or `':popover-open'`, only code can call the method. It can then throw, and each call gives an answer of its own.

### The position of an element

Code can read a field of `element.getBoundingClientRect()`, in place or through a `const`. Each call gives new values, which can be any number, so nothing relates two calls. The code cannot change the result or pass it to another function, and a contract cannot call the method. With `--isolated`, it is unsupported.

### Fields that code sets

Code can set the drawing state of a canvas, such as `context.lineWidth = 2`, `context.fillStyle = 'red'` or `context.globalAlpha *= 0.5`, and a contract can name it, as in `@ensures context.lineWidth === 2`. A postcondition reads what the function leaves.

- [The canvas ignores some values](https://html.spec.whatwg.org/multipage/canvas.html#dom-context-2d-linewidth), such as a width of 0, and some browsers round a number to float32. So the proof knows the new value of `lineWidth`, `miterLimit`, `globalAlpha`, `lineDashOffset`, `shadowBlur`, `shadowOffsetX` and `shadowOffsetY` if it is in the range that the specification keeps and has an exact float32, as 1 and 1.5 do and 0.1 does not. For a variable, state `@requires Math.fround(width) === width`.
- It also knows `imageSmoothingEnabled` and the keywords of `lineCap`, `lineJoin`, `textAlign`, `textBaseline`, `direction` and `globalCompositeOperation`. After any other text, and for a color, a font or a filter, it knows nothing.
- A read of `fillStyle` or `strokeStyle` is an error, because it can give a `CanvasGradient` or a `CanvasPattern`. Code can store a parameter of these types there.
- Two parameters can be the same context, so a write to `a.lineWidth` forgets `b.lineWidth`. A call of a method without a result, such as `restore`, forgets the drawing state of every context.

Code can also set any other field that TypeScript declares as writable, such as `element.hidden = true` or `canvas.width = 5`. Such a write can change more than its field, for example the layout. So the proof forgets every field of every DOM object, and also whether a field such as `firstElementChild` is null. The write can throw. The proof assumes that no code of the project runs during the write, such as a setter of a custom element. With `--isolated`, code can set only the fields that the pack declares with `set`.

A function can pass a DOM object to another function with a contract. The caller then forgets what the called function can change, and knows what its postconditions say.

A class method can write to a DOM object too, but it cannot read a field of one after that. Read the field into a `const` before the write. The same holds for an object with an interface or object type of your own, if some code gives it a DOM object, or a value of the type `any` or `unknown`, and the DOM has a writable field of that name.

TypeScript also accepts a DOM object for a parameter of your own type, such as `{ lineWidth: number }`. The proof of a function with a contract that changes such a parameter assumes that no caller passes a DOM object. VerifyScript refuses code that passes one, directly as in `thin(context)`, or inside another value, such as an array, a field of an object or the argument of a callback. It also refuses code that passes a value of the type `any` or a cast from `unknown` directly to the function. It does not find:

- a value of the type `any` or `unknown` that gets another type in another place, as in `const line: Line = value`,
- a write with a calculated key, as in `line[key] = 1`, or a function with `@trusted`,
- any of these calls with `--isolated`, or in code outside the check.

The same limits apply to a DOM object that code stores in a field of a class.

### Fields of a global

Code can also read a scalar field of a global such as `navigator` or `screen`, and one of an object in it, as in `document.children.length`, if a test such as `typeof navigator !== 'undefined'` comes first. Each read of a global gives a value of its own, so `navigator.onLine` can change between two reads.

Also missing are methods whose result can be null, such as `getAttribute` and `Storage.getItem`, the ARIA fields such as `role` and `ariaLabel`, `Window.top` and `Window.parent`, `XMLHttpRequest.responseXML`, which can throw, and fields with several object types, such as `FileReader.result` and `HTMLMediaElement.srcObject`.

## Checking graphics calls

An isolated synchronous method can call a graphics method on a required parameter, such as `gl.drawArrays(gl.TRIANGLES, 0, 3)` on a `WebGL2RenderingContext` or `buffer.destroy()` on a `GPUBuffer`. The verifier assumes the graphics object is a host object distinct from the class instance. It checks the arguments and keeps the receiver’s fields unchanged by the host call. In isolated JavaScript without an explicit `lib`, a graphics type in a JSDoc `@param` selects the WebGL and WebGPU declarations. Explicit contract approvals still apply.

```text
function draw(gl: WebGL2RenderingContext, firstIndex: int, count: int): void
  requires 0 <= firstIndex && firstIndex <= Int32.MAX_VALUE;
  requires 0 <= count && count <= Int32.MAX_VALUE;
{
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.clear(gl.COLOR_BUFFER_BIT + gl.DEPTH_BUFFER_BIT);
  gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, firstIndex * 4);
}
```

Without the `* 4`, the call is rejected because the byte offset must be a multiple of the index size.

- [Canvas paths](https://html.spec.whatwg.org/multipage/canvas.html#building-paths) require nonnegative radii for `arc`, `arcTo` and `ellipse`. The direction of `arc` and `ellipse` is optional. These arguments must be safe integers. `roundRect` takes one nonnegative radius or none. `fill`, `clip` and `isPointInPath` take an optional fill rule, `'nonzero'` or `'evenodd'`. The other path, rectangle and transform methods accept any number and need the default numeric mode. These contracts cover `Path2D` and both regular and offscreen 2D contexts.
- [WebGL](https://registry.khronos.org/webgl/specs/latest/1.0/) and [WebGL 2](https://registry.khronos.org/webgl/specs/latest/2.0/) check calls whose arguments are all numbers or booleans. The conditions are the ones that generate `INVALID_ENUM`, `INVALID_VALUE` or `INVALID_OPERATION` from the arguments alone: enums, clear masks, signed 32-bit sizes, vertex and index offsets, blend factor pairs, mip level counts, and format and type combinations.
- [WebGL extensions](https://registry.khronos.org/webgl/extensions/) cover instancing, indexed draw buffer blending, and the constants for compressed and 16-bit textures, anisotropy, half floats and blend minimum and maximum.
- [WebGPU](https://gpuweb.github.io/gpuweb/) checks draw, dispatch, viewport, scissor and stencil arguments. The instance count and the arguments after it are optional, as are the second and third dispatch count. Dispatch counts are limited to 65535, the default that every device supports.

Calls with fractional parameters, such as `clearColor`, `lineWidth` and `setViewport`, need the default numeric mode. Safe-integer mode rejects them.

### WebGL constants

The contexts have the constants that these calls accept or return, plus the vertex, pixel and uniform types. Write a texture unit after `gl.TEXTURE7` as `gl.TEXTURE0 + unit`, and a color attachment after `gl.COLOR_ATTACHMENT3` as `gl.COLOR_ATTACHMENT0 + index`. Add distinct clear bits to combine them.

### WebGPU flags and limits

Pass `GPUBufferUsage`, `GPUTextureUsage`, `GPUShaderStage`, `GPUMapMode` or `GPUColorWrite` as a parameter to use its flags.

Each maximum in `GPUSupportedLimits` is at least the default for compatibility mode, which every device meets. The two offset alignments are from 32 to 256, so `offset % limits.minUniformBufferOffsetAlignment` never divides by zero.

### What is not checked

- The state of the context or encoder: bound objects, the current program, framebuffer completeness, active queries and mapped buffers.
- Buffer bounds and attachment dimensions.
- Device limits in WebGL, such as the largest texture, the number of vertex attributes and the number of samples.
- Calls that take an object, string, array or `null`, such as `bindBuffer`, `uniform1f`, `setBindGroup` and `writeBuffer`.

WebGL calls follow the core specification. Values that only an enabled extension accepts, such as `UNSIGNED_INT` indices in WebGL, are rejected. Integer arguments must fit their Web IDL type, so write a full stencil mask as `0xffffffff` and not `-1`. VerifyScript does not track changes to paths, framebuffer contents or encoder state.
