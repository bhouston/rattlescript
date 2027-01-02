---
title: Formal Verification of qs
sidebar_label: qs
---

# Formal Verification of qs

[qs](https://github.com/ljharb/qs) parses and creates query strings with nested objects and arrays. We previously verified contracts on **30 of 104 functions and methods** and found that `qs.parse` loses parameters when a limit or an array index is very large.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 30 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                29 |                16 |              1 |    12 |         0 |       1 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/qs.git
cd qs
npm install
npm run verify
```

The batch review reproduced 29 of the 30 contract proofs and left 1 unmatched (`utf8LeadByte`).

## Example contract

qs supports brackets inside a key, as in `a[b[c]]`. [`findClosingBracket`](https://github.com/bhouston/qs/blob/verifyscript-contracts/lib/parse.js) finds the bracket that closes a group:

```js
/**
 * @param {string} key
 * @param {int} open
 * @returns {int}
 * @requires 0 <= open && open < key.length
 * @ensures range: result === -1 || (open < result && result < key.length)
 * @ensures bracket: result === -1 || key.charCodeAt(result) === 93
 * @ensures direct: implies(open + 1 < key.length && key.charCodeAt(open + 1) === 93, result === open + 1)
 * @ensures unclosed: implies(forall(open + 1, key.length, (i) => key.charCodeAt(i) !== 93), result === -1)
 * @ensures flat: implies(result > 0 && forall(open + 1, result, (i) => key.charCodeAt(i) !== 91), forall(open + 1, result, (i) => key.charCodeAt(i) !== 93))
 */
```

The result is `-1` or the position of a `]` after `open`. A bracket that closes at once is found, and a group without any `]` is never closed. If the group has no nested brackets, the result is the first `]`. The contract does not describe how nested brackets are balanced.

## Bugs found

| Bug                                                                                                                                                              | Affected |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **A large `parameterLimit` drops parameters.** With `parameterLimit: Number.MAX_SAFE_INTEGER` and `throwOnLimitExceeded: true`, `a=1&b=2` gives an empty object. | `parse`  |
| **A value at a very large index is overwritten.** `a[9007199254740992]=x&a=y` loses `x`, with the default options.                                               | `parse`  |
| **A value at a very large index disappears when `arrayLimit` is `Infinity`.** `a[4294967295]=x` gives an empty array.                                            | `parse`  |

The first bug needs an unusual option and affects ordinary queries. The other two need an extreme index in the query.

### A large parameter limit drops parameters

**The contract.** `getSplitLimit` calculates how many parts `String.prototype.split` may return. `split` takes its limit modulo 4,294,967,296, so the contract promises a result below that number. The documentation describes `parameterLimit` as the maximum number of parameters to parse.

**The error.** VerifyScript finds a counterexample with a limit of 68,719,476,737. With `throwOnLimitExceeded`, qs asks `split` for one part more than the limit, and `Number.MAX_SAFE_INTEGER + 1` becomes 0:

```js
qs.parse('a=1&b=2', { parameterLimit: Number.MAX_SAFE_INTEGER, throwOnLimitExceeded: true });
// {}
qs.parse('a=1&b=2', { parameterLimit: 4294967296 });
// {}
qs.parse('a=1&b=2', { parameterLimit: 4294967297 });
// { a: '1' }
```

**The correct behavior.** All three calls return `{ a: '1', b: '2' }`, as they do with `parameterLimit: Infinity`. A query with two parameters is far below each limit.

### A value at a very large index is overwritten

**The contract.** An array with an index above `arrayLimit` is stored as an object, and `indexAfter` gives the key for the next value. The contract promises that this key is greater than every index in use. The documentation says that the object still holds every element.

**The error.** VerifyScript finds a counterexample for `maxIndex + 1`. From 9,007,199,254,740,992 (2<sup>53</sup>), adding one can give the same number, so the next value gets a key that is already in use:

```js
qs.parse('a[9007199254740992]=x&a=y');
// { a: { '9007199254740992': 'y' } }
qs.parse('a[1000]=x&a=y');
// { a: { '1000': 'x', '1001': 'y' } }
```

**The correct behavior.** The result contains both `x` and `y`, as it does for the index 1000.

### A value at a very large index disappears without an array limit

**The contract.** `fitsInArray` decides whether a value goes into an array or into an object. The largest index of a JavaScript array is 4,294,967,294, so the contract promises that every accepted index is at most that number.

**The error.** VerifyScript finds a counterexample with a larger index and a larger `arrayLimit`. qs then sets a property that is not an element of the array, and the step that removes empty places drops it:

```js
qs.parse('a[4294967295]=x', { arrayLimit: Infinity });
// { a: [] }
qs.parse('a[4294967295]=x', { arrayLimit: 4294967294 });
// { a: { '4294967295': 'x' } }
```

**The correct behavior.** The result is an object with the key `4294967295`, as in the second call. The documentation says that `arrayLimit` never truncates the input.

## Suspected bugs

| Suspected bug                                                                                                                                                                       | Affected | Why we are not sure                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------- |
| **A negative `parameterLimit` turns the limit off.** With `parameterLimit: -1`, `a=1&b=2` gives both parameters. With `throwOnLimitExceeded: true`, the same limit throws an error. | `parse`  | The documentation does not say what a negative limit means, and no test covers it. |

## Why coverage stops here

qs is written in CommonJS, which VerifyScript does not support by design. It rejects each of the files as a whole, but `vsc check --isolated` still checks single functions in them. An isolated function sees only the other functions with contracts in its file. It cannot use a module constant, an import or a function without a contract.

Moving functions to ES modules does not help. The files of qs would have to load them with `require`, which fails in the older Node.js versions that qs supports.

Most of the remaining functions build, merge and copy objects. Support for maps with objects as keys and for writes to a calculated key would extend the coverage the most, together with constants in isolated functions. Several functions have more than one blocker, and the table counts each function once.

| Limitation                                                            | Functions | Example                    | Issue                                                         |
| --------------------------------------------------------------------- | --------- | -------------------------- | ------------------------------------------------------------- |
| Maps and weak maps with objects as keys, and results of type `object` | 21        | `markOverflow`             | [#1581](https://github.com/bhouston/verifyscript/issues/1581) |
| Writes to a calculated key of an object                               | 15        | `setProperty`              | [#1582](https://github.com/bhouston/verifyscript/issues/1582) |
| Functions inside another function cannot have a contract              | 7         | `encodeKey`                | [#491](https://github.com/bhouston/verifyscript/issues/491)   |
| `call` on a built-in function, such as `hasOwnProperty.call`          | 7         | `splitKeyIntoSegments`     | By design                                                     |
| `String(n)` for a number that may not be a safe integer               | 4         | `isIndexKey`               | [#1577](https://github.com/bhouston/verifyscript/issues/1577) |
| `replace` with groups in the regular expression                       | 4         | `interpretNumericEntities` | [#1586](https://github.com/bhouston/verifyscript/issues/1586) |
| Results that are an array or another type                             | 4         | `combine`                  | [#1584](https://github.com/bhouston/verifyscript/issues/1584) |
| Appending to an array parameter                                       | 2         | `combineDuplicate`         | [#1583](https://github.com/bhouston/verifyscript/issues/1583) |
| New objects as results of functions with JSDoc types                  | 2         | `normalizeParseOptions`    | [#1585](https://github.com/bhouston/verifyscript/issues/1585) |
| `Object.getPrototypeOf`                                               | 2         | `isPlainContainer`         | By design                                                     |
| Functions as results                                                  | 2         | `encodeKeysOnly`           | [#491](https://github.com/bhouston/verifyscript/issues/491)   |
| `toString` with a radix                                               | 1         | `hexTable`                 | [#1578](https://github.com/bhouston/verifyscript/issues/1578) |
| `decodeURIComponent`                                                  | 1         | `decode`                   | [#1580](https://github.com/bhouston/verifyscript/issues/1580) |
| A method of the constructor of an unknown object                      | 1         | `isBuffer`                 | By design                                                     |
| Arrays with holes                                                     | 1         | `countElements`            | By design                                                     |

Other limitations made us rewrite code or drop a claim:

- Function expressions ([#1575](https://github.com/bhouston/verifyscript/issues/1575)), other names for built-in functions ([#1576](https://github.com/bhouston/verifyscript/issues/1576)) and arrays declared with `var` ([#1587](https://github.com/bhouston/verifyscript/issues/1587)).
- `String.fromCharCode` ([#1579](https://github.com/bhouston/verifyscript/issues/1579)) and `Object.keys` on an array ([#1588](https://github.com/bhouston/verifyscript/issues/1588)).
- In isolated functions, module constants declared with `var` ([#1493](https://github.com/bhouston/verifyscript/issues/1493)), a `$` in a comment ([#1492](https://github.com/bhouston/verifyscript/issues/1492)) and some loop measures ([#1592](https://github.com/bhouston/verifyscript/issues/1592)).
- Proofs without a result about `indexOf` ([#1589](https://github.com/bhouston/verifyscript/issues/1589)), two replacements in a row ([#1590](https://github.com/bhouston/verifyscript/issues/1590)) and a counter below a limit ([#1591](https://github.com/bhouston/verifyscript/issues/1591)).

## Scope

- The contracts cover brackets, dots and escapes in keys, the encoding of characters as UTF-8 bytes, the limits for parameters and arrays, and checks for primitive values.
- They do not cover merging, the options, or `parse` and `stringify` as a whole.
- Three contracts name limits that a caller of qs can exceed: `getSplitLimit`, `fitsInArray` and `indexAfter`. Without these limits, the check reports the counterexamples described above.
- Checked functions are function declarations, because VerifyScript does not read contracts on function expressions. Some calculations are functions of their own, and two lookup tables are conditions or replacements. The project's 2,672 test assertions pass before and after these changes.
- The study covers the folder `lib`.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 29 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
