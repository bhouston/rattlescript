---
title: Formal Verification of yargs-file-commands
sidebar_label: yargs-file-commands
---

# Formal Verification of yargs-file-commands

[yargs-file-commands](https://github.com/bhouston/yargs-file-commands) builds a yargs command-line interface from a directory of files, where files define commands and subdirectories group them. We used VerifyScript to formally check contracts on **5 functions and methods** and found **6 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone https://github.com/bhouston/yargs-file-commands.git
cd yargs-file-commands
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

The scanner uses `isHiddenEntry` to decide which names to skip. The equality checks both directions. A name like `.config` must count as hidden, and a name like `config.js` must count as visible.

```ts
/**
 * @ensures result === name.startsWith('.')
 */
```

## Bugs found

| Bug                                                                                                 | Affected       |
| --------------------------------------------------------------------------------------------------- | -------------- |
| **Hidden files and folders become commands.**                                                       | `fileCommands` |
| **Ignored files become commands.** An ignore pattern with the global flag skips every second match. | `fileCommands` |
| **Test fixtures become commands.** `__tests__` and `__specs__` are not skipped.                     | `fileCommands` |
| **Parent folders become commands.** This happens when the directory contains `/./` or `/../`.       | `fileCommands` |
| **A command with several names loses its handler.** Its description and aliases are lost too.       | `fileCommands` |
| **`command.js` becomes a command called `js`.**                                                     | `fileCommands` |

### Hidden files become commands

**The contract.** A hidden entry satisfies `name.startsWith('.')`. The scanner must skip it before loading a command or descending into a directory. This is the contract of [`isHiddenEntry`](https://github.com/bhouston/yargs-file-commands/blob/main/packages/yargs-file-commands/src/lib/scanDirectory.ts).

**The error.** A dot-prefixed JavaScript file or a command inside a hidden directory could be loaded. A global ignore expression could skip every other match because `RegExp.test` advances `lastIndex`. An absolute command root ending in `/./` could produce a command named after an ancestor. Array exports also lost aliases and handlers.

**The correct behavior.** The scanner checks the entry name before recursion, tests each ignore rule independently and normalizes the root. Each command keeps its aliases and handler. The [proofs and regression tests](https://github.com/bhouston/yargs-file-commands/pull/111/files) distinguish classifying a name from discovering commands on disk.

### `command.js` becomes a command called `js`

**The error.** At the root, [`command.js` became a command called `js`](https://github.com/bhouston/yargs-file-commands/pull/114/files).

**The correct behavior.** The parser removes the extension before filtering markers. With no name left, the loader rejects the entry. The contract excludes empty segments, dots and the literal marker `command` from every returned segment.

### Test fixtures became commands

**The error.** Default discovery ignored `__test__` and `__spec__` but included commands such as `admin/__tests__/example.js`.

**The correct behavior.** The [regression test and fix](https://github.com/bhouston/yargs-file-commands/pull/118/files) cover both plural directory names, both kinds of path separator and an explicit override of the defaults. A directory named `my__tests__tools` stays visible. This is a filesystem test, outside the five helper proofs.

## Why coverage stops here

The checks on path parsing and command names leave directory traversal and module loading open. Which files `scanDirectory` visits depends on the file system, and its callbacks can retain state from the surrounding scan ([#491](https://github.com/bhouston/verifyscript/issues/491)).
