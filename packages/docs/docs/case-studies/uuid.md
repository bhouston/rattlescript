---
title: Formal Verification of uuid
sidebar_label: uuid
---

# Formal Verification of uuid

[uuid](https://github.com/uuidjs/uuid) creates, parses and validates UUIDs. We verified contracts on **31 of 58 functions and methods** and found that the browser version of `v3` gives wrong UUIDs for names of 256 MiB and more.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 31 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   21 |                10 |                16 |              0 |     8 |         7 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/uuid.git
cd uuid
npm ci
npm run verify
```

The batch review reproduced all 31 contract proofs.

## Example contract

[`bumpV7State`](https://github.com/bhouston/uuid/blob/verifyscript-contracts/src/v7.ts) gives the next time and sequence number for a UUID in the same millisecond. The contract says that the pair always increases, which keeps v7 UUIDs in order. The sequence number starts again at 0 after 32 bits, and only then the time moves on by one millisecond.

```ts
/**
 * @numeric int
 * @requires 0 <= msecs && msecs < 281474976710655
 * @requires -2147483648 <= seq && seq <= 4294967295
 * @ensures result[0] > msecs || (result[0] === msecs && (result[1] >>> 0) > (seq >>> 0))
 * @ensures result[0] === msecs || (result[0] === msecs + 1 && result[1] === 0)
 */
```

## Bugs found

| Bug                                                                                                                                                                               | Affected |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **The browser version gives another UUID than the Node version for a very large name.** This needs a name and namespace of 256 MiB or more together, where the MD5 hash is wrong. | `v3`     |

### The browser version hashes very large names incorrectly

**The contract.** MD5 adds one bit after the message, then zeros and the length. [`getPaddingIndex`](https://github.com/bhouston/uuid/blob/verifyscript-contracts/src/md5-browser.ts) returns the index of the 32-bit word for that bit, so the bit after `len` bits has to lie in this word. RFC 1321 allows messages of any length.

**The error.** VerifyScript refutes this for a message of 4,294,967,296 bits, where the index is 0. The code calculates `len >> 5`, and the shift keeps only 32 bits of `len`. At 2,147,483,648 bits, which is 256 MiB, the index becomes negative, and the bit is lost.

```js
// The namespace adds 16 bytes
const name = new Uint8Array(2 ** 28 - 16);

v3(name, v3.DNS); // browser: 93f246e6-f51b-3f3c-82a4-2b2c94e6234a
v3(name, v3.DNS); // Node: 0baab095-1ca4-37c6-8b87-ae811f3591ef
```

**The correct behavior.** Both versions return the UUID of the Node version. With one byte less they agree, and `v5` agrees for both sizes.

## Suspected bugs

| Suspected bug                                                                                                                                       | Affected | Why we are not sure                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **A time before 1970 becomes a later time.** `v7({ msecs: -1 })` stores 255 milliseconds after the start of 1970, and `msecs: -1000` stores 64,792. | `v7`     | A v7 UUID cannot store a time before 1970. The documentation does not say what happens with one, and an error may be the better result. |

## Why coverage stops here

Most functions of uuid create, fill or return a `Uint8Array`, and the checks cover reads. The contracts therefore cover the calculations that produce the bytes. Support for changing and returning a `Uint8Array` would extend coverage the most.

The table lists all 27 functions that are not verified. Each counts once, under its first blocker.

| Limitation                                                 | Functions | Example         | Issue                                                                                                                                                                                       |
| ---------------------------------------------------------- | --------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Creating, returning, changing or passing on a `Uint8Array` | 12        | `parse`         | [#2062](https://github.com/bhouston/verifyscript/issues/2062), [#2063](https://github.com/bhouston/verifyscript/issues/2063), [#2064](https://github.com/bhouston/verifyscript/issues/2064) |
| A result that is a string or a type parameter              | 5         | `v4`            | [#2359](https://github.com/bhouston/verifyscript/issues/2359)                                                                                                                               |
| A parameter that is a string or a `Uint8Array`             | 4         | `v1ToV6`        | [#2358](https://github.com/bhouston/verifyscript/issues/2358)                                                                                                                               |
| Changing an object and returning it                        | 2         | `updateV7State` | [#2360](https://github.com/bhouston/verifyscript/issues/2360)                                                                                                                               |
| Results of Node's `crypto` module                          | 2         | `md5`           | By design                                                                                                                                                                                   |
| Calling a function that is a parameter                     | 1         | `v35`           | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                 |
| Functions that only print                                  | 1         | `usage`         | By design                                                                                                                                                                                   |

Imported packages need a contract before a function can rely on them, and a function that only prints has no result to describe.

More limitations affected our work:

- A module constant that a loop at the top level fills has unknown contents ([#2362](https://github.com/bhouston/verifyscript/issues/2362)). The branch calculates the hexadecimal digits instead of reading them from such a table.
- A regular expression cannot come from another file ([#2216](https://github.com/bhouston/verifyscript/issues/2216)). The branch moves the pattern into `validate.ts`.
- The length of `text.toLowerCase()` is not proven where the text consists of 16 calculated pairs of digits ([#2366](https://github.com/bhouston/verifyscript/issues/2366)). The contract of `unsafeStringify` therefore says only that the result is in lower case.
- The result of `parseInt(digit, 16)` is unknown ([#1711](https://github.com/bhouston/verifyscript/issues/1711)), and `throw TypeError(…)` needs `new` ([#2061](https://github.com/bhouston/verifyscript/issues/2061)).

## Scope

We tried every function in `src`, without the tests. The contracts cover the bytes of timestamps, versions and variants, the order of v1 and v7 UUIDs, validation, the version of a UUID, its text in lower case, the MD5 rounds and the padding of both browser hashes. They do not cover how the hashes combine these parts, the random numbers, the offsets in a buffer of the caller or the command line.

The branch moves calculations into 17 small functions, and the original functions call them. The 84 tests of the project pass before and after these changes. The contracts of `getOutputLength` and `getPaddingIndex` require a message below 256 MiB because of the bug above.

We suspected the bug while we read the code to write its contracts. VerifyScript refuted the contract, and we confirmed the bug by calling the original function.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 31 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 21 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
