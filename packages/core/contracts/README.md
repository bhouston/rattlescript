# Platform contracts

A contract pack gives VerifyScript a small, trusted model of an external API.
The `es` pack is always loaded. As in TypeScript, `lib` selects `dom` and
`types` selects `node`. The verifier assumes the ranges and
read behavior you declare. It cannot check that the host honors them.

A bundled pack does not change the types of your program. Where TypeScript's own
library declares the same field, your code keeps that type. The pack only says
what a checked function can rely on. Code that assigns `element.textContent` has
no type error, but a checked function can only assign to the fields that a pack
declares with [`set`](#declare-a-field-that-code-can-set).

Install the CLI with `npm install --save-dev verifyscript` and run it from a
`package.json` script or with `npx vsc`. The `node` pack also needs
`npm install --save-dev @types/node` in your project.

```sh
vsc check --lib es2022,dom --types node webgpu.vts buffer.vts
```

```ts
import { verify } from '@verifyscript/core';

const report = await verify(['buffer.vts'], { compilerOptions: { types: ['node'] } });
```

## JavaScript standard library

The [ES guide](es/README.md) covers the supported Math and Number operations, dates, typed arrays, ArrayBuffer and DataView. The [pixel example](../../../examples/platform/pixel.vts) verifies a clamped adjustment. The [audio example](../../../examples/platform/es.vts) reads the last two bytes of a DataView with a caller-selected byte order. The [date example](../../../examples/platform/dates.vts) turns a weekday into a Monday-first column.

## Browser APIs

The [DOM guide](dom/README.md) covers layout measurements, file sizes, canvas paths and graphics call arguments.

The [dom pack](dom/index.d.ts) models the width and height of
[HTMLCanvasElement](https://html.spec.whatwg.org/multipage/canvas.html#htmlcanvaselement)
and [ImageData](https://html.spec.whatwg.org/multipage/imagebitmap-and-animations.html#imagedata).
Both interfaces expose dimensions as
[Web IDL unsigned long](https://webidl.spec.whatwg.org/#idl-unsigned-long),
so the pack allows every integer from 0 to 4,294,967,295 inclusive.
This is a conservative bound. A browser can impose smaller allocation limits.

[The canvas example](../../../examples/platform/canvas.vts) finds the left
coordinate of a right-aligned image. It assumes both dimensions fit.
A canvas can be resized in JavaScript. Its dimensions must remain stable
for the duration of the verified call.

The same unsigned bounds apply to
[ImageBitmap](https://html.spec.whatwg.org/multipage/imagebitmap-and-animations.html#imagebitmap)
dimensions, [HTMLImageElement](https://html.spec.whatwg.org/multipage/embedded-content.html#htmlimageelement)
dimensions including `naturalWidth` and `naturalHeight`, and
[HTMLVideoElement](https://html.spec.whatwg.org/multipage/media.html#htmlvideoelement)
dimensions including `videoWidth` and `videoHeight`.
[The square crop example](../../../examples/platform/video.vts) uses the decoded frame size.
The element's layout may differ.

Other supported fields include the following.

- [NodeList and HTMLCollection](https://dom.spec.whatwg.org/#old-style-collections)
  provide unsigned 32-bit lengths. A live collection must stay unchanged during the call.
- [Response](https://fetch.spec.whatwg.org/#response-class) and
  [XMLHttpRequest](https://xhr.spec.whatwg.org/#interface-xmlhttprequest)
  expose status as a [Web IDL unsigned short](https://webidl.spec.whatwg.org/#idl-unsigned-short).
  The model permits 0 through 65,535, including zero for an unavailable status.
  [XMLHttpRequest.readyState](https://xhr.spec.whatwg.org/#the-readystate-attribute)
  ranges from 0 through 4.

### WebGL and WebGPU

Use the same `dom` pack for both APIs.

```sh
vsc check --lib es2022,dom draw.vts webgpu.vts
```

[WebGL](https://registry.khronos.org/webgl/specs/latest/1.0/) and
[WebGL 2](https://registry.khronos.org/webgl/specs/latest/2.0/) expose
`drawingBufferWidth` and `drawingBufferHeight` as nonnegative sizes of
type `GLsizei`, a signed 32-bit integer. The pack permits zero and makes
no assumption that the drawing buffer matches the canvas.
[The pixel count example](../../../examples/platform/viewport.vts) bounds each
dimension before multiplying to keep the area within the safe integer range.

The pack also gives exact values for context constants such as
`gl.TRIANGLES`, `gl.RGBA` and WebGL 2's `gl.INVALID_INDEX`, and checks the
arguments of calls that take only numbers and booleans. It models
`WebGLActiveInfo.size` and `.type`, plus the range and precision fields of
`WebGLShaderPrecisionFormat`. [Checking graphics calls](dom/README.md#checking-graphics-calls)
lists what is covered and what is not.

For [WebGPU](https://www.w3.org/TR/webgpu/), pass objects such as
`GPUTexture`, `GPUBuffer` and `GPUSupportedLimits` directly to verified functions.
For example, pass `device.limits` from the caller.
[The storage binding example](../../../examples/platform/webgpu.vts) caps the
remaining bytes in a buffer at `limits.maxStorageBufferBindingSize`.

The pack covers texture dimensions, mip and sample counts, buffer sizes,
usage flags, device limits, query counts, adapter subgroup sizes and shader
compilation message locations. Unsigned 32-bit fields allow 0 through
4,294,967,295. Device limits start at the defaults that every device meets. For 64-bit fields (buffer and binding sizes and compilation
message locations), the caller must supply values within JavaScript's safe
integer range. Only use fields exposed by the target browser.

[The drawing example](../../../examples/platform/draw.vts) sets a viewport and
draws one triangle. VerifyScript checks signed 32-bit coordinates and nonnegative
signed 32-bit sizes for `viewport` and `scissor`. For `drawArrays`, it checks
the seven primitive modes and nonnegative signed 32-bit values for `first` and
`count`. `GPUComputePassEncoder.dispatchWorkgroups(x, y, z)` takes one to
three dimensions. The pack uses 0 through 65,535 per dimension, a portable
subset of the [WebGPU limits](https://www.w3.org/TR/webgpu/#limits).

These checks cover the declared arguments. The caller must still provide the
right GPU state, pipelines, vertex data, alignment and live resources.

## Functions of Node modules

The Node pack has a contract for [`existsSync`](https://nodejs.org/api/fs.html#fsexistssyncpath), which checked code can import from `node:fs`. The pack
declares it in `declare module 'verifyscript:fs'`, a module that no code imports, so the types of `node:fs` stay those of
`@types/node`. See the [Node guide](node/README.md#functions-that-you-import).

## Node buffers

See the [Node guide](node/README.md) for more examples and supported interfaces.

The [node pack](node/index.d.ts) uses the largest
[documented Buffer length](https://nodejs.org/api/buffer.html#bufferconstantsmax_length)
across supported architectures as its upper bound. The supported reads
require an explicit integer offset. Each call must satisfy
`0 <= offset && offset <= length - width`.

| Node method                                                                                                                                        | Width in bytes |          Inclusive result range |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------: | ------------------------------: |
| [readUInt8](https://nodejs.org/api/buffer.html#bufreaduint8offset)                                                                                 |              1 |                           0–255 |
| [readUInt16LE](https://nodejs.org/api/buffer.html#bufreaduint16leoffset), [readUInt16BE](https://nodejs.org/api/buffer.html#bufreaduint16beoffset) |              2 |                        0–65,535 |
| [readUInt32LE](https://nodejs.org/api/buffer.html#bufreaduint32leoffset), [readUInt32BE](https://nodejs.org/api/buffer.html#bufreaduint32beoffset) |              4 |                 0–4,294,967,295 |
| [readInt8](https://nodejs.org/api/buffer.html#bufreadint8offset)                                                                                   |              1 |                     −128 to 127 |
| [readInt16LE](https://nodejs.org/api/buffer.html#bufreadint16leoffset), [readInt16BE](https://nodejs.org/api/buffer.html#bufreadint16beoffset)     |              2 |               −32,768 to 32,767 |
| [readInt32LE](https://nodejs.org/api/buffer.html#bufreadint32leoffset), [readInt32BE](https://nodejs.org/api/buffer.html#bufreadint32beoffset)     |              4 | −2,147,483,648 to 2,147,483,647 |

[readUIntLE](https://nodejs.org/api/buffer.html#bufreaduintleoffset-bytelength)
and [readUIntBE](https://nodejs.org/api/buffer.html#bufreaduintbeoffset-bytelength)
accept an offset and a byte length from 1 through 6. The verifier checks that
all bytes fit and bounds the result by the selected width. Only the fixed-width
readers above model the exact value from the underlying bytes.

As a [Uint8Array subclass](https://nodejs.org/api/buffer.html#buffer),
a Buffer also supports indexed reads with values from 0 to 255. VerifyScript
requires `0 <= index && index < length` before each read.
[The PCM audio example](../../../examples/platform/audio.vts) combines two
indexed bytes with a signed high byte to decode a 24-bit sample.

[The buffer example](../../../examples/platform/buffer.vts) combines two reads
into a 24-bit value. VerifyScript checks both offsets and the result range.
The final postcondition gives the exact value in terms of three indexed bytes.
Swapping LE and BE breaks the proof. Reads on the same receiver share stable bytes.

## Add a local pack

Save an ambient interface in a `.d.ts` file of your project, such as
`sensor.d.ts`. You can also pass its path with the files to check.

```ts
interface Sensor {
  /** @range 0 100 */
  readonly humidity: uint8;
}
```

- Use `int`, `NonNegativeInteger`, `uint8` or `uint32` for safe integer fields, indexed element results and integer reads. A narrower inclusive `@range min max` must fit the declared type. A plain `number` field or read still needs an explicit range. Use `readonly [index: number]: uint8` for byte elements with a nonnegative `length`, or specify `@elements min max` on the interface.
- A `readonly` field of type `boolean` or `string` takes no tags. It can have any value of its type.
- A `readonly` field can hold an object of another contract interface in the same file, in a bundled pack or in a contract file that is loaded earlier. Each path, such as `url.searchParams`, has its own inputs. Two paths or two parameters can hold the same object, and the checker assumes neither that they do nor that they do not.
- Add `| null` to the type of a field that can be null. Compare the field with `null` before you use it, or give a default with `??`. `!` is an obligation: the checker proves that the value is not null. Tests such as `if (node.parentElement)` and `?.` are unsupported, as are fields that can be `undefined`.
- In mixed mode, floating fields can use `float64`, `float32`, `FiniteNumber` or `NormalizedFloat`. The verifier assumes these domains on entry. Annotations never round, wrap or clamp values.
- A reader also needs a nonnegative `length` field and a method with one
  required numeric offset and a numeric result. Put `@reads width` and any additional range on separate JSDoc lines as in [the Node pack](node/index.d.ts).
- Use the interface directly as a parameter type. Read fields in contracts
  or executable code. Reads with only a range and width are allowed in executable code.
  For exact integer reads, add `@encoding le` or `@encoding be` with a width of 1, 2 or 4
  and the matching signed or unsigned range. DataView uses `@encoding view`.
  Encoded reads and indexed elements are also available in proof expressions.
  A `const` can name a nested object or a field that can be null, as in `const nodes = element.childNodes`. Comparing objects,
  `let` and forwarding an object to another function are unsupported.

### Specify allowed method arguments

Add a method to an ambient interface in a pack. Each `@requires` is an
obligation for the caller. After proving those obligations, VerifyScript can
use each `@ensures` as a trusted fact about the return value.

```ts
interface WindowReader {
  /** @range 0 Uint16.MAX_VALUE */
  readonly length: NonNegativeInteger;

  /**
   * @requires start <= end
   * @requires end <= this.length
   * @ensures result === end - start
   */
  span(start: NonNegativeInteger, end: NonNegativeInteger): NonNegativeInteger;
}
```

A caller can establish the bounds using its own preconditions or control flow.

```text
export function remaining(reader: WindowReader, start: number): number
  requires 0 <= start && start <= reader.length;
  ensures 0 <= result && result <= reader.length;
{
  return reader.span(start, reader.length);
}
```

Removing the caller's `requires` makes the check fail at `reader.span`.
The verifier reports a counterexample when it finds one.

- Use named numeric, `boolean`, `string` or `bigint` parameters. A numeric parameter type is a caller obligation. An optional parameter, as in `end?: uint32`, is `undefined` when the caller omits it. Compare it with `undefined` before a clause uses it, as in `@requires end === undefined || end > 0`. A caller cannot pass `undefined` itself. A result type is a trusted guarantee. Instance methods with explicit numeric types such as `setStencilReference(reference: uint32): void` can omit additional clauses. Otherwise put at least one clause on the method, one expression per JSDoc line. Overloads are unsupported.
- Refer to parameters by name, fields as `this.field`, and the return value as
  `result` in postconditions. Clauses cannot read a field that can be null. Scalar literals, arithmetic, comparisons, boolean
  operators and conditional expressions follow VerifyScript's usual rules.
  A string has `.length` and can be compared with a string literal.
  Calls and indexing inside these clauses are unsupported.
- Call methods directly in executable code. Each call gets a fresh result.
  Store it in a local to reuse it or check an assertion about it. A `void`
  entry point can have preconditions and early returns.
- Use mixed mode for calls with both integer and floating types. In pack declarations plain `number` retains safe integer semantics unless a static method uses the legacy `@float64` tag. Mode-dependent `@intrinsic` declarations keep `number`. See the [ES pack](es/index.d.ts) for examples.
- Calls must preserve every modeled field and byte of every object, including through aliases.
  Leave out a field that a method in the pack changes, such as `Event.defaultPrevented`. This includes a field that holds another object.
  Effects outside this model, such as recording GPU commands, are allowed.
  A method must return for every permitted input, and its declared return type
  and postconditions must hold. Inconsistent guarantees can invalidate later proofs.

Review packs as trusted code. Supply objects with stable fields, stable contents, ordinary
side-effect-free reads, and no detached or changing backing storage. A
proxy, overridden method, or inaccurate declaration can invalidate a proof.

### Declare a field that code can set

Use `get` and `set` for a field that code can write or that can change during a call.

```ts
interface Heater {
  /** @ensures 0 <= result && result <= 100 */
  get power(): float64;
  /** @requires value >= 0 */
  set power(value: float64);
}
```

Each read has a value of its own, so `heater.power` can differ from the last value that code set. The `@ensures` of `get`
must hold for every read. A contract of a function cannot read such a field.

To relate the two, state what a read gives after the write with `@ensures` on `set`, where `this.power` is the field:

```ts
interface Lamp {
  get level(): float64;
  /** @ensures !(0 <= value && value <= 1) || this.level === value */
  set level(value: float64);
}
```

Reads then give the same value until code sets the field of any object or calls a method without a result, and contracts of functions can read it. Such a `get` has no tags of its own and gives a `float64`, a floating alias such as `NormalizedFloat`, a boolean or a string.

Leave out `get` or `set` to allow only one of the
two. `set` can also take library objects, listed after the scalar type, as in `value: string | CanvasGradient`. The verifier assumes that a write changes no `readonly` field of any object.
