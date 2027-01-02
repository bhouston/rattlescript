---
title: Formal Verification of clidoc
sidebar_label: clidoc
---

# Formal Verification of clidoc

[clidoc](https://github.com/bhouston/clidoc) generates command-line reference documentation for Docusaurus from the same command definitions that produce `--help`. We used VerifyScript to formally check contracts on **15 functions and methods** and found **0 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone https://github.com/bhouston/clidoc.git
cd clidoc
pnpm install --frozen-lockfile
pnpm verify
```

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

We found no bugs.

## Why coverage stops here

An OpenCLI document combines named properties with extension fields. The `renderUsage` check encounters intersection types and lists of objects alongside array writes ([#2197](https://github.com/bhouston/verifyscript/issues/2197), [#2978](https://github.com/bhouston/verifyscript/issues/2978)). Schema validation and the fallback route hash remain outside the proofs.
