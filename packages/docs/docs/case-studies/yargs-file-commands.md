---
title: Verifying yargs-file-commands with VerifyScript
sidebar_label: yargs-file-commands
---

# Verifying yargs-file-commands with VerifyScript

[yargs-file-commands](https://github.com/bhouston/yargs-file-commands) builds a command-line interface for yargs from a directory of JavaScript or TypeScript files. Files define commands and subdirectories group them into subcommands.

We added and verified contracts on **5 of 25 functions**.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/yargs-file-commands`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/yargs-file-commands/pull/114/files) for the implementation.

## Bugs found

**Contract.** [`isHiddenEntry`](https://github.com/bhouston/yargs-file-commands/blob/main/packages/yargs-file-commands/src/lib/scanDirectory.ts)

A hidden entry satisfies `name.startsWith('.')`. The scanner must skip it before loading a command or descending into a directory.

```ts
/**
 * @ensures result === name.startsWith('.')
 */
```

**Error.** A dot-prefixed JavaScript file or a command inside a hidden directory could be loaded. A global ignore expression could skip every other match because `RegExp.test` advances `lastIndex`. An absolute command root ending in `/./` could produce a command named after an ancestor. Array exports also lost aliases and handlers.

**Correction.** Check the entry name before recursion, test each ignore rule independently and normalize the root. Preserve each command's aliases and handler. The [proofs and regression tests](https://github.com/bhouston/yargs-file-commands/pull/111/files) distinguish classifying a name from discovering commands on disk.

At the root, [`command.js` became a command called `js`](https://github.com/bhouston/yargs-file-commands/pull/114/files). The parser now removes the extension before filtering markers. With no name left, the loader rejects the entry. The contract excludes empty segments, dots and the literal marker `command` from every returned segment.

### Test fixtures became commands

Default discovery ignored `__test__` and `__spec__` but included commands such as `admin/__tests__/example.js`. The [regression test and fix](https://github.com/bhouston/yargs-file-commands/pull/118/files) cover both plural directory names, both kinds of path separator and an explicit override of the defaults. A directory named `my__tests__tools` stays visible. This is a filesystem test, outside the five helper proofs.

## Limits to further coverage

The contracts cover path parsing. Which files a directory scan visits also depends on the file system.
