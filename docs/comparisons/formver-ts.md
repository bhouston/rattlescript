# RattleScript and formver-ts

A TypeScript library can prove that every call it makes satisfies a precondition. A JavaScript consumer can still break that precondition on the first call after installation. [formver-ts](https://github.com/n3m6/formver-ts/tree/a76c4eb811d492ae2c7e37a9e2f55607047f097d) gives library authors a useful way to handle that gap. Its Bun plugin keeps checks at public entry points even in production. RattleScript at `4abf229` leaves input validation to callers, which pays off when a program already validates data at ingestion.

RattleScript offers `build --checked-exports`, which writes a checked copy of a module. The source stays unchanged. A public call to another checked export incurs another validation, while private functions have no injected guards.

## One read, two policies

RattleScript’s [lookup](../../examples/lookup.js) and formver-ts’s [safeGet](https://github.com/n3m6/formver-ts/blob/a76c4eb811d492ae2c7e37a9e2f55607047f097d/examples/pass/safeGet.ts) both require an index from zero up to the array length, excluding the length itself. RattleScript also specifies that the returned value equals the indexed sample. Consider two calls from plain JavaScript.

- With `[10, 20]` and index `1`, both return `20`.
- With the same array and index `2`, the original JavaScript `lookup` returns `undefined`. The formver-ts plugin’s instrumented `safeGet` throws a precondition error that identifies the offending clause. Running the standalone verifier alone leaves the source unchanged.

The [production rules](https://github.com/n3m6/formver-ts/blob/a76c4eb811d492ae2c7e37a9e2f55607047f097d/docs/INJECT_NOTES.md) also allow the plugin to drop a private function’s precondition check when all its callers are verified. That distinction matters for a lookup inside a loop.

The price depends on the signature. The [runtime](https://github.com/n3m6/formver-ts/blob/a76c4eb811d492ae2c7e37a9e2f55607047f097d/src/inject/runtime.ts) checks array shape and length for generic `safeGet<T>` without checking each element against `T`. Specializing the parameter to `readonly number[]` causes a scan of every element for safe integers. Reading each of _n_ samples through that public numeric function takes quadratic validation work. RattleScript can keep the whole traversal linear under its [dense, stable array assumptions](../../packages/docs/docs/verification.md#what-is-checked). Either approach still needs a reason to trust that successive reads are stable, especially when JavaScript getters can execute arbitrary code.

## What certification covers

RattleScript already credits formver-ts for [checked linear certificates](../../packages/docs/docs/api.md#require-checked-linear-certificates). This optional mode independently checks arithmetic contradictions but trusts symbolic execution to generate the right queries. In formver-ts, [the kernel checks the translated function against its specification](https://github.com/n3m6/formver-ts/blob/a76c4eb811d492ae2c7e37a9e2f55607047f097d/README.md). That adds scrutiny to how individual proofs fit together. The source translation and runtime instrumentation remain trusted.

Copying the integer guards wholesale would break valid RattleScript programs. In [sample](../../examples/native/samples.rts), the index must be a safe integer while fractional array entries are legitimate and the result rounds to binary32. The [emitter](../../packages/core/src/emit.ts) erases these numeric distinctions from declarations. Any guard generator needs access to them before erasure.

## Action items for RattleScript

1. **Done** · **Offer opt-in checked exports for native modules.** Start with scalar arguments and executable comparisons. Test that reversed bounds in [clamp](../../examples/native/clamp.rts) produce a source-located error, valid calls match the original and default output stays unchanged. [Checked builds](../../tests/guards.test.ts) cover reversed bounds, valid inputs and unchanged default output.
2. **Done** · **Generate guards from verified numeric modes.** Extend coverage to ordinary dense arrays. Test that `sample` accepts fractional samples and rejects fractional indices. Fail a checked build with an explicit diagnostic for unsupported predicates. The [guard generator](../../packages/core/src/guards.ts) checks each numeric sort and rejects unsupported preconditions. Its descriptor checks reject holes and accessors.
3. **Done** · **Make validation cost visible.** Identify exported parameters requiring full scans in build output. Add a fixture with one public array function calling a private helper in a loop. Count element reads to ensure validation scans the input only once per public call. The CLI identifies scanned parameters, and the API exposes `arrayScans`. The [loop fixture](../../tests/guards.test.ts) counts one descriptor check per element.
