---
title: Verifying Hono with VerifyScript
sidebar_label: Hono
---

# Verifying Hono with VerifyScript

[Hono](https://github.com/honojs/hono) is a web framework built on standard JavaScript APIs such as `Request` and `Response`. Its router matches requests to handlers and middleware.

We added JSDoc contracts and verified **34 of 567 functions and methods**.

## How it was integrated

We checked [the study branch](https://github.com/bhouston/hono/tree/rattlescript-contracts) with `tsconfig.build.json`. We added contracts and numeric types without changing the implementation. Run the following from the branch root.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

[`signalToText`](https://github.com/bhouston/hono/blob/rattlescript-contracts/src/jsx/dom/render.ts)

```ts
/**
 * @ensures empty: implies(value === null || value === undefined || typeof value === 'boolean', result === '')
 * @ensures text: implies(typeof value === 'string', result === value)
 */
```

The renderer preserves strings. A boolean, `null` or `undefined` contributes no text, so `false` never shows up as the word “false”.

[Two IP address helpers](https://github.com/bhouston/hono/pull/1/files) now have contracts. The classifier returns `IPv6` exactly when the string contains a colon and returns `undefined` for empty input. The conversion from an IPv4-mapped IPv6 address keeps exactly the low 32 bits. Making the upper bound exclusive in a local contract gave a counterexample at `4294967295n`.

## Bugs found

We found no bugs while adding these contracts.

## Limits to further coverage

The [0.0.20 CLI](https://github.com/bhouston/hono/pull/2) reports 35 verified functions and zero diagnostics. We exclude `getMediaType`, a helper without a contract. The [side-effect import in the timing middleware](https://github.com/bhouston/verifyscript/issues/1303) now passes. The classifier contract describes how Hono chooses a family. It does not establish that the string is a valid address.
