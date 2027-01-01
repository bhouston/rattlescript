# Node.js contracts

The [Node pack](index.d.ts) is loaded when `types` in `tsconfig.json` or
`--types` includes `node`, which needs the `@types/node` package. Use the interface names below on parameters.
Pass the actual Node objects from your JavaScript or TypeScript caller.

## Selecting a byte

A precondition on the buffer length makes the random range valid. The
exclusive upper bound on the returned index then proves the byte access safe.

```text
export function pick(c: NodeCrypto, b: Buffer): number
  requires 1 <= b.length && b.length < 281474976710656;
  ensures 0 <= result && result <= Uint8.MAX_VALUE;
{
  return b[c.randomInt(0, b.length)];
}
```

Pass the namespace imported with `import * as crypto from 'node:crypto'`
as the first argument. The pack models the synchronous two-argument form of
[`randomInt`](https://nodejs.org/api/crypto.html#cryptorandomintmin-max-callback).
The arguments must be safe integers with `0 < max - min < 2 ** 48`.
Each call has a fresh result in the half-open interval from `min` to `max`.
The proof covers the range only.

## Buffer reads

Supply stable, attached [Buffers](https://nodejs.org/api/buffer.html) and
an explicit offset. For a read of `width` bytes, prove
`0 <= offset && offset <= b.length - width`.

| Methods                                                                  | Width                                      | Result                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------ | -------------------------------------------------------- |
| `readInt8`, `readUInt8` and the 16-bit and 32-bit LE/BE variants         | 1, 2 or 4                                  | Exact signed or unsigned value in terms of indexed bytes |
| `readIntLE`, `readIntBE`, `readUIntLE`, `readUIntBE`                     | 1 through 6, passed as the second argument | Signed or unsigned integer range for that width          |
| `readBigInt64LE`, `readBigInt64BE`, `readBigUInt64LE`, `readBigUInt64BE` | 8                                          | Signed or unsigned 64-bit `bigint` range                 |

`readFloatLE`, `readFloatBE`, `readDoubleLE` and `readDoubleBE` check the same
offsets, with widths 4 and 8. The result can be `NaN` or an infinity, so test it
with `Number.isFinite` before relying on it.

All unsigned reads also accept the `Uint` spelling in place of `UInt`.
The [fixed-width example](../../../../examples/platform/buffer.vts) uses exact byte
semantics. Variable-width and 64-bit reads provide bounds only. Save the
result in a local to refer to it more than once.

- `b[i]` needs `0 <= i && i < b.length`.
  [`b.at(i)`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/TypedArray/at)
  also accepts negative indices down to `-b.length`. This excludes
  out-of-bounds calls that would return `undefined`.
- [`indexOf`](https://nodejs.org/api/buffer.html#bufindexofvalue-byteoffset-encoding)
  and `lastIndexOf` return either `-1` or a valid index. `includes` returns
  a boolean and is always false for an empty buffer. The pack accepts a
  byte from 0 through 255 for these searches to avoid implicit
  truncation, and an optional start offset. There is no guarantee relating a search result to byte contents.

## Functions that you import

```ts
import fs from 'node:fs';

/** @ensures result === 0 || result === 1 */
export function count(path: string): number {
  return fs.existsSync(path) ? 1 : 0;
}
```

| Function                                                                               | Argument | Contract                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`existsSync`](https://nodejs.org/api/fs.html#fsexistssyncpath) from `node:fs` or `fs` | A string | Any boolean. Two calls are unrelated, because the file can appear or disappear between them. A result of `true` says nothing about a later `statSync` or `readdirSync`, which need [contracts of your own](https://verifyscript.org/docs/contracts#where-contracts-come-from) and can throw. |

A declaration of the project, as in `declare module 'node:fs'`, takes the place of this contract.

A function such as [`net.createConnection`](https://nodejs.org/api/net.html#netcreateconnectionport-host-connectlistener)
reports the outcome through events. The verifier checks a [socket probe](../../../docs/docs/supported/async.md#socket-probes)
with one timer and two one-shot listeners in an awaited promise. For more complex handlers,
put the socket, its listeners and the timer in a function that returns the outcome, and
mark it with `@trusted`. Its callers are checked for every outcome that its contract allows.

```ts
/**
 * @trusted
 * @ensures true
 */
function connect(port: number, host: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection(port, host);
    // ...
  });
}
```

## Files, streams and sockets

The [progress example](../../../../examples/platform/progress.vts) combines
`WriteStream`, `ReadStream` and `Stats` to size a terminal progress bar.

| Interface                        | Source                                                                                                                                        | Contract                                                                                                                                                                                              |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Stats`                          | [`fs.stat`](https://nodejs.org/api/fs.html#class-fsstats)                                                                                     | Nonnegative sizes, counts and owner ids. Finite timestamps and device ids. `isFile()`, `isDirectory()` and `isSymbolicLink()` return an unknown boolean on each call, so save the result in a local.  |
| `ReadStream`                     | [`fs.createReadStream`](https://nodejs.org/api/fs.html#class-fsreadstream)                                                                    | Nonnegative `bytesRead`, queue length and high water mark. Boolean stream states and `pending`.                                                                                                       |
| `Readable`, `Writable`, `Duplex` | [`node:stream`](https://nodejs.org/api/stream.html)                                                                                           | Nonnegative queue lengths, high water marks and `writableCorked`. Boolean states such as `readable`, `readableEnded`, `writableNeedDrain` and `destroyed`.                                            |
| `Socket`                         | [`net.Socket`](https://nodejs.org/api/net.html#class-netsocket)                                                                               | Nonnegative byte counts, queue lengths and high water marks. Boolean stream states, `connecting` and `pending`.                                                                                       |
| `ServerResponse`                 | [`node:http`](https://nodejs.org/api/http.html#class-httpserverresponse)                                                                      | Nonnegative queue length and high water mark. `statusCode` can be any number. Boolean `headersSent`, `sendDate`, `strictContentLength`, `writableEnded` and `writableFinished`. `socket` can be null. |
| `SocketAddress`, `AddressInfo`   | [`net.SocketAddress`](https://nodejs.org/api/net.html#socketaddressport), [`server.address()`](https://nodejs.org/api/net.html#serveraddress) | `port` from 0 through 65,535, and the strings `address` and `family`                                                                                                                                  |
| `RemoteInfo`                     | [`dgram` message event](https://nodejs.org/api/dgram.html#event-message)                                                                      | `port` from 0 through 65,535, a nonnegative `size`, and the strings `address` and `family`                                                                                                            |
| `MxRecord`, `SrvRecord`          | [`node:dns`](https://nodejs.org/api/dns.html#dnsresolvesrvhostname-callback)                                                                  | `priority`, `weight` and `port` from 0 through 65,535, and the string `exchange` or `name`                                                                                                            |
| `WriteStream`                    | [`tty.WriteStream`](https://nodejs.org/api/tty.html#class-ttywritestream), such as `process.stdout` when `isTTY` is true                      | Nonnegative `columns` and `rows`. `getColorDepth()` returns 1, 4, 8 or 24. `hasColors(count)` needs `count >= 2`, and the count is optional. `isTTY` is a boolean.                                    |

`Socket` means `net.Socket` and `WriteStream` means `tty.WriteStream`. Do not
use them for the `dgram` and `fs` classes with the same names.

The streams that can be read also have `readableEncoding` and `readableFlowing`, which can be null.

`writableAborted` is available on `Writable` only. Node leaves it `undefined` on
`Duplex`, `Socket` and `ServerResponse`, although `@types/node` declares it.
`process.connected` is left out because it is `undefined` without an IPC channel,
and `ServerResponse.statusMessage` because it is `undefined` until the headers are sent.

## Process and system

| Interface                      | Pass                                                                                                                                                                                                         | Contract                                                                                                                                                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Process`                      | [`process`](https://nodejs.org/api/process.html)                                                                                                                                                             | Positive `pid`. The strings `arch`, `argv0`, `execPath`, `platform` and `version`, and `hrtime`. `uptime()`, `constrainedMemory()` and `availableMemory()` are finite and nonnegative.                                                                          |
| `HRTime`                       | [`process.hrtime`](https://nodejs.org/api/process.html#processhrtimebigint)                                                                                                                                  | `bigint()` is nonnegative. Two calls are unrelated.                                                                                                                                                                                                             |
| `MemoryUsage`, `ResourceUsage` | The results of [`memoryUsage()`](https://nodejs.org/api/process.html#processmemoryusage) and [`resourceUsage()`](https://nodejs.org/api/process.html#processresourceusage)                                   | Nonnegative counters                                                                                                                                                                                                                                            |
| `CpuUsage`                     | The result of [`cpuUsage()`](https://nodejs.org/api/process.html#processcpuusagepreviousvalue) without an argument                                                                                           | Nonnegative microseconds                                                                                                                                                                                                                                        |
| `HeapInfo`, `HeapSpaceInfo`    | The result of [`v8.getHeapStatistics()`](https://nodejs.org/api/v8.html#v8getheapstatistics), and one element of [`v8.getHeapSpaceStatistics()`](https://nodejs.org/api/v8.html#v8getheapspacestatistics)    | Nonnegative counters, and the string `space_name`                                                                                                                                                                                                               |
| `NodeOS`                       | The [`node:os`](https://nodejs.org/api/os.html) namespace                                                                                                                                                    | `availableParallelism()` is positive. `totalmem()` and `freemem()` are nonnegative and unrelated. The strings `EOL` and `devNull`. `arch()`, `hostname()`, `machine()`, `release()`, `type()` and `version()` return any string, and `tmpdir()` a nonempty one. |
| `NodePath`                     | The [`node:path`](https://nodejs.org/api/path.html) namespace, `path.posix` or `path.win32`                                                                                                                  | `basename` with an optional suffix, `dirname`, `extname`, `isAbsolute`, `normalize` and `join` with two arguments, with bounds on the length of the result. The strings `delimiter` and `sep`, and the namespaces `posix` and `win32`.                          |
| `SignalConstants`              | [`os.constants.signals`](https://nodejs.org/api/os.html#signal-constants)                                                                                                                                    | Exact `SIGHUP`, `SIGINT`, `SIGKILL` and `SIGTERM`, the same on every platform                                                                                                                                                                                   |
| `NodePerformance`              | [`performance`](https://nodejs.org/api/perf_hooks.html#perf_hooksperformance)                                                                                                                                | `now()` is finite and nonnegative, and two calls are unrelated.                                                                                                                                                                                                 |
| `Histogram`                    | [`monitorEventLoopDelay()`](https://nodejs.org/api/perf_hooks.html#perf_hooksmonitoreventloopdelayoptions) or [`createHistogram()`](https://nodejs.org/api/perf_hooks.html#perf_hookscreatehistogramoptions) | Nonnegative `count` and `exceeds`. `percentile(p)` needs `0 < p && p <= 100`. The mean of an empty histogram is `NaN`.                                                                                                                                          |
| `ZlibConstants`                | [`zlib.constants`](https://nodejs.org/api/zlib.html#zlib-constants)                                                                                                                                          | Exact `Z_NO_COMPRESSION`, `Z_BEST_SPEED`, `Z_BEST_COMPRESSION` and `Z_DEFAULT_COMPRESSION`                                                                                                                                                                      |

`os.homedir()` is left out because it can throw, and `path.resolve` and
`path.relative` because they depend on the current directory.

## What the caller must supply

- Counters, file sizes and high water marks must be safe integers, at most 2^53 - 1.
- `Stats`, `ServerResponse` and `Histogram` have floating fields, so functions
  that take them need mixed mode, the default.
- Fields must keep their values for the duration of the verified call.
- An interface name in a file means that file's own type if it declares one.
  The pack applies only to names the file does not declare.
