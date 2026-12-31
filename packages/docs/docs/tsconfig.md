# TypeScript projects

Run `vsc check` to check the project defined by the nearest `tsconfig.json`. Use `--project` to choose another project.

```sh
vsc check                      # check the project of the nearest tsconfig.json
vsc check --project packages/a # check another project, by file or folder
vsc check --all                # also check the functions without a contract
vsc check src/price.ts         # check one file with the options of its project
vsc check 'src/**/*.ts'        # check the files that a glob matches
vsc build                      # compile the .vts files of the project
```

`vsc` finds and reads `tsconfig.json` the way `tsc` does, including comments and `extends`.

## Which files are checked

`vsc check` without files checks the functions that have a contract and everything their proofs use, and counts the rest.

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

### What a project check covers

Without files, `vsc check` looks for `tsconfig.json` in the working directory and then in each parent folder. `files`, `include` and `exclude` choose the source files. In the files that have a contract of their own, VerifyScript checks:

- the functions, methods, lemmas and specifications with a contract, or with a [numeric type](numbers.md) such as `uint8` on a parameter or result,
- everything that their proofs use: the functions that they call, directly or through others, and constants, classes and getters, even without a contract,
- every declaration of a `.vts` file.

The report counts the rest. What is not checked is never reported as verified.

```text
2 verified, 0 diagnostics
279 functions have no contract and were not checked (--all checks them too)
Not checked: 14 other project files, of which 4 test files assumed not to run with the program
```

**Details**

- Patterns such as `src` and `src/*` also match `.vts` files. As in `tsc`, they match `.js`, `.mjs`, `.cjs` and `.jsx` files only if `allowJs` or `checkJs` is on.
- If no file in the project has a contract, the command fails with exit code 2.
- An unsupported form or a type error in a function that no proof uses does not fail the command.
- With `--json`, `withoutContract` is the number of functions and `skippedFiles` lists the files, with the tests among them in `testFiles`.

### Check more, or less

`--require-postconditions` implies `--all`. `--isolated` takes only the `.js`, `.mjs`, `.cjs` and `.jsx` files of the project, and `vsc build` only the `.vts` files.

Files that import each other are checked together. Names follow the scoping rules of TypeScript, so each file can have its own `clamp`, constants and types. When a function name appears more than once in a run, reports add the end of the path, as in `clamp (volume.ts)`. Two functions with the same name in one file are reported as `Duplicate function`.

### Name files, or work without a tsconfig.json

With files, `vsc` looks for `tsconfig.json` from the folder of each file upwards, as editors do. The project supplies its options and its declaration files (`.d.ts`, `.d.mts`, `.d.cts` and names such as `.d.css.ts`), even if its `include` leaves out the named file.

