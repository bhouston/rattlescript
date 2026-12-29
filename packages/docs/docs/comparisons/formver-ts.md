---
sidebar_label: formver-ts
---

# VerifyScript and formver-ts

[formver-ts](https://github.com/n3m6/formver-ts) is a Bun plugin that verifies TypeScript functions and can [keep checks at public entry points](https://github.com/n3m6/formver-ts/blob/a76c4eb/docs/INJECT_NOTES.md). Its `@pre` and `@post` tags correspond to VerifyScript’s `@requires` and `@ensures`.

## Protect a library export

The [lookup example](https://github.com/bhouston/verifyscript/blob/main/examples/lookup.js) requires `0 <= index && index < samples.length`. Static verification checks calls it can see. To enforce that condition for callers outside your project, build a [checked copy](../jsdoc.md#check-calls-at-run-time) from the repository root.

```sh
vsc build --checked-exports --outDir checked examples/lookup.js
```

Import `lookup` from `checked/lookup.js`. The call `lookup([10, 20], 1)` returns `20`. With index `2`, the checked export throws a `TypeError` before the read. The original JavaScript still returns `undefined`.

The guard checks every array element on each call. For a loop over a large array, consider putting the whole loop in one checked export.

## Check the proof

The formver-ts kernel checks the translated function against its specification. VerifyScript’s [`--require-certificates`](../api.md#require-checked-certificates) independently checks supported linear arithmetic proofs. You still trust the translation from source to proof obligations.
