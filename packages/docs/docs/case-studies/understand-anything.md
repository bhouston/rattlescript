---
title: Formal Verification of Understand-Anything
sidebar_label: Understand-Anything
---

# Formal Verification of Understand-Anything

[Understand-Anything](https://github.com/KnowifyLab/Understand-Anything) turns a codebase into a graph of its files, functions and concepts, and shows it in a dashboard. We used VerifyScript to formally check contracts on **114 functions and methods** and found **56 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/Understand-Anything.git
cd Understand-Anything
pnpm install --ignore-scripts --frozen-lockfile
pnpm verify
```

## Example contract

[`overlap`](https://github.com/bhouston/Understand-Anything/blob/verifyscript-case-study/understand-anything-plugin/packages/core/src/containers.ts) says how much two groups of files have in common. The code uses it to find the group that a name from the language model belongs to. The contract says that the result is always a share from 0 to 1, although the function divides, and that groups without a common file have the share 0.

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

**The contract.** `detectLayers` finds the layer of a file from the names of its folders. The comment says that a plural matches too. The contract of [`isPatternSegment`](https://github.com/bhouston/Understand-Anything/blob/verifyscript-case-study/understand-anything-plugin/packages/core/src/analyzer/layer-detector.ts) needs a precondition for that:

```ts
/**
 * @requires pattern !== "" && !pattern.endsWith("y")
 * @ensures result === (segment === pattern || (segment.endsWith("s") && segment.slice(0, -1) === pattern))
 */
```

**The error.** The code adds an `s` for the plural. The patterns `entity` and `repository` have another plural, so `src/entities/user.ts` and `src/repositories/user.ts` are in the layer “Core”.

**The correct behavior.** Both are in the “Data Layer”, as `src/entity/user.ts`, `src/repository/user.ts` and `src/models/user.ts` are.

### The prompt for a lesson reverses an import

**The contract.** `buildLanguageLessonPrompt` lists the relationships of a node, with `->` for one that starts there and `<-` for one that ends there. The contract of [`relationshipLine`](https://github.com/bhouston/Understand-Anything/blob/verifyscript-case-study/understand-anything-plugin/packages/core/src/analyzer/language-lesson.ts) holds only if the node is the source of the edge:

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

The study covers `packages/core/src`, `packages/dashboard/src/utils` and `src` inside `understand-anything-plugin`. Each TypeScript check assumes that code outside its project respects the declared types. Parser helpers operate on part of a syntax tree. They leave the rest of the `web-tree-sitter` traversal unchecked.

`stripCycles` uses nested functions ([#491](https://github.com/bhouston/verifyscript/issues/491)), and `parseFileAnalysisResponse` reads properties after narrowing an unknown JSON value ([#2460](https://github.com/bhouston/verifyscript/issues/2460)). The proof for the token estimate leaves its weighted upper bound open ([#4253](https://github.com/bhouston/verifyscript/issues/4253)). The shell parser also needs a bound on a string slice after removing quotes ([#4142](https://github.com/bhouston/verifyscript/issues/4142)).
