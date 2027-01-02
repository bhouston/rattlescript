import { planModules, checkBatches, type Plan } from './modular.js';
import { parallelGroups } from './proof-workers.js';
import { validQueryLimit } from './verified-es.js';
import type { ClauseInventory } from './clause-coverage.js';
import {
  withLoopLines,
  type ProofTape,
  type ProofPass,
  type ProofGoal,
  type Review,
  type ContractSummary,
  dependencies,
  elementSort,
  isArray,
  isCollection,
  isGeneric,
  mayThrow,
  solve,
  sortParts,
  declaredName,
  displayName,
  statements as allStatements,
  type Diagnostic,
  type Fn,
  type Location,
  type Param,
  type ProofDiagnostic,
  type Shape,
} from '@verifyscript/ir';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { hasContractTag, trustedBodies } from './contract-expression.js';
import { declarationIndex, collectAssumptions, numericAssumptions, type Assumptions } from './assumptions.js';
import { aliasProblem, workspaceExport, workspaceSettings } from './project.js';
import { libraryImports, type LibraryImports } from './library-imports.js';
import {
  assetDeclaration,
  declarationFile,
  implementationFile,
  javascriptFile,
  relativePath,
  sourceOfMethod,
  typescriptFile,
  urlPaths,
  urlScripts,
} from './extensions.js';
import { contracted, createsFunction, lower, uncheckedUses } from './frontend.js';
import { numberWarnings } from './number-warnings.js';
import { sourceProgram } from './class-types.js';
import { declaredFunction, type CheckedSignature } from './lowering.js';
import {
  diagnostic,
  loadProgram,
  type ClassInputs,
  type ClassProjection,
  type LinkedFunctions,
  type LoadedProgram,
} from './load-program.js';
import type { Parsed } from './syntax.js';
import { ignoredTags, inClause, inReplacedParam } from './jsdoc.js';
import { entryOnly, strayEntryValues } from './entry-value.js';
import { guardExports, guardName } from './guards.js';
import { Inexpressible } from './contract-docs.js';
import { emit, emitSources } from './emit.js';
import { methodPlan, methodReplay } from './method-replay.js';
import { regressionCase, replayPath, replayPlan } from './regression.js';
import { classInvariants, contractClass, isStaticMember } from './methods.js';
import { packageObject } from './lower-objects.js';
import { packageName } from './schema-parts.js';
import { schemaNames } from './schemas.js';
import { taggedShape } from './tagged-unions.js';
import {
  getterCaller,
  classCaller,
  instanceCaller,
  scalarClassCaller,
  classesAsJavaScript,
  sourceClasses,
  keptClasses,
  type ImportClass,
} from './ts-classes.js';
import { declaresType, importsHelper, leaveCallers, wordsOf } from './isolated.js';
import {
  acceptedErrors,
  fileSuppression,
  suppresses,
  uncheckedFile,
  visibleErrors,
  wrongTypes,
  type Distrust,
  type Untrusted,
} from './untrusted.js';
import { strictStores } from './strict-stores.js';
import { checkSettings, type Settings } from './settings.js';
import { indirectStores, outsideStores } from './outside-stores.js';
import { namedWrites } from './module-writes.js';
import { mayDerive, unrelatedObjects, type Overrider } from './patches.js';
import { browserArguments, browserObjects, otherMaps, seenAs, wrongStores, type BuiltinWrite } from './wrong-stores.js';
import { namesOf } from './scopes.js';
import { boundArrow, functionNames, loadsNothing, moduleSpecifier } from './module-scope.js';
import { shownName } from './object-methods.js';
import { findJsx, location, type FrontendDiagnostic } from './unsupported.js';
import type { CompileOptions, CompileReport, Evidence, Options, Output } from './verify.js';

/** Extra results that an entry point asks for. {@link analyze} adds to the lists that are present. */
interface Collectors {
  moduleNames?: Plan['names'];
  /** Source forms of inferred loop clauses. The suggester checks them again as explicit annotations. */
  loops?: (at: Location, name: string, invariant?: string, decreases?: string) => void;
  /** Verified top-level functions in their checked representation, for proof export. */
  verifiedFunctions?: Fn[];
  clauses?: ClauseInventory;
  tape?: ProofTape;
  pass?: ProofPass;
  review?: Review;
  assumptions?: Assumptions[];
  evidence?: Evidence[];
  replay?: Map<Diagnostic, ReturnType<typeof replayPlan>>;
  tests?: { file: string; cases: string[]; reasons: SkipReason[] };
}
type SkipReason = { diagnostic: number; reason: string };

// Rejected groups check class methods separately. In skipped project files
// the class pass never runs, so count their concrete methods here too.
function countFunctions(source: ts.SourceFile, includeMethods: boolean): number {
  let count = 0;
  for (const node of source.statements) {
    if (ts.isFunctionDeclaration(node) && node.body) count++;
    else if (ts.isVariableStatement(node)) {
      for (const { initializer } of node.declarationList.declarations) if (createsFunction(initializer)) count++;
    } else if (ts.isExportAssignment(node) && createsFunction(node.expression)) {
      count++;
    } else if (includeMethods && ts.isClassDeclaration(node)) {
      for (const member of node.members)
        if ((ts.isMethodDeclaration(member) || ts.isAccessor(member)) && member.body) count++;
    }
  }
  return count;
}

// TypeScript lists every module specifier that it resolves, including import types and JSDoc.
const moduleNames = (source: ts.SourceFile | undefined) =>
  (source as { imports?: ts.StringLiteralLike[] } | undefined)?.imports ?? [];

// Group roots sharing a relative dependency. Every implementation in the
// group is checked exactly once, including imports omitted from the CLI.
// A type import loads nothing, so the files behind it are only read for their types.
function connectedFiles(
  program: ts.Program,
  files: string[],
  aliased: (target: ts.SourceFile) => boolean,
  { verbatimModuleSyntax: verbatim = false, allowImportingTsExtensions: direct = false }: ts.CompilerOptions,
  /** The files with proofs that the methods of a file need. A projection has no imports. */
  proofs: (file: string) => readonly string[] = () => [],
  sourceOf: (file: string) => ts.SourceFile | undefined = (file) => program.getSourceFile(file),
): { groups: string[][]; types: string[]; loaded: (group: string[], later?: boolean) => string[] } {
  const checker = program.getTypeChecker();
  const edges = new Map<string, Set<string>>();
  const types = new Set<string>();
  function* imports(file: string) {
    const source = sourceOf(file);
    const written = [
      ...(source?.statements ?? []),
      // `@import` tags, and types such as `import('./b.js').T`. TypeScript lists every specifier that it resolves.
      ...moduleNames(source)
        .map(({ parent }) => parent)
        .filter((node) => ts.isJSDocImportTag(node) || ts.isLiteralTypeNode(node)),
    ];
    for (const node of written) {
      const specifier = moduleSpecifier(node);
      const target = specifier && checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
      if (!target || (!relativePath(specifier.text) && !aliased(target))) continue;
      // It describes a file that is not code, which `checkModule` tests.
      if (assetDeclaration(target.fileName) || target.flags & ts.NodeFlags.JsonFile) continue;
      yield {
        dependency: resolve(target.fileName),
        typesOnly: loadsNothing(node, verbatim),
        // Node.js runs `import { type T } from './b.ts'` as an import of nothing, which still runs the file.
        erased: loadsNothing(node, direct || typescriptFile.test(specifier.text) || verbatim),
      };
    }
  }
  /** The scripts that imports such as `./c.js?x` load. TypeScript does not find them, so they are no part of a group. */
  const urlImports = (file: string) =>
    (sourceOf(file)?.statements ?? []).flatMap((node) => {
      const name = moduleSpecifier(node)?.text;
      if (!name || loadsNothing(node, direct || verbatim || urlPaths(name).some((path) => typescriptFile.test(path))))
        return [];
      return urlScripts(name, file, program.getCompilerOptions()).filter((path) => program.getSourceFile(path));
    });
  const loads = (file: string, values = false) => [
    ...[...imports(file)].flatMap(({ dependency, typesOnly, erased }) =>
      (values ? typesOnly : erased) ? [] : dependency,
    ),
    ...urlImports(file),
  ];
  /** These files with all that they load. */
  function running(files: string[], later = false) {
    const all = new Set(files);
    for (const file of all)
      for (const dependency of [...loads(file), ...(later ? dynamicImports(file) : [])]) all.add(dependency);
    return all;
  }
  function visit(givenFile: string) {
    let file = givenFile;
    file = resolve(file);
    if (edges.has(file)) return;
    const links = new Set<string>();
    edges.set(file, links);
    for (const { dependency, typesOnly } of imports(file)) {
      if (typesOnly) {
        types.add(dependency);
        continue;
      }
      links.add(dependency);
      visit(dependency);
      edges.get(dependency)!.add(file);
    }
  }
  for (const file of files) visit(file);
  for (const [file, links] of edges)
    for (const other of proofs(file)) if (edges.get(other)?.add(file)) links.add(other);
  // A file that runs and needs no check also connects others. An import that names only types passes no value, so it does
  // not connect two files, but what it runs does.
  const checked = new Set(edges.keys());
  for (const file of running([...checked]))
    for (const other of loads(file, true)) {
      edges.set(file, (edges.get(file) ?? new Set()).add(other));
      edges.set(other, (edges.get(other) ?? new Set()).add(file));
    }
  // The types of these files can name types of others.
  for (const file of types) for (const { dependency } of imports(file)) types.add(dependency);
  const components: string[][] = [];
  const componentOf = new Map<string, Set<string>>();
  for (const root of edges.keys()) {
    const component = new Set([root]);
    for (const file of component) {
      for (const link of edges.get(file)!) component.add(link);
      edges.delete(file);
    }
    const group = [...component].filter((file) => checked.has(file));
    for (const file of group) componentOf.set(file, component);
    if (group.length) components.push(group);
  }
  /** The files that `import('./b.js')` can load. */
  const dynamicImports = (file: string) =>
    moduleNames(sourceOf(file)).flatMap((name) => {
      const target =
        ts.isCallExpression(name.parent) && checker.getSymbolAtLocation(name)?.declarations?.find(ts.isSourceFile);
      return target && (relativePath(name.text) || aliased(target)) ? [resolve(target.fileName)] : [];
    });
  // The files that run with a group and are not part of it. Set `later` to add those that a dynamic import can load.
  const loaded = (group: string[], later = false) => {
    const own = new Set(group);
    const connected = new Set(group.map((file) => componentOf.get(file) ?? []));
    return [...running([...own, ...[...connected].flatMap((files) => [...files])], later)].filter(
      (file) => !own.has(file),
    );
  };
  return { groups: components, types: [...types], loaded };
}

function contractSummary(signature: CheckedSignature, parsed: Parsed | undefined, name: string): ContractSummary {
  const { fn, returnsVoid } = signature;
  const loc = parsed?.original({ ...fn.loc, message: '' }) ?? fn.loc;
  const explicit = fn.ensures.filter((post) => !post.refinement);
  const tags = parsed?.isolatedTags?.get(fn.name);
  // A construction check guarantees the class invariants.
  const guarantees = tags?.filter((t) => t.tagName.text === 'ensures' || t.tagName.text === 'invariant');
  return {
    file: loc.file,
    line: loc.line,
    column: loc.column,
    name,
    ...numericAssumptions(signature.policy),
    preconditions: tags?.filter((t) => t.tagName.text === 'requires').length ?? signature.preconditions,
    postconditions: guarantees?.length ?? explicit.length,
    trivialPostconditions: guarantees
      ? guarantees.filter((t) =>
          /^\s*(?:[\w$]+\s*:\s*)?(?:\(\s*)*true(?:\s*\))*\s*;?\s*$/.test(ts.getTextOfJSDocComment(t.comment) ?? ''),
        ).length
      : explicit.filter((post) => post.expr.kind === 'literal' && post.expr.value === true).length,
    returnRefinements: fn.ensures.length - explicit.length,
    safetyChecksPassed: true,
    requiresPostcondition: !fn.spec && !fn.lemma && !returnsVoid,
  };
}

const isImplementation = (program: ts.Program) => (source: ts.SourceFile) =>
  !source.isDeclarationFile &&
  !program.isSourceFileFromExternalLibrary(source) &&
  !/[\\/]annotations\.ts$/.test(source.fileName);

// Both codes mean that a name is not defined.
const undefinedName = ({ code }: ts.Diagnostic) => code === 2304 || code === 2552;
// The same for a name that TypeScript knows from Node.js, a later ECMAScript version or the DOM.
const libraryName = ({ code }: ts.Diagnostic) => [2580, 2583, 2584, 2591].includes(code);
// A generic type without type arguments, such as `{Promise}`, or an unknown namespace.
const incompleteType = ({ code }: ts.Diagnostic) => [2314, 2707, 2503].includes(code);
// Errors about one type name. TypeScript repeats them at each use, so none of them can stand for an error elsewhere.
const typeName = (error: ts.Diagnostic) => incompleteType(error) || undefinedName(error) || libraryName(error);
const errorText = ({ file, start, length }: ts.Diagnostic) => file?.text.slice(start!, start! + length!) ?? '';

