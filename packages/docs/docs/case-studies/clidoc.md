---
title: Verifying clidoc with VerifyScript
sidebar_label: clidoc
---

# Verifying clidoc with VerifyScript

[clidoc](https://github.com/bhouston/clidoc) generates command-line reference documentation from command definitions. It can publish the same options and subcommands users see in `--help` to Docusaurus.

We added and verified contracts on **11 of 49 functions**. VerifyScript checks that usage text keeps the flag name and that readable route names stay within the length and character limits.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/core`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/clidoc/pull/246/files) for the implementation.

The [additional contract for `unscopedName`](https://github.com/bhouston/clidoc/pull/250/files) checks that the default executable name is a suffix of the package name. A name without a slash must survive unchanged.

## Example contract

[`renderFlagUsage`](https://github.com/bhouston/clidoc/blob/main/packages/core/src/document.ts)

```ts
/**
 * @ensures result.includes('--' + flag.name)
 * @ensures !flag.required || result.startsWith('--')
 */
```

The usage text must contain the long flag name. A required flag starts with `--`, so a required `verbose` flag cannot appear inside optional brackets.

## Bugs found

We found no bugs while adding these contracts.

## Limits to further coverage

The fallback hash and schema validation remain outside these contracts.
