---
sidebar_label: CLI configuration
---

# Configure vsc in JavaScript or TypeScript

Put the options of `vsc` in a config file and commit it, so that developers, agents and CI check the same files with the same settings. Run `npx vsc` in the directory of the file. Command-line options override it for one run.

## Check a TypeScript project

Save this as `verify.config.ts` next to `package.json`.

```ts
import { defineConfig } from 'verifyscript/config';

export default defineConfig({
  project: './tsconfig.json',
  warnNumberTypes: true,
});
```

`project` accepts a folder or a [TypeScript project file](tsconfig.md), which still supplies the compiler settings. The check covers the functions with a contract and the code their proofs depend on. Use `all: true` to include the other functions too.

### Choose how to check a large project

Start with the regular check. Try modular checking on the same files with `npx vsc check --modular --json`. If the report shows several entries in `moduleBatches`, compare the proof names, diagnostics and peak memory with the regular run. One entry means the inputs stayed together. The extra pass can cost time even when no files split off.

To keep modular checking as the project default, add `modular: true` to the existing config. If the process ran out of heap, you can also set a worker budget. For example, this project gives each worker up to 4 GiB of JavaScript heap.

```ts
import { defineConfig } from 'verifyscript/config';

export default defineConfig({
  project: './tsconfig.json',
  modular: true,
  heapSize: '4g',
});
```

Neither setting changes what the proof assumes. Two further options change what you must establish outside the verifier.

- `assumeStableGlobals: true` assumes writes through parameters in unrelated modules leave globals and built-ins intact.
- `assumeNoExternalAliasing: true` assumes unrelated modules cannot use another reference to mutate a checked instance. Check objects passed to callbacks or shared through caches before relying on this.

Either option makes **all proofs in the run conditional**, including callers. `--require-core` rejects them. If only one group needs an assumption, set it on that named check and document why it holds.

### Trace a write across files

