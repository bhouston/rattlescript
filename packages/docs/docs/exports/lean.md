---
sidebar_label: Lean and certificates
---

# Generate Lean proofs and replay certificates

Suppose you maintain a checkout library. A reviewer wants to know whether a coupon can ever make a price negative, even for amounts too large to represent exactly as JavaScript numbers. A handful of passing examples cannot settle that question. A contract can state the rule once for all nonnegative bigint prices and coupons.

## What can a reviewer check?

- **Share a Lean proof with a reviewer.** The exported file puts the translated calculation next to the precise claim. The reviewer can inspect whether it covers the equality case, check the arithmetic with Lean alone and use the theorem in a larger Lean proof. They still need to compare the definition and assumptions with the JavaScript.
- **Replay a certificate in CI.** Save the arithmetic steps from a successful check. On the next run VerifyScript reconstructs the goals from source and checks those steps without searching again for the same evidence. If a change alters a premise or goal, replay flags the stale proof. Review the change before replacing the recording.

These are separate ways to check the same contract. The Lean exporter asks Lean to prove the translated theorem from scratch. It does not convert VerifyScript's certificate JSON into Lean.

## Generate a Lean file

Check [discount.js](https://github.com/bhouston/verifyscript/blob/main/examples/discount.js) and print a standalone Lean 4 file. Run Lean separately to check the generated theorem and the example showing that the preconditions can hold.

```sh
vsc export-lean examples/discount.js > Discount.lean
lean -DwarningAsError=true Discount.lean
```

Supply a JavaScript or TypeScript file containing one named `export function` with simple `bigint` parameters, a `bigint` result and at least one postcondition. Use returns, returning `if` branches, conditional expressions, integer addition, subtraction, negation, comparisons and Boolean connectives. The entry example tries zero for every parameter. Use `--witness=10,2` to give an input in parameter order, with decimal integers and no `n` suffix.

For [FormalJS](formaljs.md), use `--package name@1.2.3` and `--source-path dist/file.js` to identify the release and original file. If you applied a patch, `--patch fix.patch` records its hash. These options supply metadata. The command reads the annotated local source and does not fetch, patch or execute a package.

Lean proves the claim about the generated definition over mathematical integers. Review it against the published implementation and compare their outputs on boundary cases. Regenerate in the same directory layout and compare the files in CI to detect changes to the source, contract or patch. A successful export alone does not establish that Lean checked the proof.

## Read the proof

The [discount example](../jsdoc.md#check-a-discount) subtracts a coupon and stops at zero. The generated definition uses Lean's signed integers.

```lean
def model_discount (_arg_price _arg_coupon : Int) : Int :=
  (if (_arg_coupon ≥ _arg_price) then (0 : Int) else (_arg_price - _arg_coupon))
```

The next declaration exhibits a price and coupon that meet the preconditions. Then `contract_discount` quantifies over **every** permitted pair, binds the result to the definition above and states all three postconditions. Lean's `omega` tactic proves the integer arithmetic. To test the connection, change the first branch to return `1` and check the file again. The unchanged theorem should fail for a coupon equal to the price.

## Save and replay a certificate

For the same source, run `vsc check --require-certificates examples/discount.js` to require checked evidence for every violation ruled out. To keep that evidence, use the [Node API](../api.md#save-and-replay-a-linear-proof) with `@verifyscript/core` installed. Run the following as an ES module from the directory containing `examples/`.

```js
import { readFile, writeFile } from 'node:fs/promises';
import { generateLinearProof, replayLinearProof } from '@verifyscript/core';

const files = ['examples/discount.js'];
const { proof, diagnostics } = await generateLinearProof(files);
if (!proof) throw new Error(JSON.stringify(diagnostics));
await writeFile('discount.json', JSON.stringify(proof));

const saved = JSON.parse(await readFile('discount.json', 'utf8'));
const report = await replayLinearProof(files, saved);
if (report.diagnostics.length) throw new Error(JSON.stringify(report.diagnostics));
```

For later checks, run just the replay step with the same paths and options. Replay checks the recorded weights or derivations against freshly constructed inequalities. It rejects a missing step or a changed goal. Z3 still represents expressions and checks that the preconditions can hold. The JSON contains absolute paths and formulas, so review it before sharing.

[Certificate replay](../internals/index.md#replay-a-proof) covers a different set of programs from Lean generation. A successful ordinary check can lack a certificate, and a replayable proof can use code the Lean exporter cannot translate.
