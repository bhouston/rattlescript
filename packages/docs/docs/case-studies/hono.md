---
title: Verifying Hono with VerifyScript
sidebar_label: Hono
---

# Verifying Hono with VerifyScript

[Hono](https://github.com/honojs/hono) is a web framework built on standard JavaScript APIs such as `Request` and `Response`. Its router matches requests to handlers and middleware.

We added JSDoc contracts and verified **32 of 567 functions and methods**.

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

## Bugs found

We found no bugs while adding these contracts.

## Limits to further coverage

The CLI reports 33 verified functions. We exclude `getMediaType`, a helper without a contract. The command still exits with an error because `timing.ts` has a [side-effect import](https://github.com/bhouston/verifyscript/issues/1303), `import '../../context'`. Other handlers depend on [callbacks](https://github.com/bhouston/verifyscript/issues/491) and [async methods](https://github.com/bhouston/verifyscript/issues/1091).