A field diagnostic can start at a reader and end in a different package. Follow each location in order before changing the project. In [#4148](https://github.com/bhouston/verifyscript/issues/4148), the last write stores a Map. The question is whether the object at the first read can receive it.

1. At `size(graph)`, the proof reads `graph.nodes.length`. The declared type of `nodes` is `Item[]`.
2. At `GraphBuilder.build()`, the result gets `nodes: [...this.nodes]`. The spread allocates a separate array. Its elements still refer to the original items. Mutating an item can affect both arrays, but replacing the builder's field cannot replace the result's field.
3. At `Index.reset()`, the receiver is an `Index`. Its private `nodes` holds a Map. In the reduced program there is no path from that receiver to the graph. A shared spelling alone cannot explain the diagnostic.

Compare a real alias. Here the assignment can invalidate the type used by the reader, even though the assignment itself type checks.

```ts
interface Graph {
  nodes: string[];
}

function reset(graph: Graph) {
  const alias: { nodes: unknown } = graph;
  alias.nodes = new Map();
}

/** @ensures result >= 0 */
export function size(graph: Graph): number {
  return graph.nodes.length;
}
```

Calling `reset(g)` before `size(g)` makes the latter return `undefined`. Keep the writer in scope. If a value comes from unchecked input, read it once into a local and check the property the proof needs on that value. If only a calculation needs a proof, extract a pure helper with explicit inputs and have the production caller use it. The helper's proof covers the calculation under its preconditions. It leaves validation at unchecked callers to the application.

### Check the project boundary

Run TypeScript from the same directory and with the same project file. The first command lists the resolved files, including imports and declarations. The second explains why they are present.

```sh
npx tsc --project theme.json --listFilesOnly
npx tsc --project theme.json --explainFiles
npx vsc check --no-config --project theme.json
```

A short `files` list can bring in another package through an import. Even an excluded file can enter this way. Check re-exports, shared mutable objects and unchecked callers. Split projects only where the boundary is real, for example two independent parsers with no shared state. Each run assumes outside callers supply values of the declared types, meet preconditions and preserve the state the proof relies on. No run checks writes it cannot see. If removing a writer changes the verdict, investigate how it reaches the reader and record any external assumption. Keep a combined check wherever a relevant alias crosses the proposed boundary.

### Count proofs across independent projects

Take two production files. Both export a function called `matches`.

```ts
// src/theme.ts
/** @ensures result === (s === 'theme') */
export function matches(s: string): boolean {
  return s === 'theme';
}
```

```ts
// src/release.ts
/** @ensures result === (s === 'release') */
export function matches(s: string): boolean {
  return s === 'release';
}
```

Save the following as `theme.json`. For `release.json`, change the file to `src/release.ts`.

```json
{
  "compilerOptions": { "strict": true, "target": "ES2022", "types": [] },
  "files": ["src/theme.ts"]
}
```

Use one root `verify.config.js` and set the `verify` script in `package.json` to `"vsc"`.

```js
export default {
  checks: [
    { name: 'theme', project: './theme.json' },
    { name: 'release', project: './release.json', heapSize: '4g', queryResourceLimit: 2_000_000 },
  ],
};
```

Run `npm run verify` to check both projects. To investigate one, run `npx vsc check --group release`. The CLI loads the config once, validates every group's options and runs the selected checks in order in separate processes. A failed check, an interruption or a group with no verified declarations fails the command. The remaining groups run after a failure unless you set `failFast: true` or pass `--fail-fast`.

Each check needs a unique name and either `project` or `files`. Set numeric modes, assumptions, solver limits and heap sizes on individual checks. For example, a third group can check JavaScript methods with `{ name: 'classes', files: ['src/fsum.js'], isolated: true }`. Each worker defaults to a 2 GiB JavaScript heap budget. The release check above requests 4 GiB, so V8 starts with a 5 GiB limit. The additional 1 GiB leaves room for allocations between samples. The [CLI guide](cli-guide.md) explains units and overrides. An explicit Node heap limit conflicts with per-check heap settings. CLI proof flags apply to every selected group. Use `--no-config` for ad hoc files, other commands, watch mode or specialized output such as proof templates.

Set output and policy options such as `json`, `review`, `requireStrength` and `requireCore` at the root. Run `npx vsc check --json --review` for one report. Inspect `groups` for each group's settings, status and proof locations, and `diagnostics[].group` for failures. An interrupted group or batch unit can include provisional function results in `outcomes`. These stay separate from complete proofs. The combined list counts a declaration once by source location. If checks overlap, the first supplies its summary and review. The combined proof lists assumptions from all checks. Two functions with the same name in different files still count twice.

For a case study, use the same arguments in the project's entry in [projects.json](https://github.com/bhouston/verifyscript/blob/main/studies/expansion/projects.json). These are the verification and inventory fields only.

```json
{
  "args": [],
  "roots": ["src"],
  "total": 2,
  "proofs": ["src/theme.ts#matches", "src/release.ts#matches"]
}
```

The script checks the contracts. The [study runner](https://github.com/bhouston/verifyscript/blob/main/studies/expansion/compare.mjs) also checks the count. It runs `check --json --review` with the root config. The [inventory check](https://github.com/bhouston/verifyscript/blob/main/studies/expansion/inventory.mjs) requires a clean diagnostic list and the expected production total. It takes only summaries with `postconditions > trivialPostconditions`, rejects duplicate source paths paired with the same function name and compares the sorted pairs with `proofs`. Each pair consumes one occurrence of its name in `verified`. The example gives two proofs out of two. Omitting the second check, running the first twice or replacing either clause with `@ensures true` fails the inventory. Adding another clause to one function still counts it once.

Inspect every group's resolved inputs and keep the union of production roots in the inventory.

## Discover contracts and measure coverage

To check a large JavaScript source tree, put the following in `verify.config.js` and run `npm run verify` with the package script `"verify": "vsc"`.

```js
export default {
  files: ['src'],
  discover: true,
  isolated: true,
  coverage: true,
};
```

`discover` scans directories and globs for files with contracts, including files added later. It uses the same detection as a TypeScript project, so a malformed annotation can still produce a diagnostic. Files without contracts remain available for dependency and write analysis. An empty selection fails. Use `npx vsc check --discover --coverage src` to try discovery without isolated checking. Projects selected with `project` already discover contracts.

`isolated` checks annotated declarations under [isolation assumptions](verification.md). Leave it off when you need whole-program checks. Discovery alone does not enable isolation.

`coverage` prints a summary and writes a browsable report to `coverage/verifyscript/index.html` and data to `coverage/verifyscript/coverage.json`. With `--json`, stdout includes the same data under `coverage`. A completed run reports coverage even if a contract fails. The command keeps its usual exit status.

The numerator counts implementations with a proved postcondition beyond literal `true`. A function with three such clauses counts once. The denominator includes functions, methods, accessors, arrows and callbacks across the selected sources, including files without annotations. Constructors, declaration files and unannotated test files excluded by the project loader do not count. Choose roots that exclude test and generated code. A coverage report describes only those roots. This differs from [clause coverage](diagnostics.md#find-clauses-that-did-not-get-a-proof), which counts obligations within contracts.

### Bound worker memory for isolated checks

If a long isolated check runs out of solver memory, set `batchSize` on that check. This example reuses a worker for up to three target files before starting a fresh worker.

```js
export default {
  files: ['src'],
  discover: true,
  isolated: true,
  batchSize: 3,
  coverage: true,
};
```

Batching requires `isolated: true`. The CLI first determines which files need to be checked together. Each such unit gets its own verification call with the project’s compiler options and declarations. Files outside the unit remain available for source audits. A proof still assumes that runtime values satisfy the declared types.

`batchSize` controls when the worker is recycled. If the next unit would exceed the limit, it starts in a new worker. A unit larger than the limit runs intact in a worker of its own. Changing the limit leaves the verification inputs for each unit unchanged.

The default `batchOrder: 'path'` schedules units by resolved path with forward slashes in code unit order. Set `batchOrder: 'input'` to schedule each unit at the first occurrence of one of its files in the input list. Use `--progress` to log each batch to stderr.

In JSON, `groups[].batches` lists each worker’s files, elapsed milliseconds, counts and status. Each batch lists its `units` with their files and status. A diagnostic’s one-based `unit` number follows path order within its check, even when workers run in input order. A single batched check has the name `default`.

Coverage counts the full selection once, including files without contracts. A worker crash preserves completed units and marks the interrupted unit incomplete. Later units can still run unless the check was cancelled or `--fail-fast` stopped it. Skipped or incomplete units set `complete: false`, fail the command and suppress partial coverage.

## Select files with globs

For a JavaScript project, use `verify.config.js`. The file can compute its settings.

```js
import { defineConfig } from 'verifyscript/config';

const folders = ['pricing', 'shipping'];
export default defineConfig({
  files: folders.map((folder) => `src/${folder}/**/*.js`),
  isolated: true,
  json: process.env.CI === 'true',
});
```

Use either `files` or `project`. Each [glob](cli-guide.md#name-files-with-globs) must match a source file. With neither setting, `vsc check` uses the nearest `tsconfig.json`.

## Check erasable TypeScript

An isolated check can name `.ts`, `.mts` and `.cts` files alongside JavaScript. It requires a Node.js runtime with `module.stripTypeScriptTypes`. The check strips TypeScript syntax in memory and uses each source file's original path and positions. Source modules do not run. Config files still run as Node.js code.

```js
module.exports = {
  isolated: true,
  files: ['src/format.ts', 'src/units.ts', 'src/round.js'],
};
```

Write the input and result types in JSDoc. Isolated proofs assume those declarations hold at runtime. A TypeScript annotation such as `n: 1` supplies no such fact. List the TypeScript helpers a proof needs in the same check. Type-only imports disappear. Enums, parameter properties, decorators and TSX require a different check. To use TypeScript's checked signatures, omit `isolated` and check the project.

By default, the CLI still discovers the applicable `tsconfig.json`. If isolated files span independent projects, you can add `project: false` to the config alongside `files` and `isolated: true`. This skips project discovery, including compiler options and declaration files supplied by the projects. Use it only if the default runtime model and explicitly selected packs describe those inputs. Keep interacting files together so the verifier can see writes across files.

## Override a setting

```sh
npx vsc                              # use the defaults
npx vsc check --no-json              # use text output
npx vsc check src/cart.js            # replace the source selection
npx vsc check -p packages/store      # replace it with a project
npx vsc --config tools/ci.ts         # choose a different config
npx vsc --no-config check src/cart.js
```

- **A config file and its imports run as Node.js code with your permissions.** Review them before you run the CLI or CI on a checkout, or use `--no-config` to skip them.
- The CLI looks in the working directory only, first for `verify.config.ts`, then for `verify.config.js`. `--config` names another file.
- Source paths, globs, `project`, `outDir` and `patch` in the config are relative to the config file. Paths on the command line are relative to the working directory.
- Files named on the command line replace the whole configured selection. The other settings still apply. Turn off a Boolean default with its `--no-...` flag.
- Restart a watch session after you edit the config.

## Choose an exporter

Set `export` to make bare `vsc` print an export. Each exporter reads one file, named in `export.file`, and writes to standard output. `vsc check` still checks the project.

```ts
import { defineConfig } from 'verifyscript/config';

export default defineConfig({
  project: './tsconfig.json',
  export: { type: 'lean', file: 'src/discount.js', witness: '10,2' },
});
```

Run `npx vsc > Discount.lean`, then [check the file in Lean](exports/lean.md). Lean also accepts `package`, `sourcePath` and `patch`.

For the [TLA-ts example](exports/tla-ts.md), save the contract as `major.d.ts` and use this config.

```ts
import { defineConfig } from 'verifyscript/config';

export default defineConfig({
  export: {
    type: 'tla-ts',
    file: 'major.d.ts',
    function: 'default',
    module: 'semver/functions/major.js',
    domain: { version: ['1.2.3', '2.3.4'] },
  },
});
```

Run `npx vsc > major.tla.ts` and check the result with [FormalJS](exports/formaljs.md). An explicit command such as `npx vsc export-tla --module other-package` overrides a setting.

## Options

The config uses camelCase names for [CLI flags](cli-guide.md). Unknown settings and invalid value types are errors.

| Commands                         | Settings                                                                                                                                                                                                                                                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Check, build, suggest and replay | `lib`, `types`, `schemaPlugins`, `approvedContracts`, `float64`, `mixed`, `safeInteger`, `inlineCalls`, `failFast`, `requireCertificates`, `requirePostconditions`, `queryResourceLimit`, `queryTimeout`                                                                                                           |
| Check                            | `checks`, `heapSize`, `discover`, `coverage`, `all`, `closedRegexImports`, `strictStores`, `warnNumberTypes`, `traceSolver`, `evidence`, `assumptions`, `review`, `reviewChanges`, `requireStrength`, `allowWeak`, `clauseCoverage`, `requireClauseCoverage`, `watch`, `workers`, `progress`, `reporter`, `format` |
| Check and replay                 | `isolated`                                                                                                                                                                                                                                                                                                         |
| Check, suggest, replay and test  | `json`                                                                                                                                                                                                                                                                                                             |
| Build                            | `checkedExports`, `outDir`                                                                                                                                                                                                                                                                                         |

Use comma-separated strings for `lib`, `types`, `schemaPlugins` and `approvedContracts`, as on the command line. Commands that need files, such as `test`, `replay` and `suggest`, read them from `files`. The [Node API](api.md) does not load this file.
