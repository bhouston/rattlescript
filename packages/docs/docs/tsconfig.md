# TypeScript projects

Run `vsc check` to check the project defined by the nearest `tsconfig.json`. Use `--project` to choose another project.

```sh
vsc check                      # check the project of the nearest tsconfig.json
vsc check --project packages/a # check another project, by file or folder
vsc check --all                # also check the functions without a contract
vsc check --contracts-only src/price.ts  # check contracts and their dependencies
vsc check src/price.ts         # check one file with the options of its project
vsc check 'src/**/*.ts'        # check the files that a glob matches
vsc build                      # compile the .vts files of the project
```

`vsc` finds and reads `tsconfig.json` the way `tsc` does, including comments and `extends`.

## Which files are checked

Without files, `vsc check` checks the functions that have a contract and everything their proofs use. It counts the rest and never reports it as verified.

| To check                                                   | Do this                                                           |
| ---------------------------------------------------------- | ----------------------------------------------------------------- |
| The functions with a contract, and what their proofs use   | `vsc check`                                                       |
| One more function                                          | Give it a contract, or a parameter or result type such as `uint8` |
| A file that only calls functions with contracts            | Name it: `vsc check src/cart.ts`                                  |
| Every function of the project files                        | `vsc check --all`                                                 |
| Every function of one file                                 | Name it: `vsc check src/price.ts`                                 |
| Another project, or one that a `references` list names     | `vsc check --project packages/a`                                  |
| Only the functions with a contract in the JavaScript files | `vsc check --isolated`                                            |
| `.js` files in a project                                   | Turn on `allowJs` or `checkJs`, as for `tsc`                      |

When you name files or globs, the default check also visits unrelated functions in those files. Use `--contracts-only` to apply the project selection rule to the named files. The verifier still checks the helpers their proofs need. Review unchecked calls separately. A successful check does not establish that every caller meets a precondition. The same setting is available as `contractsOnly: true` in the configuration file. Choose one of `--contracts-only`, `--all`, `--isolated` or `--require-postconditions` for this purpose.

### What a project check covers

`vsc check` looks for `tsconfig.json` in the working directory and then in each parent folder. `files`, `include` and `exclude` choose the source files. In the files that have a contract of their own, VerifyScript checks:

- the functions, methods, lemmas and specifications with a contract, or with a [numeric type](numbers.md) such as `uint8` on a parameter or result,
- everything that their proofs use: the functions that they call, directly or through others, and constants, classes and getters, even without a contract,
- every declaration of a `.vts` file.

The report counts the rest.

```text
2 verified, 0 diagnostics
279 functions have no contract and were not checked (--all checks them too)
Not checked: 14 other project files, of which 4 test files assumed not to run with the program
```

- If no file in the project has a contract, the command fails with exit code 2.
- An unsupported form or a type error in a function that no proof uses does not fail the command.
- `--require-postconditions` implies `--all`. `--isolated` takes only the JavaScript files of the project, and `vsc build` only the `.vts` files.
- Files that import each other are checked together. When a function name appears more than once in a run, reports add the end of the path, as in `clamp (volume.ts)`.

### Name files, or work without a tsconfig.json

With files, `vsc` looks for `tsconfig.json` from the folder of each file upwards, as editors do. The project supplies its options and its declaration files, even if its `include` leaves out the named file.

