---
title: Formal Verification of yargs-file-commands
sidebar_label: yargs-file-commands
---

# Formal Verification of yargs-file-commands

[yargs-file-commands](https://github.com/bhouston/yargs-file-commands) builds a yargs command-line interface from a directory of files, where files define commands and subdirectories group them. We verified contracts on **5 of 25 functions** and found that hidden files and test fixtures became commands and that array exports lost their handlers.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the review of 5 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    5 |                 0 |                 2 |              1 |     0 |         2 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/yargs-file-commands.git
cd yargs-file-commands
pnpm install --frozen-lockfile
pnpm verify
```

The repository’s [CI checks](https://github.com/bhouston/yargs-file-commands/pull/128) run this command on pull requests and verify 5 functions.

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

The contracts cover path parsing and the choice of names. Which files a directory scan visits also depends on the file system. The other functions load command files and pass command modules of yargs on, mostly in async functions. Support for objects as their results would extend coverage the most.

The table lists all 20 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                                                         | Functions | Example                               | Issue                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nothing to state: the handlers and builders of the command files for the tests, and an empty handler                                               | 7         | `noopHandler`                         | None                                                                                                                                                                                        |
| Async functions with an object or a list of objects as the result                                                                                  | 4         | `fileCommands`                        | [#2597](https://github.com/bhouston/verifyscript/issues/2597)                                                                                                                               |
| Lists of tree nodes, whose type is an intersection with a union                                                                                    | 3         | `buildSegmentTree`                    | [#2285](https://github.com/bhouston/verifyscript/issues/2285)                                                                                                                               |
| Async functions inside another function. One of them also reads a directory                                                                        | 2         | `scanDirectory`                       | [#491](https://github.com/bhouston/verifyscript/issues/491), [#1422](https://github.com/bhouston/verifyscript/issues/1422)                                                                  |
| Command modules of yargs, with fields that are a text or a list, or a function or a dictionary, and a function as a parameter of an async function | 2         | `validatePositionals`                 | [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#2782](https://github.com/bhouston/verifyscript/issues/2782), [#2814](https://github.com/bhouston/verifyscript/issues/2814) |
| A text or a list as a parameter in a project with the types of Node.js, and `exec` in a loop                                                       | 1         | `extractPositionalsFromCommandString` | [#2678](https://github.com/bhouston/verifyscript/issues/2678), [#2834](https://github.com/bhouston/verifyscript/issues/2834)                                                                |
| A cast of an unknown value to an object type                                                                                                       | 1         | `defineCommand`                       | [#2951](https://github.com/bhouston/verifyscript/issues/2951)                                                                                                                               |

## How it was integrated

We wrote the [contracts](https://github.com/bhouston/yargs-file-commands/pull/114/files) in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/yargs-file-commands`.

The [source contracts](https://github.com/bhouston/yargs-file-commands/tree/main/packages/yargs-file-commands/src/lib) check that both default command names map to `$0` and that every registered positional is missing when none are declared.

## Scope

The total counts the functions in `packages/yargs-file-commands/src`, including six functions of the command files in `src/lib/fixtures`. It leaves out callbacks and functions inside other functions.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 5 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 5 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
