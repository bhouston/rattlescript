---
title: Verifying Hono with VerifyScript
sidebar_label: Hono
---

# Verifying Hono with VerifyScript

[Hono](https://github.com/honojs/hono) is a web framework built on standard JavaScript APIs such as `Request` and `Response`. We verified contracts on **34 of 567 functions and methods** and found no bugs.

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

[Two IP address helpers](https://github.com/bhouston/hono/pull/1/files) also have contracts. The classifier returns `IPv6` exactly when the string contains a colon and returns `undefined` for empty input. The conversion from an IPv4-mapped IPv6 address keeps exactly the low 32 bits. Making the upper bound exclusive in a local contract gave a counterexample at `4294967295n`.

## How it was integrated

[The study branch](https://github.com/bhouston/hono/tree/rattlescript-contracts) adds contracts and numeric types without changing the implementation. The check uses `tsconfig.build.json` and reports 35 verified functions and zero diagnostics. The count of 34 excludes `getMediaType`, a helper without a contract.

## Run it yourself

From the root of the study branch:

```sh
pnpm install --frozen-lockfile
pnpm verify
```

## Limits to further coverage

The classifier contract describes how Hono chooses an address family. It does not establish that the string is a valid address.
