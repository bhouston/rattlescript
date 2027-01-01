---
sidebar_label: TLA-ts
---

# Generate a TLA-ts model for an npm package

VerifyScript trusts the contract of a dependency without reading its code, so an update can break the contract unnoticed. To test the installed package against the contract, export a model and let TLA-ts run the package on every combination of the inputs that you choose. A pass covers those inputs and no others.

## Generate a model from a declaration

`vsc export-tla` writes a [TLA-ts](https://tla-ts.com/) model to standard output. It reads the JSDoc contract of a named or default export from one JavaScript or TypeScript file. The model imports the corresponding export from the installed package. Generating it does not load the package or verify the implementation.

For example, save this contract in `major.d.ts` to check how `semver` extracts the major version from two releases.

```ts
/**
 * @requires version === "1.2.3" || version === "2.3.4"
 * @ensures result === (version === "1.2.3" ? 1 : 2)
 */
export default function major(version: string): number;
```

In a [FormalJS](https://github.com/aidenybai/formaljs) checkout with `semver` pinned to `7.8.6` in `packages/formalized/package.json`, run these commands from its root with `vsc` on your path.

```sh
pnpm install --frozen-lockfile
vsc export-tla major.d.ts --function default --module semver/functions/major.js \
  --domain '{"version":["1.2.3","2.3.4"]}' > packages/formalized/semver/major.tla.ts
pnpm verify
```

Change the expected second major from `2` to `3`, regenerate and run `pnpm verify` again. The `contractHolds` invariant should now fail. Reproduce any suspected bug in Node against the same package and patches. Only run models for packages you trust.

- Provide a nonempty JSON array for each parameter. TLA-ts explores the Cartesian product. If any combination violates a precondition, the `inputsMeetPreconditions` invariant fails and the model skips that call. Narrow the domain to valid inputs.
- Use synchronous functions with boolean, ASCII string, safe integer or bigint parameters. Write bigints as strings ending in `n`, such as `"9007199254740993n"`. Use the export name for `--function`, or `default` for a default export.
- The model checks `@requires` and `@ensures` expressions with parameters, `result` in postconditions, primitive literals, strict equality and inequality, comparisons, boolean operators, conditionals, addition, subtraction and multiplication. At least one guarantee must mention `result`. Calls, property access and `old` are unsupported.
- Run the model again after a package or contract change.

## Read a failure

The generated `choose` action picks a value for each parameter, checks the precondition, calls the package and records whether all the postconditions held.

With the deliberately wrong expectation, look for `Invariant contractHolds is violated` and the action `choose("2.3.4")`. Check the public function directly from the directory where the dependency is installed.

```sh
node --input-type=module -e "import major from 'semver/functions/major.js'; console.log(major('2.3.4'))"
```

The answer is `2`. Here the contract needs fixing. If the real package violates a documented guarantee, keep the failing case and rerun it after patching the package.

For an example that also proves the contract over an unbounded domain, see [using both exporters with FormalJS](formaljs.md).
