---
title: Formal Verification of Formal JavaScript
sidebar_label: Formal JavaScript
---

# Formal Verification of Formal JavaScript

[Formal JavaScript](https://github.com/aidenybai/formaljs) is an open index of formally verified JavaScript, with a website and a script that checks its models. We used VerifyScript to formally check contracts on **22 functions and methods** and found **5 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/formaljs.git
cd formaljs
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

[`getNextRow`](https://github.com/bhouston/formaljs/blob/verifyscript-case-study/packages/website/src/bug-map/calculations.ts) moves through the results of the search with the arrow keys. It goes around both ends, and −1 means that no row is active.

```ts
/**
 * @numeric int
 * @requires count > 0 && count <= 100
 * @requires active >= -1 && active < count
 * @requires step === 1 || step === -1
 * @ensures range: result >= 0 && result < count
 * @ensures next: step !== 1 || result === (active === count - 1 ? 0 : active + 1)
 * @ensures previous: step !== -1 || result === (active <= 0 ? count - 1 : active - 1)
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                     | Affected       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| **The check for axioms does not know comments.** A Lean file with `/-- Holds for every version. -/ axiom range_holds : 1 = 2` and a proof that uses it gives `Verified 1 of 1 models`. In the other direction, a valid proof fails if a line of a comment starts with the word “axiom”. | `verify.ts`    |
| **The search does not put the project that the reader named first.** The query `d3-geo inverse` lists seven bugs of d3-geo-projection before the one of d3-geo. The query `d3-geo` lists d3-geo first.                                                                                  | `findBugs`     |
| **A TLA+ proof is rejected if `EXTENDS` spans two lines.** For `EXTENDS Naturals,` with `TLAPS` on the next line, the script says that the file “doesn't extend TLAPS to prove it”.                                                                                                     | `verify.ts`    |
| **The search marks a part of a word instead of the word.** The query `in index` marks only “in” in the word “index”, and `index in` marks all of it.                                                                                                                                    | `appendMarked` |
| **The search marks nothing for a word with `İ`.** The query `İb` finds the bug of string-natural-compare, whose title contains this word, and does not mark it. This is the only such title.                                                                                            | `appendMarked` |

### The check for axioms does not know comments

**The contract.** A Lean file that declares an axiom is not a proof. The README promises “a check of every proof, with no `sorry` and no axioms of your own”.

**The error.** [`verify.ts`](https://github.com/bhouston/formaljs/blob/main/packages/formalized/verify.ts) looks for `axiom` at the start of a line, after attributes and words such as `private`. Lean also allows a doc comment there. VerifyScript refutes the contract with `source = "/-- Doc. -/ axiom a : 1 = 2"`.

```lean
/-- Holds for every version. -/ axiom range_holds : 1 = 2

theorem wrong : 1 = 2 := range_holds
-- pnpm verify: Verified 1 of 1 models
```

The same pattern also matches inside a comment. The guide asks for a comment at the top of each file, and this one fails with “declares an axiom, so it isn't a proof”:

```lean
/- Describes semver 7.8.6, ranges/min-version.js. The proof uses no
axiom of its own. -/

theorem right : 1 = 1 := rfl
```

**The correct behavior.** The first file fails, as it does with the comment on a line of its own, and the second one passes. We ran both with Lean 4.37.1, the version of the project.

### The search does not put the project that the reader named first

**The contract.** The comment of the function says that it “puts the bugs of the project that the reader named first, then the most popular projects”.

**The error.** [`findBugs`](https://github.com/bhouston/formaljs/blob/main/packages/website/src/bug-map/search.ts) treats a project as named only if the whole query is its name. With a second word, a longer name that starts with the first word is as good, and the number of stars decides. VerifyScript finds a named project with the same rank as another one.

```text
d3-geo inverse
  d3-geo-projection  The Aitoff inverse placed an Arctic point at 100°N
  ... six more bugs of d3-geo-projection
  d3-geo             The conic equal-area inverse mapped 120°E to the prime meridian
```

The order of the words counts too. The query `math rotation` puts the project math first, and `rotation math` puts @thi.ng/math first.

**The correct behavior.** The bug of d3-geo comes first.

### A TLA+ proof is rejected if `EXTENDS` spans two lines

**The contract.** The script checks every proof of a `.tla` file that extends `TLAPS`.

**The error.** The pattern in [`verify.ts`](https://github.com/bhouston/formaljs/blob/main/packages/formalized/verify.ts) looks for `EXTENDS` and `TLAPS` on one line. VerifyScript refutes the contract with `source = "EXTENDS Naturals,\n  TLAPS"`.

```text
---- MODULE Sum ----
EXTENDS Naturals,
        TLAPS
THEOREM Right == \A n \in Nat : n + 0 = n
  OBVIOUS
====
```

```text
Sum.tla has no .cfg file to check it with, and doesn't extend TLAPS to prove it
```

**The correct behavior.** It runs the proof and prints `Verified 1 of 1 models`, as it does with both names on one line. The prover of the project accepts the file above.

### The search marks a part of a word instead of the word

**The contract.** The result list marks the words of the query in each title.

**The error.** [`appendMarked`](https://github.com/bhouston/formaljs/blob/main/packages/website/src/bug-map/search.ts) builds the pattern `in|index` from the query. A regular expression takes the first alternative that matches, so a shorter word hides a longer one that starts with it. VerifyScript finds two such words.

```text
in index   ->  The Maldivian locale returned weekday [in]dex 7 for Sunday
index in   ->  The Maldivian locale returned weekday [index] 7 for Sunday
```

**The correct behavior.** Both queries mark “index”.

## Suspected bugs

| Suspected bug                                                                                                                                                                                                                                                                         | Affected      | Why we are not sure                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Some bugs leave the canvas when the reader turns the map.** The code assumes that the map reaches 0.97 from its center, and it reaches 1.048. On a canvas of 820 × 900 pixels, 12 presses of the left arrow key and 2 of the up arrow key draw three bugs up to 24 pixels above it. | `projectBugs` | The number is a constant on purpose, so that the map keeps its size. The map does not leave the canvas unless the reader turns it. |
| **The map takes shortcuts of the browser.** While the map has the focus, Alt+Left, Ctrl+Left and Command+Left turn it, and the page cancels the key.                                                                                                                                  | `mountBugMap` | We sent the keys as events, and did not try the shortcut for going back by hand.                                                   |
| **The label of the active bug starts outside a very narrow map.** On a map of 256 pixels, it covers −12 to 248, although 8 pixels are free on the right.                                                                                                                              | `placeLabels` | It needs a map below 276 pixels, such as a window of 1,280 pixels at a zoom of 500%.                                               |

## Why coverage stops here

Callbacks in the page’s setup function share state, as in `setHovered` ([#491](https://github.com/bhouston/verifyscript/issues/491)). The search and ordering proofs leave WebGL drawing, DOM updates and event dispatch outside the check.
