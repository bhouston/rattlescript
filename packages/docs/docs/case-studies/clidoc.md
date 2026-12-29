---
title: Verifying clidoc with VerifyScript
sidebar_label: clidoc
---

# Verifying clidoc with VerifyScript

[clidoc](https://github.com/bhouston/clidoc) generates command-line reference documentation for Docusaurus from the same command definitions that produce `--help`. We verified contracts on **11 of 49 functions** and found no bugs.

## Bugs found

We found no bugs.

## Example contract

[`renderFlagUsage`](https://github.com/bhouston/clidoc/blob/main/packages/core/src/document.ts)

```ts
/**
 * @ensures result.includes('--' + flag.name)
 * @ensures !flag.required || result.startsWith('--')
 */
```

The usage text must contain the long flag name. A required flag starts with `--`, so a required `verbose` flag cannot appear inside optional brackets.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/core`. GitHub Actions checks pull requests.

The [contracts](https://github.com/bhouston/clidoc/pull/246/files) check that usage text keeps the flag name and that readable route names stay within the length and character limits. The [contract for `unscopedName`](https://github.com/bhouston/clidoc/pull/250/files) checks that the default executable name is a suffix of the package name and that a name without a slash survives unchanged.

The [study contracts](https://github.com/bhouston/verifyscript/tree/main/studies/expansion/clidoc) check that Markdown headings start with a hash and that stripping a package scope leaves unscoped names intact.

## Run it yourself

Use the [study workflow](https://github.com/bhouston/verifyscript/tree/main/studies/expansion) to reproduce the full study. The upstream checks run as follows.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

## Limits to further coverage

The fallback hash and schema validation remain outside these contracts. Choosing a safe backtick fence needs the maximum of a variable number of matches ([#1421](https://github.com/bhouston/verifyscript/issues/1421)).
