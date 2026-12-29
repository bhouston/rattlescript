# TypeScript projects

Run `verifyscript check` without files in a project. It checks the functions that have a contract and everything their proofs use, and counts the rest. `verifyscript` finds and reads `tsconfig.json` the way `tsc` does.

```sh
verifyscript check                      # check the project of the nearest tsconfig.json
verifyscript check --project packages/a # check another project, by file or folder
verifyscript check --all                # also check the functions without a contract
verifyscript check src/price.ts         # check one file with the options of its project
verifyscript build                      # compile the .rts files of the project
```

Comments, `extends` and error messages work as in TypeScript.

## Which files are checked

| To check                                                   | Do this                                                           |
| ---------------------------------------------------------- | ----------------------------------------------------------------- |
| The functions with a contract, and what their proofs use   | `verifyscript check`                                              |
| One more function                                          | Give it a contract, or a parameter or result type such as `uint8` |
| A file that only calls functions with contracts            | Name it: `verifyscript check src/cart.ts`                         |
| Every function of the project files                        | `verifyscript check --all`                                        |
| Every function of one file                                 | Name it: `verifyscript check src/price.ts`                        |
| Another project, or one that a `references` list names     | `verifyscript check --project packages/a`                         |
| Only the functions with a contract in the JavaScript files | `verifyscript check --isolated`                                   |
| `.js` files in a project                                   | Turn on `allowJs` or `checkJs`, as for `tsc`                      |

The rest of this section gives the exact rules.

### What a project check covers

**Without files,** `verifyscript check` looks for `tsconfig.json` in the working directory and then in each parent folder. `files`, `include` and `exclude` choose the source files. Patterns such as `src` and `src/*` also match `.rts` files. As in `tsc`, they match `.js`, `.mjs`, `.cjs` and `.jsx` files only if `allowJs` or `checkJs` is on.

In these files, VerifyScript checks the functions, methods, lemmas and specifications with a contract, and everything that their proofs use: the functions that they call, directly or through others, and constants, classes and getters. A function that a proof uses is checked even if it has no contract. The report counts the rest:

```text
2 verified, 0 diagnostics
279 functions have no contract and were not checked (--all checks them too)
Not checked: 14 other project files, of which 4 test files assumed not to run with the program
```

Only files with contracts of their own are checked. A file that only calls functions with contracts is left out too, unless you name it. If no file in the project has a contract, the command fails with exit code 2. With `--json`, `withoutContract` is the number of functions and `skippedFiles` lists the files, with the tests among them in `testFiles`. What is not checked is never reported as verified.

### Code that is not checked can still stop a proof

The other project files still count where their code can make a proof wrong, also if no import connects them with a checked file. A proof is an error if one of them:

