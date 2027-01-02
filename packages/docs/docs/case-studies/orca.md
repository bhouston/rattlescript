---
title: Formal Verification of Orca
sidebar_label: Orca
---

# Formal Verification of Orca

[Orca](https://github.com/stablyai/orca) is a desktop app that runs several coding agents side by side, each in its own Git worktree. We used VerifyScript to formally check contracts on **209 functions and methods** and found **4 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/orca.git
cd orca
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

[`longImageTiles`](https://github.com/bhouston/orca/blob/verifyscript-case-study/src/shared/clipboard/long-image-tiles.ts) cuts a tall screenshot into tiles that an agent can read. The contract says that no tile is empty or reaches beyond the image.

```ts
/**
 * @numeric int
 * @requires height <= 1000000 && width <= 1000000 && maxEdge <= 1000000 && height >= -1000000 && width >= -1000000
 * @ensures none: implies(width <= 0 || height <= 0, result.length === 0)
 * @ensures inside: result.every((tile) => tile.y >= 0 && tile.height >= 1 && tile.y + tile.height <= height && tile.width === width && tile.x === 0)
 */
```

A property with generated inputs adds that the tiles cover the whole image without a gap.

## Bugs found

| Bug                                                                                                                                                                                                                                                             | Affected                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **A known error message is translated only in part.** For `Gemini project ID not found in API response`, Orca finds the entry for `Gemini project ID not found` first. In Spanish, the message is “No se encontró el ID de proyecto de Gemini in API response”. | `getKnownRateLimitErrorKey`, `formatRateLimitUserFacingError` |
| **An untracked folder that is a Git repository of its own gets no status.** Git reports it as `nested/`, and Orca treats the last part of the path as a file name. An ordinary untracked folder gets the status `untracked`.                                    | `buildFolderStatusMap`                                        |
| **A commit message that starts with an empty line is shown as “(no commit message)”.** `git log --format=%s` prints the subject of the same commit. Such commits are unusual, because `git commit` removes the empty line by default.                           | `parseGitHistoryLog`                                          |
| **A slow read of the usage data brings back an old account name.** This needs two reads that end in the opposite order: a read starts, the account is renamed, and a second read starts and ends before the first one.                                          | `AntigravityDisplayNameTracker.reconcile`                     |

### A known error message is translated only in part

**The contract.** The table of known errors has an entry with its own translation for each message. A message that equals the text of an entry gets the key of this entry.

**The error.** The inputs that VerifyScript generates refute this for the entry `Gemini project ID not found in API response`. [`findKnownRateLimitError`](https://github.com/bhouston/orca/blob/verifyscript-case-study/src/shared/agent-usage/status-copy/rate-limit-user-facing-error.ts) takes the first entry that the message equals or starts with. The shorter entry stands earlier in the table, so nothing reaches the longer one. It is the only entry with this problem.

```ts
getKnownRateLimitErrorKey('Gemini project ID not found in API response');
// the key of 'Gemini project ID not found'
```

Orca creates this message itself when the answer of the Gemini API has no project. The translation of the first part is followed by the rest of the English text.

**The correct behavior.** The function returns the key that ends in `geminiProjectIdMissingInResponse`. In Spanish, the message is then “No se encontró el ID de proyecto de Gemini en la respuesta de la API”.

### An untracked folder that is a Git repository of its own gets no status

**The contract.** Every folder on the path of a changed entry gets a status in the File Explorer. For a changed submodule, a comment says that its path is the folder itself.

**The error.** Git lists the files of an untracked folder one by one, but it lists a nested repository as a folder with a slash at the end. [`buildFolderStatusMap`](https://github.com/bhouston/orca/blob/verifyscript-case-study/src/shared/git/status/git-path-decoration.ts) removes the last part of each path that does not belong to a submodule. For `nested/`, nothing is left.

```ts
const folders = buildFolderStatusMap([
  { path: 'nested/', status: 'untracked' },
  { path: 'plain/a.txt', status: 'untracked' },
]);
getPathDecoration(folders, 'plain'); // 'untracked'
getPathDecoration(folders, 'nested'); // null
```

**The correct behavior.** Both folders have the status `untracked`. The function for ignored paths, `buildIgnoredSet`, already removes a slash at the end.

### A commit message that starts with an empty line is shown as “(no commit message)”

**The contract.** The text “(no commit message)” appears only for a commit without a message.

**The error.** [`commitSubject`](https://github.com/bhouston/orca/blob/verifyscript-case-study/src/shared/git/history/git-history-log-parser.ts) takes the text before the first line break and does not look further if it is empty. The generated inputs refute the contract with a message of two blank lines and the letter `a`.

```sh
git commit --allow-empty --cleanup=verbatim -m $'\nFix the parser'
git log --format=%s
# Fix the parser
```

The history in Orca shows “(no commit message)” for this commit. Tools that create commits without `git commit` can leave such an empty line too.

**The correct behavior.** The subject is `Fix the parser`, as in Git.

### A slow read of the usage data brings back an old account name

**The promise.** The comment on the class says that it tracks new names “so delayed snapshot reads cannot revert them”. We cannot write this as a contract yet, because the class keeps its names in a `Map` with objects.

**The error.** The first read that contains the new name makes [`reconcile`](https://github.com/bhouston/orca/blob/verifyscript-case-study/src/shared/agent-usage/rate-limits/antigravity-account-usage-name.ts) forget the change. A read that started before the rename and ends later then brings the old name back.

```ts
const tracker = new AntigravityDisplayNameTracker();
const slowRead = tracker.capture();
const renamed = tracker.apply(saved, 'host', 'a', 'New'); // saved has the name 'Old'
tracker.reconcile(renamed, 'host', tracker.capture()); // 'New'
tracker.reconcile(saved, 'host', slowRead); // 'Old'
```

**The correct behavior.** The last call returns the name `New`.

## Suspected bugs

| Suspected bug                                                                                                                                                                                                                                                         | Affected              | Why we are not sure                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Removing the comments of a script can remove code.** In `return /^https?:\/\//.test(u) }`, the end of the pattern is taken for the start of a comment. In HTML, `<!--><script>call()</script>` loses its script, although the sibling `stripHtmlComments` keeps it. | `stripScriptComments` | The function only prepares a warning about plugins, and the maintainers call it [deliberately approximate](https://github.com/stablyai/orca/issues/76204). |

## Why coverage stops here

The study covers selected modules in `src/shared`. Image dimensions are bounded at one million pixels per side in the relevant contracts, and positions must lie inside the text. Scheduling functions such as `scanDayCandidates` use local functions that depend on the surrounding calendar state ([#491](https://github.com/bhouston/verifyscript/issues/491)).
