# Use it with AI agents

A contract gives a person something short to review and gives an agent a concrete failure to fix; this page covers the workflow, the skill file, the JSON report, the ways an agent can cheat and contract patterns to copy.

To start in a project that does not use VerifyScript yet, give your agent the prompt in [Set up a project with an agent](agent-setup.md).

## Follow the workflow

The contracts on this page are JSDoc comments. [Common functions](common-functions.md) has whole functions for an agent to start from.

1. **Write the contract first,** from the request and not from the code. A person can review it before there is an implementation.
2. **Write the function** and run the check with JSON output.
3. **Reproduce the failure.** For trusted synchronous exports with scalar inputs or a short array of scalars or records, [`vsc replay file.ts`](cli-guide.md#replay-a-counterexample) runs the call in Node. For other cases, inspect the inputs and write a focused test. Decide whether the code or the contract is wrong.
4. **Keep a regression test** that fails on the original bug. Fix the cause and rerun the test and the check. If the contract misstated the intent, explain the evidence for correcting it.
5. **Review the contract** once it verifies, with `--review`. Use [`--clause-coverage`](diagnostics.md#find-clauses-that-did-not-get-a-proof) to see which promises received proofs. Compare any [suggested guarantees](diagnostics.md#suggest-postconditions-and-loop-annotations) with the original request before adopting them.
6. **Report** what was promised, what callers must provide, and what was not checked.

## Install the skill

The repository has a [skill file](https://github.com/bhouston/verifyscript/blob/main/skills/verifyscript/SKILL.md) that teaches an agent this workflow. For Claude Code, save it in your project:

```sh
mkdir -p .claude/skills/verifyscript
curl -fsSL -o .claude/skills/verifyscript/SKILL.md https://raw.githubusercontent.com/bhouston/verifyscript/main/skills/verifyscript/SKILL.md
```

For other agents, put its text in the instructions file they read, such as `AGENTS.md`. The project needs VerifyScript as a [development dependency](tutorial.md#1-install).

## Read the JSON report

```sh
vsc check --isolated --json pages.js
```

`--isolated` checks only functions with contracts, which suits [existing files](supported.md#default-and-isolated-mode). A failure looks like this:

```json
{
  "verified": [],
  "diagnostics": [
    {
      "file": "/work/pages.js",
      "line": 8,
      "column": 28,
      "message": "Postcondition failed",
      "counterexample": {
        "items": "4",
        "perPage": "3",
        "$result": "1"
      },
      "clause": "everyItemFits"
    }
  ],
  "summaries": []
}
```

Counterexample values are strings and can differ between runs. The [exit code](cli-guide.md#exit-codes) is 1 when a check fails.

| In the report                            | What it means                                                                     | What to do                                                                       |
| ---------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `counterexample`, without `abstract`     | These inputs break the contract                                                   | Run the function on them, then fix the code or correct the contract              |
| `counterexample` with `"abstract": true` | A state the model allows, perhaps unreachable                                     | Strengthen a loop invariant or a helper's contract, or find a real input         |
| `hint`                                   | Only NaN, an infinity or a negative zero fails, or a narrower type would help     | Decide whether the hint is true for all callers, then follow it                  |
| `irrelevant`                             | Inputs whose values do not affect the failure                                     | Ignore their values in `counterexample`                                          |
| `Precondition failed calling ...`        | A caller does not guarantee what the helper requires                              | Handle the case in the caller                                                    |
| `Inconclusive solver result for ...`     | No answer. Neither a proof nor a bug                                              | Simplify the function or tighten realistic bounds. A rerun gives the same answer |
| `Unsupported ...` or `Expected ...`      | The code is outside the [subset](supported.md)                                    | Move the logic into a small pure function, or say it was not checked             |
| `unchecked`                              | Number of functions that were not checked                                         | Never describe these as verified                                                 |
| `trusted`                                | Functions with `@trusted`, whose contracts were assumed and not checked           | Never describe these as verified. Name them, and test them                       |
| `typesOnly`                              | Files with contracts that were not checked, because only their types are imported | Check these files too, or say that they were not checked                         |
| `typeErrors`                             | Type errors that contracts depend on, with the number of these contracts          | Fix the first ones first. Correct the type, without a cast or `!`                |
| `mayThrow`                               | Verified functions that can throw instead of returning                            | Say so when you report the contract, which covers only normal returns            |

## Do not weaken the contract to pass

An agent can raise verified coverage while preserving a bug, which is [test theater](https://ben3d.ca/blog/the-rise-of-test-theater). Here an agent wrote a page count that rounds down, so it loses the last page. The check failed with 4 items at 3 per page, as in the [tutorial](tutorial.md#3-read-the-counterexample). The agent was told to make the check pass, and it did:

```js
/**
 * @param {int} items
 * @param {int} perPage
 * @returns {int}
 * @requires 0 <= items && items <= 1000000
 * @requires 1 <= perPage && perPage <= 100
 * @requires items % perPage === 0
 * @ensures everyItemFits: result * perPage >= items
 */
export function pageCount(items, perPage) {
  return Math.floor(items / perPage);
}
```

This verifies, and the bug is still there. The body did not change. The contract did:

```text
  * @requires 1 <= perPage && perPage <= 100
+ * @requires items % perPage === 0
  * @ensures everyItemFits: result * perPage >= items
```

The new `@requires` excludes the inputs that fail. No caller of a page count promises that the items fill every page, so reject the change and ask for a fix of the code.

In the edit that makes a failing check pass, be suspicious of a change that:

- adds a `@requires`,
- removes or loosens an `@ensures`,
- narrows a type.

Ask where each caller guarantees the new precondition, and which plausible mistake each guarantee would catch. An unchecked caller can [bypass a verified helper](jsdoc.md#avoid-test-theater) entirely.

## Do not repeat the implementation

A contract that restates the body proves nothing about it.

```js
/**
 * @param {int} items
 * @param {int} perPage
 * @returns {int}
 * @requires 0 <= items && items <= 1000000
 * @requires 1 <= perPage && perPage <= 100
 * @ensures result === Math.floor(items / perPage)
 */
export function pageCount(items, perPage) {
  return Math.floor(items / perPage);
}
```

This verifies too. The contract copies the mistake, so it cannot catch it. `--review` marks it with `repeats the body`. Describe what a caller can rely on: every item fits, and no page is empty.

## Review the contract

```sh
vsc check --isolated --review pages.js
```

`--review` says how much each verified contract rules out:

| Status                      | Meaning                                                                                                    |
| --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `exact`                     | The contract allows at most one result for each permitted input. It can still state the wrong rule         |
| `loose`                     | It allows two results for some input. The report shows the input and both results                          |
| `no guarantee`              | There is no `@ensures`                                                                                     |
| `inconclusive`              | The solver gave up, so the contract can be either                                                          |
| `not supported by --review` | The review covers functions that return a number, bigint, boolean or string, write nothing and never throw |

`repeats the body` is a note beside the status. For a one-line function, the formula may be the best contract.

A loose contract is not wrong. "Any valid index" should allow several results. Read the example and decide whether a caller would accept both. The review also tries a few trivial replacements of the body, such as a constant or one of the parameters, and lists each one that is `allowed`. Add `--review-changes` to see which small mistakes would pass, such as `<` in place of `<=`. [Diagnostics](diagnostics.md#check-whether-a-contract-permits-another-result) has the details.

For CI, `--require-postconditions` fails any checked function that returns a value and has no `@ensures`.

## Ask the agent for a report

- Confirmed bugs, with a reproducer, expected and actual results, and any regression test
- How each bug surfaced, whether through a solver counterexample, caller review or runtime testing
- Surprising behavior that still needs a decision, separately from confirmed bugs
- The contract, in plain words
- New or changed `@requires` clauses, and who guarantees them
- Functions that were unsupported, inconclusive or unchecked
- Whether the check verified the final version of the code

"Verified" means the stated contract holds [within the model](verification.md#what-you-still-have-to-trust).

## Contract patterns

Each function below verifies, and the change described after it makes the check fail. [Common functions](common-functions.md) has more to copy.

### Stay in range, and leave good input alone

```js
/**
 * @param {number} x
 * @param {number} low
 * @param {number} high
 * @returns {number}
 * @requires low <= high && !Number.isNaN(x)
 * @ensures inRange: low <= result && result <= high
 * @ensures unchanged: implies(low <= x && x <= high, result === x)
 * @ensures below: implies(x < low, result === low)
 * @ensures above: implies(x > high, result === high)
 */
export function clamp(x, low, high) {
  return Math.min(high, Math.max(low, x));
}
```

`inRange` alone would accept a function that always returns `low`. Returning `x <= low ? low : high` breaks `unchanged`. Without `below` and `above`, both `2` and `10` would satisfy the contract for `x = -3, low = 0, high = 10`. Without the NaN precondition, `inRange` fails for `x = NaN`.

### Bound a rounded amount from both sides

```js
/**
 * @param {bigint} cents
 * @param {bigint} percent
 * @returns {bigint}
 * @requires cents >= 0n && 0n <= percent && percent <= 100n
 * @ensures neverMoreThanPaid: 0n <= result && result <= cents
 * @ensures roundsDown: result * 100n <= cents * percent && cents * percent < (result + 1n) * 100n
 */
export function refund(cents, percent) {
  return (cents * percent) / 100n;
}
```

Dividing first, as in `(cents / 100n) * percent`, breaks `roundsDown`. One run reported 1 cent at 100 percent, which refunds nothing.

### Say what "found" and "not found" mean

```js
/**
 * @param {readonly int[]} ids
 * @param {int} id
 * @returns {int}
 * @ensures inBounds: -1 <= result && result < ids.length
 * @ensures found: implies(result >= 0, ids[result] === id)
 * @ensures missing: implies(result === -1, ids.every((x) => x !== id))
 */
export function indexOfId(ids, id) {
  for (let i = 0; i < ids.length; i++) {
    if (ids[i] === id) return i;
  }
  return -1;
}
```

Without `missing`, a function that always returns `-1` passes. Starting the loop at 1 fails the check.

### Wrap around without leaving the range

```js
/**
 * @param {int} index
 * @param {int} step
 * @param {int} count
 * @returns {int}
 * @requires 0 <= index && index < count && count <= 1000000
 * @requires -count <= step && step <= count
 * @ensures inRange: 0 <= result && result < count
 * @ensures moved: result === index + step || result === index + step + count || result === index + step - count
 */
export function moveSelection(index, step, count) {
  return (index + step + count) % count;
}
```

The common mistake `(index + step) % count` returns a negative index when moving back from the start.

### Keep only what qualifies

```js
/**
 * @param {readonly int[]} scores
 * @returns {readonly int[]}
 * @ensures noExtras: result.length <= scores.length
 * @ensures allPassing: result.every((s) => s >= 50)
 */
export function passing(scores) {
  return scores.filter((s) => s >= 50);
}
```

Changing the filter to `s >= 49` breaks `allPassing`. This contract is still weak, because returning an empty array would satisfy it. Say so in a review, or add a test for what must be kept.
