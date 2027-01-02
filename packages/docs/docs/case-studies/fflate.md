---
title: Formal Verification of fflate
sidebar_label: fflate
---

# Formal Verification of fflate

[fflate](https://github.com/101arrowz/fflate) compresses and decompresses GZIP, Zlib, DEFLATE and ZIP data. We used VerifyScript to formally check contracts on **47 functions and methods** and found **3 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/fflate.git
cd fflate
npm ci
npm run verify
```

## Example contract

[`ldsy`](https://github.com/bhouston/fflate/blob/verifyscript-case-study/src/index.ts) stores the length and the distance of a repeated sequence in one number. The contract says that the number cannot be confused with a literal byte, and that the reader gets both table index and extra bits back.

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

## Bugs found

| Bug                                                                                                                                                                                                             | Affected                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| **Some file names make a GZIP file unreadable.** With the name `一.txt`, `gunzipSync` and Node.js reject the file.                                                                                              | `gzipSync`, `gzip`, `Gzip`, `AsyncGzip` |
| **Dates from 2044 on are read 128 years too early.** A file stored with a date in 2050 comes back with a date in 1922.                                                                                          | `unzipSync`, `unzip`, `Unzip`           |
| **A finished ZIP reports that it is still finishing.** If all files are complete at `end()`, a later `add` gives the error “stream finishing” in place of “stream finished”. This needs a wrong order of calls. | `Zip.end`, `Zip.add`                    |

### Some file names make a GZIP file unreadable

**The contract.** A zero byte ends the file name in a GZIP header. No character of the name may give a zero byte.

**The error.** VerifyScript refutes this for the character code 256. [`gznb`](https://github.com/bhouston/fflate/blob/verifyscript-case-study/src/index.ts) keeps the low 8 bits of each character, so every code that is a multiple of 256 ends the name early. The rest of the name is then read as compressed data. One of these characters is `一`, the Chinese word for “one”.

```js
const data = strToU8('hello');
gunzipSync(gzipSync(data, { filename: '丁.txt' })); // the 5 bytes of 'hello'
gunzipSync(gzipSync(data, { filename: '一.txt' })); // Error: invalid block type
```

**The correct behavior.** The file can be read, whatever its name is.

### Dates from 2044 on are read 128 years too early

**The contract.** The year of a ZIP date has 7 bits and counts from 1980, so the result is between 1980 and 2107.

**The error.** VerifyScript refutes this for the field 2147483648 and gives the year 1916. From 2044 on, the highest bit of the date is set, and [`zdy`](https://github.com/bhouston/fflate/blob/verifyscript-case-study/src/index.ts) moves it with `>>`, which keeps the sign.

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

The contracts check individual calculations used by compression and ZIP processing. The callbacks in `zip` can capture state across calls ([#491](https://github.com/bhouston/verifyscript/issues/491)). Some proofs have narrower inputs than the public API, including a date bound that excludes 2044 and later.
