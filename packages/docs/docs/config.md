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

| Commands                         | Settings                                                                                                                                                                                                                                                  |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Check, build, suggest and replay | `lib`, `types`, `schemaPlugins`, `approvedContracts`, `float64`, `mixed`, `safeInteger`, `inlineCalls`, `failFast`, `requireCertificates`, `requirePostconditions`, `queryResourceLimit`                                                                  |
| Check                            | `all`, `closedRegexImports`, `strictStores`, `warnNumberTypes`, `traceSolver`, `evidence`, `assumptions`, `review`, `reviewChanges`, `requireStrength`, `allowWeak`, `clauseCoverage`, `requireClauseCoverage`, `watch`, `progress`, `reporter`, `format` |
| Check and replay                 | `isolated`                                                                                                                                                                                                                                                |
| Check, suggest, replay and test  | `json`                                                                                                                                                                                                                                                    |
| Build                            | `checkedExports`, `outDir`                                                                                                                                                                                                                                |

Use comma-separated strings for `lib`, `types`, `schemaPlugins` and `approvedContracts`, as on the command line. Commands that need files, such as `test`, `replay` and `suggest`, read them from `files`. The [Node API](api.md) does not load this file.
