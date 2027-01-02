---
title: Formal Verification of TLA-ts
sidebar_label: TLA-ts
---

# Formal Verification of TLA-ts

[TLA-ts](https://github.com/aidenybai/tla-ts) checks TypeScript programs with TLA+. We used VerifyScript to formally check contracts on **330 functions and methods** and found **2 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/tla-ts.git
cd tla-ts
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

[`hasPositionInRange`](https://github.com/bhouston/tla-ts/blob/verifyscript-case-study/packages/tla-ts/src/typescript/spec/eval-code.ts) looks in a sorted list for a position between two ends. TLA-ts uses it to see whether a part of a program contains a call of `eval`. The contract says that the binary search only answers yes if such a position is in the list.

```ts
/**
 * @requires !Number.isNaN(start) && !Number.isNaN(end)
 * @requires positions.length <= 1000000 && positions.every((position) => Number.isInteger(position))
 * @requires positions.every((position, index) => index === 0 || positions[index - 1] <= position)
 * @ensures found: implies(result, positions.some((position) => start <= position && position < end))
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                                               | Affected  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| **A program with a name that starts with `WF_` or `SF_` stops with a syntax error in the translated code.** `let WF_count = 0` in a counter gives `Expected an identifier but found "WF_"`. A function, a parameter and a field of a record fail in the same way. | `compile` |
| **A model file with a dot in its name does not parse.** `clock.v2.tla.ts` becomes `MODULE clock.v2`, and the check stops with a parse error. The same file passes as `Clock.tla.ts`.                                                                              | `tla`     |

### A program with a name that starts with `WF_` or `SF_` stops with a syntax error in the translated code

**The contract.** [`names.ts`](https://github.com/bhouston/tla-ts/blob/main/packages/tla-ts/src/typescript/names.ts) makes the TLA+ names of variables, functions and parameters. In TLA+, `WF_vars(A)` and `SF_vars(A)` are weak and strong fairness, so no identifier starts with `WF_` or `SF_`. The contract says that no name in the output does.

**The error.** The list of reserved words contains `WF_` and `SF_` themselves, and not the names that start with them. VerifyScript refutes the contract of `getFreshName` with the name `SF_`. The names of record fields have their own check in [`frame.ts`](https://github.com/bhouston/tla-ts/blob/main/packages/tla-ts/src/typescript/spec/frame.ts), with the same error. Another check of the project, `isFieldName` in `names.ts`, excludes both prefixes.

```ts
import { check, compile } from 'tla';

const source = `
let WF_count = 0;
export const increment = () => { WF_count += 1; };
export const small = () => WF_count < 3;
`;
await check(await compile({ source, fileName: 'program.ts' }));
// TlaSyntaxError: Expected an identifier but found "WF_"
```

**The correct behavior.** With `count` instead of `WF_count`, the check reports the violation of `small`. For other words that TLA+ keeps for itself, such as `IF`, TLA-ts says that it cannot name the variable. An [open pull request](https://github.com/aidenybai/tla-ts/pull/3955) of the project fixes the names of record fields.

### A model file with a dot in its name does not parse

**The contract.** The name of a TLA+ module consists of letters, digits and underscores. The contract says that `getModuleName` returns such a name for a file whose name has letters, digits, `_`, `-` and dots.

**The error.** [`getModuleName`](https://github.com/bhouston/tla-ts/blob/main/packages/tla-ts/src/contracts/program.ts) removes hyphens and the ending `.tla.ts`, and keeps every other character. VerifyScript refutes the contract with `2.5IF.tla.ts`.

```sh
npx tla translate clock.v2.tla.ts   # writes ---- MODULE clock.v2 ----
npx tla clock.v2.tla.ts             # Error: Parsing or semantic analysis failed.
```

**The correct behavior.** The check passes, as it does for the same text in `Clock.tla.ts`.

## Why coverage stops here

The command reports 299 verified declarations and 31 diagnostics. The checker cannot assume that other modules leave the exported `FUNCTION_KIND` and `VARIABLE_MODE` tables unchanged.

The inventory covers `packages/tla-ts/src` and excludes the conformance suite, website and TLA+ files. Many functions are nested inside other functions, as in `compareKeys` ([#491](https://github.com/bhouston/verifyscript/issues/491)). The study sampled numerical, string, array and bit operations. It left some modules and file operations unexamined.
