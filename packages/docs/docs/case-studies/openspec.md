---
title: Formal Verification of OpenSpec
sidebar_label: OpenSpec
---

# Formal Verification of OpenSpec

[OpenSpec](https://github.com/Fission-AI/OpenSpec) keeps the specifications of a program as Markdown files, and coding agents propose changes to them. We previously verified contracts on **141 of 646 functions and methods** in the parsing, validation and generation code. We found 6 bugs. For example, `openspec archive` reports success for a change but keeps a requirement that the change removes.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 141 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   87 |                36 |                15 |              0 |    69 |        39 |      18 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/OpenSpec.git
cd OpenSpec
pnpm install --frozen-lockfile
pnpm verify
```

The batch review reproduced 123 of the 141 contract proofs and left 18 unmatched.

## Example contract

[`unhonorable`](https://github.com/bhouston/OpenSpec/blob/verifyscript-contracts/src/utils/change-metadata.ts) prepares the reason why a marker in a file is not accepted. The reason can quote text from the file, and commands print it in the terminal. The contract says that no control character gets through, that the length stays the same, and that harmless text does not change.

```ts
/**
 * @ensures !result.declared && result.invalidReason !== undefined
 * @ensures result.invalidReason === undefined || !/[\u0000-\u001f\u007f]/.test(result.invalidReason) && result.invalidReason.length === reason.length
 * @ensures /[\u0000-\u001f\u007f]/.test(reason) || result.invalidReason === reason
 */
function unhonorable(reason: string): MetadataMarker {
  return { declared: false, invalidReason: reason.replace(/[\u0000-\u001f\u007f]/g, '?') };
}
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                                        | Affected                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **A removal or a new name for a requirement is ignored without a warning.** This happens if the change writes `requirement:` in lower case in a list item, as in ``- `### requirement: Foo` ``. `openspec validate --strict` accepts the change, and `openspec archive` leaves `Foo` in the specification. | `parseDeltaSpec`, `ChangeParser.parseChangeWithDeltas`, `Validator.validateChangeDeltaSpecs`                            |
| **A level-5 heading counts as a scenario.** A requirement needs a scenario, but `##### Note` below a requirement is enough for `openspec validate --strict` to accept a specification. In a change, the same text is an error.                                                                             | `MarkdownParser.parseSpec`, `Validator.validateSpec`, `Validator.validateSpecContent`                                   |
| **Removing the old OpenSpec block from a file also removes blank lines in the rest of the file.** Three blank lines inside a code block of `CLAUDE.md` become one, although `openspec init` says that it keeps the content.                                                                                | `removeMarkerBlock`                                                                                                     |
| **A specification that starts with a byte order mark can be rejected.** If `## Requirements` is on the first line, `openspec validate` says that the requirements are outside of this section.                                                                                                             | `findMainSpecStructureIssues`, `findPurposePlaceholderIssue`, `Validator.validateSpec`, `Validator.validateSpecContent` |
| **`openspec config get toString` prints a function of JavaScript.** The output is `function toString() { [native code] }`, and the exit code is 0. For any other unknown setting, it is 1.                                                                                                                 | `getNestedValue`                                                                                                        |
| **A specification is valid but blocks every change.** With the requirements `Foo` and `Foo # ##`, `openspec validate --strict` accepts the specification and the change. `openspec archive` then rejects them as duplicates.                                                                               | `normalizeRequirementName`, `MarkdownParser.parseSpec`, `parseDeltaSpec`                                                |

The last three need unusual inputs. We ran the commands with the original code, and the outputs below come from there.

### A removal in lower case is ignored without a warning

**The contract.** A change can list the requirements to remove as headings or as list items. Both forms must name the same requirements, for every spelling of the word that the heading accepts:

```text
parseDeltaSpec(asList).removed.length === parseDeltaSpec(asHeadings).removed.length
```

The generated inputs of VerifyScript find the counterexample `requirement`.

**The error.** This change removes two requirements:

```md
## REMOVED Requirements

- `### Requirement: Bar`
- `### requirement: Foo`
```

```text
$ openspec validate c1 --strict
Change 'c1' is valid
$ openspec archive c1 -y
  - 1 removed
Specs updated successfully.
```

Only `Bar` is gone. The pattern for headings ignores the case and the pattern for list items does not. `parseRenamedPairs` has the same mistake in the patterns for `FROM:` and `TO:`, so a new name is also ignored, and no message says so.

**The correct behavior.** `### requirement: Foo` as a heading removes `Foo`, so the list item has to do the same. The project [made the headings independent of the case](https://github.com/Fission-AI/OpenSpec/pull/1031) on purpose. A comment in `parseRemovedNames` calls a removal that is ignored while `archive` reports success a mistake.

### A level-5 heading counts as a scenario

**The contract.** Two functions count the scenarios of a requirement: `parseSpec` for a specification and `countScenarios` for a change. They must agree:

```text
parseSpec(spec).requirements[0].scenarios.length === countScenarios(lines)
```

**The error.** `openspec validate --strict` accepts this requirement in a specification:

```md
### Requirement: A

The system SHALL a.

##### Note

Some note.
```

If a change adds a requirement `B` like this, the answer is `ADDED "B" must include at least one scenario`. `parseSpec` takes every heading below a requirement as a scenario, whatever its level is.

**The correct behavior.** A scenario is a heading of level 4. The messages ask for a `#### Scenario:` block, and a test of the project expects that a level-5 heading is not a scenario.

### Removing the old block changes the rest of the file

**The contract.** The text in front of the removed block stays as it is:

```text
removeMarkerBlock(before + block + after, start, end).startsWith(before)
```

**The error.** `CLAUDE.md` contains a code block with three blank lines between `a` and `b`, and after it the old block between `<!-- OPENSPEC:START -->` and `<!-- OPENSPEC:END -->`. `openspec init --tools claude --force` reports `OpenSpec markers will be removed, your content preserved`. Afterwards, one blank line is left between `a` and `b`. The function replaces each run of three or more line breaks in the whole file with two.

**The correct behavior.** The function has to clean up only the place where the block was. The tests of the project check only blank lines next to the block.

### A byte order mark hides the first section

**The contract.** A byte order mark at the start of a file changes nothing:

```text
findMainSpecStructureIssues('\ufeff' + spec).length === findMainSpecStructureIssues(spec).length
```

**The error.** For a file that starts with a byte order mark and `## Requirements`, `openspec validate` ends with an error:

```text
✗ [ERROR] file: Requirement header "### Requirement: A" appears outside the main ## Requirements section.
```

Without the mark, the same file is valid. `findMainSpecStructureIssues` compares the first line with the mark still in it. `findPurposePlaceholderIssue` has the same mistake, so its message about an unfinished purpose has no line number if `## Purpose` is the first line.

**The correct behavior.** The parser of the specifications removes the mark, because editors on Windows add it. An [earlier report](https://github.com/Fission-AI/OpenSpec/issues/2119) about the mark is closed, since the parser accepts it. It does not mention this check, which only fails if `## Requirements` is the first line.

### Names from JavaScript count as settings

**The contract.** The documentation of `getNestedValue` promises "The value at the path, or undefined if not found". So a name that the settings do not contain gives `undefined`.

**The error.** The function reads `current[key]`, which also finds what every object inherits. `openspec config get toString`, `valueOf` and `hasOwnProperty` print a function and end with the exit code 0. A script that tests the exit code takes the setting as present.

**The correct behavior.** The command prints nothing and ends with 1, as for `openspec config get nosuch`.

## Suspected bugs

| Suspected bug                                                                                                                                                                                                                | Affected                      | Why we are not sure                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------- |
| **The completion for PowerShell does not load from a folder with `$` in its name.** The profile gets the line `. "/home/me/docs$cash/OpenSpecCompletion.ps1"`, and PowerShell replaces `$cash` in a text with double quotes. | `PowerShellInstaller.install` | We saw the line in the file but did not run PowerShell.                                             |
| **A requirement in an HTML comment is added to the specification.** If a change has a commented-out requirement below `## ADDED Requirements`, `openspec archive` reports `+ 2 added` instead of 1.                          | `parseDeltaSpec`              | Other parts of the parser leave out comments on purpose. No documentation says that this part does. |
| **`openspec show --json` reports a removal as an addition.** The line `- **ui:** Remove the new banner` in a proposal gives the operation `ADDED`, because the word `new` comes first in the rules.                          | `MarkdownParser.parseChange`  | The rules are a guess from single words, and the project may accept wrong guesses.                  |
| **Bash offers no values after `--type=`.**                                                                                                                                                                                   | `BashGenerator.generate`      | Bash 4 and later splits words at `=`. We simulated this, and version 3.2 works.                     |
| **A file keeps some `CRLF` line endings.** `applyLineEnding` turns `\r\r\n` into `\r\n` if it should write `\n`.                                                                                                             | `applyLineEnding`             | The documentation promises a uniform result, but two carriage returns in a row are rare.            |

## Why coverage stops here

OpenSpec mostly reads and writes files, so most of its functions build paths, call the file system or wait for it. Contracts for `node:path` would extend the coverage the most: 34 functions only join a folder and a file name. After that come records from other files in class methods, which stop most of the generators and parsers.

The table lists all 505 functions that are not verified. Many have more than one blocker, and the table counts them once.

| Limitation                                                                                                                | Functions | Example                           | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------- | --------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function, and callbacks. A callback is checked only as a part of the function around it          | 179       | `findNestedChangesIn`             | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                                                                                             |
| `join`, `basename`, `dirname`, `resolve` and `relative` of `node:path`, and the functions that call them                  | 75        | `claudeAdapter.getFilePath`       | [#2545](https://github.com/bhouston/verifyscript/issues/2545), [#2736](https://github.com/bhouston/verifyscript/issues/2736)                                                                                                                                                                                                                                                                                                                            |
| Async functions, which mostly wait for files and return objects                                                           | 72        | `BashInstaller.install`           | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#1422](https://github.com/bhouston/verifyscript/issues/1422)                                                                                                                                                                                                                                                             |
| Zod schemas, and records and classes whose types come from them                                                           | 40        | `ArtifactGraph.getArtifact`       | [#2438](https://github.com/bhouston/verifyscript/issues/2438)                                                                                                                                                                                                                                                                                                                                                                                           |
| Class methods that read records and lists of records from another file, or lists with a union of texts                    | 37        | `FishGenerator.collectValueFlags` | [#2437](https://github.com/bhouston/verifyscript/issues/2437), [#2737](https://github.com/bhouston/verifyscript/issues/2737), [#2742](https://github.com/bhouston/verifyscript/issues/2742), [#2743](https://github.com/bhouston/verifyscript/issues/2743)                                                                                                                                                                                              |
| The file system, child processes and the environment                                                                      | 33        | `listSchemas`                     | [#1422](https://github.com/bhouston/verifyscript/issues/1422), [#2627](https://github.com/bhouston/verifyscript/issues/2627)                                                                                                                                                                                                                                                                                                                            |
| Regular expressions in `replace` and `match`: calculated replacements, groups, lookaheads, `\b` and the flags `u` and `m` | 26        | `toKebabCase`                     | [#2239](https://github.com/bhouston/verifyscript/issues/2239), [#2421](https://github.com/bhouston/verifyscript/issues/2421), [#2432](https://github.com/bhouston/verifyscript/issues/2432), [#2468](https://github.com/bhouston/verifyscript/issues/2468), [#2564](https://github.com/bhouston/verifyscript/issues/2564), [#2570](https://github.com/bhouston/verifyscript/issues/2570), [#2738](https://github.com/bhouston/verifyscript/issues/2738) |
| The packages `yaml`, `diff` and `brace-expansion`, whose functions have no contracts, and an error class of the project   | 12        | `replaceSetting`                  | [#2459](https://github.com/bhouston/verifyscript/issues/2459)                                                                                                                                                                                                                                                                                                                                                                                           |
| Lists: `fill`, `pop`, a list of lists, and a callback that calls a function with a loop                                   | 11        | `levenshtein`                     | [#2418](https://github.com/bhouston/verifyscript/issues/2418), [#2288](https://github.com/bhouston/verifyscript/issues/2288), [#2642](https://github.com/bhouston/verifyscript/issues/2642), [#2576](https://github.com/bhouston/verifyscript/issues/2576)                                                                                                                                                                                              |
| A `Map` in a class field, or one that holds lists or objects                                                              | 9         | `ArtifactGraph.getBuildOrder`     | [#2561](https://github.com/bhouston/verifyscript/issues/2561), [#2631](https://github.com/bhouston/verifyscript/issues/2631)                                                                                                                                                                                                                                                                                                                            |
| Proofs that end without an answer, for texts that are split and joined again and for padded numbers                       | 6         | `extractRequirementsSection`      | [#2630](https://github.com/bhouston/verifyscript/issues/2630), [#2746](https://github.com/bhouston/verifyscript/issues/2746)                                                                                                                                                                                                                                                                                                                            |
| Values of the type `unknown`, and unions of a boolean and a record                                                        | 5         | `getNestedValue`                  | [#2460](https://github.com/bhouston/verifyscript/issues/2460), [#2645](https://github.com/bhouston/verifyscript/issues/2645)                                                                                                                                                                                                                                                                                                                            |

Other limitations made us rewrite code or drop a claim:

- `Object.assign` of values with the type `unknown` stops every claim about a field with the same name in the whole project, such as `store.id` ([#2740](https://github.com/bhouston/verifyscript/issues/2740)). The branch uses an object spread in `changeSettings`.
- The pattern `/]/` needs a backslash ([#2739](https://github.com/bhouston/verifyscript/issues/2739)).
- `replace` does not accept the flag `m` ([#2738](https://github.com/bhouston/verifyscript/issues/2738)), and `split` with `join` does not prove that the separator is gone ([#2444](https://github.com/bhouston/verifyscript/issues/2444)).
- A `for...of` over a text ([#2464](https://github.com/bhouston/verifyscript/issues/2464)), a `switch` in a method ([#2265](https://github.com/bhouston/verifyscript/issues/2265)), a callback that calculates the replacement ([#2468](https://github.com/bhouston/verifyscript/issues/2468)) and a parameter property have to be written in another way.
- The groups of a match are inconclusive in a method but verify in a function ([#2741](https://github.com/bhouston/verifyscript/issues/2741)). An optional field that is a boolean or one of several texts cannot be read in a method ([#2742](https://github.com/bhouston/verifyscript/issues/2742)).
- An array of booleans cannot be built with `push` or `map` ([#2744](https://github.com/bhouston/verifyscript/issues/2744)).
- `toUpperCase` of a known letter has an unknown value ([#2745](https://github.com/bhouston/verifyscript/issues/2745)).

## Scope

OpenSpec has more functions than one study covers, so we chose the folders with the most parsing and calculation. The total covers these parts of `src/core`: `parsers`, `validation`, `artifact-graph`, `change-metadata`, `completions`, `command-generation` and the single files `id.ts`, `config-values.ts` and `change-status-policy.ts`. It also covers `src/utils`. We tried every function there. The rest of the project was not studied, including the commands, the code that applies a change to a specification, and the tests.

The contracts cover code fences, headings of requirements and scenarios, the sections of a change, line endings, marker blocks, glob patterns, names, the next step of a change, the escaping for YAML, TOML and four shells, and the command files for 29 tools. For the command files, the contract says how the file starts, and for 27 tools also that it ends with the text of the command.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 13 of the 141 contracts allow only one result, and 7 of these repeat the body. 69 allow more than one, because they state only part of the behavior. The review gives no answer for the other 59.

The branch rewrites some code so that VerifyScript can check it:

- Loops over characters and counters replace a `for...of` over a text, a global `match` and a calculated replacement. `if` replaces `switch` in the generators.
- Parts of `parseDeltaSpec`, `parseScenarioBlocks`, `diffScenarioNames`, `ChangeParser` and the generators for shells are functions of their own. The original functions call them.
- Regular expressions that are constants are frozen, some lose the flag `u`, which has no effect on them, and some replace `\b` with a list of characters.
- Some calculated arrays get a name, some results are `readonly`, and one class declares its fields in place of parameter properties.

The 5,366 tests of the project pass before and after these changes. The completion scripts for all four shells and the command files are the same with both versions. The branch also checks public functions with generated inputs, which are samples and not a proof.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258978411) verified 123 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 87 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
