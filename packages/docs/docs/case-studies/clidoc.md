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

The [study contracts](https://github.com/bhouston/clidoc/tree/main/packages/core/src) check that Markdown headings start with a hash and that stripping a package scope leaves unscoped names intact.

## Run it yourself

```sh
git clone https://github.com/bhouston/clidoc.git
cd clidoc
pnpm install --frozen-lockfile
pnpm verify
```

The check verifies 11 functions. Last checked with VerifyScript 0.0.21.

## Limits to further coverage

The fallback hash and schema validation remain outside these contracts. The Markdown helpers `code` and `fenced` spread the lengths of all backtick runs into `Math.max`. The contracts require at most eight UTF-16 code units, which bounds the arguments of [the spread](../supported/arrays.md#spread-into-mathmin-and-mathmax), and the verifier can prove that the delimiters surround the input. The helpers accept longer strings too. Their callers would need to establish a bound, or the helpers could compute the maximum in a loop. These conditional proofs are excluded from the count.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that all 11 contracts allow more than one result for some input.
