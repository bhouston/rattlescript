# Case study contracts

Run [Study coverage](https://github.com/bhouston/verifyscript/actions/workflows/studies.yml) with **Run workflow**. Each job checks out one source revision from [projects.json](projects.json), installs dependencies with lifecycle scripts disabled where needed and runs the workspace verifier. It applies the corresponding `expanded.patch` in that disposable checkout and checks the same files again. The patches belong to this study. Upstream CI runs its own contracts.

Each job uploads both JSON reports. It requires all original proof names and each additional entry in `added`, including repeated names. A contract can also strengthen an existing proof without adding a function. The study counts explicitly contracted functions once. CLI output can include unannotated dependencies. PixiJS has a known diagnostic for replacement of `Rectangle.containsRect` in `init.ts`, which the job accepts only if it also occurs on the unpatched checkout.

Three.js uses isolated checks over the files listed in the manifest. An unannotated file can produce a missing-contract diagnostic before patching. The repository's separate `check:three` job tracks the full fork inventory. VerifyScript checks its own helpers through `check:core` in regular CI.