- [Globs](cli-guide.md#name-files-with-globs) such as `'src/**/*.ts'` name several files.
- Files from different projects need separate commands. As in `tsc`, `--project` cannot be combined with files.
- Without a `tsconfig.json`, name the files. The options are then `target` and `lib` ES2022, `module` ESNext, `moduleResolution` Bundler, `jsx` `react-jsx` and no `types`.
- `--watch` also checks again when `tsconfig.json` or a declaration file of an imported package changes, or a file is added to the project.

### Code that is not checked can still stop a proof

The project files and functions that are not checked still count where their code can make a proof wrong, also if no import connects them with a checked file. The functions that rely on such code are errors. This covers each source file of the project and the source files that it imports, but no declaration files, JSON files, packages in `node_modules` or files that `tsconfig.json` leaves out.

| Code that is not checked                                                                                                                                            | What is an error                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [Changes a built-in, a method, a getter or another function](supported/files.md#code-that-is-not-checked)                                                           | The functions that rely on it                                                                      |
| Has a subclass that overrides a member, unless both are methods or both are getters with a contract, which are [compared](classes/inheritance.md#override-a-method) | The proofs that use the member                                                                     |
| Passes an object of another class in place of an instance                                                                                                           | The proofs that use methods or getters of the instance                                             |
| Writes a field that an `@invariant` reads                                                                                                                           | The methods that use that invariant                                                                |
| Gives a field with a type such as `uint8` a [value outside the range](classes/rejected.md#when-a-method-is-rejected), or a value of another type                    | The methods that read the field                                                                    |
| Contains a type error                                                                                                                                               | The functions and classes that depend on it, as for a [hidden type error](#suppressed-type-errors) |
| Has a syntax error                                                                                                                                                  | The proofs above, because the file could hold any such code                                        |

**Tests** are assumed not to run together with the program, so they do not count. A test is a file without a contract that has `.test.` or `.spec.` before its extension, or that is in a folder `test`, `tests`, `__tests__` or `__mocks__` of the project. If a file that is not a test imports it, it counts like any other.

**Calls that are not checked.** If code that is not checked calls a function with a `@requires`, nothing checks that the condition holds there. The check still passes. The report counts these places and names the first, and `uncheckedCalls` lists them with `--json`. To check such a caller, name its file, give the caller a contract, or use `--all` for callers in files that have contracts.

**Writes that break an invariant**

- The write is to a field that the invariant reads, such as `k`, `n` or `max` in `this.k.n <= this.max`, on an object that can have this place by its type. The search follows casts and changes of type by shape.
- An object of type `any`, `object` or an interface with these members can be any object, so `o.x = -1` can break an invariant on `x` even if the file does not name the class. An object of a class type is an object of that class or a subclass.
- A calculated key of type `string` can be any name, and `Object.assign` can copy any field from an `object` or a `Record`.
- A method without a contract counts too, unless its own class has an invariant.

**Type errors**

- The report lists the type errors that contracts depend on, with the number of these contracts and the most important one first, as in `src/pool.ts:120 stops 3 contracts`. With `--json` they are in `typeErrors`.
- VerifyScript checks with `strictNullChecks`, so `tsc` does not report all of them in a project without it.
- In a standalone TypeScript class, a method can still verify when an unrelated field lacks an initializer or an unused method returns a literal of the wrong type. The error still counts for other code that depends on the class.

**Problems of a whole file.** A problem that belongs to no single function, such as an import that cannot be found, stops the check of all files that imports connect to it. Each function with a contract in those files gets an error that names the problem and its place.

**Limits.** VerifyScript does not find every such change, and can then report a contract as verified although it is false. It assumes that code that is not checked has no [change of a built-in or a method that does not name its target](verification.md#changes-to-built-ins-prototypes-and-methods), such as `Math` behind several aliases or a calculated key on a prototype or on `globalThis`, and no [hidden write to a field](verification.md#hidden-writes-to-a-field), such as a calculated key on a value of type `any`.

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

A JavaScript file can import a TypeScript file in the same ways, also a class whose methods it calls. `--isolated` reads only JavaScript files, so it refuses such an import where a contract needs it.

An import is rejected as ambiguous if a tool could load another file, and the message names both:

- the compiled file is next to the source file, because TypeScript and Node.js would then load different files
- for `./math`, another file called `math`, such as `math.js` or `math.json`
- for `./math`, another `index` file, or a `package.json`, in the folder `math`
- a `browser`, `react-native` or `alias` map in the `package.json` of a parent folder names the source or compiled file, because a bundler can then load another file. A package name such as `"fs": false` does not count

A declaration file next to a script, such as `math.d.ts` next to `math.js`, is no other meaning. An import that loads code uses `math.js`, with its JSDoc types and contracts, and its functions are checked. Types and contracts in `math.d.ts` do not count there, also if they differ. An import of types only, such as `import type` or `@import`, reads `math.d.ts`, as in TypeScript. If a file imports both code and types from `./math.js`, both come from `math.js`.

`math.ts` can have a folder `math` with an `index.ts` next to it, because every tool looks for the file first. VerifyScript does not read the configuration of the bundler, so check separately that it loads the same files.

### Files that are not code

A bundler can also load files such as `./shader.frag`, `./style.css` or `./text.txt?raw`. Such an import is accepted if the file exists, the path cannot lead to code, and a declaration gives its types, as TypeScript requires:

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

These are rejected, whatever `declare module` says:

- any other file, such as `.svg`, `.vue` or `.wasm`, because a bundler can load it as code
- a file with a script of the same name next to it, such as `shader.frag.js`
- a file that `browser`, `react-native` or `alias` in `package.json` maps to another file

## Path aliases

An import or re-export can use an alias from `paths`, `baseUrl` or `rootDirs` if it leads to a source file that is also being checked. Other imports by name are [packages with contracts](contracts.md#contracts-of-packages), which use the same resolution options. `@verifyscript/core` always means the version that runs the check.

The import is rejected when the alias is ambiguous, and the [message](#look-up-an-error-message) says why. Two cases that are easy to miss:

- the target is `price/index.ts`, and a file such as `price.js` is next to the folder or the `package.json` in the folder names another file
- an earlier target of the same `paths` pattern also has a file with that name

An alias that leads to a declaration file is rejected, because the contracts there could describe your own code. To describe a library, write [`declare module`](contracts.md#where-contracts-come-from) in a declaration file.

## Suppressed type errors

A `@ts-ignore` or `@ts-expect-error` comment hides a type error, so a type near it can be wrong. VerifyScript rejects a function that contains such a comment or a line that it affects, and every function that uses such code, directly or through other functions, types, constants, classes and imports. The error points at the comment. The other functions of the file are checked. `@ts-nocheck` rejects the whole file.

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

VerifyScript reports the class, and verifies `selectGap`, because the body of `update` cannot change the type `View`. The function is rejected if it calls a method of `View`, reads a member of it or creates one, or has a type that names a member, such as `View['size']` or `ReturnType<View['update']>`.

The function is also rejected if the comment affects a line outside such a body, or code from which TypeScript infers a type. To avoid that, declare the result of each method and function, and the type of each field and constant. This is not enough in these places:

- In a JavaScript file, TypeScript can find the type of a class in any body.
- For a constant with a declared union, `typeof` can give the one member that its value has. `boolean`, an enum and `T | undefined` are unions too.
- A call such as `assertNumber(limit)` or a test such as `if (!isNumber(limit)) throw error` can give `limit` a narrower type in the code after it. That code then depends on every statement of its file that runs when the module loads.

**Methods beside such code**

If a method without a contract uses code with a hidden error, the other methods of its class are checked as long as they do not depend on it. In this class, `stop` verifies, because it neither calls `start` nor reads `name`:

```ts
function build(): string {
  // @ts-ignore set by the bundler
  return BUILD_NAME;
}

export class Loader {
  name = '';
  ready = false;

  start(): void {
    this.name = build();
  }

  /** @ensures !this.ready */
  stop(): void {
    this.ready = false;
  }
}
```

This holds for a TypeScript class without a base class, type parameters, decorators and tags on the class such as `@invariant`. VerifyScript follows the names of the members and the objects that code can reach. It rejects the whole class in these cases:

- Code that uses the hidden error stores something outside its own variables, or passes an argument to a call, and can reach an object of the class. It can reach one if it names the class, or a function, type or constant that leads to the class. It can also reach one if both use the same variable or static field, or if other code that uses this variable can reach one. The code can be in a method of the class, in another class or in a function.
- That code, or a checked method, can reach members without their names, as in `this[key]`, `Object.assign(this, options)` and `register(this)`.
- The comment is in the class itself.

A store in a field of `this` with a number, a string or a boolean, as in `start`, does not reject the class. An argument of `console`, `Math`, `Number`, `String` or `Boolean` does not either. A function that takes a `Loader` and stores the result of `build` in its `name` does.

If the error itself is in a store such as `loader.name = 1;`, VerifyScript rejects the proofs that read `name`. It rejects the whole class only if code can copy the value of `name` to another place.

A class also keeps its proofs if its checked members use only scalar parameters and private fields that no other code can give a value, such as `private n = 0` that the class only counts with `this.n++`, or the size of a `private cache = new Map<K, V>()`. A field with `#` counts as private. VerifyScript rejects such a class if other code can still get to the fields or the methods:

- It casts an object of the class to `any` or `unknown`, stores it in a variable with such a type, or passes it to a function of `Object`, such as `Object.create`.
- It uses a checked method without a call, as in `const { stop } = loader` or `loader.stop.call(other)`.
- It stores a value under the name of the field in an object whose type is not a class, such as `{ n: number }`.
- It gives a member with the name of the field, in an object that can stand for one of the class, a value that it does not write out or calculate, as in `{ n: build(), stop: loader.stop }`.

To keep the proofs of a class, give `build` a correct result type, for example with a check of the value, and remove the comment.

`vsc check` without file names checks only the functions with a contract, so it can accept a visible type error in other code. Such an error counts like a hidden one, also in a file without a contract. If you name files, a type error rejects only the classes of other files that its code can reach, because VerifyScript reports the error for its own file. Some errors do not reject these classes:

- Errors that give no value a wrong type: a read through `null` or `undefined` (TS2531 to TS2533 and TS18047 to TS18049), an implicit `any` (TS7xxx) and a field without a value (TS2564). A name or a module that TypeScript cannot find (such as TS2304 and TS2307) has the type `any` too, unless a comment hides the error or the file has contracts.
- In a project that turns `strictNullChecks` off, errors that TypeScript reports only with `strictNullChecks`. VerifyScript still rejects a class if it finds a store of `null` in one of its fields, or a direct copy such as `this.total = options.size` of a field with such a store.

[A check of a project](#which-files-are-checked) follows hidden errors through all of its files, also those without a contract. Code outside the project can pass one object to several functions, so VerifyScript also goes by the names and the types of the fields. If code that uses the hidden error gives a wrong value to a field `x`, it rejects these classes:

- A class with a field `x` that its code reads, if the store can be in one of its objects and the field can have the declared type of the value. The object of the store can have an interface or a type that is written out, such as `{ x: number }`, or the type of another class with the same public members.
- A class that a new object such as `{ x: build() }` can stand for, because it has the same public members or a method from other code.
- A class that gets a copy of a field `x`, as in `loader.size = box.x`, directly or through other fields.

The types do not count if a cast, a type guard or a value of the type `any` can give the object another type.

A store in an element of an array or a `Map` counts for all such collections with elements of that type, and one in a record for all records. A store under a calculated name, in a record that comes from a cast or in an object of the type `any`, `unknown` or `object`, rejects every class whose fields other code can change.

An outside caller can pass a value between exported functions. VerifyScript follows members of returned object literals, values in returned arrays and maps, yielded values, and writes under a unique symbol. It also checks a direct call such as `return build()` or `callback(build())` when the result of `build` has a hidden type error. Another exported function or callback can store a parameter of the same scalar type in a field. A method can be called through an interface too.

These checks have limits. A value passed on by outside code can still escape through a wrapper that changes the type, an alias of a callback, a computed key without a known symbol or an indirect copy of a parameter. Callers outside the project must pass arguments of the declared types.

With `--isolated`, VerifyScript compares the arguments of the calls in the file with the parameters that a method stores. So `loader.setName(build())` rejects the methods that read `name`, and so does a call without the argument.

**What else a comment stops**

- A class, if a class that derives from it, directly or through others, contains a hidden error.
- A class with contracts, if any type that it names leads to a hidden error.
- Every file that is [checked together](#which-files-are-checked) with this one, if the comment is on a constant with an operator or a call, on a re-export or on a relative import.
- The whole check, if the comment is on `declare global` or a module augmentation.

## Types that are not found

If a declaration file imports from a module that is not installed, or uses a name that does not exist, TypeScript often leaves that part out of a type without an error in your code. VerifyScript rejects a function whose types depend on an error in a declaration file, also in the file of a package, and names what is missing. Install the missing package, or declare the type. The other functions of the file are checked, and a missing type that no checked function uses does not matter.

- Two declarations of one name that differ, in the files of your project, count as an error too.
- A missing file that would only add to global types is not reported, because no name in your code leads to it. Examples are `/// <reference types="not-installed" />` and `import 'not-installed'` in a declaration file. If a contract depends on such an addition, make sure that the package is installed.
- In a class with just fields, getters and possibly an empty constructor with [numeric parameter properties](unsupported.md#parameter-properties), a conflict in the type of an unused field without an initializer need not block a getter. A getter that returns `this.width` can still verify if two declarations disagree on a property of `this.config`. Reading `this.config` in the body or contract brings the conflict back, and so do inheritance and passing the receiver to other code.

## Declarations that are rejected

Declaration files in a project can add global types, and can [describe your own APIs](contracts.md#contract-packs). The check stops if one of them changes something that proofs rely on:

- a member or function of the ECMAScript library, such as `Math.max` or `Array.length`
- the module `@verifyscript/core`
- a numeric type name such as `int` or `uint8`, when the project has its own contract declarations
- an overload of `next`, `return`, `throw` or `then`, because `for...of` and `await` use them without naming them

A project can add an overload to a method of a built-in interface that no [contract pack](contracts.md#contract-packs) describes, such as `filter(predicate: BooleanConstructor)` on `Array`. The added declaration is not trusted: a function that calls it, or uses the method without calling it, is rejected. A call that TypeScript resolves to the built-in declaration is checked as usual. An overload of `Array.isArray` is also fine if it takes any value and only says that the value is an array of `any` or `unknown`, as in `isArray(x: any): x is readonly unknown[]`.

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

**Details**

- **`strictNullChecks`.** In a project without it, `tsc` accepts `null` for a parameter or a field `x: number`, and no proof covers such a call or store. The report ends with a warning if the project sets `strictNullChecks` or `strict` to `false`. Turn the option on, or use [`--checked-exports`](jsdoc.md#check-calls-at-run-time), which tests the arguments.
- **`noUncheckedIndexedAccess`.** With it, the type that TypeScript infers from a read such as `list[0]` includes `undefined`. VerifyScript rejects a function that uses such an inferred type without the option on, as in `x: typeof first` after `const first = list[0]`, or a class with the field `first = list[0]`. Declare the type there. A difference in the order of literal union members alone, such as `"lx" | "fc"` versus `"fc" | "lx"`, is not an error. In code and contracts, `list[0]` has the type of an element, and VerifyScript proves that the element exists.
- **`target`.** As in `tsc`, `bigint` literals such as `1n` in code or contracts need ES2020 or later.
- **`--isolated` and class checks** look at one function or method at a time. They use the contracts that `lib` and `types` select, with ES2022 types, `exactOptionalPropertyTypes` and no other project option. With `--isolated`, import a class of the checked files by its relative path. A name from `paths` counts as a package there, and so does a package that is not installed, so an override in a subclass that uses such a name is not found.

### TypeScript version

`vsc` uses its own copy of TypeScript 6.0 and its built-in types, not the version in the project. Those types include `Temporal` and WebGPU. An option that `tsconfig.json` leaves out has the default of TypeScript 6, except `types`: without it, all packages in `node_modules/@types` are loaded, as in TypeScript 5.

If the project needs a built-in type of a later version, TypeScript reports the name as unknown, and the files that are [checked together](#which-files-are-checked) with that one are not verified.
