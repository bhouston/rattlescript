---
sidebar_label: Lean and certificates
---

# Generate Lean proofs and replay certificates

Export a Lean 4 file so that a reviewer can check a contract without VerifyScript, or save a certificate so that CI can replay a proof.

## What can a reviewer check?

- **Share a Lean proof with a reviewer.** The exported file puts the translated calculation next to the claim. The reviewer can check the arithmetic with Lean alone and use the theorem in a larger Lean proof. They still need to compare the definition and assumptions with the JavaScript.
- **Replay a certificate in CI.** Save the arithmetic steps from a successful check. On the next run VerifyScript builds the goals from the source again and checks the saved steps against them. If a change alters a premise or goal, replay fails. Review the change before you replace the recording.

The two are separate. Lean proves the translated theorem from scratch and does not read the certificate.

## Generate a Lean file

Check [discount.js](https://github.com/bhouston/verifyscript/blob/main/examples/discount.js) and print a standalone Lean 4 file. Run Lean separately to check the generated theorem and the example showing that the preconditions can hold.

```sh
vsc export-lean examples/discount.js > Discount.lean
lean -DwarningAsError=true Discount.lean
```

Supply a JavaScript or TypeScript file containing one named `export function` with simple `bigint` parameters, a `bigint` result and at least one postcondition. Use returns, returning `if` branches, conditional expressions, integer addition, subtraction, negation, comparisons and Boolean connectives. The entry example tries zero for every parameter. Use `--witness=10,2` to give an input in parameter order, with decimal integers and no `n` suffix.

For [FormalJS](formaljs.md), use `--package name@1.2.3` and `--source-path dist/file.js` to identify the release and original file. If you applied a patch, `--patch fix.patch` records its hash. These options supply metadata. The command reads the annotated local source and does not fetch, patch or execute a package.

Lean proves the claim about the generated definition over mathematical integers. Review the definition against the published implementation. A successful export alone does not show that Lean checked the proof, so run Lean.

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

For later checks, run only the replay step with the same paths and options. Replay rejects a missing step or a changed goal. The JSON contains absolute paths and formulas, so review it before you share it.

[Certificate replay](../internals/index.md#replay-a-proof) covers a different set of programs from Lean generation. A successful ordinary check can lack a certificate, and a replayable proof can use code the Lean exporter cannot translate.
