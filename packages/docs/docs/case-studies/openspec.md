---
title: Formal Verification of OpenSpec
sidebar_label: OpenSpec
---

# Formal Verification of OpenSpec

[OpenSpec](https://github.com/Fission-AI/OpenSpec) keeps the specifications of a program as Markdown files, and coding agents propose changes to them. We used VerifyScript to formally check contracts on **141 functions and methods** and found **6 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/OpenSpec.git
cd OpenSpec
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

[`unhonorable`](https://github.com/bhouston/OpenSpec/blob/verifyscript-case-study/src/utils/change-metadata.ts) prepares the reason why a marker in a file is not accepted. The reason can quote text from the file, and commands print it in the terminal. The contract says that no control character gets through, that the length stays the same, and that harmless text does not change.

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

The command reports 114 verified declarations and 27 diagnostics. The exported `CANONICAL_INVOCATION` object can change outside the module. The checker also stops at calls to functions such as `resolveNextStep` when it lacks a proof for the callee.

The text helpers operate on supplied file contents. They leave file access and asynchronous command execution unchecked. `findNestedChangesIn` uses nested functions ([#491](https://github.com/bhouston/verifyscript/issues/491)), and `getNestedValue` reads properties of an unknown value after a type check ([#2460](https://github.com/bhouston/verifyscript/issues/2460)).