- [Globs](cli-guide.md#name-files-with-globs) such as `'src/**/*.ts'` name several files.
- Files from different projects need separate commands. As in `tsc`, `--project` cannot be combined with files.
- Without a `tsconfig.json`, name the files. The options are then `target` and `lib` ES2022, `module` ESNext, `moduleResolution` Bundler, `jsx` `react-jsx` and no `types`.

### Code that is not checked can still stop a proof

Code that is not checked can make a proof wrong, for example by replacing a method that a checked function calls. VerifyScript searches each source file of the project for such code, also if no import connects it with a checked file, and reports an error on the functions that rely on it. It does not search declaration files, JSON files, packages in `node_modules` or files that `tsconfig.json` leaves out.

| Code that is not checked                                                                                                                                            | What is an error                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [Changes a built-in, a method, a getter or another function](supported/files.md#code-that-is-not-checked)                                                           | The functions that rely on it                                                                      |
| Has a subclass that overrides a member, unless both are methods or both are getters with a contract, which are [compared](classes/inheritance.md#override-a-method) | The proofs that use the member                                                                     |
| Passes an object of another class in place of an instance                                                                                                           | The proofs that use methods or getters of the instance                                             |
| Writes a field that an `@invariant` reads                                                                                                                           | The methods that use that invariant                                                                |
| Gives a field with a type such as `uint8` a [value outside the range](classes/rejected.md#when-a-method-is-rejected), or a value of another type                    | The methods that read the field                                                                    |
| Contains a type error                                                                                                                                               | The functions and classes that depend on it, as for a [hidden type error](#suppressed-type-errors) |
| Has a syntax error                                                                                                                                                  | The proofs above, because the file could hold any such code                                        |

- **Tests are assumed not to run together with the program,** so they do not count. A test is a file without a contract that has `.test.` or `.spec.` before its extension, or that is in a folder `test`, `tests`, `__tests__` or `__mocks__`. If a file that is not a test imports it, it counts like any other.
- **Nothing checks a `@requires` at a call from code that is not checked.** The check still passes. The report counts these calls and names the first, and `uncheckedCalls` lists them with `--json`. To check such a caller, name its file, give it a contract or use `--all`.
- **Type errors.** The report lists the type errors that contracts depend on, as in `src/pool.ts:120 stops 3 contracts`. VerifyScript checks with `strictNullChecks`, so `tsc` does not report all of them in a project without it.
- **A problem of a whole file,** such as an import that cannot be found, stops the check of all files that imports connect to it.

**This search has limits.** VerifyScript does not find every such change, and can then report a contract as verified although it is false. It assumes that code that is not checked has no [change of a built-in or a method that does not name its target](verification.md#changes-to-built-ins-prototypes-and-methods), such as `Math` behind several aliases or a calculated key on a prototype, and no [hidden write to a field](verification.md#hidden-writes-to-a-field), such as a calculated key on a value of type `any`.

## Project references

A `tsconfig.json` that only lists `references` has no files to check. `vsc check` names the referenced projects so that you can check each one with `--project`. When you name a file, `vsc` uses the referenced project that includes it.

## Relative imports

An import or re-export names the compiled file, as in TypeScript:

| Import                     | Source file                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `./math.js`                | `math.ts` or `math.tsx`                                                                     |
| `./math.jsx`               | `math.tsx`                                                                                  |
| `./math.mjs`, `./math.cjs` | `math.mts`, `math.cts`                                                                      |
| `./math.ts`                | Itself, with `allowImportingTsExtensions` or `rewriteRelativeImportExtensions`              |
| `./math`                   | `math.ts`, `math.tsx`, `math/index.ts` or `math/index.tsx`, or the same names in JavaScript |
| `.`                        | The `index` file of the folder                                                              |

The last two need project options that allow them, as with `moduleResolution: bundler`.

A JavaScript file can import a TypeScript file in the same ways. `--isolated` reads only JavaScript files, so it refuses such an import where a contract needs it.

An import is rejected as ambiguous if a tool could load another file, and the message names both files. This happens when:

- the compiled file is next to the source file, because TypeScript and Node.js would then load different files
- `./math` could also mean another file, such as `math.js`, `math.json` or a second `index` file
- a `browser`, `react-native` or `alias` map in the `package.json` of a parent folder names the file, because a bundler can then load another one

A declaration file next to a script, such as `math.d.ts` next to `math.js`, is not ambiguous. An import that loads code uses `math.js`, with its JSDoc types and contracts. An import of types only reads `math.d.ts`, as in TypeScript.

Include the declaration file in the project to use both kinds of imports together. In `import { label, type LabelOptions } from './label.js'`, the function comes from `label.js` and the type from `label.d.ts`. Write the explicit script extension and keep comments outside the list of names.

A named `export function` with a contract and no JSDoc signature can use a matching function declaration in that file. It must have one signature with the same number of required, plain parameters and primitive types (`string`, `boolean`, `number` or `bigint`, or `void` for a result). VerifyScript checks the implementation against those types. Only contracts on the implementation apply. For overloads, generic types or more complex parameters, write the types in JSDoc.

VerifyScript does not read the configuration of your bundler, so check separately that it loads the same files.

### Worker imports

With a bundler that runs workers in a separate global environment, a file can import a constructor such as `import W from './double.worker?worker'`. A declaration for `*?worker` must give the default export a constructor that returns the DOM `Worker` type. The relative path must identify a single worker script. VerifyScript can check unrelated contracts in the importing file. It does not verify the behavior of the worker through this import.

### Files that are not code

A bundler can also load files such as `./shader.frag`, `./style.css` or `./text.txt?raw`. Such an import is accepted if the file exists and a declaration gives its types, as TypeScript requires:

```ts
declare module '*.frag' {
  const source: string;
  export default source;
}
```

A file such as `style.d.css.ts` next to `style.css` works too, with `allowArbitraryExtensions`. A checked function cannot read the imported value, because only its type is known. Pass it as a parameter instead.

| Kind   | Extensions                                                                                                                            |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Shader | `.frag`, `.vert`, `.comp`, `.geom`, `.tesc`, `.tese`, `.glsl`, `.wgsl`, `.hlsl`, `.metal`                                             |
| Style  | `.css`, `.scss`, `.sass`, `.less`, `.styl`                                                                                            |
| Image  | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.bmp`, `.ico`, `.tif`, `.tiff`, `.ktx`, `.ktx2`, `.dds`, `.basis`, `.hdr`, `.exr` |
| Font   | `.woff`, `.woff2`, `.ttf`, `.otf`, `.eot`                                                                                             |
| Audio  | `.mp3`, `.wav`, `.ogg`, `.oga`, `.m4a`, `.aac`, `.flac`, `.opus`                                                                      |
| Video  | `.mp4`, `.webm`, `.ogv`, `.mov`, `.m4v`                                                                                               |
| Text   | `.txt`, `.csv`, `.tsv`                                                                                                                |

A default import such as `import icon from './icon.svg'` also works when `declare module '*.svg'` gives the default export the type `string`. Check that the bundler supplies a URL and runs no component code. Loader queries and component declarations are unsupported.

Any other file, such as `.vue` or `.wasm`, is rejected, because a bundler can load it as code.

## Workspace packages

A TypeScript project can import source from a linked package in its `dependencies`. For example, the consumer declares `"shapes": "workspace:*"` and the linked package declares `"name": "shapes"` and `"exports": { "./items": "./src/items.ts" }`. Run the check in the consumer. Each package keeps its own `tsconfig.json`.

The export must name a single `.ts` file included in the linked project's configuration. VerifyScript compares resolution and type settings, including `moduleResolution`, `strict` and `exactOptionalPropertyTypes`. The consumer supplies ambient packages through `types`. Files installed inside `node_modules` cannot supply checked workspace source.

`import type { Item } from 'shapes/items'` reads the type without running the file. With `verbatimModuleSyntax`, `import { type Item } from 'shapes/items'` still runs the module, so the check includes its initialization.

## Path aliases

An import or re-export can use an alias from `paths`, `baseUrl` or `rootDirs` if it leads to a source file that is also being checked. Other imports by name, apart from [workspace source](#workspace-packages), are [packages with contracts](contracts.md#contracts-of-packages), which use the same resolution options. `@verifyscript/core` always means the version that runs the check.

The import is rejected when the alias is ambiguous, and the [message](#look-up-an-error-message) says why.

An alias that leads to a declaration file is rejected, because the contracts there could describe your own code. To describe a library, write [`declare module`](contracts.md#where-contracts-come-from) in a declaration file.

## Suppressed type errors

A `@ts-ignore` or `@ts-expect-error` comment hides a type error, so a type near it can be wrong. VerifyScript rejects a function that contains such a comment, and every function that uses such code, directly or through other functions, types, constants, classes and imports. The error points at the comment. `@ts-nocheck` rejects the whole file. The other functions are checked.

**To keep a proof, fix the type and remove the comment.** For example, give the function a correct result type with a check of the value.

A function that only names a type can still be checked if the error is inside a method body:

```ts
export class View {
  size: number = 1;
  update(size: string): void {
    // @ts-expect-error the text is not checked
    this.size = size;
  }
}

interface State {
  readonly gap: number;
  readonly view: View;
}

/** @ensures Object.is(result, state.gap) */
export function selectGap(state: State): number {
  return state.gap;
}
```

VerifyScript reports the class and verifies `selectGap`, because the body of `update` cannot change the type `View`. The function is rejected if it calls a method of `View`, reads a member of it or creates one.

To limit how far a hidden error reaches, declare the result type of each function and method, and the type of each field and constant, so that TypeScript infers fewer types from the code near the comment.

- In a project check, a visible type error in code without a contract counts like a hidden one. An error that gives no value a wrong type, such as an implicit `any` (TS7xxx), does not count.
- A class is rejected if a class that derives from it contains a hidden error, or if a type that it names leads to one.
- A comment on a re-export, a relative import or a constant with an operator or a call rejects every file that is [checked together](#which-files-are-checked) with this one.
- A comment on `declare global` or a module augmentation stops the whole check.

**This search has limits.** VerifyScript follows a wrongly typed value through fields, arrays, results and calls, but not through every path. A value that code outside the project passes on can escape, for example through a wrapper that changes the type or a computed key. Callers outside the project must pass arguments of the declared types.

## Types that are not found

If a declaration file imports from a module that is not installed, or uses a name that does not exist, TypeScript often leaves that part out of a type without an error in your code. VerifyScript rejects a function whose types depend on such an error, also in the file of a package, and names what is missing. Install the missing package, or declare the type. The other functions of the file are checked.

A missing file that would only add to global types is not reported, because no name in your code leads to it. An example is `/// <reference types="not-installed" />` in a declaration file. If a contract depends on such an addition, make sure that the package is installed.

## Declarations that are rejected

Declaration files in a project can add global types, and can [describe your own APIs](contracts.md#contract-packs). The check stops if one of them changes something that proofs rely on:

- a member or function of the ECMAScript library, such as `Math.max` or `Array.length`
- the module `@verifyscript/core`
- a numeric type name such as `int` or `uint8`, when the project has its own contract declarations
- an overload of `next`, `return`, `throw` or `then`, because `for...of` and `await` use them without naming them

A project can add an overload to a method of a built-in interface that no [contract pack](contracts.md#contract-packs) describes, such as `filter(predicate: BooleanConstructor)` on `Array`. The added declaration is not trusted: a function that calls it is rejected.

## Look up an error message

Messages about the project have no counterexample.

| Message                                                                                        | Cause                                                                   | See                                                               |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `… only references other projects. Check each one with --project: …`                           | The `tsconfig.json` lists `references` and no files                     | [Project references](#project-references)                         |
| `These files belong to different projects. Check each project separately:`                     | The named files have different `tsconfig.json` files                    | [Name files](#name-files-or-work-without-a-tsconfigjson)          |
| `Name the files to check, or add a tsconfig.json to check a project`                           | No files were named and no `tsconfig.json` was found                    | [Name files](#name-files-or-work-without-a-tsconfigjson)          |
| `Ambiguous relative import. … Use the exact implementation path`                               | Two files could be meant by `./math` or `./math.js`                     | [Relative imports](#relative-imports)                             |
| `Ambiguous import. Without paths and baseUrl, '…' is …`                                        | An alias has the name of a package or a Node.js module                  | [Path aliases](#path-aliases)                                     |
| `Ambiguous import. '…' can mean … or …`                                                        | Another implementation is next to the target of an alias                | [Path aliases](#path-aliases)                                     |
| `Ambiguous import. '…' means … only through package.json or moduleSuffixes. …`                 | Only `moduleSuffixes` or a `package.json` leads to the target           | [Path aliases](#path-aliases)                                     |
| `paths and baseUrl cannot name a declaration file. Describe a library with declare module '…'` | An alias leads to a declaration file                                    | [Path aliases](#path-aliases)                                     |
| `Declarations cannot replace a member of the standard library or @verifyscript/core`           | A declaration file changes a built-in or the package                    | [Declarations that are rejected](#declarations-that-are-rejected) |
| `TypeScript diagnostic suppressions are unsupported …`                                         | A `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck` comment             | [Suppressed type errors](#suppressed-type-errors)                 |
| `The types that … uses are not known: …`                                                       | A declaration file has an error, such as a module that is not installed | [Types that are not found](#types-that-are-not-found)             |
| `Warning: strictNullChecks is off in this project, …`                                          | The project sets `strictNullChecks` or `strict` to `false`              | [Options](#options)                                               |

## Options

These options are used as written:

| Option                                                                                                                                           | Use                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `files`, `include`, `exclude`, `extends`                                                                                                         | Choose the project files and options.                                                                                                 |
| `lib`, `target`                                                                                                                                  | Choose the built-in types. If they include the DOM, the [DOM contracts](contracts.md) are loaded. `--lib` overrides `lib`.            |
| `types`, `typeRoots`                                                                                                                             | Choose the ambient type packages. If they include `node`, the [Node contracts](contracts.md) are loaded. `--types` overrides `types`. |
| `module`, `moduleResolution`, `moduleSuffixes`, `customConditions`, `resolvePackageJsonExports`, `resolvePackageJsonImports`, `preserveSymlinks` | Resolve imports.                                                                                                                      |
| `paths`, `baseUrl`, `rootDirs`                                                                                                                   | Resolve [path aliases](#path-aliases).                                                                                                |
| `allowImportingTsExtensions`, `rewriteRelativeImportExtensions`                                                                                  | Allow imports that end in `.ts`, `.mts` or `.cts`.                                                                                    |
| `allowArbitraryExtensions`                                                                                                                       | Allow imports of [files that are not code](#files-that-are-not-code) with their own declaration file.                                 |
| `jsx`, `jsxFactory`, `jsxFragmentFactory`, `jsxImportSource`, `reactNamespace`                                                                   | Check the types of JSX.                                                                                                               |
| `exactOptionalPropertyTypes`                                                                                                                     | Keep `undefined` in types such as `Required<{ v?: number \| undefined }>`.                                                            |

These options are fixed, because proofs rely on them:

| Option                                | Value   | Reason                                                                                                                     |
| ------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------- |
| `strict` and every option it turns on | `true`  | A proof relies on types that exclude `null`, `undefined` and implicit `any`.                                               |
| `allowJs`, `checkJs`                  | `true`  | JavaScript contracts need type checking. The setting in `tsconfig.json` still decides if the project includes `.js` files. |
| `skipLibCheck`                        | `false` | A package function that you import is type checked. Run `tsc` to check the rest of your declaration files.                 |
| `noLib`, `noCheck`                    | `false` | The checker needs the built-in types and type checking.                                                                    |
| `libReplacement`                      | `false` | A package cannot replace the built-in types.                                                                               |
| `ignoreDeprecations`                  | `6.0`   | Options that TypeScript 6 deprecates, such as `baseUrl`, work without an error.                                            |
| `moduleDetection`                     | `force` | Each source file is a module.                                                                                              |
| `noEmit`                              | `true`  | `check` writes nothing. `vsc build` has its own `--outDir`.                                                                |

All other options have no effect:

- **Extra errors,** such as `noUnusedLocals` and `noImplicitReturns`. Run `tsc` for these.
- **Output,** such as `outDir`, `declaration`, `sourceMap`, `useDefineForClassFields` and `composite`.
- **Editor and build speed,** such as `incremental`, `plugins` and `watchOptions`.

- **`strictNullChecks`.** In a project without it, `tsc` accepts `null` for a parameter or a field `x: number`, and no proof covers such a call or store. The report ends with a warning if the project sets `strictNullChecks` or `strict` to `false`. Turn the option on, or use [`--checked-exports`](jsdoc.md#check-calls-at-run-time), which tests the arguments.
- **`noUncheckedIndexedAccess`.** In code and contracts, `list[0]` has the type of an element, and VerifyScript proves that the element exists. VerifyScript compares the types TypeScript infers with and without the option. It accepts a difference in the order of distinct readonly fields in a record. If an indexed read changes the inferred type, as in `x: typeof first` after `const first = list[0]`, declare the possibility of a missing element explicitly, for example `const first: string | undefined = list[0]` for a string array.
- **`target`.** As in `tsc`, `bigint` literals such as `1n` need ES2020 or later.
- **`--isolated` and class checks** use the contracts that `lib` and `types` select, with ES2022 types, and no other project option. Import a class of the checked files by its relative path there.

### TypeScript version

`vsc` uses its own copy of TypeScript 6.0 and its built-in types, not the version in the project. An option that `tsconfig.json` leaves out has the default of TypeScript 6, except `types`: without it, all packages in `node_modules/@types` are loaded, as in TypeScript 5.
