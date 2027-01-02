---
title: Formal Verification of uuid
sidebar_label: uuid
---

# Formal Verification of uuid

[uuid](https://github.com/uuidjs/uuid) creates, parses and validates UUIDs. We used VerifyScript to formally check contracts on **31 functions and methods** and found **1 bug**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/uuid.git
cd uuid
npm ci
npm run verify
```

## Example contract

[`bumpV7State`](https://github.com/bhouston/uuid/blob/verifyscript-case-study/src/v7.ts) gives the next time and sequence number for a UUID in the same millisecond. The contract says that the pair always increases, which keeps v7 UUIDs in order. The sequence number starts again at 0 after 32 bits, and only then the time moves on by one millisecond.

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

**The contract.** MD5 adds one bit after the message, then zeros and the length. [`getPaddingIndex`](https://github.com/bhouston/uuid/blob/verifyscript-case-study/src/md5-browser.ts) returns the index of the 32-bit word for that bit, so the bit after `len` bits has to lie in this word. RFC 1321 allows messages of any length.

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

The browser hash helpers `getOutputLength` and `getPaddingIndex` require a message smaller than 256 MiB. The checks of timestamp and padding calculations leave random generation, offsets in caller buffers and the complete hashes unchecked. `v35` also creates a function that retains configuration ([#491](https://github.com/bhouston/verifyscript/issues/491)).
