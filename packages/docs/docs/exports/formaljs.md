---
sidebar_label: FormalJS
---

# How VerifyScript fits with FormalJS and TLA-ts

[FormalJS](https://formaljs.com) is an index of npm packages, formal models and patches. Its [CI runner](https://github.com/aidenybai/formaljs/blob/main/packages/formalized/verify.ts) checks each model with the tool selected by its file type. With VerifyScript, a package maintainer can write one JSDoc contract beside a function and generate two files that the existing runner accepts. Reviewers can check the published API on selected inputs and inspect a proof covering all inputs in the translated domain. They can run both checks with `pnpm verify` without installing VerifyScript to regenerate the files.

## What each tool contributes

- **[TLA-ts](https://www.tla-ts.com/docs/quickstart)** explores the states reachable through the actions you describe. An action can call a published package. This is useful when the order of calls matters, or when you want to check specific cases against the code users install.
- **VerifyScript** reads the implementation and proves a function contract for all permitted inputs in its [model of JavaScript](../verification.md). Callers can reuse the guarantee. Checking a caller against a trusted package declaration alone leaves the package implementation unchecked.
- **Lean** can independently check a theorem about a translated function. You still have to check that the translation matches the release. A patch to the JavaScript cannot invalidate a Lean file sitting unchanged beside it.

## What should sign return?

Take `sign` from `@sundaeswap/bigint-math@0.6.3`. For negative, zero and positive inputs the expected results are `-1n`, `0n` and `1n` respectively. An implementation that simply returns its input would pass this small TLA-ts model.

```ts
import { sign } from '@sundaeswap/bigint-math';

let valid = true;
export const choose = (value: -1 | 0 | 1) => {
  valid = sign(BigInt(value)) === BigInt(value);
};
export const correctSign = () => valid;
```

Save it as `sign.tla.ts` and run it in a fresh npm project.

```sh
npm install --save-exact @sundaeswap/bigint-math@0.6.3 tla@0.0.24
npx tla sign.tla.ts
```

To cover a wider domain, specify the result by the sign of the input. In this release the function has no dependencies, so we can extract its entire body from the installed ES module and add just a contract.

```sh
cat > sign.js <<'EOF_CONTRACT'
/**
 * @param {bigint} value
 * @returns {bigint}
 * @ensures value < 0n || value > 0n || result === 0n
 * @ensures value <= 0n || result === 1n
 * @ensures value >= 0n || result === -1n
 */
EOF_CONTRACT
sed -n '/^export function sign(/,/^}/p' node_modules/@sundaeswap/bigint-math/dist/esm/BigIntMath.js >> sign.js
vsc check sign.js
```

Now `return value;` would violate the contract at `2n`. VerifyScript can find that error without a list of values to try. Conversely, a mistake in the package's re-exports could escape this proof. Keep the check that imports the public API.

## Use the same contract for both FormalJS checks

Generate a [TLA-ts model](tla-ts.md) that includes the cases `-2n` and `2n` and a [Lean proof](lean.md) for arbitrary integers. The model imports the published function and evaluates the three postconditions. Lean checks a definition translated from the extracted source.

```sh
vsc export-tla sign.js --function sign --module @sundaeswap/bigint-math --domain '{"value":["-2n","-1n","0n","1n","2n"]}' > check-sign.tla.ts
vsc export-lean sign.js --package @sundaeswap/bigint-math@0.6.3 --source-path dist/esm/BigIntMath.js > Sign.lean
```

Follow the [FormalJS contribution guide](https://formaljs.com/llms.txt) to install its tools. From the root of a FormalJS checkout, pin the same release and copy the two generated files from your example project. Replace the example path below.

```sh
project=/path/to/example
pnpm --filter @formaljs/formalized add --save-exact @sundaeswap/bigint-math@0.6.3
target=packages/formalized/@sundaeswap/bigint-math
mkdir -p "$target"
cp "$project/check-sign.tla.ts" "$project/Sign.lean" "$target/"
pnpm verify
```

## Review a package update

If the TLA-ts model fails while Lean passes, replay the reported call in Node. A changed public export can break the package while the saved definition still proves its theorem. If a regenerated Lean proof fails while TLA-ts passes, inspect the translated branches and the theorem. The five cases may miss a real bug, or the proof tactic may need help.

Even when both pass, compare the definition with the installed function. For example, try `sign(9007199254740993n)` in Node and `#eval model_sign 9007199254740993` in Lean. Both should give one. Regenerate the annotated source and both files when the dependency, contract or patch changes. Review the diff for changed assumptions as well as changed code.
