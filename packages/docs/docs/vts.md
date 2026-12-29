# VerifyScript modules (.vts)

A `.vts` module uses TypeScript-style types and puts proof clauses directly before the body. `verifyscript build` checks the module, then writes plain JavaScript and a `.d.ts` file. This page takes one function from source to a call in JavaScript.

## Write the module

Save this as `clamp.vts`. Callers must prove that the interval is valid. The implementation must establish all four guarantees and the assertion inside the function.

```text
export function clamp(x: bigint, low: bigint, high: bigint): bigint
  requires low <= high;
  ensures low <= result && result <= high;
  ensures x >= low || result === low;
  ensures x <= high || result === high;
  ensures x < low || x > high || result === x;
{
  if (x < low) return low;
  if (x > high) return high;
  assert low <= x && x <= high;
  return x;
}
```

`ensures` reads parameters at entry, even when the body reassigns them. Top-level `const` values and parameter defaults must be closed constant expressions, and `build` needs explicit types on exported ones. A default can also [read the parameters before it](supported/functions.md#parameter-defaults). See [what is checked](verification.md#what-is-checked) for the full subset.

## Check and build it

```sh
verifyscript check clamp.vts
verifyscript build clamp.vts
```

`verifyscript build` verifies the module too, and writes nothing if a check fails. It writes to a `build` folder in the current directory, or to the folder given with `--outDir`, and prints the path of each file it writes. The folder of a source does not matter: `verifyscript build /tmp/e.vts` writes `build/e.js` here too. Two sources with the same name in one build are an error, but a later build replaces the files of an earlier one.

Open `build/clamp.js` to see what ships. The contract is now a JSDoc comment, and the assertion is gone.

```js
/**
 * @param {bigint} x
 * @param {bigint} low
 * @param {bigint} high
 * @returns {bigint}
 * @requires low <= high
 * @ensures low <= result && result <= high
 * @ensures x >= low || result === low
 * @ensures x <= high || result === high
 * @ensures x < low || x > high || result === x
 */
export function clamp(x, low, high) {
  if (x < low) return low;
  if (x > high) return high;
  return x;
}
```

The same contract is in `build/clamp.d.ts`. [Publish a module](vts/publishing.md#publish-the-contracts-of-a-module) lists what the output keeps and what it leaves out.

## Import and call it

The output is an ordinary JavaScript module. Import it by its path:

```sh
node --input-type=module -e "import { clamp } from './build/clamp.js'; console.log(clamp(12n, 0n, 10n))"
```

This prints `10n`.

A project that installs the result gets [checked calls](contracts.md#contracts-of-packages) with no further setup: `verifyscript check` there proves `low <= high` at each call of `clamp` and uses the four guarantees after it.

Other callers are not checked. Default builds do not check contracts at runtime, so `clamp(1n, 3n, 0n)` returns a value that the contract says nothing about. Build with `verifyscript build --checked-exports clamp.vts` and the same call throws a `TypeError` identifying the file, line, column and function. See [Validate callers of a native module](vts/publishing.md#validate-callers-of-a-native-module).

## Go further

| I want to…                                                  | Page                                                  |
| ----------------------------------------------------------- | ----------------------------------------------------- |
| Ship the built files, share types, check callers at runtime | [Publish a module](vts/publishing.md)                 |
| Return, pass or change an object                            | [Records](vts/records.md)                             |
| Use array methods, `push`, `Map` or `Set`                   | [Arrays, Map and Set](vts/collections.md)             |
| Prove a loop                                                | [Loop proofs](vts/loops.md)                           |
| Prove a loop in JavaScript or TypeScript                    | [Loop invariants](loop-invariants.md)                 |
| Name a property, write a lemma, prove recursion             | [Specifications, lemmas and induction](vts/proofs.md) |
| Take a callback as a parameter                              | [Generic callbacks](vts/callbacks.md)                 |
