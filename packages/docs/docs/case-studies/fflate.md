---
title: Verifying fflate with VerifyScript
sidebar_label: fflate
---

# Verifying fflate with VerifyScript

[fflate](https://github.com/101arrowz/fflate) compresses and decompresses GZIP, Zlib, DEFLATE and ZIP data. We verified contracts on **47 of 232 functions and methods** and found that some file names make a GZIP file unreadable, that long blocks lose data without an error, and that dates from 2044 on come back 128 years too early.

## Bugs found

| Bug                                                                                                                                                                                                                                 | Affected                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Some file names make a GZIP file unreadable.** With the name `一.txt`, `gunzipSync` and Node.js reject the file.                                                                                                                  | `gzipSync`, `gzip`, `Gzip`, `AsyncGzip`                                                                                                                                                                 |
| **The two headers of a streamed ZIP entry differ.** Only the first one has the flag for sizes that follow the data. 7-Zip reports an error for such a file. ([known](https://github.com/101arrowz/fflate/issues/325))               | `Zip`                                                                                                                                                                                                   |
| **Long blocks lose data without an error.** For a block of 400,000 literal bytes, the streams return 131,072 bytes. This needs a compressor that writes blocks this long. ([known](https://github.com/101arrowz/fflate/issues/302)) | `Inflate`, `Unzlib`, `Gunzip`, `Decompress`, `Unzip`, `AsyncInflate`, `AsyncUnzlib`, `AsyncGunzip`, `AsyncDecompress`, `inflateSync`, `unzlibSync`, `decompressSync`, `inflate`, `unzlib`, `decompress` |
| **Dates from 2044 on are read 128 years too early.** A file stored with a date in 2050 comes back with a date in 1922.                                                                                                              | `unzipSync`, `unzip`, `Unzip`                                                                                                                                                                           |
| **A finished ZIP reports that it is still finishing.** If all files are complete at `end()`, a later `add` gives the error “stream finishing” in place of “stream finished”. This needs a wrong order of calls.                     | `Zip.end`, `Zip.add`                                                                                                                                                                                    |

### Some file names make a GZIP file unreadable

**The contract.** A zero byte ends the file name in a GZIP header. No character of the name may give a zero byte.

**The error.** VerifyScript refutes this for the character code 256. [`gznb`](https://github.com/bhouston/fflate/blob/verifyscript-contracts/src/index.ts) keeps the low 8 bits of each character, so every code that is a multiple of 256 ends the name early. The rest of the name is then read as compressed data. One of these characters is `一`, the Chinese word for “one”.

```js
const data = strToU8('hello');
gunzipSync(gzipSync(data, { filename: '丁.txt' })); // the 5 bytes of 'hello'
gunzipSync(gzipSync(data, { filename: '一.txt' })); // Error: invalid block type
```

**The correct behavior.** The file can be read, whatever its name is.

### The two headers of a streamed ZIP entry differ

**The contract.** A ZIP file describes each entry in front of its data and again in the directory at the end. Both descriptions have the same flags.

**The error.** VerifyScript refutes this for every size. When `Zip` writes the first header, it does not know the size yet and sets the flag 8. When it writes the directory, it knows the size, and [`zflg`](https://github.com/bhouston/fflate/blob/verifyscript-contracts/src/index.ts) leaves the flag out.

```js
const chunks = [];
const zip = new Zip((err, chunk) => chunks.push(chunk));
const file = new ZipDeflate('a.txt');
zip.add(file);
file.push(strToU8('hello'), true);
zip.end();
const bytes = Buffer.concat(chunks);
bytes[6]; // 8, the flags in the first header
bytes[bytes.indexOf('PK\x01\x02', 'latin1') + 8]; // 0, the flags in the directory
```

**The correct behavior.** Both values are 8.

### Long blocks lose data without an error

**The contract.** Every byte that the decompressor writes lies inside the output buffer.

**The error.** The buffer gets room for 131,072 bytes at the start of a block and grows again only for a repeated sequence. VerifyScript refutes the contract for literal number 131,072, counted from zero. A write behind the end of a `Uint8Array` has no effect, so the bytes are lost. We used a block of 400,000 literals, which Node.js reads completely. The streams return 131,072 bytes. `inflateSync`, `unzlibSync` and `decompressSync` return 150,042 bytes, because their buffer starts with three times the size of the input.

**The correct behavior.** All of them return 400,000 bytes. The upstream report names libdeflate as a compressor that writes such blocks.

### Dates from 2044 on are read 128 years too early

**The contract.** The year of a ZIP date has 7 bits and counts from 1980, so the result is between 1980 and 2107.

**The error.** VerifyScript refutes this for the field 2147483648 and gives the year 1916. From 2044 on, the highest bit of the date is set, and [`zdy`](https://github.com/bhouston/fflate/blob/verifyscript-contracts/src/index.ts) moves it with `>>`, which keeps the sign.

```js
const zip = zipSync({ 'a.txt': [strToU8('hello'), { mtime: new Date(2050, 5, 15, 12) }] });
unzipSync(zip, { filter: (file) => (console.log(file.mtime.getFullYear()), true) }); // 1922
```

**The correct behavior.** The year is 2050. The library accepts dates from 1980 to 2099 when it writes a ZIP file.

### A finished ZIP reports that it is still finishing

**The contract.** After the last chunk, `add` fails with the code `StreamFinished`, which is 4.

**The error.** VerifyScript refutes this and gives 12, the code of `StreamFinishing`. If all files are complete, `end` writes the last chunk and marks the ZIP as finished. Then it overwrites this mark with the one for a ZIP that still waits for files.

```js
const zip = new Zip((err) => err && console.log(err.code, err.message));
const file = new ZipPassThrough('a');
zip.add(file);
file.push(strToU8('hello'), true);
zip.end();
zip.add(new ZipPassThrough('b')); // 12 'stream finishing'
```

**The correct behavior.** The code is 4.

## Suspected bugs

| Suspected bug                                                                                                                                                                     | Affected                         | Why we are not sure                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **An invalid date is stored without an error.** With `mtime: 'not a date'`, the ZIP file has a date of 0, which reads back as November 30, 1979.                                  | `zipSync`, `zip`, `Zip`          | There is an error for dates outside 1980 to 2099, but the documentation does not mention text that is not a date.                |
| **A `dictionary` that is not needed throws.** For Zlib data without a dictionary, the option gives the error “unexpected dictionary”.                                             | `unzlibSync`, `unzlib`, `Unzlib` | The documentation says that the option “has no effect” then, and `inflateSync` ignores it. But the error message looks intended. |
| **GZIP dates before 1970 or after 2106 change.** The start of 1960 is stored as February 6, 2096.                                                                                 | `gzipSync`, `gzip`, `Gzip`       | The format has 32 bits for the time, and the documentation names no range.                                                       |
| **A size of exactly 4,294,967,295 bytes looks like a reference to a missing record.** In a ZIP file, this value means that a ZIP64 record has the real size, but none is written. | `Zip`                            | It needs a file of exactly this size, and a reader can take the value as it is.                                                  |

## Why coverage stops here

A compression library works on `Uint8Array`. VerifyScript can read the elements of one in a parameter. A checked function cannot create or return a `Uint8Array`, write to it or pass it to another checked function. Support for this would extend coverage the most, since many of the classes and callbacks in the table work on byte arrays too.

The table lists all 185 functions that are not verified. Many have more than one blocker, and the table counts them once.

| Limitation                                                                                 | Functions | Example         | Issue                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------ | --------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Closures, callbacks and functions as values                                                | 106       | `zip`           | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                 |
| Creating, returning, writing or passing a `Uint8Array`                                     | 38        | `wbits`         | [#2062](https://github.com/bhouston/verifyscript/issues/2062), [#2063](https://github.com/bhouston/verifyscript/issues/2063), [#2064](https://github.com/bhouston/verifyscript/issues/2064) |
| Classes with type errors under strict checks, and classes that call each other with `call` | 34        | `Inflate.push`  | On purpose for [type errors](../tsconfig.md#suppressed-type-errors) and [`call`](../supported/older-javascript.md#call-apply-and-bind)                                                      |
| Loops with `for...in`                                                                      | 3         | `fltn`          | [On purpose](../supported/older-javascript.md#for-in)                                                                                                                                       |
| A method whose name another object in a connected file also writes                         | 1         | `Zip.terminate` | On purpose. Such an object can be a `Zip`                                                                                                                                                   |
| An `Error` that gets an additional field                                                   | 1         | `err`           | [#2065](https://github.com/bhouston/verifyscript/issues/2065)                                                                                                                               |
| `new Date` with separate numbers for year, month and day                                   | 1         | `rzd`           | [#2066](https://github.com/bhouston/verifyscript/issues/2066)                                                                                                                               |
| A result that is one of several `as const` tuples                                          | 1         | `z64hs`         | [#2067](https://github.com/bhouston/verifyscript/issues/2067)                                                                                                                               |

Other limitations made us rewrite code or narrow a claim:

- The library reads behind the end of its input and takes a missing byte as zero. VerifyScript asks for a proof that each index of a `Uint8Array` is inside, so the contracts of the readers need complete input ([#2068](https://github.com/bhouston/verifyscript/issues/2068)).
- The claims about `(p / 8) | 0`, the byte that contains bit `p`, stay undecided. With `Math.trunc(p / 8) | 0` they verify, and the result is the same ([#2069](https://github.com/bhouston/verifyscript/issues/2069)).
- A sum of two numbers that are each put together with `|` and `<<` stays undecided. Each part needs its own `@assert` ([#2070](https://github.com/bhouston/verifyscript/issues/2070)).
- `size & -32768` is not known to be a multiple of 32768. The contract states this with `&` ([#2071](https://github.com/bhouston/verifyscript/issues/2071)).
- `Uint8Array.every` is not supported in a contract. `forall` works ([#2072](https://github.com/bhouston/verifyscript/issues/2072)).
- `Uint8Array | number[]` is not supported as the type of a parameter ([#2073](https://github.com/bhouston/verifyscript/issues/2073)).

## Example contract

[`ldsy`](https://github.com/bhouston/fflate/blob/verifyscript-contracts/src/index.ts) stores the length and the distance of a repeated sequence in one number. The contract says that the number cannot be confused with a literal byte, and that the reader gets both table index and extra bits back.

```ts
/**
 * @numeric int
 * @requires 0 <= l && l <= 1023 && 0 <= d && d <= 262143
 * @ensures match: result > 255
 * @ensures length: ((result >> 18) & 31) === (l & 31) && ((result >> 23) & 31) === l >> 5
 * @ensures distance: (result & 31) === (d & 31) && ((result >> 5) & 8191) === d >> 5
 */
const ldsy = (l: number, d: number) => 268435456 | (l << 18) | d;
```

## Scope

We tried every function in `src`. The contracts cover the bit readers, the symbols and code lengths of DEFLATE, the sums in the checksums, the headers of GZIP, Zlib and ZIP, dates, ZIP64 sizes and the length of UTF-8 characters. Compression and decompression as a whole are not verified.

Of the verified functions, 34 are calculations that the branch moves out of larger functions, which now call them. They stay in `index.ts`, because the library copies its functions by name into web workers. The project's tests for compression and sizes pass before and after the changes, all 15 of them, on Node.js 24. On Node.js 26, two of them fail in the original code. We did not run the project's benchmark.

Most contracts state part of the behavior. A `@requires` that is narrower than the documentation names a known limit, such as the dates before 2044. For the bugs, a contract looks at the calculation alone, and for long blocks and the finished ZIP at a small model of it. We called the original library with an input for each one.

## Run it yourself

From the [study branch](https://github.com/bhouston/fflate/tree/verifyscript-contracts), run the command in [`VERIFYSCRIPT.md`](https://github.com/bhouston/fflate/blob/verifyscript-contracts/VERIFYSCRIPT.md). It verifies 47 functions.

Last checked with VerifyScript 0.0.22.
