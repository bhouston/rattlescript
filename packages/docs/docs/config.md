---
sidebar_label: CLI configuration
---

# Configure vsc in JavaScript or TypeScript

Commit your configuration so developers, agents and CI check the same files with the same settings. Run `npx vsc` in the directory containing the config. Command-line options override it for one run.

## Check a TypeScript project

Save this as `verify.config.ts` next to `package.json`. The helper provides editor completion. A plain default export works too.

```ts
import { defineConfig } from 'verifyscript/config';

export default defineConfig({
  project: './tsconfig.json',
  warnNumberTypes: true,
});
```

`project` accepts a folder or a [TypeScript project file](tsconfig.md). It selects contracted functions and the code their proofs depend on. Use `all: true` to include unannotated functions too. The CLI config chooses how to run verification. The TypeScript project still supplies compiler settings.

## Select files with globs

For a JavaScript project, try `verify.config.js`. The file can compute its settings.

```js
import { defineConfig } from 'verifyscript/config';

const folders = ['pricing', 'shipping'];
export default defineConfig({
  files: folders.map((folder) => `src/${folder}/**/*.js`),
  isolated: true,
  json: process.env.CI === 'true',
});
```

Use either `files` or `project`. Each [glob](cli-guide.md#name-files-with-globs) must match a source file. Overlapping patterns check a file once. With neither setting, `vsc check` uses the nearest `tsconfig.json`. In CommonJS a plain `module.exports = { files: ['src/**/*.js'], isolated: true }` works too.

## Override a setting

```sh
npx vsc                              # use the defaults
npx vsc check --no-json              # use text output
npx vsc check src/cart.js            # replace the source selection
npx vsc check -p packages/store      # replace it with a project
npx vsc --config tools/ci.ts         # choose a different config
npx vsc --no-config check src/cart.js
```

- The CLI looks in the working directory only, first for `verify.config.ts`, then for `verify.config.js`. It loads one file. An explicit `--config` replaces discovery.
- Configured source paths, globs, `project`, `outDir` and `patch` are relative to the config file. Paths passed on the command line are relative to the working directory. Package names and `sourcePath` describe the package itself.
- An explicit command wins over the default export target. Explicit files replace the entire configured selection. Other settings still apply. To turn off a Boolean default use the corresponding `--no-...` flag.
- Config files and their imports **execute as Node.js code with your permissions**. Review them before running the CLI or CI on a checkout. Use `--no-config` to bypass them. Help, version and OpenCLI metadata skip configuration. Restart a watch session after editing the config.

## Choose an exporter

Set `export` to change what bare `vsc` does. Each exporter reads one input and writes to standard output. Set `export.file` or supply a single pattern in `files` that resolves to one file. You can keep a whole project for `vsc check` alongside a single export.

```ts
import { defineConfig } from 'verifyscript/config';

export default defineConfig({
  project: './tsconfig.json',
  export: { type: 'lean', file: 'src/discount.js', witness: '10,2' },
});
```

Run `npx vsc > Discount.lean`, then [check the file in Lean](exports/lean.md). Run `npx vsc check` to check the project instead. Lean also accepts `package`, `sourcePath` and `patch`.

For the [TLA-ts example](exports/tla-ts.md), save the contract as `major.d.ts` and use this config. The domain is an object, so no shell quoting is needed.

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

Run `npx vsc > major.tla.ts` and check the result with [FormalJS](exports/formaljs.md). Use an explicit command such as `npx vsc export-tla --module other-package` to override the import. Verification flags apply to the commands that support them. Each exporter uses its own options.

## Options

The config uses camelCase names for [CLI flags](cli-guide.md). Unknown settings and invalid value types are errors.

| Commands                         | Settings                                                                                                                                                                                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Check, build, suggest and replay | `lib`, `types`, `schemaPlugins`, `approvedContracts`, `float64`, `mixed`, `safeInteger`, `inlineCalls`, `failFast`, `requireCertificates`, `requirePostconditions`, `queryResourceLimit`                                                        |
| Check                            | `all`, `closedRegexImports`, `checkedFrames`, `strictStores`, `storeIdentity`, `warnNumberTypes`, `traceSolver`, `evidence`, `assumptions`, `review`, `reviewChanges`, `clauseCoverage`, `requireClauseCoverage`, `watch`, `reporter`, `format` |
| Check and replay                 | `isolated`                                                                                                                                                                                                                                      |
| Check, suggest, replay and test  | `json`                                                                                                                                                                                                                                          |
| Build                            | `checkedExports`, `outDir`                                                                                                                                                                                                                      |

Use comma-separated strings for `lib`, `types`, `schemaPlugins` and `approvedContracts`, just as on the command line. Use `files` for commands that require explicit files, such as `test`, `replay` and `suggest`. The Node verification API does not auto-load CLI settings.
