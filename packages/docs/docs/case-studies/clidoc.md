---
title: Verifying clidoc with VerifyScript
sidebar_label: clidoc
---

# Verifying clidoc with VerifyScript

We added and verified contracts on **10 of 49 functions**. VerifyScript checks that usage text keeps the flag name and that readable route names stay within the length and character limits.

## How it was integrated

We added JSDoc contracts to [the project](https://github.com/bhouston/clidoc) and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/core`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/clidoc/pull/246/files) for the implementation.

## Bugs found

We found no bugs while adding these contracts.

## Limits to further coverage

The fallback hash and schema validation remain outside these contracts.
