---
title: Verifying VerifyScript with VerifyScript
sidebar_label: VerifyScript
---

# Verifying VerifyScript with VerifyScript

[VerifyScript](https://github.com/bhouston/verifyscript) checks JavaScript and TypeScript functions against contracts. Its command-line tool also reports how much of a project those contracts cover.

We added and verified contracts on **33 of 1,799 declarations** in its core and CLI packages. One [proof](https://github.com/bhouston/verifyscript/pull/1227/files) checks the difference between two 32-bit solver counters even when the counter wraps around. For example, advancing from 4,294,967,295 to zero costs one step.

## How it was integrated

We added contracts to helpers in the core and CLI packages. Run `pnpm check:core` in a VerifyScript checkout. The check covers 28 core functions and 5 CLI functions.

## Bugs found

**Contract.** Moving a function between source files without changing it should leave project coverage unchanged.

**Error.** With one verified function and one unverified function, moving the latter into a file of its own raised the score from 50% to 100%. Writing an unverified function as `export default () => 1` could also hide it.

**Correction.** [The CLI regression tests](https://github.com/bhouston/verifyscript/pull/1200/files) require a 100% threshold to fail in both cases. An imported helper must count only once. A check with an explicit file list still measures just that selection.

## Limits to further coverage

The contracts cover individual helpers. They leave the behavior of the underlying solver outside the check.
