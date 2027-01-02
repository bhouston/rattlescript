---
title: Formal Verification of Understand-Anything
sidebar_label: Understand-Anything
---

# Formal Verification of Understand-Anything

[Understand-Anything](https://github.com/KnowifyLab/Understand-Anything) turns a codebase into a graph of its files, functions and concepts, and shows it in a dashboard. We verified contracts on **114 of 1,126 functions and methods** in the core package, the helpers of the dashboard and the source of the plugin. We found 56 bugs. For example, steps of two flows that have the same name become one step in the graph.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 114 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   85 |                29 |                22 |              3 |    60 |        29 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/Understand-Anything.git
cd Understand-Anything
pnpm install --ignore-scripts --frozen-lockfile
pnpm verify
node --test verifyscript.test.mjs
```

The check verifies 114 functions. Last checked with VerifyScript 0.0.26. Six checks expect a counterexample and fail if the parser starts meeting the property.

## Example contract

[`overlap`](https://github.com/bhouston/Understand-Anything/blob/verifyscript-contracts/understand-anything-plugin/packages/core/src/containers.ts) says how much two groups of files have in common. The code uses it to find the group that a name from the language model belongs to. The contract says that the result is always a share from 0 to 1, although the function divides, and that groups without a common file have the share 0.

```ts
/**
 * @requires 0 <= shared && shared <= first && shared <= second && first <= 1000000000 && second <= 1000000000
 * @ensures 0 <= result && result <= 1
 * @ensures shared !== 0 || result === 0
 */
function overlap(shared: int, first: int, second: int): number {
  const union = first + second - shared;
  return union === 0 ? 0 : shared / union;
}
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                        | Affected                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Two steps of different flows become one node.** The IDs `step:checkout:src/a.ts:validate` and `step:signup:src/a.ts:validate` both change to `step:src/a.ts:src/a.ts:validate`, so the graph loses one of them. The documentation says that correct IDs pass unchanged.                  | `normalizeNodeId`, `normalizeBatchOutput`                                                                                                               |
| **An answer of the model is lost if one of its texts contains a code fence.** For a summary such as `Parses ``` fences ``` `, the file has no analysis at all, and a tour has no steps.                                                                                                    | `parseFileAnalysisResponse`, `parseProjectSummaryResponse`, `parseLanguageLessonResponse`, `parseTourGenerationResponse`, `parseLayerDetectionResponse` |
| **Files in `entities/` and `repositories/` are not in the data layer.** `src/entity/user.ts` is, but `src/entities/user.ts` is in the layer “Core”. The comment says that plural forms match too.                                                                                          | `detectLayers`                                                                                                                                          |
| **Changed files have the wrong path if the project is a folder of a repository.** For the project `pkg`, the result has `pkg/a.ts` and files outside of the project, but the graph has `a.ts`. So an update finds no node to replace.                                                      | `getChangedFiles`, `isStale`                                                                                                                            |
| **A graph is out of date as soon as it is committed.** The result includes the files in `.ua`, which the tool writes itself. `getGraphFreshness` leaves them out.                                                                                                                          | `getChangedFiles`, `isStale`                                                                                                                            |
| **A changed file such as `café.ts` is not found.** The result has `"caf\303\251.ts"` with quotes, so its nodes stay as they were. Reported in [#452](https://github.com/KnowifyLab/Understand-Anything/pull/452).                                                                          | `getChangedFiles`, `isStale`                                                                                                                            |
| **Frameworks of a monorepo are missing.** With a `package.json` in the root, the `package.json` in `web` with React is not read.                                                                                                                                                           | `FrameworkRegistry.detectFrameworks`                                                                                                                    |
| **The prompt for a lesson reverses the incoming edges.** If `A` imports `B`, the prompt for `B` says `-> imports A`.                                                                                                                                                                       | `buildLanguageLessonPrompt`                                                                                                                             |
| **A summary with `\|` or a line break breaks the table of files in the onboarding guide.** The row gets a fourth column, or it ends in the middle.                                                                                                                                         | `buildOnboardingGuide`                                                                                                                                  |
| **A node with `domainMeta: null` is removed from the graph.** The same holds for `knowledgeMeta` and `figmaMeta`. Other optional fields can be `null`. Reported in [#833](https://github.com/KnowifyLab/Understand-Anything/pull/833).                                                     | `validateGraph`                                                                                                                                         |
| **The saved graph can name a folder beside the project.** For the project `app`, a file of `app-secret` is saved as `../app-secret/src/x.ts`. The documentation promises only the file name. Reported in [#369](https://github.com/KnowifyLab/Understand-Anything/pull/369).               | `saveGraph`, `saveDomainGraph`                                                                                                                          |
| **Figma styles with names outside ASCII replace each other.** `主色` and `背景色` both get the ID `token:color:`, and only the first one stays.                                                                                                                                            | `extractTokens`                                                                                                                                         |
| **A SQL table takes the columns of the next one.** This happens after `) ENGINE=InnoDB;`. Without a semicolon, as before `GO`, a table has no columns, and its last line can be after the end of the file. Reported in [#735](https://github.com/KnowifyLab/Understand-Anything/pull/735). | `SQLParser.analyzeFile`                                                                                                                                 |
| **Columns such as `checksum`, `unique_id` and `primary_email` are missing.** The parser takes them for constraints. Reported in [#926](https://github.com/KnowifyLab/Understand-Anything/pull/926).                                                                                        | `SQLParser.analyzeFile`                                                                                                                                 |
| **Columns in brackets, as in `[Id] INT`, are missing.** Names of tables in brackets are read. Reported in [#926](https://github.com/KnowifyLab/Understand-Anything/pull/926).                                                                                                              | `SQLParser.analyzeFile`                                                                                                                                 |
| **A SQL keyword becomes the name of an index or a view.** `CREATE INDEX CONCURRENTLY idx_a` gives `CONCURRENTLY`, and `CREATE VIEW IF NOT EXISTS v` gives `IF`.                                                                                                                            | `SQLParser.analyzeFile`                                                                                                                                 |
| **`FROM --platform=linux/amd64 node:20` has the image `--platform=linux/amd64`.** Reported in [#731](https://github.com/KnowifyLab/Understand-Anything/pull/731).                                                                                                                          | `DockerfileParser.analyzeFile`                                                                                                                          |
| **Indented Dockerfile instructions disappear.** A single leading space before `FROM alpine` drops the whole stage. Before `EXPOSE 80` it drops the port. [Docker accepts this whitespace](https://docs.docker.com/reference/dockerfile/#format).                                           | `DockerfileParser.analyzeFile`                                                                                                                          |
| **The image `localhost:5000/app:1.0` gets the name `localhost`.** The parser takes the port for a tag. Reported in [#923](https://github.com/KnowifyLab/Understand-Anything/pull/923).                                                                                                     | `DockerfileParser.analyzeFile`                                                                                                                          |
| **An indented Markdown heading disappears.** [ATX headings](https://spec.commonmark.org/0.31.2/#atx-headings) allow up to three leading spaces. Even one before `# Title` leaves the document without a section.                                                                           | `MarkdownParser.analyzeFile`                                                                                                                            |
| **Closing hashes become part of the heading.** The parser gives `# Title #` the name `Title #`. The [closing sequence](https://spec.commonmark.org/0.31.2/#atx-headings) is outside the heading text.                                                                                      | `MarkdownParser.analyzeFile`                                                                                                                            |
| **A comment in a code block counts as a Markdown heading.** This happens in a block with four backticks that contains one with three. Reported in [#881](https://github.com/KnowifyLab/Understand-Anything/pull/881).                                                                      | `MarkdownParser.analyzeFile`                                                                                                                            |
| **A link to `http-api.md` is skipped,** because it starts with `http`. Reported in [#494](https://github.com/KnowifyLab/Understand-Anything/pull/494).                                                                                                                                     | `MarkdownParser.extractReferences`                                                                                                                      |
| **Links that are not files count as files.** The parser reports `mailto:a@b.c`, `#sec` and, for a link with a title, `b.md "Title"`.                                                                                                                                                       | `MarkdownParser.extractReferences`                                                                                                                      |
| **A line of a TOML array or of a long text counts as a section.** The rows `["a", "b"]` of an array give a section `"a", "b"`. Reported in [#884](https://github.com/KnowifyLab/Understand-Anything/pull/884).                                                                             | `TOMLParser.analyzeFile`                                                                                                                                |
| **A bracket cuts a quoted TOML key short.** For `["a]b"]`, the section name ends after the `a`, although the bracket inside the quotes belongs to the key.                                                                                                                                 | `TOMLParser.analyzeFile`                                                                                                                                |
| **A dot in a quoted TOML key adds a level.** `[servers."10.0.0.1"]` has level 5, not 2.                                                                                                                                                                                                    | `TOMLParser.analyzeFile`                                                                                                                                |
| **A hidden file disappears from the build targets.** The parser skips `.stamp3:` with a recipe that creates the file, treating it like a special target such as `.PHONY`.                                                                                                                  | `MakefileParser.analyzeFile`                                                                                                                            |
| **Makefile targets such as `bin/app` are missing,** and of `clean lint:` only `clean` is found. Reported in [#896](https://github.com/KnowifyLab/Understand-Anything/pull/896).                                                                                                            | `MakefileParser.analyzeFile`                                                                                                                            |
| **C++: the method `char* name();` counts as a property,** and `std::string& ref();` is missing.                                                                                                                                                                                            | `CppExtractor.extractStructure`                                                                                                                         |
| **C++: `int x, y;` has only the property `x`.**                                                                                                                                                                                                                                            | `CppExtractor.extractStructure`                                                                                                                         |
| **Java: a parameter such as `Object... args` is missing.** A comment in the code says that it is handled.                                                                                                                                                                                  | `JavaExtractor.extractStructure`                                                                                                                        |
| **C#: a parameter such as `params object[] args` is missing.**                                                                                                                                                                                                                             | `CSharpExtractor.extractStructure`                                                                                                                      |
| **C#: `new System.Text.StringBuilder()` is not in the call graph.** Reported in [#441](https://github.com/KnowifyLab/Understand-Anything/pull/441).                                                                                                                                        | `CSharpExtractor.extractCallGraph`                                                                                                                      |
| **Go: only the first type of `type ( … )` is found.** Reported in [#445](https://github.com/KnowifyLab/Understand-Anything/pull/445).                                                                                                                                                      | `GoExtractor.extractStructure`                                                                                                                          |
| **Go: a parameter such as `args ...any` is missing.** Reported in [#368](https://github.com/KnowifyLab/Understand-Anything/pull/368).                                                                                                                                                      | `GoExtractor.extractStructure`                                                                                                                          |
| **Python: `*args: int` and `**kw: str` are missing.** Without a type, they are found. Reported in [#444](https://github.com/KnowifyLab/Understand-Anything/pull/444).                                                                                                                      | `PythonExtractor.extractStructure`                                                                                                                      |
| **Rust: `use foo as bar;` gives an import from `foo as bar`,** and `Read as R` in a list is missing. Reported in [#449](https://github.com/KnowifyLab/Understand-Anything/pull/449).                                                                                                       | `RustExtractor.extractStructure`                                                                                                                        |
| **Rust: the inner list of `use std::{fmt, collections::{HashMap, HashSet}};` is missing.** Reported in [#449](https://github.com/KnowifyLab/Understand-Anything/pull/449).                                                                                                                 | `RustExtractor.extractStructure`                                                                                                                        |
| **Rust: `use super::*;` has an empty source.** The same holds for `use foo::*;`. Reported in [#449](https://github.com/KnowifyLab/Understand-Anything/pull/449).                                                                                                                           | `RustExtractor.extractStructure`                                                                                                                        |
| **Rust: a generic type has no methods.** The methods in `impl<T> Stack<T>` do not belong to `Stack`.                                                                                                                                                                                       | `RustExtractor.extractStructure`                                                                                                                        |
| **Ruby: parameters such as `key:` and `opt: 2` are missing.** Reported in [#439](https://github.com/KnowifyLab/Understand-Anything/pull/439).                                                                                                                                              | `RubyExtractor.extractStructure`                                                                                                                        |
| **Ruby: a class inside a module is missing,** together with its methods. Reported in [#724](https://github.com/KnowifyLab/Understand-Anything/pull/724) and [#439](https://github.com/KnowifyLab/Understand-Anything/pull/439).                                                            | `RubyExtractor.extractStructure`                                                                                                                        |
| **PHP: a parameter such as `...$args` is missing,** and so are the parameters of a constructor that declare a property.                                                                                                                                                                    | `PhpExtractor.extractStructure`                                                                                                                         |
| **PHP: `public $a, $b;` has only the property `a`.**                                                                                                                                                                                                                                       | `PhpExtractor.extractStructure`                                                                                                                         |
| **PHP: the calls `$x?->run()` and `\strlen("b")` are not in the call graph.**                                                                                                                                                                                                              | `PhpExtractor.extractCallGraph`                                                                                                                         |
| **Scala: `a + b` counts as a call of `b`.** Reported in [#793](https://github.com/KnowifyLab/Understand-Anything/pull/793).                                                                                                                                                                | `ScalaExtractor.extractCallGraph`                                                                                                                       |
| **JavaScript: a class has no properties.** The same class in a `.ts` file has them.                                                                                                                                                                                                        | `TypeScriptExtractor.extractStructure`                                                                                                                  |
| **TypeScript: `export const { a, b } = o;` exports one name, `{ a, b }`.**                                                                                                                                                                                                                 | `TypeScriptExtractor.extractStructure`                                                                                                                  |
| **Dart: `static const` and `static final` fields are missing.** Other static fields are found.                                                                                                                                                                                             | `DartExtractor.extractStructure`                                                                                                                        |
| **A group loses its name if the name starts with “Cluster”.** This happens to a group with one file. The label `Cluster management` becomes `a.ts`, but `Billing` stays.                                                                                                                   | `deriveContainers`                                                                                                                                      |
| **A name such as `constructor` gives a function in place of a value.** `normalizeComplexity("constructor")` returns a function. A function called `toString` gets a function as its summary, and a new file called `constructor` counts as changed.                                        | `normalizeComplexity`, `GraphBuilder.addFileWithAnalysis`, `GraphBuilder.addNonCodeFileWithAnalysis`, `validateGraph`, `analyzeChanges`                 |
| **The repair of the layout input leaves an edge without its node.** After it drops a node with an unknown parent, ELK fails and the layout has no nodes. Reported in [#456](https://github.com/KnowifyLab/Understand-Anything/pull/456).                                                   | `repairElkInput`, `applyElkLayout`                                                                                                                      |
| **Two connections become one if an ID contains `\|`.** The layers `x\|y` and `z` have the same key as `x` and `y\|z`. Reported in [#457](https://github.com/KnowifyLab/Understand-Anything/pull/457).                                                                                      | `aggregateLayerEdges`, `GraphBuilder.addImportEdge`                                                                                                     |
| **A language with the extension `.R` is never found.** The registry saves `.R` but looks for `.r`.                                                                                                                                                                                         | `LanguageRegistry.register`, `LanguageRegistry.getForFile`, `LanguageRegistry.getByExtension`                                                           |
| **Go: a function such as `Ärger` does not count as exported.** The check knows only the letters A to Z.                                                                                                                                                                                    | `GoExtractor.extractStructure`                                                                                                                          |

The last six need unusual inputs. Earlier reports in the original project cover 24 of the bugs, and the table links them. All outputs come from the original code.

### Two steps with the same name become one

**The contract.** `normalizeNodeId` brings the IDs from a language model into one form. A step has the ID `step:flow:file:step`. A comment says that the name of the flow stays, because two flows can have a step with the same name. The documentation also promises:

```text
Idempotent — correct IDs pass through unchanged.
```

This claim holds for files and classes. For steps, the generated inputs of VerifyScript find a counterexample.

**The error.** The function puts the path of the file where the name of the flow belongs:

```js
normalizeNodeId('step:checkout:src/a.ts:validate', { type: 'step', filePath: 'src/a.ts', name: 'validate' });
// 'step:src/a.ts:src/a.ts:validate'
```

The step `validate` of the flow `signup` gets the same ID. `normalizeBatchOutput` then keeps one of the two nodes and counts both IDs as fixed.

**The correct behavior.** Both IDs stay as they are, and the graph has two steps.

### An answer with a code fence is lost

**The contract.** `extractJson` finds the JSON in the answer of a language model. The answer can be plain JSON, or JSON in a code fence. A summary in the answer must come out as it went in. The contract can only promise a text without space around it.

**The error.** The function looks for the first code fence anywhere, also inside a text of the JSON:

````js
parseFileAnalysisResponse(
  JSON.stringify({
    fileSummary: 'Parses ``` fences ```',
    tags: ['t'],
    complexity: 'simple',
    functionSummaries: {},
    classSummaries: {},
  }),
);
// null
````

A file about Markdown therefore easily loses its whole analysis. The parsers for the summary of the project, the layers, the tour and the lessons have the same mistake.

**The correct behavior.** The answer is parsed, as it is without the backticks.

### Changed files have the wrong path

**The contract.** `getChangedFiles` returns the files of the project that changed, so that the graph can replace their nodes. `parseChangedFiles` reads the lines of `git diff` for it. The contract can only say that no name is empty, and not that the names are paths of the project.

**The error.** The project is the folder `pkg` of a repository. A commit adds `a.ts`, `café.ts` and the output of the tool to it, and `root.ts` to the folder above:

```js
getChangedFiles('/repo/pkg', commit);
// ['pkg/.ua/meta.json', 'pkg/a.ts', '"pkg/caf\\303\\251.ts"', 'root.ts']
```

None of these names is in the graph of `pkg`.

**The correct behavior.** `getGraphFreshness` in the same file gives `['a.ts', 'café.ts']`.

### Entities and repositories are not in the data layer

**The contract.** `detectLayers` finds the layer of a file from the names of its folders. The comment says that a plural matches too. The contract of [`isPatternSegment`](https://github.com/bhouston/Understand-Anything/blob/verifyscript-contracts/understand-anything-plugin/packages/core/src/analyzer/layer-detector.ts) needs a precondition for that:

```ts
/**
 * @requires pattern !== "" && !pattern.endsWith("y")
 * @ensures result === (segment === pattern || (segment.endsWith("s") && segment.slice(0, -1) === pattern))
 */
```

**The error.** The code adds an `s` for the plural. The patterns `entity` and `repository` have another plural, so `src/entities/user.ts` and `src/repositories/user.ts` are in the layer “Core”.

**The correct behavior.** Both are in the “Data Layer”, as `src/entity/user.ts`, `src/repository/user.ts` and `src/models/user.ts` are.

### The prompt for a lesson reverses an import

**The contract.** `buildLanguageLessonPrompt` lists the relationships of a node, with `->` for one that starts there and `<-` for one that ends there. The contract of [`relationshipLine`](https://github.com/bhouston/Understand-Anything/blob/verifyscript-contracts/understand-anything-plugin/packages/core/src/analyzer/language-lesson.ts) holds only if the node is the source of the edge:

```ts
/**
 * @requires edge.source === nodeId && edge.direction !== "bidirectional"
 * @ensures result === `  ${edge.direction === "forward" ? "->" : "<-"} ${edge.type} ${edge.target}`
 */
```

**The error.** The arrow follows the direction of the edge and not the side on which the node is. `A` imports `B`, and `B` imports `C`. The prompt for `B` says:

```text
  -> imports A
  -> imports C
```

**The correct behavior.** The first line is `<- imports A`.

## Suspected bugs

| Behavior                                                                                                                                                                                                                        | Why it is not confirmed                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Nested classes are missing for Java, C++ and Python. The extractors for C#, Kotlin, Swift and Scala find them.                                                                                                                  | Nothing says whether they belong in the result.                                                                                      |
| TypeScript interfaces, enums and types are missing from classes and exports ([#905](https://github.com/KnowifyLab/Understand-Anything/pull/905)), and so are PHP traits and enums, and methods such as `#hide()` in TypeScript. | A test expects that an interface is not in the result.                                                                               |
| `normalizeNodeId` changes `function:a.ts:f` to `func:a.ts:f`. `GraphBuilder` and the documentation of the graph use `function:`.                                                                                                | A test expects `func:`.                                                                                                              |
| The parser skips `build3: FLAGS := -g` in a Makefile.                                                                                                                                                                           | The parser deliberately ignores variable assignments. It is unclear whether it should list a target mentioned only in an assignment. |
| SQL statements with `CREATE TEMPORARY TABLE`, `CREATE MATERIALIZED VIEW` and `CREATE OR ALTER VIEW` are missing.                                                                                                                | The parser may read only the basic forms.                                                                                            |
| `autoFixGraph` changes the weight `"80%"` to 1.                                                                                                                                                                                 | A percentage is not a documented form.                                                                                               |
| `applyLLMLayers` gives the layers `API` and `Api` the same ID.                                                                                                                                                                  | A model hardly gives both names.                                                                                                     |
| The prompt for a tour shows an edge with the direction `backward` as `forward`.                                                                                                                                                 | The analysis writes edges forward.                                                                                                   |
| `parseFileKey` returns the key of the main file for the address of a branch in Figma.                                                                                                                                           | Reading the main file may be intended.                                                                                               |

## Why coverage stops here

Most functions here read a syntax tree. They get a node of the package `web-tree-sitter`, and VerifyScript cannot follow a method of a package that gives another object. Support for it would extend the coverage the most. After that come class methods with lists of records, which are the parsers, the search and the builder of the graph.

The table lists all 1,012 functions that are not verified. Many have more than one blocker, and the table counts them once.

| Limitation                                                                                                                                                                                                         | Functions | Example                     | Issue                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function, and callbacks. A callback is checked only as a part of the function around it                                                                                                   | 485       | `stripCycles`               | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                               |
| Functions that read the syntax tree of the package `web-tree-sitter`, mostly the extractors. They call methods that give another node, and read getters. The types of the package also name a type that is missing | 294       | `findChild`                 | [#2203](https://github.com/bhouston/verifyscript/issues/2203), [#3001](https://github.com/bhouston/verifyscript/issues/3001), [#2724](https://github.com/bhouston/verifyscript/issues/2724), [#3064](https://github.com/bhouston/verifyscript/issues/3064)                                                                |
| Class methods that read, keep or return records and lists of records                                                                                                                                               | 40        | `EnvParser.analyzeFile`     | [#2437](https://github.com/bhouston/verifyscript/issues/2437), [#2737](https://github.com/bhouston/verifyscript/issues/2737), [#2743](https://github.com/bhouston/verifyscript/issues/2743), [#3065](https://github.com/bhouston/verifyscript/issues/3065)                                                                |
| The file system, child processes and `node:path`                                                                                                                                                                   | 34        | `saveGraph`                 | [#1422](https://github.com/bhouston/verifyscript/issues/1422), [#2545](https://github.com/bhouston/verifyscript/issues/2545), [#2736](https://github.com/bhouston/verifyscript/issues/2736)                                                                                                                               |
| Async functions, which mostly return records                                                                                                                                                                       | 28        | `getGraphFreshness`         | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#2652](https://github.com/bhouston/verifyscript/issues/2652)                                                                                                                               |
| Maps and sets that hold lists or records, that are made from a list, or that a function changes or returns                                                                                                         | 27        | `mergeDesignGraph`          | [#2561](https://github.com/bhouston/verifyscript/issues/2561), [#2562](https://github.com/bhouston/verifyscript/issues/2562), [#2559](https://github.com/bhouston/verifyscript/issues/2559), [#2631](https://github.com/bhouston/verifyscript/issues/2631), [#2632](https://github.com/bhouston/verifyscript/issues/2632) |
| Other packages: `yaml`, `jsonc-parser`, `graphql`, `graphology` and `d3-force`. An error class of the project also counts here                                                                                     | 17        | `detectCommunities`         | On purpose, and [#2459](https://github.com/bhouston/verifyscript/issues/2459)                                                                                                                                                                                                                                             |
| Zod schemas, and classes whose types come from them                                                                                                                                                                | 16        | `validateGraph`             | [#2438](https://github.com/bhouston/verifyscript/issues/2438)                                                                                                                                                                                                                                                             |
| `JSON.parse`, values of the type `unknown`, and objects with any key                                                                                                                                               | 13        | `parseFileAnalysisResponse` | [#2807](https://github.com/bhouston/verifyscript/issues/2807), [#2460](https://github.com/bhouston/verifyscript/issues/2460), [#2645](https://github.com/bhouston/verifyscript/issues/2645), [#2620](https://github.com/bhouston/verifyscript/issues/2620)                                                                |
| Records inside optional records, and lists inside them                                                                                                                                                             | 13        | `buildChatContext`          | [#2666](https://github.com/bhouston/verifyscript/issues/2666), [#2576](https://github.com/bhouston/verifyscript/issues/2576)                                                                                                                                                                                              |
| Module constants: tables with lists, tables that other files can change, and regular expressions with the flag `g` or `y`                                                                                          | 11        | `matchFileToLayer`          | [#2553](https://github.com/bhouston/verifyscript/issues/2553), [#2622](https://github.com/bhouston/verifyscript/issues/2622), [#2786](https://github.com/bhouston/verifyscript/issues/2786)                                                                                                                               |
| Functions that call a function parameter which can change something, or that are written inside a call                                                                                                             | 10        | `startForceLayoutTask`      | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                               |
| Default values that are a new object, a list or a settings object                                                                                                                                                  | 7         | `classifyUpdate`            | [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2532](https://github.com/bhouston/verifyscript/issues/2532), [#2760](https://github.com/bhouston/verifyscript/issues/2760)                                                                                                                               |
| Built-in objects such as `Buffer`, and lists of the nodes of `@xyflow/react`                                                                                                                                       | 7         | `contentHash`               | [#2358](https://github.com/bhouston/verifyscript/issues/2358), [#2868](https://github.com/bhouston/verifyscript/issues/2868), [#3001](https://github.com/bhouston/verifyscript/issues/3001)                                                                                                                               |
| Texts read character by character or as lists of matches                                                                                                                                                           | 5         | `normalizeName`             | [String operations](../strings.md#visit-each-character)                                                                                                                                                                                                                                                                   |
| Types from another package of the same repository                                                                                                                                                                  | 5         | `buildOnboardingGuide`      | [#2204](https://github.com/bhouston/verifyscript/issues/2204)                                                                                                                                                                                                                                                             |

Other limitations made us rewrite code or drop a claim:

- An array callback cannot call most functions of the project ([#2419](https://github.com/bhouston/verifyscript/issues/2419), [#2576](https://github.com/bhouston/verifyscript/issues/2576)), so the contract of `buildLayerDetectionPrompt` says nothing about the list of files.
- A class with a parameter property is [refused on purpose](../unsupported.md#parameter-properties). `GraphIndex`, `GraphCache`, `QuerySession` and `FigmaApiSource` have one. Without it, their methods stop at a limitation of the table.

## Scope

The total covers three whole folders of `understand-anything-plugin`: `packages/core/src`, `packages/dashboard/src/utils` and `src`. We tried every function there. The components of the dashboard, `skills`, `scripts`, `hooks`, the packages `mcp` and `viewer`, and the tests were not studied.

The contracts cover the parsers for JSONC, Markdown, shell scripts, TOML, SQL, Makefiles, Dockerfiles and environment files, the names in the extractors, the IDs of nodes, the groups of files, the decision between a small and a full update, prompts, search scores and statistics of layers.

For example, [`lineNumber`](https://github.com/bhouston/Understand-Anything/blob/verifyscript-contracts/understand-anything-plugin/packages/core/src/jsonc.ts) locates a JSONC property by binary search. For a nonnegative integer offset and up to 2,147,483,647 strictly increasing line starts beginning at zero, the selected line starts at or before the offset. The next line, if there is one, starts after it. This bound on the line count keeps the midpoint calculation within 32 unsigned bits.

In Markdown, a link on the first line gets line number one, and every link gets a positive line number at most its offset plus one. For shell references, unquoted paths stay unchanged and stripping quotes removes exactly two characters. The solver cannot prove that the extracted text occurs inside the quotes ([#4142](https://github.com/bhouston/verifyscript/issues/4142)). Generated inputs check the actual paths.

In [the context formatter](https://github.com/bhouston/Understand-Anything/blob/verifyscript-contracts/understand-anything-plugin/src/context-format.ts), `estimateTokens` gives a nonnegative result and returns zero for empty input. These claims would also allow a constant zero. Generated tests check that nonempty input costs at least one token, that the estimate stays within the UTF-16 length and that ASCII and CJK weights round up correctly. The proof needs a tighter bound on the weighted sum in the loop ([#4253](https://github.com/bhouston/verifyscript/issues/4253)).

The two budget searches share an extracted `upperMidpoint` helper. For nonnegative safe integers with `low < high` and a safe sum, the midpoint advances past `low`, stays at or below `high` and splits the range into halves that differ by at most one. Both this proof and the estimate rely on the contract of `Math.ceil`. The calls from the searches are unchecked.

Of the 114 contracts, 25 allow only one result, and 3 of those repeat the body. Another 60 allow more than one result. The review leaves 29 undecided.

The study checks three TypeScript projects. Their file lists cover [the first group](https://github.com/bhouston/Understand-Anything/blob/verifyscript-contracts/verify.base.json), [the second group](https://github.com/bhouston/Understand-Anything/blob/verifyscript-contracts/verify.extra.json) and [the loops](https://github.com/bhouston/Understand-Anything/blob/verifyscript-contracts/verify.loops.json). Each check assumes that the code outside its project respects the declared types. Run `pnpm verify` for all three groups. Bare `vsc` checks only the first.

The branch rewrites some code so that VerifyScript can check it:

- Calculations inside larger functions, methods and callbacks are functions of their own, and the original functions call them. This adds 62 functions to the total.
- Loops with `push` replace some chains of `split`, `map` and `filter`, and positions in a text replace some shortened texts.
- The loop over file paths keeps the common prefix as a string. The directory prefix ends with an explicit slash when it contains a directory. The Markdown loop checks heading levels and line numbers separately. The solver gets 16 million resource units per query for this group ([#3834](https://github.com/bhouston/verifyscript/issues/3834)).
- The layer prompt names the [filtered list](https://github.com/bhouston/verifyscript/issues/3119) before mapping it. The layer parser reads the description into a local variable before checking its type. The graph freshness check uses a [string-keyed dictionary](https://github.com/bhouston/verifyscript/issues/4147) for its local results.
- Some constant lists are frozen, and some values that can be missing have a default.

All 1,398 tests in the core package pass. After building the core package and the plugin, we ran the root suite with Corepack on the path. It passed 1,468 tests and skipped 15. The core package declares its own development dependency on `@verifyscript/core` so that it can also build outside the workspace.

[Generated inputs](https://github.com/bhouston/Understand-Anything/blob/verifyscript-contracts/verifyscript.test.mjs) check 43 properties and reproduce six failures across five parser bugs. These samples do not count as proofs.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258158011) verified 112 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 85 core proofs conditional. The trial predates the token estimator and the extracted midpoint helper. The three final groups verify all 114 functions in the study. See [how to interpret these checks](index.md#comparing-check-settings).