const inClass = (node: ts.Node, offset: number): boolean =>
  ts.isClassLike(node) ||
  !!ts.forEachChild(node, (child) => child.pos <= offset && offset < child.end && inClass(child, offset));
// `{Array}` in a comment of a .js file. TypeScript reads it as `any[]`, and reports it only if `noImplicitAny` is on.
// The methods of a class cannot use such an array.
const bareArray = (source: ts.SourceFile, error: ts.Diagnostic) =>
  error.code === 2314 &&
  errorText(error) === 'Array' &&
  javascriptFile.test(source.fileName) &&
  !inClass(source, error.start!);

// Convert a type error, with a hint for a declaration that an isolated check leaves out.
function typeError(error: ts.Diagnostic, parsed?: Parsed): Diagnostic {
  const found = diagnostic(error);
  const name = errorText(error);
  if (error.code === 2367 && /[^!=][!=]=[^=]/.test(name))
    found.message += ' If the types differ, convert one value first and use === or !==';
  if (undefinedName(error) && parsed?.imported?.has(name))
    found.message = `${name} is imported, and isolated functions cannot use imports. Try checking this file without --isolated`;
  else if (undefinedName(error) && error.file && parsed?.isolatedTags?.get(name)?.length === 0) {
    const use = namesOf(error.file)
      .get(name)
      ?.find((id) => id.getStart() === error.start);
    if (use && ts.isCallExpression(use.parent) && use.parent.expression === use)
      found.message = `${name} has no contract. Add a contract to ${name} or check this file without --isolated`;
  }
  return found;
}

/**
 * The statements of a projection that a type error belongs to, or undefined if it counts for the whole file. Nothing but
 * a caller can depend on a function. A type that a comment declares belongs to each function that names it, also through
 * another such type, and to the one that the same comment describes.
 */
function ownersOf(source: ts.SourceFile, position: number): ts.Statement[] | undefined {
  const removable = (s: ts.Statement) => ts.isFunctionDeclaration(s) || importsHelper(s) || !!boundArrow(s);
  const docsOf = (node: ts.Node) => node.getChildren(source).filter(ts.isJSDoc);
  const typeNames = ({ tags }: ts.JSDoc) => tags?.filter(declaresType).map((tag) => tag.name?.getText()) ?? [];
  const found = source.statements.find((s) => s.pos <= position && position < s.end);
  const docs = [...source.statements, source.endOfFileToken].flatMap(docsOf).filter((doc) => typeNames(doc).length);
  const wrong = docs.find((doc) => doc.pos <= position && position < doc.end);
  if (!wrong)
    return found && removable(found) && position >= (docsOf(found).at(-1) ?? found).getStart() ? [found] : undefined;
  // A type without a name takes that of the code after it.
  if (docs.some((doc) => typeNames(doc).includes(undefined))) return;
  const reached = new Set([wrong]);
  // A set also visits what the loop adds.
  for (const { tags } of reached)
    for (const doc of docs)
      if (tags!.some((tag) => declaresType(tag) && wordsOf(doc.getText()).has(tag.name!.getText()))) reached.add(doc);
  const names = [...reached].flatMap(typeNames);
  const owners = source.statements.filter((s) => {
    const own = docsOf(s);
    const described = own.at(-1);
    const texts = own.filter((doc) => doc === described || !typeNames(doc).length).map((doc) => doc.getText());
    const words = wordsOf([...texts, s.getText()].join(' '));
    return (described && reached.has(described)) || names.some((name) => words.has(name!));
  });
  return owners.every(removable) ? owners : undefined;
}

// Errors that stop JavaScript from loading the file, such as `await` in an ordinary function or a second `let x`.
const stopsLoading = ({ code }: ts.Diagnostic) =>
  code < 2000 || [2300, 2335, 2337, 2357, 2364, 2451, 2660, 18016].includes(code);

// A module can test for a host global before loading its adapter. A missing name
// under typeof gives 'undefined'. Reading the global itself still needs its types.
function hostTest(source: ts.SourceFile, error: ts.Diagnostic) {
  if (!javascriptFile.test(source.fileName) || !libraryName(error)) return false;
  const id = namesOf(source)
    .get(errorText(error))
    ?.find((id) => id.getStart() === error.start);
  if (!id || !ts.isTypeOfExpression(id.parent)) return false;
  const test = id.parent.parent;
  if (
    !ts.isBinaryExpression(test) ||
    test.left !== id.parent ||
    ![ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(
      test.operatorToken.kind,
    ) ||
    !ts.isStringLiteral(test.right) ||
    test.right.text !== 'undefined'
  )
    return false;
  const declaration = test.parent;
  return (
    ts.isVariableDeclaration(declaration) &&
    declaration.initializer === test &&
    ts.isVariableDeclarationList(declaration.parent) &&
    !!(declaration.parent.flags & ts.NodeFlags.Const) &&
    ts.isSourceFile(declaration.parent.parent.parent)
  );
}

// JavaScript subtracts a comparison as 0 or 1. Leave other arithmetic errors to TypeScript.
function subtractsComparison(source: ts.SourceFile, { code, start }: ts.Diagnostic) {
  if ((code !== 2362 && code !== 2363) || start === undefined || !javascriptFile.test(source.fileName)) return false;
  function visit(node: ts.Node): boolean {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.MinusToken) {
      let side = code === 2362 ? node.left : node.right;
      if (side.getStart(source) === start) {
        while (ts.isParenthesizedExpression(side)) side = side.expression;
        if (ts.isBinaryExpression(side) && /^(?:[<>]=?|[!=]==)$/.test(side.operatorToken.getText())) return true;
      }
    }
    return !!ts.forEachChild(node, (child) => child.pos <= start! && start! < child.end && visit(child));
  }
  return visit(source);
}

function typeErrors(program: ts.Program, source: ts.SourceFile) {
  return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)].filter(
    (error) =>
      !(error.code === 8013 && inClause(source, error.start!)) &&
      !bareArray(source, error) &&
      !hostTest(source, error) &&
      !subtractsComparison(source, error) &&
      !(typeName(error) && inReplacedParam(source, error.start!)),
  );
}

// Errors for a declaration whose type is `any` because nobody wrote one. TypeScript gives it the same type without strict
// mode. Codes for other uses, as a missing key or an untyped package, are not here.
const untyped = new Set([
  7005, 7006, 7008, 7010, 7011, 7013, 7018, 7019, 7020, 7022, 7023, 7024, 7031, 7032, 7033, 7034, 7051,
]);

// A required parameter after an optional one, and a `@param` whose name no parameter has. JavaScript runs such code.
const onlyTypes = new Set([1016, 8024]);

// With `contractsOnly`, a type error only matters to a proof that depends on the code with the error. `untrustedStatements`
// finds those proofs, as it does for an error that a comment hides.
function acceptErrors(program: ts.Program, files: string[]) {
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source || source.isDeclarationFile) continue;
    const errors = typeErrors(program, source);
    // TypeScript syntax in a JavaScript file has codes of its own, and stops the file from loading too. An error outside
    // of every statement, as in a reference comment, can matter to all of them.
    const matters = (error: ts.Diagnostic) =>
      (!onlyTypes.has(error.code) && (stopsLoading(error) || Math.floor(error.code / 1000) === 8)) ||
      !source.statements.some((s) => s.getStart(source, true) <= error.start! && error.start! < s.end);
    if (!errors.length || errors.some(matters)) continue;
    acceptedErrors.set(
      source,
      errors.map((error) => ({ start: error.start!, code: error.code, problem: typeError(error) })),
    );
  }
}

// A name or a module that TypeScript cannot find. Its value has the type `any`, as if the code had written that.
const missing = new Set([2304, 2307, 2580, 2582, 2583, 2584, 2591, 2592, 2593, 2792]);

// A wrong value can also come from a file that is not checked, or that the check rejects for its type errors.
function followErrors(program: ts.Program, own: () => ts.TypeChecker) {
  const checker = own();
  for (const source of program.getSourceFiles().filter(isImplementation(program))) {
    // A later run can reuse the file.
    visibleErrors.delete(source);
    // `@ts-nocheck` hides each error.
    if (uncheckedFile(source) >= 0) continue;
    const errors = wrongTypes(source, checker).filter(({ code }) => !missing.has(code));
    if (errors.length) visibleErrors.set(source, { errors, problem: typeError });
  }
}

