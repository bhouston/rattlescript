---
title: Verifying Hono with VerifyScript
sidebar_label: Hono
---

# Verifying Hono with VerifyScript

[Hono](https://github.com/honojs/hono) is a web framework built on standard JavaScript APIs such as `Request` and `Response`. We verified contracts on **37 of 567 functions and methods**.

## Bugs found

We found no bugs.

## Example contract

[`signalToText`](https://github.com/bhouston/hono/blob/rattlescript-contracts/src/jsx/dom/render.ts)

```ts
/**
 * @ensures empty: implies(value === null || value === undefined || typeof value === 'boolean', result === '')
 * @ensures text: implies(typeof value === 'string', result === value)
 */
```

The renderer preserves strings. A boolean, `null` or `undefined` contributes no text, so `false` never shows up as the word “false”.

[Two IP address helpers](https://github.com/bhouston/hono/pull/1/files) also have contracts. The classifier returns `IPv6` exactly when the string contains a colon and returns `undefined` for empty input. This checks how Hono chooses an address family. It does not establish that the string is a valid address. The conversion from an IPv4-mapped IPv6 address keeps exactly the low 32 bits. Making the upper bound exclusive in a local contract gave a counterexample at `4294967295n`.

## Request parsing

- `parseQuality` returns a value between 0 and 1. An absent or empty quality parameter gives 1. The literal string `'NaN'` gives 0.
- When `parseCidrPrefix` returns, the prefix contains one to three decimal digits. If the parsed value and the maximum are both numbers other than `NaN`, the value is at most the maximum. The proof does not establish the exact number represented by the digits.
- `getMediaType` returns an empty string for a missing or empty header. It preserves the two bare form types `multipart/form-data` and `application/x-www-form-urlencoded`.

## How to reproduce the check

The [Hono study fork](https://github.com/bhouston/hono/tree/rattlescript-contracts) adds contracts and numeric types. The [additional Hono contracts](https://github.com/bhouston/verifyscript/tree/main/studies/expansion/hono) cover request parsing. Neither changes the implementation. Follow the [study instructions](https://github.com/bhouston/verifyscript/tree/main/studies/expansion) to check the combined project with `tsconfig.build.json`. The run verifies 37 functions with zero diagnostics. It flags 13 calls where unchecked code must meet a precondition.

## Limits to further coverage

`splitPath` removes a leading empty segment with `shift()`, an unsupported mutation of a local array ([#1416](https://github.com/bhouston/verifyscript/issues/1416)). The static site generator's `normalizePath` uses a capture group in a regular expression replacement. Its `isDynamicRoute` calls `some` directly on a split result, which the checker needs in a named local.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 11 of the 37 contracts allow only one result for each permitted input, and 3 of these repeat the body of the function. Another 21 allow more than one result for some input. The review gives no answer for the other 5.
