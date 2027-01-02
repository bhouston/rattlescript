# Replay T3 Code record parameters

The [manifest](records.json) keeps two development samples separate. The five `fresh` claims were frozen outside the 90-function pilot. The four `prior` claims revisit type diagnostics from that pilot. Both use the same pinned T3 Code fork revision. These are exploratory checks outside the study inventory.

Use a clean, detached worktree with the pinned dependencies installed. From the VerifyScript root, point `checkout` at that worktree and run each group separately with the same verifier build.

```sh
export NODE_OPTIONS=--max-old-space-size=4096
build=$(git-dedup rev-parse HEAD)
node studies/expansion/frontier/records.mjs "$checkout" packages/cli/dist/cli.js fresh "$build" > fresh.json
node studies/expansion/frontier/records.mjs "$checkout" packages/cli/dist/cli.js prior "$build" > prior.json
```

The runner checks the revision, source files and SHA-256 hashes of the original function declarations. It adds the candidate contracts alongside existing contracts in full modules and runs three checks. The first uses original types, the second expands eligible records, and the third negates only the candidate claims on the expanded inputs. Each check uses `--contracts-only`, two million solver resource units per query and a 450-second timeout. The runner restores its edits after each check. Discard the disposable worktree if interrupted.

Compare rows by ID across `original`, `expanded` and `negated`. The edit list identifies which annotations actually changed. Inspect the reported proof levels, assumptions, preconditions and unchecked uses. Only a failed postcondition on the injected negation constitutes a successful control. A blocked control is inconclusive. Review these results individually before crediting a proof.

## What the comparison checks

The adapter resolves the parameter through the project TypeScript checker. It considers finite readonly data records with scalar fields or readonly string arrays. It expands an array element in a readonly array and a matching record in the declared return type when present. It rejects index signatures, callable types, classes, accessors, duplicate keys, and fields of unknown type. The original, the equality checks, and the rewritten source must type-check under strict settings with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`. The checks require equal mapped fields, assignability in both directions, and identical JavaScript from TypeScript transpilation with comments removed.

An expanded annotation can change which imported declarations the verifier follows. Structural assignability alone cannot establish that a runtime property is a stable data field. The normal verifier continues to check original declarations. This command measures which proofs deserve a closer look, without changing the ordinary proof count.