// Type check the files of one group. A file with a problem is left out of `sources`, but a projection only loses the
// functions in `untrusted`.
function checkTypes(
  group: string[],
  {
    program,
    checker,
    options,
    host,
    native,
    virtual,
    annotationErrors,
    parsedSource,
    unmodeled: rejected,
    files: named,
    methodFiles,
  }: LoadedProgram,
  verbatim: boolean,
  projected: boolean,
) {
  const implementation = isImplementation(program);
  const diagnostics: Diagnostic[] = [];
  const sources: ts.SourceFile[] = [];
  const unmodeled = new Set<string>(rejected);
  const untrusted = new Map<ts.Node, Distrust>();
  for (const file of group) {
    // Empty projections only supply method names and proof dependencies. The
    // ordinary source of the same name must not be checked or lowered again.
    const projectedFile = methodFiles?.get(file);
    if (projectedFile) {
      sources.push(projectedFile);
      continue;
    }
    const source = program.getSourceFile(file);
    const reject = (message: string) => diagnostics.push({ file, line: 1, column: 1, message });
    if (!source || (!virtual(file) && !ts.sys.fileExists(file))) {
      reject(
        ts.sys.directoryExists(file)
          ? `This is a directory. Pass files instead, for example ${join(relative(process.cwd(), file), '*.js')}`
          : 'Cannot read input file',
      );
      continue;
    }
    if (!implementationFile(file) || source.isDeclarationFile) {
      reject('Expected a TypeScript or JavaScript implementation file');
      continue;
    }
    const before = diagnostics.length;
    if (uncheckedFile(source) >= 0) diagnostics.push(fileSuppression(source));
    const importProblems = source.statements.flatMap((node) => {
      const specifier = moduleSpecifier(node);
      if (!specifier) return [];
      const target = checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
      if (!target) return [];
      const workspace =
        implementation(target) && !relativePath(specifier.text) && workspaceExport(specifier, target.fileName, host);
      if (!workspace && loadsNothing(node, verbatim)) return [];
      let message: string | undefined;
      if (workspace) {
        let reason = workspaceSettings(workspace, target.fileName, options);
        if (!reason) {
          const error = typeErrors(program, target).at(0);
          if (error) {
            const problem = typeError(error, parsedSource(target.fileName));
            reason = `Line ${problem.line}. ${problem.message}`;
          } else if (suppresses(target)) reason = 'A type error may be suppressed';
        }
        if (reason) message = `Cannot check ${node.getText()} from ${workspace} (${target.fileName}). ${reason}`;
      }
      if (target.flags & ts.NodeFlags.JsonFile) {
        // TypeScript also accepts JSON with comments or trailing commas and recovers from syntax errors.
        // A data import must load before any function in the module can run.
        try {
          JSON.parse(target.text);
        } catch {
          message = `Cannot import '${specifier.text}' because it is not valid JSON`;
        }
      }
      if (!message && !relativePath(specifier.text) && implementation(target)) {
        message = aliasProblem(specifier, source, target.fileName, options, host);
      }
      if (!message) return [];
      const { line, character } = source.getLineAndCharacterOfPosition(specifier.getStart());
      return [{ file, line: line + 1, column: character + 1, message }];
    });
    diagnostics.push(...importProblems);
    if (native.has(file)) {
      const vts = file.slice(0, -3);
      const text = ts.sys.readFile(vts) ?? '';
      const tag = /@(?:requires|ensures|decreases|invariant|assert|trusted)\b/;
      const ignored = [...text.matchAll(/\/\*\*[\s\S]*?\*\//g)].find((m) => tag.test(m[0]));
      if (ignored) {
        const before = text.slice(0, ignored.index + ignored[0].search(tag));
        const trusted = ignored[0].match(tag)![0] === '@trusted';
        diagnostics.push({
          file: vts,
          line: before.split('\n').length,
          column: before.length - before.lastIndexOf('\n'),
          message: trusted
            ? '@trusted is unsupported in .vts files. Move the function to a .ts or .js file'
            : 'JSDoc contract tags are not checked in .vts files. Write requires, ensures and decreases clauses before the body',
        });
      }
      for (const dropped of ignoredTags(source)) {
        const { line, character } = source.getLineAndCharacterOfPosition(dropped.offset);
        diagnostics.push({ file, line: line + 1, column: character + 1, message: dropped.message });
      }
    }
    const rejection = annotationErrors.get(file);
    if (rejection) {
      const { others, ...first } = rejection;
      diagnostics.push(...(others ? [first, ...others] : [rejection]));
    }
    for (const use of strayEntryValues(source, checker)) diagnostics.push({ ...location(use), message: entryOnly });
    if (!parsedSource(file)?.invalidContracts && acceptedErrors.has(source) && diagnostics.length === before) {
      sources.push(source);
      continue;
    }
    // Nobody asked to check a file that only an import names. Its code without types counts as if it said `any`.
    const errors = typeErrors(program, source).filter(
      ({ code }) => projected || named.includes(file) || !untyped.has(code),
    );
    const owners = errors.map((error) => (projected ? ownersOf(source, error.start!) : undefined));
    // The projection of the other file has no such function, and says why. Only the functions that call it need it.
    const missing = (i: number) => !!owners[i]?.some(importsHelper);
    const contained = diagnostics.length === before && !errors.some(stopsLoading) && owners.every((owner) => !!owner);
    // The copy of an object method repeats the errors of the original.
    const reported = new Set<string>();
    for (const [i, error] of errors.entries()) {
      const problem = typeError(error, parsedSource(file));
      const key = diagnosticKey(parsedSource(file)?.original(problem) ?? problem);
      if ((!contained || !missing(i)) && !reported.has(key)) diagnostics.push(problem);
      reported.add(key);
      if (contained) for (const owner of owners[i]!) if (!untrusted.has(owner)) untrusted.set(owner, () => problem);
      // A pack can declare a type that the libraries of this program lack.
      if (undefinedName(error) || libraryName(error)) unmodeled.add(errorText(error));
    }
    for (const invalid of parsedSource(file)?.invalidContracts ?? []) {
      diagnostics.push(invalid.problem);
      for (const statement of source.statements) {
        const name = ts.isFunctionDeclaration(statement) ? statement.name?.text : boundArrow(statement)?.name.text;
        if (name && (name === invalid.name || name === invalid.other)) untrusted.set(statement, () => invalid.problem);
      }
    }
    if (!contained) continue;
    sources.push(source);
    if (!untrusted.size) continue;
    leaveCallers(
      source.statements,
      (statement) => untrusted.has(statement),
      (statement, { node, message }) => untrusted.set(statement, () => ({ ...location(node), message })),
    );
  }
  return { sources, diagnostics, unmodeled, untrusted };
}

interface GroupResult {
  files: string[];
  /** Every problem, in order. Those in `failures` come from the solver. */
  diagnostics: ProofDiagnostic[];
  failures: ProofDiagnostic[];
  unchecked: number;
  withoutContract: number;
  uncheckedCalls: (Location & { name: string })[];
  preconditionTargets?: ReadonlySet<ts.Node>;
  /** Lowered functions, empty if the group was rejected before solving. */
  functions: Fn[];
  signatures: Map<string, CheckedSignature>;
  /** Names of the verified functions in `signatures`. */
  verified: string[];
  /** Names of the functions with `@trusted`, in the same way. */
  trusted: string[];
  /** Names of the functions that may throw. */
  throws: ReadonlySet<string>;
  /** Library types that the rejected code uses. */
  unmodeled: Set<string>;
  /** Files with classes whose methods other code may replace. */
  patchedClasses: string[];
  /** Why a file that no import connects can replace a method, by its `memberPlace`. */
  replacedMembers: ReadonlyMap<string, string>;
  /** The classes in other files that override a member, by its `memberPlace`. */
  overriders: ReadonlyMap<string, readonly Overrider[]>;
  /** The writes to a member of an object that can be a built-in one. */
  builtinWrites: BuiltinWrite[];
  /** The members of built-ins that other code may replace, with whether it can replace an accessor. */
  replacedNames: ReadonlyMap<string, boolean>;
  /** Successful queries by function, if requested. */
  goals?: Map<string, ProofGoal[]>;
}

/** Whether a function of the project has `@trusted`. The contract of a package names the package. */
const ownTrusted = (signature: CheckedSignature | undefined) =>
  !!signature?.trusted && signature.trusted.package === undefined;

// A problem that no single function owns stops a whole group. Each function with a contract in it gets a message with that
// problem, unless it has one of its own.
function stoppedFunctions(
  files: string[],
  stop: Diagnostic | undefined,
  diagnostics: readonly Diagnostic[],
  { program, checker, rejectedSources, parsedSource }: LoadedProgram,
): Diagnostic[] {
  if (!stop) return [];
  const original = (d: Diagnostic) => parsedSource(d.file)?.original(d) ?? d;
  const cause = original(stop);
  return files.flatMap((file) => {
    const rejected = rejectedSources.get(file);
    const source = rejected ?? program.getSourceFile(file);
    if (!source) return [];
    return source.statements.flatMap((node) => {
      const name = ts.isFunctionDeclaration(node) ? node.body && node.name : boundArrow(node)?.name;
      if (!name || !(hasContractTag(node) || (!rejected && contracted(node, checker)))) return [];
      const at = { ...location(name), file };
      const [first, last] = [node.getStart(source, true), node.end].map(
        (position) => source.getLineAndCharacterOfPosition(position).line + 1,
      );
      const own = (d: FrontendDiagnostic) =>
        (d.file === file && first! <= d.line && d.line <= last!) || d.subject === name.getText(source);
      if (diagnostics.some(own)) return [];
      const place = `${basename(cause.file)}:${cause.line}`;
      const message = `${shownName(name.getText(source))} is not checked. A problem in ${place} stops the check of all files that imports connect to it. ${cause.message}`;
      // checkProgram maps every diagnostic in the group back to the original source.
      return [{ ...at, message }];
    });
  });
}

/** Whether an expression can have an object of a class as its value. */
type MayBe = (object: ts.Expression, cls: ts.ClassDeclaration) => boolean;

type ContractHelper = (file: string, name: string) => CheckedSignature | undefined;

// Type check, lower and solve one group of connected modules.
async function checkGroup(
  files: string[],
  others: ts.SourceFile[],
  /** The files of other groups and those that are not checked. */
  elsewhere: ReadonlySet<ts.SourceFile>,
  /** The bodies with `@trusted` in them that another group lists. */
  trustedElsewhere: ts.Node[],
  loaded: LoadedProgram,
  names: ReturnType<typeof functionNames>,
  library: LibraryImports,
  mayBe: MayBe,
  config: Settings,
  { tape, pass, review, evidence }: Collectors,
  contractHelper?: ContractHelper,
  run = solve,
): Promise<GroupResult> {
  const { program, checker, libs, usage, rejectedSources, parsedSource } = loaded;
  const { sources, diagnostics, unmodeled, ...types } = checkTypes(files, loaded, library.verbatim, config.projected);
  const untrusted: Untrusted = new Map([...loaded.untrusted, ...types.untrusted]);
  let patchedClasses: string[] = [];
  let replacedMembers: GroupResult['replacedMembers'] = new Map();
  let overriders: GroupResult['overriders'] = new Map();
  let builtinWrites: BuiltinWrite[] = [];
  let replacedNames: GroupResult['replacedNames'] = new Map();
  const rejected = (stop?: Diagnostic): GroupResult => ({
    files,
    diagnostics:
      config.contractsOnly && !config.projected
        ? [...diagnostics, ...stoppedFunctions(files, stop, diagnostics, loaded)]
        : diagnostics,
    failures: [],
    unchecked: files.reduce((sum, file) => {
      const source = rejectedSources.get(file) ?? loaded.methodFiles?.get(file) ?? program.getSourceFile(file);
      return sum + (source ? countFunctions(source, false) : 0);
    }, 0),
    withoutContract: 0,
    uncheckedCalls: [],
    functions: [],
    signatures: new Map(),
    verified: [],
    trusted: [],
    throws: new Set(),
    unmodeled,
    patchedClasses,
    replacedMembers,
    overriders,
    builtinWrites,
    replacedNames,
  });
  let stores: ReturnType<typeof outsideStores> | undefined;
  const lowerAll = (all: ts.SourceFile[], statementsOnly?: boolean) =>
    lower(all, checker, libs, {
      float64: config.float64,
      forceMixed: config.mixed,
      allNames: names,
      projected: config.projected,
      library,
      untrusted,
      statementsOnly,
      loaded: others,
      elsewhere,
      trustedElsewhere,
      mayBe: (object, cls) =>
        elsewhere.has(object.getSourceFile())
          ? (stores ??= outsideStores(
              [...all, ...others],
              program,
              new Map(),
              [...elsewhere],
              undefined,
              false,
              config.assumeNoExternalAliasing,
            )).holds(object, cls)
          : mayBe(object, cls),
      contractsOnly: config.contractsOnly && !config.projected,
      options: program.getCompilerOptions(),
      closedRegexImports: !config.projected && config.closedRegexImports,
      closedCollectionImports: !config.projected && config.closedCollectionImports,
      argumentsOfBrowser: browserArguments,
      replacesText: (file) => !!parsedSource(file)?.replacesText,
      closedHelperImports: !config.projected && config.closedHelperImports,
      assumeStableGlobals: config.assumeStableGlobals,
    });
  if (sources.length !== files.length) {
    // The other problems of the modules, so that one run lists them all.
    if (!config.projected) {
      const all = files.flatMap((file) => program.getSourceFile(file) ?? []);
      const found = lowerAll(all, true);
      diagnostics.push(...found.diagnostics);
      ({ patchedClasses, replacedMembers, overriders, builtinWrites, replacedNames } = found);
    }
    return rejected(diagnostics[0] ?? loaded.diagnostics.find((d) => files.includes(d.file)));
  }
  const lowered = lowerAll(
    // Nothing is left of a file if each of its methods was lowered from the source itself.
    sources.filter((source) => {
      const { methods, problems } = parsedSource(source.fileName) ?? {};
      return source.statements.length || (!methods?.length && !problems?.length);
    }),
  );
  const { unsupported } = lowered;
  ({ patchedClasses, replacedMembers, overriders, builtinWrites, replacedNames } = lowered);
  const signatures = new Map<string, CheckedSignature>(lowered.signatures);
  let { functions } = lowered;
  const lowerings = files.flatMap((file) => parsedSource(file)?.methods ?? []);
  // An override can differ from the base method as long as no call relies on the contract of the base method.
  const relied = new Set<string>();
  const rely = ({ functions: own }: (typeof lowerings)[number]) => {
    for (const key of own.flatMap(({ relies }) => relies ?? [])) {
      if (relied.has(key)) continue;
      relied.add(key);
      lowerings.filter((other) => other.key === key && other.functions[0]!.overrides).forEach(rely);
    }
  };
  lowerings.filter((method) => !method.functions[0]!.overrides).forEach(rely);
  const methods = lowerings.filter(({ key, functions: [method] }) => !method!.overrides || relied.has(key));
  const staticMethods = review && new Set<Fn>();
  if (methods.length && !lowered.fatal) {
    const expanded: Fn[] = [];
    const named = new Map(
      methods.map(({ declaration, key, functions: [method] }) => {
        const name = names.get(declaration)!;
        return [key, method!.overrides ? `${name} as ${key}` : name] as const;
      }),
    );
    // A proof that is missing belongs to a method that is not checked, or that was left out.
    for (const name of methods.flatMap((method) => method.functions.flatMap(({ relies }) => relies ?? [])))
      if (!named.has(name)) unsupported.add(name);
    const linked = (fn: Fn): Fn => ({
      ...fn,
      ...(fn.relies && { relies: fn.relies.map((name) => named.get(name) ?? name) }),
      ...(fn.overrides && { overrides: named.get(fn.overrides)! }),
    });
    for (const {
      declaration,
      key,
      functions: found,
      graphics,
      callees: declarations,
      returnsVoid,
      policy,
      wider,
      contractHelpers,
      linkedFunctions = [],
    } of methods) {
      const [method, ...callees] = found.map(linked);
      const fn = { ...method!, name: named.get(key) ?? names.get(declaration)! };
      if (
        staticMethods &&
        ts.isMethodDeclaration(declaration) &&
        isStaticMember(declaration) &&
        !returnsVoid &&
        !fn.heap
      )
        staticMethods.add(fn);
      // Only an approved, unambiguous declaration in the same file may discharge this call.
      // Reuse its contract and name so proof dependencies and may-throw analysis follow the call.
      const missing = contractHelpers?.find(({ name, params, sort, lemma }) => {
        const file = resolve(declaration.getSourceFile().fileName);
        const signature = contractHelper ? contractHelper(file, name) : signatures.get(name);
        const target = signature?.fn;
        if (
          !signature ||
          !target ||
          (lemma
            ? !target.lemma || !!target.trusted
            : !ownTrusted(signature) || !target.trusted || target.sort !== sort) ||
          unsupported.has(name) ||
          (!contractHelper && resolve(target.loc.file) !== file) ||
          target.params.length !== params.length ||
          target.params.some((p, i) => p.sort !== params[i]) ||
          [...dependencies(target).keys()].some((dep) => !lemma || dep !== name) ||
          target.passes?.length ||
          target.functions ||
          signature.objects.size
        )
          return true;
        if (signatures.has(name)) return signatures.get(name)?.fn !== target;
        signatures.set(name, signature);
        expanded.push(target);
        return false;
      });
      if (missing) {
        unsupported.add(fn.name);
        diagnostics.push({
          ...missing.loc,
          message: missing.lemma
            ? 'Cannot link the lemma ' + missing.name + ' to a checked proof with matching parameters in this file'
            : 'Cannot link the trusted function ' + missing.name + ' to an approved scalar contract in this file',
        });
        continue;
      }
      const needed = linkedFunctions.filter((signature) => signatures.get(signature.fn.name)?.fn !== signature.fn);
      const taken = needed.find((signature) => signatures.has(signature.fn.name));
      if (taken) {
        unsupported.add(fn.name);
        diagnostics.push({ ...fn.loc, message: 'Two functions in the program are called ' + taken.fn.name });
        continue;
      }
      for (const signature of needed) signatures.set(signature.fn.name, signature);
      expanded.push(...needed.map((signature) => signature.fn));
      const all = [fn, ...callees];
      // Each expanded method has its own heap, but shares the source contract and approval of its declaration.
      const contracts = all.map((each, i) => {
        if (!each.trusted) return;
        const node = declarations[i] as ts.MethodDeclaration | ts.FunctionDeclaration;
        const file = node.getSourceFile();
        const generated = loaded.generatedClasses?.get(resolve(file.fileName));
        const source = generated?.source ?? file;
        const original = (offset: number) => generated?.origin(offset) ?? offset;
        const pos = source.getLineAndCharacterOfPosition(original(node.getStart()));
        return {
          file: source.fileName,
          line: pos.line + 1,
          column: pos.character + 1,
          name: (ts.isClassDeclaration(node.parent) ? node.parent.name!.text + '.' : '') + node.name!.getText(),
          declaration: source.text.slice(original(node.pos), original(node.body!.getStart())).trim(),
        };
      });
      const denied = contracts.find((item) => item && !library.approves(item.file));
      if (denied) {
        unsupported.add(fn.name);
        diagnostics.push({
          ...fn.loc,
          message:
            'Cannot trust ' +
            denied.name +
            ': the contracts of ' +
            relative(process.cwd(), denied.file) +
            ' are not approved',
        });
        continue;
      }
      for (const [i, each] of all.entries()) {
        const trusted = contracts[i];
        signatures.set(each.name, {
          fn: each,
          policy,
          returnsVoid,
          preconditions: 0,
          objects: i === 0 && graphics ? graphics : new Map(),
          ...(trusted && { trusted }),
        });
      }
      functions.push(fn);
      expanded.push(...callees);
      lowered.wider.set(fn, () =>
        wider()?.map((version, i) =>
          i ? [callees[i - 1]!, linked(version)] : [fn, { ...linked(version), name: fn.name }],
        ),
      );
    }
    // Report in the order of the source.
    const place = ({ loc }: Fn) => sourcePosition(parsedSource, loc);
    functions = functions
      .map((fn) => ({ fn, at: place(fn) }))
      .toSorted((a, b) => a.at.line - b.at.line || a.at.column - b.at.column)
      .map(({ fn }) => fn);
    functions.push(...expanded);
  }
  // The type errors are listed already.
  diagnostics.push(...lowered.diagnostics.filter((d) => !diagnostics.includes(d)));
  diagnostics.push(...files.flatMap((file) => parsedSource(file)?.problems ?? []));
  for (const type of lowered.unmodeled) unmodeled.add(type);
  if (diagnostics.length && (config.failFast || !functions.length)) return rejected(lowered.fatal);
  if (pass && usage)
    for (const fn of functions) {
      const effects = usage.get(resolve(sourceOfMethod(fn.loc.file) ?? fn.loc.file));
      if (effects)
        fn.effectKey = JSON.stringify([
          effects.get(declaredName(fn.name)),
          effects.permissions?.get(declaredName(fn.name)),
          effects.dependencies?.get(declaredName(fn.name)),
        ]);
    }
  const goals = evidence && new Map<string, ProofGoal[]>();
  const summarize = (fn: Fn) =>
    contractSummary(signatures.get(fn.name)!, parsedSource(fn.loc.file), displayName(fn.name, config));
  const policy = (fn: Fn) => {
    const summary = summarize(fn);
    if (summary.requiresPostcondition && summary.postconditions === summary.trivialPostconditions)
      return 'Expected an explicit postcondition other than true for ' + summary.name;
  };
  // As in solve's verified list, omit expanded calls and additional contracts of an override.
  config.onChecked?.(functions.filter((fn) => !fn.trusted && !fn.expanded && !fn.overrides && !fn.linked).length);
  // Unlike a postcondition requirement this applies to expanded callees and overrides too. Solve checks a
  // refusal before consulting the proof cache and propagates it through the ordinary dependency graph.
  const refusals = new Map<string, Fn>();
  if (config.storePolicy)
    for (const fn of functions) {
      if (fn.trusted || fn.refused) continue;
      const reasons = config.onStudy && new Set<string>();
      const message = config.storePolicy(fn, reasons);
      if (reasons?.size)
        config.onStudy?.({
          kind: 'stores',
          file: sourceOfMethod(fn.loc.file) ?? fn.loc.file,
          name: displayName(fn.name, config),
          reasons: [...reasons],
        });
      if (!message) continue;
      fn.refused = message;
      refusals.set(diagnosticKey({ ...fn.loc, message }), fn);
    }
  const throws = mayThrow(functions);
  const { onProgress } = config;
  const firstReplacement = review?.cases.length ?? 0;
  const { verified, diagnostics: failures } = await run(functions, config, {
    onProgress:
      onProgress &&
      ((id, status) => {
        const name = displayName(id, config);
        onProgress(
          status === 'verified'
            ? { name, status, summary: summarize(signatures.get(id)!.fn), mayThrow: throws.has(id) }
            : { name, status },
        );
      }),
    pass,
    review: review && {
      ...review,
      summarize,
      staticMethods,
      onProgress: review.onProgress && ((id, status) => review.onProgress!(displayName(id, config), status)),
    },
    evidence: goals,
    tape,
    policy: config.requirePostconditions ? policy : undefined,
    unsupported,
    wider: lowered.wider,
  });
  for (const item of review?.cases.slice(firstReplacement) ?? []) {
    item.name = displayName(item.name, config);
    const at = parsedSource(item.file)?.original({ file: item.file, line: item.line ?? 1, column: 1, message: '' });
    if (!at) continue;
    item.file = at.file;
    if (item.line) item.line = at.line;
  }
  if (refusals.size)
    for (const issue of failures) {
      const fn = refusals.get(diagnosticKey(issue));
      if (fn && !fn.expanded) issue.affected = [{ ...fn.loc, name: displayName(fn.name, config) }];
    }
  if (config.onSummary) {
    // Only the completed group tells us which callees have their own successful checks.
    const summaries = new Map(verified.map((name) => [name, summarize(signatures.get(name)!.fn)]));
    for (const [name, summary] of summaries) {
      const { body } = signatures.get(name)!.fn;
      let inferredLoopClauses = 0;
      for (const s of allStatements(body)) {
        if (s.kind !== 'while') continue;
        if (s.inferred.invariant) inferredLoopClauses++;
        if (s.inferred.decreases) inferredLoopClauses++;
      }
      let verifiedCallees = 0;
      for (const callee of dependencies({ body, requires: [], ensures: [] }).keys()) {
        const other = summaries.get(callee);
        if (callee === name || !other || other.postconditions <= other.trivialPostconditions) continue;
        const target = signatures.get(callee)!.fn;
        if (!target.spec && !target.lemma) verifiedCallees++;
      }
      config.onSummary({ ...summary, inferredLoopClauses, verifiedCallees });
    }
  }
  diagnostics.push(...failures);
  return {
    files,
    diagnostics,
    failures,
    unchecked: lowered.skipped,
    withoutContract: lowered.withoutContract,
    uncheckedCalls: lowered.uncheckedCalls,
    preconditionTargets: lowered.preconditionTargets,
    functions,
    signatures,
    verified,
    trusted: functions
      .filter(
        ({ name, expanded, loc }) =>
          (!config.classesOnly || sourceOfMethod(loc.file)) &&
          !expanded &&
          !unsupported.has(name) &&
          ownTrusted(signatures.get(name)),
      )
      .map(({ name }) => name),
    throws,
    patchedClasses,
    replacedMembers,
    overriders,
    builtinWrites,
    replacedNames,
    unmodeled,
    goals,
  };
}

function proofLevel(item: Assumptions): NonNullable<CompileReport['proofLevels']>[number] {
  const { name, file, line, column } = item;
  const reasons: string[] = [];
  if (item.scope === 'isolated') reasons.push('isolated declarations and field types hold at runtime');
  if (item.closedCollectionImports) reasons.push('all readonly set and map imports are known');
  if (item.closedRegexImports) reasons.push('all regular expression imports are known');
  if (item.closedHelperImports) reasons.push('all default helper imports are known');
  if (item.assumeStableGlobals)
    reasons.push('writes through parameters in unrelated modules leave globals and built-ins unchanged');
  if (item.assumeNoExternalAliasing)
    reasons.push('unrelated modules cannot mutate checked instances through external aliases');
  if (item.inverseTrig) reasons.push('inverse trigonometric accuracy of ' + item.inverseTrig.implementation);
  if (item.smallAngleTrig) reasons.push('trigonometric accuracy of ' + item.smallAngleTrig.implementation);
  if (item.instanceFields)
    reasons.push('class fields are initialized plain data of their declared types: ' + item.instanceFields.join(', '));
  for (const global of item.globalObjects ?? [])
    reasons.push('properties of ' + global + ' are writable data of their declared types or undefined');
  if (item.nativeQueuePush) reasons.push(item.nativeQueuePush + ' uses native push');
  for (const declaration of item.trusted)
    reasons.push('contract of ' + declaration.name + (declaration.package ? ' from ' + declaration.package : ''));
  return { name, file, line, column, level: reasons.length ? 'conditional' : 'core', reasons };
}

// Positions without diagnostic metadata follow the same path as the primary diagnostic.
// Map each checked location once. Locations already supplied by the original source bypass this step.
function sourcePosition(parsedSource: LoadedProgram['parsedSource'], { file, line, column }: Location): Location {
  const position = parsedSource(file)?.original({ file, line, column, message: '' });
  return position ? { file: position.file, line: position.line, column: position.column } : { file, line, column };
}

// List the inputs and goals of each proof at their positions in the original source.
function describeProofs(
  { verified, signatures, goals }: GroupResult,
  { libs, usage, parsedSource }: LoadedProgram,
  index: ReturnType<typeof declarationIndex>,
  config: Settings,
) {
  const assumptions: Assumptions[] = [];
  const evidence: Evidence[] = [];
  for (const item of collectAssumptions(verified, signatures, libs, index, config.projected, usage)) {
    const loc = sourcePosition(parsedSource, item);
    const inputs = {
      ...item,
      ...(config.closedCollectionImports && !config.projected && { closedCollectionImports: true as const }),
      ...(config.closedRegexImports && !config.projected && { closedRegexImports: true as const }),
      ...(config.closedHelperImports && !config.projected && { closedHelperImports: true as const }),
      ...(config.assumeStableGlobals && { assumeStableGlobals: true as const }),
      ...(config.assumeNoExternalAliasing && { assumeNoExternalAliasing: true as const }),
      ...(config.inverseTrigImplementation &&
        item.trusted.some(({ name }) => name === 'Math.asin' || name === 'Math.acos') && {
          inverseTrig: { implementation: config.inverseTrigImplementation, maxAbsError: 2 ** -40 },
        }),
      ...(config.smallAngleTrigImplementation &&
        item.trusted.some(({ name }) => name === 'Math.sin' || name === 'Math.cos') && {
          smallAngleTrig: {
            implementation: config.smallAngleTrigImplementation,
            maxAbsInput: 2 ** -10,
            maxAbsError: 2 ** -52,
          },
        }),
      file: loc.file,
      line: loc.line,
      column: loc.column,
      name: displayName(item.name, config),
      callees: item.callees.map((name) => displayName(name, config)),
      trusted: item.trusted.map((declaration) => {
        // Method declarations already point to the original source. Only top-level functions
        // in the first pass need their positions mapped out of the rewritten text.
        const at =
          !declaration.package && (config.classesOnly || declaration.name.includes('.'))
            ? declaration
            : sourcePosition(parsedSource, declaration);
        return { ...declaration, file: at.file, line: at.line, column: at.column };
      }),
    };
    assumptions.push(inputs);
    if (goals)
      evidence.push({
        ...inputs,
        goals: goals.get(item.name)!.map(({ kind, ...goal }) => {
          const source = parsedSource(goal.file);
          if (!source) return goal;
          const { file, line, column, clause } = source.original({ ...goal, kind, message: goal.violation });
          return { ...goal, file, line, column, ...(clause && { clause }) };
        }),
      });
  }
  return { assumptions, evidence };
}

// Write a test for each postcondition failure that can be replayed, or the reason for none.
function replayTests(
  testFile: string,
  firstCase: number,
  // The same diagnostics at their positions in the checked and in the original source.
  found: Diagnostic[],
  original: ProofDiagnostic[],
  groups: GroupResult[],
  { program, native, originals }: LoadedProgram,
  projected: boolean,
) {
  const cases: string[] = [];
  const reasons: SkipReason[] = [];
  const targets = new Map(groups.flatMap(({ failures, functions }) => failures.map((d) => [d, functions] as const)));
  for (const [index, d] of found.entries()) {
    const mapped = original[index]!;
    const file = resolve(d.file);
    const skip = (reason: string) => reasons.push({ diagnostic: index, reason });
    const functions = targets.get(d);
    const next = firstCase + cases.length;
    if (native.has(file)) skip('native-module');
    else if (!functions || mapped.kind !== 'postcondition' || !mapped.counterexample) skip('not-postcondition');
    else if (mapped.abstract) skip('abstract-model');
    else if (projected) {
      // Mutation checks are assertions in the projection. Replay needs the
      // original method, mapped property names and the failing JSDoc tag.
      const direct = sourceOfMethod(file);
      const specifier = replayPath(testFile, direct ?? file);
      const code =
        specifier && methodReplay(originals.get(direct ?? file)!, mapped, specifier, next, direct !== undefined);
      if (code) cases.push(code);
      else skip('unsupported-isolated-method');
    } else {
      const replay = regressionCase(testFile, program.getSourceFile(d.file)!, functions, d, next);
      if (replay.reason !== undefined) skip(replay.reason);
      else cases.push(replay.code);
    }
  }
  return { cases, reasons };
}

interface Checked {
  /** Display names of the verified functions. */
  verified: string[];
  trusted: string[];
  mayThrow: string[];
  tagWarnings: LoadedProgram['tagWarnings'];
  diagnostics: Diagnostic[];
  unchecked: number;
  withoutContract: number;
  uncheckedCalls: (Location & { name: string })[];
  typeErrors: (Diagnostic & { contracts: number })[];
  unmodeled: Set<string>;
  assumptions: Assumptions[];
  evidence: Evidence[];
  cases: string[];
  reasons: SkipReason[];
  /** What later stages read. Absent if nothing could be checked. */
  checked?: {
    loaded: LoadedProgram;
    groups: GroupResult[];
    names: ReturnType<typeof functionNames>;
    /** Files that only type imports reach. */
    types: string[];
    /** Files that load with a group and are not part of it. */
    running: string[];
    /** The other files that run. No import connects them with a group. */
    apart: string[];
    mayBe: MayBe;
  };
}

// Load one program, check its groups in order and map the results to the original source.
async function checkProgram(
  paths: string[],
  config: Settings,
  collectors: Collectors,
  {
    classes,
    ordinary,
    contractHelper,
    proposal,
    kinds,
    firstCase = 0,
    countSkipped = false,
  }: {
    countSkipped?: boolean;
    classes?: ClassInputs;
    ordinary?: ts.Program;
    contractHelper?: ContractHelper;
    proposal?: string;
    kinds?: boolean;
    firstCase?: number;
  },
): Promise<Checked> {
  const { pass, tests, clauses } = collectors;
  if (collectors.replay && !classes) config.captureReplay = true;
  if (clauses) {
    config.clauseGoals = new Map();
    if (!classes) for (const path of paths) clauses.read(path);
  }
  const describe = !!(collectors.assumptions ?? collectors.evidence);
  const connect = (
    program: ts.Program,
    files: string[],
    proofs?: (file: string) => readonly string[],
    sourceOf?: (file: string) => ts.SourceFile | undefined,
  ) => connectedFiles(program, files, isImplementation(program), config.compilerOptions ?? {}, proofs, sourceOf);
  let connection: ReturnType<typeof connect> | undefined;
  const loaded = loadProgram(paths, config, {
    classes,
    ordinary,
    proposal,
    trackFields: describe || !!pass,
    keepOriginals: !!tests || !!collectors.replay,
    ...(!config.projected && {
      acceptErrors: (program, files, own) => {
        if (config.contractsOnly) connection = connect(program, files);
        const connected = connection?.groups.flat();
        if (connected) acceptErrors(program, connected);
        followErrors(program, own);
        // Explicit files and --all still check uncontracted code. Use their
        // connected files only for the indexed type comparison. Keep the
        // later grouping with method proofs and the ordinary error policy.
        return (
          connected ??
          (config.compilerOptions?.noUncheckedIndexedAccess ? connect(program, files).groups.flat() : undefined)
        );
      },
    }),
  });
  const result: Checked = {
    tagWarnings: loaded.tagWarnings,
    verified: [],
    trusted: [],
    mayThrow: [],
    diagnostics: [],
    unchecked: 0,
    withoutContract: 0,
    uncheckedCalls: [],
    typeErrors: [],
    unmodeled: new Set(),
    assumptions: [],
    evidence: [],
    cases: [],
    reasons: [],
  };
  if (connection && !classes) result.typeErrors = stoppingErrors(loaded, connection.groups.flat());
  if (loaded.rejected) return { ...result, diagnostics: loaded.rejected };
  const { program, parsedSource } = loaded;
  if (config.strictStores && !classes) {
    config.storePolicy = strictStores(() => {
      const inputs = [...loaded.files, ...loaded.others];
      const original = sourceProgram([...new Set(inputs)], loaded.options, loaded.sourceHost);
      return original.getSourceFiles().filter(isImplementation(original));
    });
  }
  if (pass && !classes) pass.declarations = loaded.declarationFiles;
  const trusted = (describe || config.proofLevels) && declarationIndex(loaded.contracts);
  const verbatim = !!config.compilerOptions?.verbatimModuleSyntax;
  const sourceOf = (file: string) =>
    loaded.methodFiles ? loaded.methodFiles.get(resolve(file)) : program.getSourceFile(file);
  const {
    groups: connected,
    types,
    loaded: runs,
  } = connection ??
  connect(
    program,
    loaded.files,
    (file) => parsedSource(file)?.methods?.flatMap((method) => method.proofs) ?? [],
    sourceOf,
  );
  if (clauses && !classes)
    for (const file of connected.flat()) clauses.read(loaded.virtual(file) ? file.slice(0, -3) : file);
  const names = functionNames(
    connected.flat().flatMap((file) => sourceOf(file) ?? []),
    // The path of the file that the user wrote.
    (file) => (loaded.virtual(file) ? file.replace(/\.[jt]s$/, '') : file),
    (source) => parsedSource(source.fileName)?.methods ?? [],
    collectors.moduleNames,
  );
  const typeSources = types.flatMap((file) => sourceOf(file) ?? []);
  const library = libraryImports(
    program,
    loaded.options,
    loaded.host,
    connected.flat(),
    loaded.approved,
    typeSources,
    verbatim,
  );
  const groups: GroupResult[] = [];
  const checked = connected.flat();
  const running = connected.flatMap((files) => runs(files));
  const near = new Set([...checked, ...running]);
  const apart = [...loaded.others, ...runs([...near, ...loaded.others], true)].filter((file) => !near.has(file));
  const sourcesOf = (files: Iterable<string>) => [...files].flatMap((file) => sourceOf(file) ?? []);
  const trustedCode = sourcesOf(checked).map((file) => [file, trustedBodies(file)] as const);
  const all = sourcesOf([...near, ...apart]);
  // A store in any of the files can give a static field another object.
  const unrelated = unrelatedObjects(all, loaded.checker);
  const mayBe: MayBe = (object, cls) => !unrelated(object, cls);
  const check = async (files: string[], settings: Settings, review: Review | undefined, run: typeof solve) => {
    const others = sourcesOf(runs(files));
    const own = new Set([...sourcesOf(files), ...others]);
    const elsewhere = new Set(all.filter((file) => !own.has(file)));
    const trustedElsewhere = trustedCode.flatMap(([file, bodies]) => (elsewhere.has(file) ? bodies : []));
    const start = config.onStudy ? performance.now() : 0;
    const group = await checkGroup(
      files,
      others,
      elsewhere,
      trustedElsewhere,
      loaded,
      names,
      library,
      mayBe,
      settings,
      { ...collectors, review },
      contractHelper,
      run,
    );
    settings.onStudy?.({ kind: 'group', files: [...files], elapsedMs: performance.now() - start });
    return group;
  };
  // Sessions, replay, evidence and clause collection keep identity-sensitive engine state.
  const parallel =
    (config.workers ?? 1) > 1 &&
    connected.length > 1 &&
    !pass &&
    !clauses &&
    !collectors.tape &&
    !collectors.replay &&
    !collectors.evidence &&
    !collectors.loops &&
    !collectors.tests
      ? await parallelGroups(connected, config, collectors.review, check)
      : undefined;
  for (const [index, files] of connected.entries()) {
    const group = parallel ? parallel[index]! : await check(files, config, collectors.review, solve);
    if (collectors.loops)
      for (const fn of group.functions) {
        if (fn.expanded || fn.trusted || fn.linked) continue;
        for (const s of allStatements(fn.body)) {
          if (s.kind !== 'while' || !(s.inferred.invariant || s.inferred.decreases)) continue;
          const at = sourcePosition(parsedSource, s.loc);
          collectors.loops(at, declaredName(fn.name), s.inferred.invariant, s.inferred.decreases);
        }
      }
    groups.push(group);
    const shown = (names: string[]) => names.map((name) => displayName(name, config));
    result.verified.push(...shown(group.verified));
    result.trusted.push(...shown(group.trusted));
    result.mayThrow.push(...shown(group.verified.filter((name) => group.throws.has(name))));
    result.unchecked += group.unchecked;
    result.withoutContract += group.withoutContract;
    for (const { name, ...at } of group.uncheckedCalls) {
      const { file, line, column } = sourcePosition(parsedSource, at);
      result.uncheckedCalls.push({ name, file, line, column });
    }
    for (const type of group.unmodeled) result.unmodeled.add(type);
    if (trusted) {
      const { assumptions, evidence } = describeProofs(group, loaded, trusted, config);
      result.assumptions.push(...assumptions);
      result.evidence.push(...evidence);
    }
  }
  // A file that imports several independent groups should be visited just once.
  const targets = new Set(groups.flatMap((group) => [...(group.preconditionTargets ?? [])]));
  if (targets.size || (countSkipped && config.otherFiles?.length)) {
    const provedFiles = new Set(sourcesOf(checked));
    const skipped = [...new Set(sourcesOf(config.otherFiles ?? []))].filter((source) => !provedFiles.has(source));
    if (countSkipped) for (const file of skipped) result.unchecked += countFunctions(file, true);
    if (targets.size)
      for (const call of uncheckedUses(skipped, loaded.checker, targets)) result.uncheckedCalls.push(call);
  }
  if (clauses && config.clauseGoals) {
    for (const [fn, goals] of config.clauseGoals) {
      if (fn.linked) continue;
      for (const goal of goals) {
        const at = sourcePosition(parsedSource, goal);
        clauses.goals.push({ ...goal, file: resolve(at.file), line: at.line, column: at.column });
      }
    }
  }
  const found = [...loaded.diagnostics, ...groups.flatMap((group) => group.diagnostics)];
  // These have positions in the original source already.
  const suppressed = [...loaded.suppressions.values()].flat();
  const original = found.map((d): ProofDiagnostic => {
    const file = isAbsolute(d.file) ? resolve(d.file) : d.file;
    if (loaded.placed.has(d)) return { ...d, file };
    return atLoops(d, (at) => {
      const path = isAbsolute(at.file) ? resolve(at.file) : at.file;
      return parsedSource(path)?.original({ ...at, file: path }) ?? { ...at, file: path };
    });
  });
  original.push(...suppressed);
  // Keep the mapped diagnostic as the key, but use the checked location to find the failing clause.
  if (collectors.replay && !classes) {
    const failures = new Map(groups.flatMap((g) => g.failures.map((d) => [d, g.functions] as const)));
    for (const [index, d] of found.entries()) {
      const mapped = original[index]!;
      const functions = failures.get(d);
      if (!functions || mapped.kind !== 'postcondition') continue;
      const text = loaded.originals.get(d.file);
      const plan = loaded.native.has(resolve(d.file))
        ? { reason: 'native-module' }
        : sourceOfMethod(d.file)
          ? methodPlan(loaded.originals.get(sourceOfMethod(d.file)!)!, mapped)
          : replayPlan(
              program.getSourceFile(d.file)!,
              functions,
              d,
              // The projection of an isolated check leaves out the exports of a CommonJS file.
              text === undefined ? undefined : ts.createSourceFile(d.file, text, ts.ScriptTarget.ES2022),
            );
      collectors.replay.set(mapped, plan);
    }
  }
  if (tests)
    Object.assign(
      result,
      replayTests(tests.file, firstCase, [...found, ...suppressed], original, groups, loaded, config.projected),
    );
  for (const d of original as FrontendDiagnostic[]) {
    delete d.subject;
    if (!classes) {
      delete d.loopMessage;
      delete d.unresolvedClass;
    }
    if (!kinds) clearFailure(d);
  }
  return { ...result, diagnostics: original, checked: { loaded, groups, names, types, running, apart, mayBe } };
}

/** Drop the internal details after all consumers have inspected the failure. */
export function clearFailure(d: FrontendDiagnostic) {
  delete d.kind;
  delete d.callee;
  delete d.obligation;
  delete d.unannotatedClass;
}

/** The signature of a function with `@trusted`, whose declaration then has its place in the original source. */
function inSource(signature: CheckedSignature, { parsedSource }: LoadedProgram): CheckedSignature | undefined {
  const { trusted } = signature;
  if (!trusted) return;
  const pos = parsedSource(resolve(trusted.file))?.original({ ...trusted, message: '' }) ?? trusted;
  return { ...signature, trusted: { ...trusted, line: pos.line, column: pos.column } };
}

/** Find the functions of the ordinary pass that the methods call, by their names in the original files. */
function linkedFunctions({ loaded, groups, names }: NonNullable<Checked['checked']>): LinkedFunctions {
  const { program, checker } = loaded;
  return (file, name) => {
    const source = program.getSourceFile(file);
    const symbol = source && checker.resolveName(name, source, ts.SymbolFlags.Value | ts.SymbolFlags.Alias, false);
    const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const id = declaredFunction(target, names);
    const group = groups.find(({ signatures }) => id !== undefined && signatures.has(id));
    const signature = group?.signatures.get(id!);
    if (!group || !signature) return `${name} is not a checked function`;
    if (signature.trusted ? !group.trusted.includes(id!) : !group.verified.includes(id!))
      return 'Unverified callee ' + name;
    const needed = new Map([[id!, inSource(signature, loaded) ?? signature]]);
    for (const { fn } of needed.values())
      for (const callee of [...dependencies(fn).keys(), ...(fn.passes ?? []).map((given) => given.name)]) {
        const found = group.signatures.get(callee);
        if (!found) return 'Unverified callee ' + callee;
        if (!needed.has(callee)) needed.set(callee, found.trusted ? (inSource(found, loaded) ?? found) : found);
      }
    const { fn } = signature;
    const declaration = target!.declarations!.find((node) => names.get(node) === id)!;
    const { parameters } = (ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration) as
      | ts.FunctionDeclaration
      | ts.ArrowFunction;
    if (signature.trusted) {
      // Keep the same boundary as a local trusted call. No reference to the method heap can escape.
      const primitive = (sort: Param['sort']) =>
        ['number', 'float64', 'float32', 'bigint', 'string', 'boolean'].includes(sort);
      if (
        !fn.trusted ||
        fn.records ||
        !primitive(fn.sort) ||
        fn.params.some((param) => !primitive(param.sort)) ||
        parameters.some((param) => param.initializer ?? param.questionToken ?? param.dotDotDotToken) ||
        fn.passes?.length ||
        dependencies(fn).size
      )
        return 'A method can call only a synchronous @trusted function with required scalar parameters and a scalar result';
    }
    const freshRecords =
      !fn.records?.length &&
      fn.newArray &&
      fn.recordResult?.array &&
      !fn.recordResult.optional &&
      fn.recordResult.sort.every(isScalarField);
    const other = Object.entries(fn).some(
      ([key, value]) =>
        value &&
        key !== 'trusted' &&
        !scalarParts.has(key) &&
        !(freshRecords && (key === 'newArray' || key === 'recordResult')),
    );
    // An object parameter stands for one input for each of its fields.
    const flat = fn.records?.every(
      ({ sort, nil, array }) => !nil && !array && typeof sort !== 'string' && sort.every(isScalarField),
    );
    const inputs = parameters.flatMap(({ name }) => {
      const record = fn.records?.find((found) => found.name === name.getText());
      return record ? (record.sort as Shape).map((field) => `${record.name}.${field.name}`) : [name.getText()];
    });
    if (
      other ||
      flat === false ||
      signature.nativeQueuePush ||
      signature.uncallable ||
      signature.indexedRead ||
      signature.setterWrite ||
      [...needed.values()].some(({ objects }) => objects.size) ||
      !isScalar(fn.sort) ||
      fn.params.some(
        ({ name, sort, set, when }) =>
          !isScalar(isArray(sort) ? elementSort(sort) : sort) ||
          set ||
          (when &&
            !fn.records?.some(
              (r) => name.startsWith(r.name + '.') && typeof r.sort !== 'string' && r.sort.some((f) => f.tag),
            )),
      ) ||
      fn.params.length !== inputs.length ||
      fn.params.some((param, i) => param.name !== inputs[i]) ||
      parameters.some((param) => param.dotDotDotToken)
    )
      return `A method can call ${name} only if its result is a number, bigint, string, boolean, null, undefined, unknown or a fresh list of scalar records, and each parameter is a scalar, a readonly array of them or an object with such fields that the function does not change`;
    for (const each of needed.values()) if (!each.trusted) each.fn.linked = true;
    return { target: signature, needed: [...needed.values()], parameters };
  };
}

/** A scalar field can depend on a tag when the caller passes exactly the same tagged shape. */
const isScalarField = (field: Shape[number]) =>
  typeof field.sort === 'string' &&
  isScalar(field.sort) &&
  Object.keys(field).every((key) => ['name', 'sort', 'refinement', 'tag', 'when'].includes(key));

/**
 * What a function has that takes only scalars, arrays of scalars and objects that it reads, and returns a scalar. Such a
 * function cannot change the objects of its caller, and `checkArrayReads` makes sure that it only reads an array.
 */
const scalarParts = new Set<string>([
  'name',
  'loc',
  'params',
  'records',
  'sort',
  'requires',
  'ensures',
  'body',
  'decreases',
  'void',
  'inline',
  'passes',
  'locals',
  'effectKey',
  'fresh',
  'linked',
] satisfies (keyof Fn)[]);
function isScalar(sort: Param['sort']) {
  if (isArray(sort) || isCollection(sort)) return false;
  const { base } = sortParts(sort);
  return (
    !base ||
    isGeneric(base) ||
    ['number', 'float64', 'float32', 'bigint', 'boolean', 'string', 'unknown'].includes(base)
  );
}

// A projection that refers to another class needs its JavaScript adapter as well.
// Include type-only and dynamic imports, which can cross ordinary proof groups.
function independentRoots(program: ts.Program, files: ReadonlySet<string>) {
  const roots = new Set(files);
  const checker = program.getTypeChecker();
  const implementation = isImplementation(program);
  for (const source of program.getSourceFiles().filter(implementation)) {
    for (const name of moduleNames(source)) {
      const target = checker.getSymbolAtLocation(name)?.declarations?.find(ts.isSourceFile);
      if (!target || !implementation(target)) continue;
      roots.delete(resolve(source.fileName));
      roots.delete(resolve(target.fileName));
    }
  }
  return roots;
}

// Choose the classes with contracts, which an ordinary check skips, and rewrite those in TypeScript.
function classInputs(
  {
    program,
    checker,
    classFiles,
    untrusted,
    globals,
    parsedSource,
    unsetField,
    withoutNullChecks,
    approved,
  }: LoadedProgram,
  /** The files of the run. One that only type imports reach is not checked. */
  files: ReadonlySet<string>,
  /** Every file that runs. */
  running: ReadonlySet<string>,
  /** The other files that run, which no import connects with these. */
  apart: string[],
  /** Why these can replace a method, by its `memberPlace`. */
  replacedMembers: ReadonlyMap<string, string>,
  /** The classes in other files that override a member, in the same way. */
  overriders: ReadonlyMap<string, readonly Overrider[]>,
  builtinWrites: BuiltinWrite[],
  /** The members of built-ins that other code may replace, for each file of the run. */
  replacedNames: ReadonlyMap<string, GroupResult['replacedNames']>,
  mayBe: MayBe,
  linked: LinkedFunctions,
  assumeNoExternalAliasing = false,
) {
  const diagnostics: Diagnostic[] = [];
  const generated = new Map<string, ClassProjection>();
  const schemas = new Map<string, { member: ts.Node; names: string[] }[]>();
  const roots: string[] = [];
  const distrusted = new Map<string, Set<string>>();
  // The TypeScript files of the classes that the rewritten ones import.
  const imported = new Set<string>();
  const importClass =
    (user: string): ImportClass =>
    (cls) => {
      const declared = cls.getSourceFile();
      const file = resolve(declared.fileName);
      const from = (path: string) => './' + relative(dirname(user), path).split(sep).join('/');
      const source = classFiles.get(file);
      const original = source?.statements[declared.statements.indexOf(cls)];
      if (!source || !original || !cls.name) return;
      if (javascriptFile.test(file)) {
        const { text } = cls.name;
        const standard =
          cls.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ||
          declared.statements.some(
            (s) => ts.isExportAssignment(s) && ts.isIdentifier(s.expression) && s.expression.text === text,
          );
        return { from: from(file), name: standard ? 'default' : text };
      }
      if (!keptClasses(source).includes(original as ts.ClassDeclaration)) return;
      imported.add(file);
      return { from: from(file + '.js'), name: cls.name.text };
    };
  let independent: Set<string> | undefined;
  const rewrite = (file: string, source: ts.SourceFile) => {
    try {
      independent ??= independentRoots(program, files);
      const direct = independent.has(file) ? sourceClasses(source, program.getSourceFile(file)!, checker) : undefined;
      const rewritten = direct ?? classesAsJavaScript(source, program.getSourceFile(file)!, checker, importClass(file));
      for (const { unsupported, message } of rewritten.problems)
        diagnostics.push({ ...location(unsupported), file, message });
      const { statements } = program.getSourceFile(file)!;
      // A synthesized JSDoc typedef loses the tag. Resolve it with the original checker, including checks of stores.
      const named = new Map<number, ts.TypeNode>();
      const optionalObjects = new Set<string>();
      for (const [i, cls] of source.statements.entries()) {
        if (!ts.isClassDeclaration(cls)) continue;
        for (const [j, member] of cls.members.entries()) {
          if (ts.isPropertyDeclaration(member)) {
            const annotation = (statements[i] as ts.ClassDeclaration).members[j] as ts.PropertyDeclaration;
            const type = annotation.type;
            if (
              cls.name &&
              !isStaticMember(member) &&
              ts.isIdentifier(member.name) &&
              type &&
              (member.questionToken || ts.isUnionTypeNode(type))
            ) {
              const declared = checker.getTypeAtLocation(annotation);
              if (
                declared.isUnion() &&
                declared.types.some((t) => t.flags & ts.TypeFlags.Undefined) &&
                declared.types.every((t) => t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Object))
              )
                optionalObjects.add(cls.name.text + '.' + member.name.text);
            }
            const union = type && ts.isUnionTypeNode(type) ? type.types.find(ts.isTypeReferenceNode) : type;
            if (union && ts.isTypeReferenceNode(union) && checker.getTypeFromTypeNode(union).isUnion())
              named.set(member.name.getStart(), union);
            continue;
          }
          if (!ts.isMethodDeclaration(member)) continue;
          const original = (statements[i] as ts.ClassDeclaration).members[j] as ts.MethodDeclaration;
          for (const [k, param] of member.parameters.entries()) {
            const type = original.parameters[k]?.type;
            if (
              !type ||
              !ts.isIdentifier(param.name) ||
              param.initializer ||
              param.questionToken ||
              param.dotDotDotToken ||
              !ts.isTypeReferenceNode(type) ||
              !checker.getTypeFromTypeNode(type).isUnion()
            )
              continue;
            named.set(param.name.getStart(), type);
          }
        }
      }
      generated.set(direct ? file : file + '.js', {
        ...rewritten,
        optionalObjects,
        source,
        // Only this checker knows which declaration the imported name
        // resolves to. The isolated copy cannot distinguish it from any.
        packageField(owner, key, member, call) {
          const cls = statements.find(
            (n): n is ts.ClassDeclaration => ts.isClassDeclaration(n) && n.name?.text === owner,
          );
          const field = cls?.members.find((m) => m.name?.getText() === key);
          if (
            !field ||
            !ts.isPropertyDeclaration(field) ||
            !ts.isPrivateIdentifier(field.name) ||
            !field.type ||
            !field.initializer ||
            !ts.isNewExpression(field.initializer) ||
            field.questionToken ||
            ts.getDecorators(field)?.length ||
            isStaticMember(field)
          )
            return;
          // Keep the instance private. A write, a cast or handing out the
          // object would allow other code to change the member's type.
          const escapes = (n: ts.Node): boolean => {
            if (!ts.isPrivateIdentifier(n) || n.text !== key || n === field.name) return !!ts.forEachChild(n, escapes);
            const access = n.parent;
            if (!ts.isPropertyAccessExpression(access) || access.expression.kind !== ts.SyntaxKind.ThisKeyword)
              return true;
            const read = access.parent;
            if (!ts.isPropertyAccessExpression(read) || read.expression !== access) return true;
            const use = read.parent;
            return (
              !ts.isReturnStatement(use) &&
              !(ts.isCallExpression(use) && use.expression === read && ts.isReturnStatement(use.parent))
            );
          };
          if (!cls || escapes(cls)) return;
          const type = checker.getTypeFromTypeNode(field.type);
          const lib = packageObject(type);
          if (!lib || checker.getTypeAtLocation(field.initializer).symbol !== type.symbol) return;
          const pkg = packageName(lib.file)!;
          if (approved && !approved.has(pkg) && !approved.has(lib.file)) return;
          const declarations = type.getProperty(member)?.declarations;
          const at = declarations?.[0];
          if (
            !at ||
            declarations!.length !== 1 ||
            at.getSourceFile().fileName !== lib.file ||
            !(ts.isMethodDeclaration(at) || ts.isGetAccessorDeclaration(at) || ts.isPropertyDeclaration(at)) ||
            at.type?.kind !== ts.SyntaxKind.NumberKeyword ||
            isStaticMember(at)
          )
            return;
          if (ts.isMethodDeclaration(at)) {
            if (!call || at.parameters.length || at.typeParameters || at.questionToken) return;
          } else if (
            call ||
            (ts.isPropertyDeclaration(at) &&
              (!(ts.getCombinedModifierFlags(at) & ts.ModifierFlags.Readonly) || at.questionToken))
          )
            return;
          return { declaration: at, package: pkg, name: lib.unknown + '.' + member };
        },
        tagged(offset, policy) {
          const type = named.get(offset);
          if (!type) return;
          const shape = taggedShape(type, checker, policy);
          return shape?.some((f) => f.tag) && shape.every(isScalarField) ? shape : undefined;
        },
      });
      const members = source.statements.flatMap((cls, i) =>
        ts.isClassDeclaration(cls)
          ? cls.members.map((member, j) => {
              return { member, names: schemaNames((statements[i] as ts.ClassDeclaration).members[j]!, checker) };
            })
          : [],
      );
      schemas.set(
        resolve(source.fileName),
        members.filter(({ names }) => names.length),
      );
      return rewritten.hasContracts;
    } catch (e) {
      diagnostics.push({ file, line: 1, column: 1, message: (e as Error).message });
    }
  };
  for (const [file, source] of classFiles) {
    const names = new Set<string>();
    const checked = program.getSourceFile(file)!;
    for (const node of checked.statements) {
      const getter = getterCaller(node);
      if (getter && untrusted.has(node)) {
        names.add(getter.name);
        continue;
      }
      if (
        ts.isFunctionDeclaration(node) &&
        node.name &&
        (classCaller(node) || instanceCaller(node) || scalarClassCaller(node, checker)) &&
        untrusted.has(node)
      ) {
        // The ordinary pass reports the problem. Never check the projected body a second time.
        names.add(node.name.text);
        continue;
      }
      const distrust = ts.isClassDeclaration(node) && node.name && untrusted.get(node);
      if (!distrust) continue;
      names.add(node.name!.text);
      if (files.has(file) && contractClass(node) && uncheckedFile(checked) < 0)
        diagnostics.push(distrust(node.name!.text, node.name!));
    }
    if (!files.has(file)) {
      distrusted.set(typescriptFile.test(file) ? file + '.js' : file, names);
      continue;
    }
    if (
      source.statements.filter(contractClass).every((cls) => names.has(cls.name?.text ?? '')) &&
      !checked.statements.some(
        (s) => ts.isFunctionDeclaration(s) && scalarClassCaller(s, checker) && !names.has(s.name!.text),
      )
    )
      continue;
    distrusted.set(typescriptFile.test(file) ? file + '.js' : file, names);
    if (!typescriptFile.test(file)) {
      roots.push(file);
      continue;
    }
    if (classFiles.has(file + '.js')) throw new Error('Reserved compiler path already exists: ' + file + '.js');
    if (rewrite(file, source)) {
      if (generated.has(file)) {
        distrusted.set(file, names);
        roots.push(file);
      } else roots.push(file + '.js');
    }
  }
  // Rewriting a file can add the files that it imports.
  for (const file of imported) if (!generated.has(file + '.js')) rewrite(file, classFiles.get(file)!);
  // A method can break an invariant in a file that this run does not check. The errors of that file are not of this run.
  for (const [file, source] of classFiles) {
    if (!typescriptFile.test(file) || generated.has(file) || generated.has(file + '.js')) continue;
    if (!source.statements.some((s) => ts.isClassDeclaration(s) && classInvariants(s).length)) continue;
    const reported = diagnostics.length;
    rewrite(file, source);
    for (const other of imported) if (!generated.has(other + '.js')) rewrite(other, classFiles.get(other)!);
    diagnostics.length = reported;
  }
  const written = (path: string) => generated.get(path)?.source.fileName ?? path;
  const sources = [...running].flatMap((file) => program.getSourceFile(file) ?? []);
  const inProgram = ({ name, parent }: ts.ClassLikeDeclaration) =>
    ts.isSourceFile(parent)
      ? program
          .getSourceFile(written(resolve(parent.fileName)))
          ?.statements.find(
            (s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && !!name && s.name?.text === name.text,
          )
      : undefined;
  const original = (loc: Location) => sourcePosition(parsedSource, loc);
  const others = apart.flatMap((file) => program.getSourceFile(file) ?? []);
  const wrongStore = wrongStores(
    program,
    sources,
    written,
    original,
    generated,
    others,
    (...field) => unsetField?.(...field),
    withoutNullChecks,
    assumeNoExternalAliasing,
  );
  let staticStores: ReturnType<typeof outsideStores> | undefined;
  return {
    diagnostics,
    classes: {
      roots,
      generated,
      schemas,
      globals,
      distrusted,
      wrongStore,
      indirectStores: indirectStores(program),
      replaced: replacedMembers,
      replacedNames,
      mayWrite: (file, cls, key, kind) => {
        const [source, named] = [program.getSourceFile(written(resolve(file.fileName))), inProgram(cls)];
        const objects = source && namedWrites(source)[kind].get(key);
        return !named || !objects || objects.some((object) => mayBe(object, named));
      },
      statics: (cls) => {
        const named = inProgram(cls)!;
        const files = program.getSourceFiles().filter(isImplementation(program));
        const derives = (other: ts.ClassLikeDeclaration) => mayDerive(other, named, checker);
        return {
          cls: named,
          files,
          derives,
          stored: (key) =>
            (staticStores ??= outsideStores(files, program, generated, undefined, undefined, true)).staticStore(
              named,
              key,
            ),
        };
      },
      overridden: overriders,
      mayDerive: (...classes) => {
        const [cls, from] = classes.map(inProgram);
        return !cls || !from || mayDerive(cls, from, checker);
      },
      seenAs: seenAs(sources, checker),
      browserObject: browserObjects([...sources, ...others], checker, (file) =>
        program.getSourceFile(written(resolve(file.fileName))),
      ),
      otherMap: otherMaps(program, [...sources, ...others], original, builtinWrites),
      unsetField: (file, ...field) => unsetField?.(written(resolve(file)), ...field),
      linked: (file, name) => linked(written(resolve(file)), name),
      running: [...new Set([...running, ...generated.keys()])],
    } satisfies ClassInputs,
  };
}

const schemaInClass =
  'A schema and its type are unsupported in a class. Use them in a top-level function, and give the method the values';

// Give a diagnostic its place in the file. The lines of the loops that end its message are those of the checked text, so
// they get their places too.
function atLoops(d: ProofDiagnostic, place: (at: ProofDiagnostic) => ProofDiagnostic): ProofDiagnostic {
  const mapped = place(d);
  if (d.affected)
    mapped.affected = d.affected.map((contract) => {
      const { file, line, column } = place({ ...contract, message: '' });
      return { file, line, column, name: contract.name };
    });
  if (!d.loops) return mapped;
  const loops = d.loops.map((loop): Location => {
    const { file, line, column } = place({ ...loop, message: '' });
    return { file, line, column };
  });
  return withLoopLines(mapped, loops);
}

const diagnosticKey = ({ file, line, column, message }: Diagnostic) => JSON.stringify([file, line, column, message]);

// Check classes with the isolated method checker and report positions in the
// TypeScript source, not the generated JavaScript.
async function checkClasses(
  classes: ClassInputs,
  config: Settings,
  collectors: Collectors,
  firstCase: number,
  previous: NonNullable<Checked['checked']>,
  kinds = false,
): Promise<Checked> {
  const lines = new Map<string, ts.SourceFile>();
  const locate = <T extends Location>(loc: T): T => {
    const entry = classes.generated.get(resolve(loc.file));
    if (!entry || entry.typed) return loc;
    let text = lines.get(loc.file);
    if (!text) lines.set(loc.file, (text = ts.createSourceFile(loc.file, entry.text, ts.ScriptTarget.ES2022)));
    const offset = text.getPositionOfLineAndCharacter(loc.line - 1, loc.column - 1);
    const position = entry.source.getLineAndCharacterOfPosition(entry.origin(offset));
    return { ...loc, file: resolve(entry.source.fileName), line: position.line + 1, column: position.character + 1 };
  };
  const offset = collectors.clauses?.goals.length ?? 0;
  // The caller gets each summary at once and not in the result, so give it its place here.
  const { onSummary, onProgress, onCheckedFrame, onStudy } = config;
  if (onStudy) {
    const original = (file: string) => classes.generated.get(resolve(file))?.source.fileName ?? file;
    config.onStudy = (event) =>
      onStudy(
        event.kind === 'group'
          ? { ...event, files: event.files.map(original) }
          : { ...event, file: original(event.file) },
      );
  }
  if (onCheckedFrame) config.onCheckedFrame = (site) => onCheckedFrame(locate(site));
  if (onProgress)
    config.onProgress = (event) =>
      onProgress(event.status === 'verified' ? { ...event, summary: locate(event.summary) } : event);
  if (onSummary) config.onSummary = (summary) => onSummary(locate(summary));
  const result = await checkProgram(classes.roots, config, collectors, {
    contractHelper(file, name) {
      const path = resolve(classes.generated.get(file)?.source.fileName ?? file);
      const group = previous.groups.find((g) => g.files.includes(path));
      const signature = group?.signatures.get(name);
      if (!group || !signature || resolve(signature.fn.loc.file) !== path) return;
      if (signature.fn.lemma && group.verified.includes(name)) {
        signature.fn.linked = true;
        return signature;
      }
      return group.trusted.includes(name) ? inSource(signature, previous.loaded) : undefined;
    },
    classes,
    ordinary: previous.loaded.program,
    firstCase,
    kinds: kinds || !!collectors.clauses,
  });
  const { review } = collectors;
  if (review) {
    for (const item of review.strength)
      item.file = classes.generated.get(resolve(item.file))?.source.fileName ?? item.file;
    for (const item of review.cases) {
      const at = locate({ file: item.file, line: item.line ?? 1, column: 1 });
      item.file = at.file;
      if (item.line) item.line = at.line;
    }
  }
  const goals = collectors.clauses?.goals;
  if (goals) for (let i = offset; i < goals.length; i++) goals[i] = locate(goals[i]);
  // The JavaScript form of a class has no schemas, so an error there does not name them.
  const explain = (d: FrontendDiagnostic): ProofDiagnostic => {
    const { unresolvedClass, ...at } = locate(d);
    const source = classes.generated.get(resolve(d.file))?.source;
    const members = source && !d.counterexample && classes.schemas.get(resolve(source.fileName));
    if (!members) return at;
    const offset = source.getPositionOfLineAndCharacter(at.line - 1, at.column - 1);
    const named = members.some(
      ({ member, names }) =>
        (member.pos <= offset && offset < member.end) || names.some((name) => unresolvedClass === name),
    );
    return named ? { ...at, message: at.message + '. ' + schemaInClass } : at;
  };
  return {
    ...result,
    diagnostics: result.diagnostics.map((d) => {
      const mapped = atLoops(d, (at) => (at === d ? explain(d) : locate(at)));
      delete mapped.loopMessage;
      return mapped;
    }),
    assumptions: result.assumptions.map(locate),
    evidence: result.evidence.map((item) => ({ ...locate(item), goals: item.goals.map(locate) })),
  };
}

// Name the unapproved packs that describe a library type in rejected code.
function explainUnapproved(unapproved: string[], unmodeled: Set<string>): Diagnostic[] {
  return unapproved
    .filter((path) =>
      [...ts.sys.readFile(path)!.matchAll(/^interface (\w+)/gm)].some(([, name]) => unmodeled.has(name!)),
    )
    .map((path) => ({ file: path, line: 1, column: 1, message: 'Unapproved contract pack' }));
}

const onlyModules = 'Checked exports support .ts and .js files without JSX';

// Why a .ts or .js module cannot be compiled with checks, or undefined. `kept` has the imports of its output.
function unguarded(
  source: ts.SourceFile,
  kept: ReadonlySet<string>,
  { program, checker }: LoadedProgram,
): { node: ts.Node; message: string } | undefined {
  const jsx = findJsx(source);
  if (jsx || !/\.[jt]s$/.test(source.fileName)) return { node: jsx ?? source, message: onlyModules };
  const cls = source.statements.find(ts.isClassDeclaration);
  if (cls)
    return {
      node: cls,
      message: 'Checked exports do not support classes. Move the functions to check to a file without classes',
    };
  for (const node of source.statements) {
    const specifier = moduleSpecifier(node);
    if (!specifier || relativePath(specifier.text) || !kept.has(specifier.text)) continue;
    const target = checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
    if (target && isImplementation(program)(target))
      return {
        node: specifier,
        message: `Checked exports need relative imports. ${specifier.text} would load a module without checks`,
      };
  }
}

// Compile the requested modules of a program without diagnostics, and the .ts and .js modules that they import.
function emitOutputs(
  { loaded, groups, names, types }: NonNullable<Checked['checked']>,
  checkedExports?: boolean,
): { outputs: Output[]; diagnostics: Diagnostic[] } {
  const { program, checker, native, files, parsedSource } = loaded;
  const outputs: Output[] = [];
  const diagnostics: Diagnostic[] = [];
  const functionsOf = (path: string) =>
    groups.flatMap((group) => group.functions).filter((fn) => resolve(fn.loc.file) === path);
  const guard = (source: ts.SourceFile, output: Output, parsed: Pick<Parsed, 'original'>, postconditions: boolean) => {
    const taken = guardName(source);
    if (taken)
      diagnostics.push(parsed.original({ ...location(taken), message: 'Checked exports cannot shadow ' + taken.text }));
    const functions = functionsOf(resolve(source.fileName));
    const result = guardExports(output.javascript, functions, parsed, postconditions, { source, checker });
    output.javascript = result.javascript;
    output.arrayScans = result.scans;
    if (result.trustedTests.length) output.trustedTests = result.trustedTests;
    diagnostics.push(...result.diagnostics);
  };
  const written = groups.flatMap((group) => group.files).filter((path) => !native.has(path));
  // The declarations of the modules can import from files that are not checked.
  const declared = types.filter((path) => written.length && !written.includes(path) && !native.has(path));
  if (written.length)
    for (const { output, diagnostics: errors } of emitSources(
      [...written, ...declared],
      loaded.options,
      loaded.sourceHost,
    )) {
      if (declared.includes(output.source)) {
        output.javascript = '';
        diagnostics.push(...errors.map(diagnostic));
        if (!/\.[jt]s$/.test(output.source))
          diagnostics.push({ file: output.source, line: 1, column: 1, message: onlyModules });
        else outputs.push(output);
        continue;
      }
      const parsed = parsedSource(output.source) ?? { original: (d) => d };
      const kept = new Set(ts.preProcessFile(output.javascript).importedFiles.map((file) => file.fileName));
      const source = program.getSourceFile(output.source)!;
      const problem = unguarded(source, kept, loaded);
      diagnostics.push(...errors.map(diagnostic));
      if (problem) diagnostics.push(parsed.original({ ...location(problem.node), message: problem.message }));
      else guard(source, output, parsed, true);
      outputs.push(output);
    }
  // The loop also reaches the modules that it adds for their types.
  const requested = new Set(files);
  for (const path of requested) {
    const parsed = native.get(path);
    if (!parsed) continue;
    const source = program.getSourceFile(path)!;
    const { signatures } = groups.find((g) => g.files.includes(path))!;
    const policy = (fn: ts.FunctionDeclaration) => signatures.get(names.get(fn)!)!.policy;
    let output: Output;
    try {
      const { imported, ...text } = emit(source, checker, { parsed, policy });
      output = { source: path.slice(0, -3), name: basename(path, '.vts.ts'), ...text };
      for (const file of imported) requested.add(file + '.ts');
    } catch (e) {
      if (!(e instanceof Inexpressible)) throw e;
      diagnostics.push(native.get(resolve(e.loc.file))!.original({ ...e.loc, message: e.message }));
      continue;
    }
    if (checkedExports) guard(source, output, parsed, false);
    outputs.push(output);
  }
  return { outputs, diagnostics };
}

// How many contracts a statement has. `checker` finds contracts in types and is absent for a file outside of the program.
function contractsOf(node: ts.Statement, checker?: ts.TypeChecker) {
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isImportDeclaration(node)) return 0;
  const cls = ts.isClassDeclaration(node) ? node : undefined;
  const parts = (cls?.members ?? [node]).filter((n) => hasContractTag(n) || (checker && contracted(n, checker)));
  return parts.length + (cls && classInvariants(cls).length ? 1 : 0);
}

// The accepted type errors that contracts depend on, most contracts first.
function stoppingErrors(
  { program, errorsBehind }: Pick<LoadedProgram, 'program' | 'errorsBehind'>,
  files: string[],
): Checked['typeErrors'] {
  const checker = program.getTypeChecker();
  const found = new Map<Diagnostic, number>();
  for (const node of files.flatMap((file) => [...(program.getSourceFile(file)?.statements ?? [])])) {
    const contracts = contractsOf(node, checker);
    if (contracts) for (const error of errorsBehind(node)) found.set(error, (found.get(error) ?? 0) + contracts);
  }
  return [...found]
    .map(([error, contracts]) => ({ ...error, contracts }))
    .toSorted((a, b) => b.contracts - a.contracts);
}

// Contracts in the files that are only read for their types. Nothing that runs depends on them. TypeScript reads a
// declaration file in place of the JavaScript next to it, which a checked method can still use.
function unreadContracts({ loaded, groups, types }: NonNullable<Checked['checked']>, used: ReadonlySet<string>) {
  const { program, native } = loaded;
  const checker = program.getTypeChecker();
  const read = new Set(groups.flatMap((group) => group.files));
  return [...new Set([...types, ...used])].flatMap((path) => {
    if (read.has(path)) return [];
    const known = program.getSourceFile(path);
    const source = known ?? ts.createSourceFile(path, ts.sys.readFile(path) ?? '', ts.ScriptTarget.ES2022, true);
    if (source.isDeclarationFile) return [];
    const contracts = source.statements.reduce((sum, node) => sum + contractsOf(node, known && checker), 0);
    return contracts ? [{ file: native.has(path) ? path.slice(0, -3) : path, contracts }] : [];
  });
}

// Read the files as they were written, because a check reads a rewritten form of them.
function warnNumbers({ program, options, sourceHost, native, parsedSource }: LoadedProgram, files: string[]) {
  const written = sourceProgram(files, options, sourceHost);
  return [program, written]
    .flatMap((from) =>
      numberWarnings(
        files
          .filter((file) => native.has(file) === (from === program))
          .flatMap((file) => from.getSourceFile(file) ?? []),
        from.getTypeChecker(),
        isImplementation(from),
      ),
    )
    .map((d) => (native.has(resolve(d.file)) ? parsedSource(d.file)!.original(d) : { ...d, file: resolve(d.file) }));
}

function validate(paths: string[], build: boolean, config: Options) {
  for (const name of ['queryResourceLimit', 'queryTimeoutMs', 'workers'] as const) {
    const limit = config[name];
    if (limit !== undefined && !validQueryLimit(limit))
      throw new Error('Expected ' + name + ' in the range 1 to 2147483647');
  }
  if (config.isolated && config.closedCollectionImports)
    throw new Error('Closed collection imports require whole modules');
  if (config.isolated && config.closedRegexImports) throw new Error('Closed regex imports require whole modules');
  if (config.isolated && config.closedHelperImports) throw new Error('Closed helper imports require whole modules');
  const inverse = config.inverseTrigImplementation;
  if (inverse !== undefined && (typeof inverse !== 'string' || !inverse.trim()))
    throw new Error('Name the implementation that guarantees inverse trigonometric accuracy');
  const runtime = config.smallAngleTrigImplementation;
  if (runtime !== undefined && (typeof runtime !== 'string' || !runtime.trim()))
    throw new Error('Name the implementation that guarantees small-angle accuracy');
  const mode = config.numericMode ?? 'mixed';
  if (mode !== 'safe-integer' && mode !== 'float64' && mode !== 'mixed') throw new Error('Invalid numeric mode');
  const roots = paths.map((path) => resolve(path)).filter((path) => !declarationFile.test(path));
  if (config.isolated && (build || roots.some((file) => !javascriptFile.test(file))))
    throw new Error('Isolated verification requires JavaScript inputs');
  if (!roots.length) throw new Error('Provide at least one source file');
}

/**
 * Run the pipeline for every public entry point: check the program, then its classes with contracts
 * as a second program, and compile the requested modules if `build` is set and nothing failed.
 */
export async function analyze(
  paths: string[],
  build: boolean,
  options: CompileOptions,
  // `kinds` keeps the kind of each solver failure in the report.
  {
    source: proposal,
    kinds,
    useFrames,
    ...collectors
  }: Collectors & { source?: string; kinds?: boolean; useFrames?: boolean } = {},
): Promise<CompileReport> {
  const config =
    options.assumeStableGlobals || options.assumeNoExternalAliasing ? { ...options, proofLevels: true } : options;
  validate(paths, build, config);
  const settings = { ...checkSettings(config), useFrames };
  if (
    config.modular &&
    !build &&
    !proposal &&
    !collectors.pass &&
    !collectors.tests &&
    !collectors.replay &&
    !collectors.clauses &&
    !collectors.tape &&
    !collectors.loops &&
    !collectors.verifiedFunctions
  ) {
    const plan = await planModules(paths, settings);
    if (plan) {
      const report = await checkBatches(plan, (files) => {
        config.onModuleBatch?.(files.filter((file) => !declarationFile.test(file)));
        return analyze(
          files,
          false,
          { ...config, modular: false },
          { ...collectors, moduleNames: plan.names, kinds, useFrames },
        );
      });
      requireContracts(report, config, paths);
      return report;
    }
    config.onModuleBatch?.(paths.filter((file) => !declarationFile.test(file)));
  }
  const {
    verified,
    trusted,
    mayThrow: throws,
    diagnostics,
    unchecked,
    withoutContract,
    uncheckedCalls,
    typeErrors,
    unmodeled,
    checked,
    ...found
  } = await checkProgram(paths, settings, collectors, {
    countSkipped: !build && !config.isolated,
    proposal,
    kinds,
  });
  const { review, assumptions, evidence, tests } = collectors;
  let total = unchecked;
  assumptions?.push(...found.assumptions);
  evidence?.push(...found.evidence);
  tests?.cases.push(...found.cases);
  tests?.reasons.push(...found.reasons);
  const stopped = typeErrors.length ? { typeErrors } : {};
  const levels = config.proofLevels ? [...found.assumptions] : undefined;
  const tags = found.tagWarnings;
  if (!checked) return { verified, diagnostics, ...stopped, ...(tags.length && { warnings: tags }), outputs: [] };
  const { loaded } = checked;
  for (const item of review ? [...review.cases, ...review.strength] : [])
    if (loaded.native.has(resolve(item.file))) item.file = resolve(item.file).slice(0, -3);
  const patched = new Set(checked.groups.flatMap(({ patchedClasses }) => patchedClasses));
  const files = checked.groups.flatMap((group) => group.files);
  const selected = classInputs(
    loaded,
    new Set(files.filter((file) => !patched.has(file))),
    new Set([...files, ...checked.running]),
    checked.apart,
    new Map(checked.groups.flatMap((group) => [...group.replacedMembers])),
    new Map(checked.groups.flatMap((group) => [...group.overriders])),
    checked.groups.flatMap((group) => group.builtinWrites),
    new Map(checked.groups.flatMap((group) => group.files.map((file) => [resolve(file), group.replacedNames]))),
    checked.mayBe,
    linkedFunctions(checked),
    config.assumeNoExternalAliasing,
  );
  for (const issue of selected.diagnostics as FrontendDiagnostic[]) delete issue.subject;
  diagnostics.push(...selected.diagnostics);
  const used = new Set<string>();
  if (selected.classes.roots.length) {
    const methods = await checkClasses(
      selected.classes,
      { ...checkSettings(config, true), useFrames, storePolicy: settings.storePolicy },
      collectors,
      found.cases.length,
      checked,
      kinds,
    );
    levels?.push(...methods.assumptions);
    assumptions?.push(...methods.assumptions);
    evidence?.push(...methods.evidence);
    tests?.cases.push(...methods.cases);
    // Both passes read the original JSDoc. Keep the first report of an annotation
    // error, and index replay explanations against the reports we actually keep.
    const reported = new Set(diagnostics.filter((d) => loaded.annotationErrors.has(d.file)).map(diagnosticKey));
    const reasons = new Map(methods.reasons.map((item) => [item.diagnostic, item.reason]));
    for (const [index, issue] of methods.diagnostics.entries()) {
      if (reported.size && reported.has(diagnosticKey(issue))) continue;
      const reason = reasons.get(index);
      if (reason) tests!.reasons.push({ diagnostic: diagnostics.length, reason });
      diagnostics.push(issue);
    }
    verified.push(...methods.verified);
    trusted.push(...methods.trusted);
    throws.push(...methods.mayThrow);
    total += methods.unchecked;
    for (const type of methods.unmodeled) unmodeled.add(type);
    for (const file of methods.checked?.loaded.used ?? []) if (!selected.classes.generated.has(file)) used.add(file);
  }
  const warnings = config.warnNumberTypes ? [...tags, ...warnNumbers(loaded, files)] : tags.length ? tags : undefined;
  // An isolated check reports only on its own files, also for an import that runs.
  const typesOnly = config.isolated ? [] : unreadContracts(checked, used);
  for (const { contracts } of typesOnly) total += contracts;
  diagnostics.push(...explainUnapproved(loaded.unapproved, unmodeled));
  // A file without a contract is fine among others, but a report without any proof is no success.
  if (!collectors.moduleNames) requireContracts({ verified, trusted, diagnostics }, config, paths);
  if (collectors.verifiedFunctions && !diagnostics.length)
    for (const group of checked.groups)
      for (const name of group.verified) collectors.verifiedFunctions.push(group.signatures.get(name)!.fn);
  const built = build && !diagnostics.length ? emitOutputs(checked, config.checkedExports) : undefined;
  if (built) diagnostics.push(...built.diagnostics);
  return {
    verified,
    ...(levels && { proofLevels: levels.map(proofLevel) }),
    ...(trusted.length && { trusted }),
    diagnostics,
    ...(throws.length && { mayThrow: throws }),
    ...(total && { unchecked: total }),
    ...(withoutContract && { withoutContract }),
    ...stopped,
    ...(uncheckedCalls.length && { uncheckedCalls }),
    ...(typesOnly.length && { typesOnly }),
    ...(warnings && { warnings }),
    outputs: built && !diagnostics.length ? built.outputs : [],
  };
}

function requireContracts(
  { verified, trusted, diagnostics }: Pick<CompileReport, 'verified' | 'trusted' | 'diagnostics'>,
  config: Options,
  paths: string[],
) {
  if (config.contractsOnly && !verified.length && !trusted?.length && !diagnostics.length)
    diagnostics.push({
      file: resolve(paths[0]!),
      line: 1,
      column: 1,
      message: 'No functions with a contract to verify',
    });
}
