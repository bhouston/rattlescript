---
title: Formal Verification of Hono
sidebar_label: Hono
---

# Formal Verification of Hono

[Hono](https://github.com/honojs/hono) is a web framework built on standard JavaScript APIs such as `Request` and `Response`. We used VerifyScript to formally check contracts on **45 functions and methods** and found **0 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/hono.git
cd hono
pnpm install --frozen-lockfile --ignore-scripts
pnpm verify
```

## Example contract

[`signalToText`](https://github.com/bhouston/hono/blob/verifyscript-case-study/src/jsx/dom/render.ts)

```ts
/**
 * @ensures empty: implies(value === null || value === undefined || typeof value === 'boolean', result === '')
 * @ensures text: implies(typeof value === 'string', result === value)
 */
```

The renderer preserves strings. A boolean, `null` or `undefined` contributes no text, so `false` never shows up as the word “false”.

[Two IP address helpers](https://github.com/bhouston/hono/blob/verifyscript-case-study/src/utils/ipaddr.ts) also have contracts. The classifier returns `IPv6` exactly when the string contains a colon and returns `undefined` for empty input. This checks how Hono chooses an address family. It does not establish that the string is a valid address. The conversion from an IPv4-mapped IPv6 address keeps exactly the low 32 bits. Making the upper bound exclusive in a local contract gave a counterexample at `4294967295n`.

## Bugs found

We found no bugs.

## Why coverage stops here

Middleware passes handlers as arguments, stores them in fields and returns new functions. The behavior of `dispatch` depends on what those handlers do ([#491](https://github.com/bhouston/verifyscript/issues/491)). The MIME lookup also uses an optional dictionary indexed by a computed key ([#2698](https://github.com/bhouston/verifyscript/issues/2698)).