- changes a built-in, or replaces a method or getter that the proof uses,
- has a subclass that overrides a member that the proof uses, unless both are methods or both are getters with a contract, which are [compared](classes/inheritance.md#override-a-method),
- passes an object of another class in place of an instance whose methods or getters the proof uses,
- writes a field that an `@invariant` reads or that has a type such as `uint8`, or gives a field a value of another type. The search follows casts and changes of type by shape. A write such as `o.x = -1` on an object of type `any` or `object` can break an invariant on `x` even if the file does not name the class,
- has a syntax error, because the file could then hold any such code.

With default project checking, VerifyScript also warns when these files name a function with a precondition. The warning does not fail the check. To check such a caller, name its file or give the caller a contract. This covers each source file of the project and the source files that it imports, but no declaration files, JSON files, packages in `node_modules` or files that `tsconfig.json` leaves out.

**Tests** are assumed not to run together with the program, so they do not count. A test is a file without a contract that has `.test.` or `.spec.` before its extension, or that is in a folder `test`, `tests`, `__tests__` or `__mocks__` of the project. If a file that is not a test imports it, it counts like any other.

A problem that belongs to no single function, such as an import that cannot be found, stops the check of all files that imports connect to it. Each function with a contract in those files then gets an error that names the problem and its place.

A parameter or result with a [numeric type](numbers.md) of `@verifyscript/core`, such as `uint8`, counts as a contract. Every declaration of a `.rts` file is checked.

An unsupported form or a type error in a function that no proof uses does not fail the command. The code of such a function still counts where it can make a proof wrong:

- If it [changes a built-in, a method or another function](supported/files.md#code-that-is-not-checked), the functions that rely on it are errors.
- If it contains a type error, that error counts like [one that a comment hides](#suppressed-type-errors): functions and classes that depend on it are errors. In a standalone TypeScript class, a method can still verify when an unrelated field lacks an initializer or an unused method simply returns a literal of the wrong type. The error still counts for other code that depends on the class. The report lists the errors that contracts depend on, with the number of these contracts and the most important one first, as in `src/pool.ts:120 stops 3 contracts`. With `--json` they are in `typeErrors`. VerifyScript checks with `strictNullChecks`, so `tsc` does not report all of them in a project without it.
- If it can break an `@invariant`, the methods that use that invariant are errors. This is code that writes a field that the invariant reads, such as `k`, `n` or `max` in `this.k.n <= this.max`, on an object that can have this place by its type. A method without a contract counts too, unless its own class has an invariant. An object of type `any` or of an interface with these members can be any object, and one of a class type is an object of that class or a subclass. A calculated key of type `string` can be any name, and `Object.assign` can copy any field from an `object` or a `Record`.
- If it can give a field with a type such as `uint8` a [value outside the range](classes/rejected.md#when-a-method-is-rejected), the methods that read the field are errors.
- If it uses a function with a `@requires`, nothing checks that the condition holds there. The report counts these places and names the first, and `uncheckedCalls` lists them with `--json`. Use `--all` to check callers in files that have contracts.

VerifyScript does not find every such change, and can then report a contract as verified although it is false. It assumes that code that is not checked has no [change of a built-in or a method that does not name its target](verification.md#changes-to-built-ins-prototypes-and-methods), such as `Math` under another name or a calculated key on a prototype or on `globalThis`, and no [hidden write to a field](verification.md#hidden-writes-to-a-field), such as a calculated key on a value of type `any`.

### Check more, or less

`--all` checks every function of these files, as when you name them. `--require-postconditions` implies `--all`.

Files that import each other are checked together. Names follow the scoping rules of TypeScript, so each file can have its own `clamp`, constants and types, and a call means the function that TypeScript resolves it to. When a function name appears more than once in a run, reports add the end of the path, as in `clamp (volume.ts)`. Two functions with the same name in one file are reported as `Duplicate function`.

`--isolated` takes only the `.js`, `.mjs`, `.cjs` and `.jsx` files of the project. `verifyscript build` takes only the `.rts` files.

### Name files, or work without a tsconfig.json

**With files,** `verifyscript` looks for `tsconfig.json` from the folder of each file upwards, as editors do. The project supplies its options and its declaration files (`.d.ts`, `.d.mts`, `.d.cts` and names such as `.d.css.ts`), even if its `include` leaves out the named file. Files from different projects need separate commands. As in `tsc`, `--project` cannot be combined with files.

**Without a `tsconfig.json`,** name the files. The options are then `target` and `lib` ES2022, `module` ESNext, `moduleResolution` Bundler, `jsx` `react-jsx` and no `types`.

`--watch` also checks again when `tsconfig.json` or a declaration file of an imported package changes, or a file is added to the project.

## Look up an error message

Messages about the project have no counterexample. Find the start of yours here.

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

## Project references

A `tsconfig.json` that only lists `references` has no files to check. `verifyscript check` names the referenced projects so that you can check each one with `--project`. When you name a file, `verifyscript` uses the referenced project that includes it.

## Relative imports

An import or re-export names the compiled file, as in TypeScript: `./math.js` means `math.ts`, `./math.mjs` means `math.mts` and `./math.cjs` means `math.cts`. `./math.js` and `./math.jsx` can also mean `math.tsx`. With `allowImportingTsExtensions` or `rewriteRelativeImportExtensions` it can also name the source file. The import is rejected as ambiguous if the compiled file is next to the source file, because TypeScript and Node.js would then load different files.

If the options of the project allow it, as with `moduleResolution: bundler`, the extension can be left out. `./math` means `math.ts`, `math.tsx`, `math/index.ts` or `math/index.tsx`, or the same names in JavaScript, and `.` means the `index` file of the folder. The import is rejected as ambiguous if a tool could load another file, and the message names both:

- another file called `math`, such as `math.js` or `math.json`
- another `index` file, or a `package.json`, in the folder `math`

`math.ts` can have a folder `math` with an `index.ts` next to it, because every tool looks for the file first.

A bundler can replace a file even when the import names it exactly. For example, `"browser": { "./math.js": "./other.js" }` in `package.json` can make the bundle use `other.js` in place of the checked `math.ts`. VerifyScript rejects imports and re-exports if a `browser`, `react-native` or `alias` map in a parent folder names the source or compiled file. A package name such as `"fs": false` does not affect this check. Check separately that your bundler configuration loads the same files.

### Files that are not code

A bundler can also load files such as `./shader.frag`, `./style.css` or `./text.txt?raw`. Such an import is accepted if the file exists, the path cannot lead to code, and a declaration gives its types, as TypeScript requires:

```ts
declare module '*.frag' {
  const source: string;
  export default source;
}
```

A file such as `style.d.css.ts` next to `style.css` works too, with `allowArbitraryExtensions`. A checked function cannot read the imported value, because only its type is known. Pass it as a parameter instead. This works for shaders, styles, images other than `.svg`, fonts, audio, video and text:

| Kind   | Extensions                                                                                                                            |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Shader | `.frag`, `.vert`, `.comp`, `.geom`, `.tesc`, `.tese`, `.glsl`, `.wgsl`, `.hlsl`, `.metal`                                             |
| Style  | `.css`, `.scss`, `.sass`, `.less`, `.styl`                                                                                            |
| Image  | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.bmp`, `.ico`, `.tif`, `.tiff`, `.ktx`, `.ktx2`, `.dds`, `.basis`, `.hdr`, `.exr` |
| Font   | `.woff`, `.woff2`, `.ttf`, `.otf`, `.eot`                                                                                             |
| Audio  | `.mp3`, `.wav`, `.ogg`, `.oga`, `.m4a`, `.aac`, `.flac`, `.opus`                                                                      |
| Video  | `.mp4`, `.webm`, `.ogv`, `.mov`, `.m4v`                                                                                               |
| Text   | `.txt`, `.csv`, `.tsv`                                                                                                                |

Any other file, such as `.svg`, `.vue` or `.wasm`, is rejected whatever `declare module` says, because a bundler can load it as code. So is a file with a script of the same name next to it, such as `shader.frag.js`, and one that `browser`, `react-native` or `alias` in `package.json` maps to another file. VerifyScript does not read the configuration of the bundler.

## Path aliases

An import or re-export can use an alias from `paths`, `baseUrl` or `rootDirs` if it leads to a source file that is also being checked. The import is rejected when the alias is ambiguous:

- the name also resolves without `paths` and `baseUrl`, for example to a Node.js module or a package
- another implementation is next to the target, such as `price.js` next to `price.ts`
- the target is `price/index.ts`, and a file such as `price.js` is next to the folder or the `package.json` in the folder names another file
- an earlier target of the same `paths` pattern also has a file with that name
- only `moduleSuffixes` or the `types` of a `package.json` lead to the target

An alias that leads to a declaration file is rejected, because the contracts there could describe your own code. To describe a library, write [`declare module`](contracts.md#where-contracts-come-from) in a declaration file.

Other imports by name are [packages with contracts](contracts.md#contracts-of-packages). They use the same resolution options. `@verifyscript/core` always means the version that runs the check.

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
| `noEmit`                              | `true`  | `check` writes nothing. `verifyscript build` has its own `--outDir`.                                                       |

A proof reads every type as `strict` does. In a project without `strictNullChecks`, `tsc` accepts `null` for a parameter `x: number`. No proof covers such a call. The report ends with a warning if the project sets `strictNullChecks` or `strict` to `false`. Turn the option on in the project, or use [`--checked-exports`](jsdoc.md#check-calls-at-run-time), which tests the arguments.

With `noUncheckedIndexedAccess`, the type that TypeScript infers from a read such as `list[0]` includes `undefined`. VerifyScript rejects a function that uses such an inferred type without the option on, as in `x: typeof first` after `const first = list[0]`, or a class with the field `first = list[0]`. Declare the type there. A difference in the order of literal union members alone, such as `"lx" | "fc"` versus `"fc" | "lx"`, does not trigger this diagnostic. In code and contracts, `list[0]` has the type of an element, and VerifyScript proves that the element exists.

All other options have no effect. They fall into three groups:

- **Extra errors,** such as `noUnusedLocals` and `noImplicitReturns`. Run `tsc` for these.
- **Output,** such as `outDir`, `declaration`, `sourceMap`, `useDefineForClassFields` and `composite`.
- **Editor and build speed,** such as `incremental`, `plugins` and `watchOptions`.

`--isolated` and class checks look at one function or method at a time. They use the contracts that `lib` and `types` select, with ES2022 types, `exactOptionalPropertyTypes` and no other project option. With `--isolated`, import a class of the checked files by its relative path. A name from `paths` counts as a package there, and so does a package that is not installed, so an override in a subclass that uses such a name is not found.

As in `tsc`, `bigint` literals such as `1n` in code or contracts need `target` ES2020 or later.

### TypeScript version

`verifyscript` uses its own copy of TypeScript 6.0 and its built-in types, not the version in the project. Those types include `Temporal` and WebGPU. An option that `tsconfig.json` leaves out has the default of TypeScript 6, except `types`: without it, all packages in `node_modules/@types` are loaded, as in TypeScript 5.

If the project needs a built-in type of a later version, TypeScript reports the name as unknown, and the files that are [checked together](#which-files-are-checked) with that one are not verified.

## Suppressed type errors

A `@ts-ignore` or `@ts-expect-error` comment hides a type error, so a type near it can be wrong. VerifyScript rejects a function that contains such a comment or a line that it affects. It also rejects a function that uses such code, directly or through other functions, types, constants, classes and imports. The error points at the comment. The other functions of the file are checked.

A function that only names a type can still be checked if the error is in the code behind the type:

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

VerifyScript reports the class, and verifies `selectGap`, because the body of `update` cannot change the type `View`. As for every parameter, callers must pass an object of the declared type. The function is rejected if it calls a method of `View`, reads a member of it or creates one. So is a function with a type that names a member, such as `View['size']` or `ReturnType<View['update']>`.

The function is also rejected if the comment affects a line outside such a body, or code from which TypeScript infers a type. To avoid that, declare the result of each method and function, and the type of each field and constant. This is not enough in these places:

- In a JavaScript file, TypeScript can find the type of a class in any body.
- For a constant with a declared union, `typeof` can give the one member that its value has. `boolean`, an enum and `T | undefined` are unions too.
- A call such as `assertNumber(limit)` or a test such as `if (!isNumber(limit)) throw error` can give `limit` a narrower type in the code after it. That code then depends on every statement of its file that runs when the module loads.

A class is rejected if a class that derives from it, directly or through others, contains a hidden error. A class with contracts is rejected if any type that it names leads to one.

The comment stops more than that in these places:

- On a constant with an operator or a call, on a re-export or on a relative import, it stops every file that is [checked together](#which-files-are-checked) with this one.
- On `declare global` or a module augmentation, it stops the whole check.

`@ts-nocheck` rejects the whole file.

## Types that are not found

If a declaration file imports from a module that is not installed, or uses a name that does not exist, TypeScript often leaves that part out of a type without an error in your code. VerifyScript rejects a function whose types depend on an error in a declaration file, also in the file of a package, and names what is missing. Two declarations of one name that differ, in the files of your project, count as an error too. Install the missing package, or declare the type. The other functions of the file are checked, and a missing type that no checked function uses does not matter.

For a class with just fields, getters and possibly an empty constructor with [numeric parameter properties](unsupported.md#parameter-properties), a conflict in the type of an unused field without an initializer need not block a getter. For example, a getter that returns `this.width` can still verify if two declarations disagree on a property of `this.config`. Reading `this.config` in the body or contract brings the conflict back into scope. Inheritance and passing the receiver to other code keep the full dependency.

A missing file that would only add to global types is not reported, because no name in your code leads to it. Examples are `/// <reference types="not-installed" />` and `import 'not-installed'` in a declaration file. If a contract depends on such an addition, make sure that the package is installed.

## Declarations that are rejected

Declaration files in a project can add global types. The check stops if one of them changes something that proofs rely on:

- a member or function of the ECMAScript library, such as `Math.max` or `Array.length`
- the module `@verifyscript/core`
- a numeric type name such as `int` or `uint8`, when the project has its own contract declarations

A project can add an overload to a method of a built-in interface that no [contract pack](contracts.md#contract-packs) describes, such as `filter(predicate: BooleanConstructor)` on `Array`. The added declaration is not trusted. A function that calls it, or uses the method without calling it, is rejected. A call that TypeScript resolves to the built-in declaration is checked as usual. Overloads of `next`, `return`, `throw` and `then` stop the check, because `for...of` and `await` use them without naming them.

See [platform contracts](contracts.md) to describe your own APIs in a declaration file.
