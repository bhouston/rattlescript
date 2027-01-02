import type { MappedText } from './text-edits.js';
import { configureSchemas, schemaDeclarationException } from './schema-providers.js';
import { isolatedTypeScript } from './isolated-typescript.js';
import { entryOnly } from './entry-value.js';
import { basename, dirname, resolve } from 'node:path';
import { registerClasses, registerMissing, registerWrong } from './class-fields.js';
import ts from 'typescript';
import type { MethodFields } from './field-access.js';
import {
  ambientContracts,
  ambientModule,
  approvals,
  contractFiles,
  type Libraries,
  libraryFiles as librarySourceFiles,
  libraryMembers,
  loadLibraries,
  PackError,
  packForChecker,
  platformFile,
  timerFunctions,
  unreadContracts,
} from './library.js';
import { checkerOptions, platformPacks, redeclarations, resolveImports } from './project.js';
import { annotateDeclarations } from './library-imports.js';
import {
  declarationFile,
  describedScript,
  implementationFile,
  javascriptFile,
  javascriptSource,
  erasableFile,
  sourceOfMethod,
  typescriptFile,
  urlScripts,
  isImplementation,
} from './extensions.js';
import { moduleSpecifier } from './module-scope.js';
import type { Parsed } from './syntax.js';
import { checkedImport, nativeSources } from './proof-imports.js';
import { globalTypes, withNumericTypes } from './jsdoc-numeric.js';
import {
  annotate,
  contractSpelling,
  exportClauses,
  remapAnnotation,
  tagWarnings,
  withoutExamples,
  type Rejection,
} from './jsdoc.js';
import type { CheckedSignature } from './lowering.js';
import { MethodSources } from './method-source.js';
import { clauseSyntax } from './clause-syntax.js';
import { isStaticMember } from './methods.js';
import { bodyClause, confusedLimit, limitName, hasContractTag } from './contract-expression.js';
import { contractCalls, globalValues, ownCall, namedWrites } from './module-writes.js';
import {
  innerTypes,
  noReplacement,
  fileSuppression,
  uncheckedFile,
  untrustedNames,
  untrustedStatements,
  visitAll,
} from './untrusted.js';
import { classStandIns, standInForClass, sourceProgram } from './class-types.js';
import { earlyReads, type UnsetField } from './early-reads.js';
import { baseOf, derives, mayDerive, usedClasses, type Overrider, type StaticScope } from './patches.js';
import { location } from './unsupported.js';
import type { Policy } from './declared-sorts.js';
import type { Diagnostic, Location, Shape } from '@verifyscript/ir';
import type { Settings } from './settings.js';
import { indirectStores, outsideStores } from './outside-stores.js';
import { wrongStores, type BrowserObject, type OtherMap, type SeenAs, type WrongStore } from './wrong-stores.js';

/** A TypeScript class module, either its typed tree or a projection with an offset map. */
export interface ClassProjection extends MappedText {
  /** Checked types by the original offset of a field, parameter or result annotation. */
  typed?: ReadonlyMap<number, ts.TypeNode>;
  packageTypes: ReadonlyMap<string, ts.Type>;
  /** Private readonly fields whose typed array length gets a checked invariant, by class. */
  fixedViews: ReadonlyMap<string, readonly string[]>;
  /** Optional outputs whose first assignment supplies a checked zero literal. */
  outputDefaults: ReadonlySet<number>;
  emitterBases: ReadonlyMap<string, ReadonlySet<string>>;
  packageField: (
    cls: string,
    key: string,
    member: string,
    call: boolean,
  ) => { declaration: ts.Declaration; name: string; package: string } | undefined;
  source: ts.SourceFile;
  /** Fields whose original type permits only objects and undefined. */
  optionalObjects: ReadonlySet<string>;
  tagged: (offset: number, policy: Policy) => Shape | undefined;
}

/** The classes of an ordinary run, which the isolated method checker reads in a second pass. */
export interface ClassInputs {
  /** The program whose declarations and classes have already passed the ordinary checks. */
  ordinary: ts.Program;
  /** Can a write through this expression affect the class in the ordinary program? */
  mayBe: (object: ts.Expression, cls: ts.ClassDeclaration) => boolean;
  roots: string[];
  /** Class inputs keyed by their original path or the virtual path of the generated JavaScript. */
  generated: ReadonlyMap<string, ClassProjection>;
  /** The members of rewritten classes that name a schema, with these names, by the path of the original file. */
  schemas: ReadonlyMap<string, { member: ts.Node; names: string[] }[]>;
  /** The global values of that run, whose declaration files the second pass leaves out. */
  globals: readonly ts.Identifier[];
  /** The classes of each file that no proof may rely on. */
  distrusted: ReadonlyMap<string, ReadonlySet<string>>;
  /** The stores in all files of that run, since the second pass reads only the classes of a TypeScript file. */
  wrongStore: WrongStore;
  /** Why a file that no import connects can replace a method or an accessor of a class. */
  replaced: ReadonlyMap<string, string>;
  /** The members of built-ins that other code may replace, for a file, with whether it can replace an accessor. */
  replacedNames: ReadonlyMap<string, ReadonlyMap<string, boolean>>;
  /** The classes in other files that override a member of a class. */
  overridden: ReadonlyMap<string, readonly Overrider[]>;
  /** The other classes whose type the code of that run gives to an object of a class. */
  seenAs: SeenAs;
  /** Whether an object of a type that is no class can be one of the browser in that run. */
  browserObject: BrowserObject;
  /** What the code of that run can store in place of a built-in collection. */
  otherMap: OtherMap;
  /** The fields that `new` can leave without a value in that run. */
  unsetField: UnsetField;
  /** A function that a rewritten class calls, by its name in that file, or why no method can call it. */
  linked: LinkedFunctions;
  /** Every file that runs, and the generated ones. */
  running: readonly string[];
}

/** Queries on the original declarations, shared by typed roots and JavaScript projections. */
export interface ClassScope {
  /** Reflective stores which need the ordinary program to identify the callee. */
  indirectStores: ReturnType<typeof indirectStores>;
  /** Whether a write of a name in another file can change an object of a class. The generated form has fewer types. */
  mayWrite: (
    file: ts.SourceFile,
    cls: ts.ClassDeclaration,
    key: string,
    kind: 'foreign' | 'accessors' | 'redefined',
  ) => boolean;
  /** What can change the static members of a class, with the types of that run. */
  statics: (cls: ts.ClassDeclaration) => StaticScope;
  /** Whether one class may derive from another one, as the names in the program say. */
  mayDerive: (cls: ts.ClassLikeDeclaration, from: ts.ClassLikeDeclaration) => boolean;
}

function classScope({ ordinary: program, generated, mayBe }: ClassInputs): ClassScope {
  const checker = program.getTypeChecker();
  const written = (path: string) => generated.get(path)?.source.fileName ?? path;
  const inProgram = ({ name, parent }: ts.ClassLikeDeclaration) =>
    ts.isSourceFile(parent)
      ? program
          .getSourceFile(written(resolve(parent.fileName)))
          ?.statements.find(
            (s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && !!name && s.name?.text === name.text,
          )
      : undefined;
  let staticStores: ReturnType<typeof outsideStores> | undefined;
  const files = program.getSourceFiles().filter(isImplementation(program));
  return {
    indirectStores: indirectStores(program),
    mayWrite: (file, cls, key, kind) => {
      const [source, named] = [program.getSourceFile(written(resolve(file.fileName))), inProgram(cls)];
      const objects = source && namedWrites(source)[kind].get(key);
      return !named || !objects || objects.some((object) => mayBe(object, named));
    },
    statics: (cls) => {
      const named = inProgram(cls)!;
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
    mayDerive: (...classes) => {
      const [cls, from] = classes.map(inProgram);
      return !cls || !from || mayDerive(cls, from, checker);
    },
  };
}

/**
 * The signature of a function that the ordinary pass has verified, and those of the functions that its proof needs. The
 * class pass proves them again.
 */
export type LinkedFunctions = (
  file: string,
  name: string,
) => { target: CheckedSignature; needed: CheckedSignature[]; parameters: readonly ts.ParameterDeclaration[] } | string;

/** What a caller of {@link loadProgram} needs besides the program itself. */
interface LoadRequest {
  classes?: ClassInputs;
  /** Text to check in place of the first root. */
  proposal?: string;
  /** Record the fields that isolated methods use. */
  trackFields?: boolean;
  /** Keep the text of isolated files for generated tests. */
  keepOriginals?: boolean;
  /** Runs before the search for code that no proof may rely on. Returns all implementation files selected for lowering, when known. */
  acceptErrors?: (program: ts.Program, files: string[], own: () => ts.TypeChecker) => string[] | undefined;
}

/** A program with rewritten contracts, which TypeScript has bound but not yet checked. */
export type LoadedProgram = Exclude<ReturnType<typeof loadProgram>, { rejected: Diagnostic[] }>;

export function diagnostic(error: ts.Diagnostic): Diagnostic {
  const position = error.file?.getLineAndCharacterOfPosition(error.start ?? 0);
  return {
    file: error.file?.fileName ?? '<program>',
    line: (position?.line ?? 0) + 1,
    column: (position?.character ?? 0) + 1,
    message:
      error.code === 2304 && error.length === 3 && error.file?.text.startsWith('old', error.start)
        ? entryOnly
        : 'TS' + error.code + ' ' + ts.flattenDiagnosticMessageText(error.messageText, '\n'),
  };
}

/** The file as every check reads it, without the contract tags that its comments only show. */
function hideExamples<T extends ts.SourceFile | undefined>(
  file: T,
  format: ts.ScriptTarget | ts.CreateSourceFileOptions,
) {
  const text = file && withoutExamples(file);
  if (!file || text === undefined) return file;
  const { scriptKind } = file as ts.SourceFile & { scriptKind: ts.ScriptKind };
  return ts.createSourceFile(file.fileName, text, format, true, scriptKind);
}

const mixedClass = (node: ts.ClassDeclaration): Diagnostic => {
  const source = node.getSourceFile();
  const { line, character } = source.getLineAndCharacterOfPosition(node.name!.getStart());
  const message = `Isolated checks do not support classes in mixed mode, so ${node.name!.text} is not checked. Remove --mixed`;
  return { file: source.fileName, line: line + 1, column: character + 1, message };
};

function remember<T>() {
  const known = new Map<string, T>();
  return (key: string, make: () => T): T => {
    if (!known.has(key)) known.set(key, make());
    return known.get(key)!;
  };
}
// TypeScript's own library and the bundled packs do not change while a process runs, and reading them takes most of
// the time of a small check. Programs can share parsed files, as in TypeScript's language service: a checker keeps
// what it finds to itself. So must this package. A value kept for a shared file may depend on its text only, never on
// the options, the approved packs or the project of a check.
const bundledFiles = remember<string[]>();
const librarySources = remember<ts.SourceFile | undefined>();
/** The part of a bundled pack that TypeScript reads, by path and `lib`. */
const checkerPacks = remember<ts.SourceFile>();
/** The models of a list of bundled packs. */
const packModels = remember<Libraries>();

// The contracts of a project declaration file, with a diagnostic for a block that nothing reads.
function readDeclarations(path: string) {
  const text = ts.sys.readFile(path);
  const source = text ? ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true) : undefined;
  const unread = source && unreadContracts(source);
  const diagnostics: Diagnostic[] = [];
  if (unread)
    diagnostics.push({
      file: path,
      line: source.getLineAndCharacterOfPosition(unread.getStart()).line + 1,
      column: 1,
      message:
        'Nothing reads the contracts in this block. Write them on a global interface or on a function of an ambient module',
    });
  return { missing: text === undefined, source, contracts: source && ambientContracts(source), diagnostics };
}

// Choose the contract packs of the platform and of the project's declaration files.
function selectPacks(ambient: string[], config: Settings, files: string[]) {
  const approved = config.approvedContracts && approvals(config.approvedContracts);
  const bundled = platformPacks(config.compilerOptions).flatMap((name) =>
    bundledFiles(name, () => contractFiles(name)),
  );
  // In isolated JavaScript the graphics interface name in JSDoc identifies the host type
  // even without a DOM lib. Only expose the scalar graphics contracts, subject to approval.
  if (
    config.projected &&
    !config.classesOnly &&
    !config.compilerOptions?.lib &&
    !bundled.some((path) => basename(path) === 'webgl.d.ts') &&
    files.some((path) => javascriptFile.test(path) && /@param\s*\{\s*(?:GPU|WebGL)/.test(ts.sys.readFile(path) ?? ''))
  ) {
    const graphics = bundledFiles('dom', () => contractFiles('dom')).filter((path) =>
      /^web(?:gl(?:-extensions)?|gpu)\.d\.ts$/.test(basename(path)),
    );
    bundled.push(...graphics);
  }
  // The contracts of project declaration files, by path.
  const projectPacks = new Map<string, ts.SourceFile>();
  const projectDeclarations = new Set(ambient.flatMap(contractFiles));
  const globals: ts.Identifier[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const path of projectDeclarations) {
    const read = readDeclarations(path);
    diagnostics.push(...read.diagnostics);
    if (read.missing && ambient.includes(path))
      diagnostics.push({ file: path, line: 1, column: 1, message: 'Cannot read input file' });
    // A projection leaves these files out.
    if (read.source && config.projected) globals.push(...globalValues(read.source));
    if (read.contracts) projectPacks.set(path, read.contracts);
  }
  // An unapproved pack is not loaded, so no proof can depend on it.
  const trusted = (path: string) => !approved || approved.has(path);
  const definitions = [...bundled.filter(trusted), ...projectPacks.keys()];
  return { approved, trusted, bundled, projectPacks, projectDeclarations, definitions, globals, diagnostics };
}
type Packs = ReturnType<typeof selectPacks>;

// A method-only root can be marked unsafe by a subclass that reads a field too early.
// A different class may mention this root in unverified code. Only discard that edge
// when every checked body and every clause is closed over primitive literals and result.
function closedMethods(user: ts.ClassDeclaration, checker: ts.TypeChecker) {
  const checked = user.members.filter(hasContractTag);
  if (!checked.length) return false;
  const seen = new Set<ts.ClassDeclaration>();
  for (let cls = user; ;) {
    if (seen.has(cls) || /@invariant\b/.test(cls.getFullText())) return false;
    seen.add(cls);
    const base = baseOf(cls);
    if (!base) break;
    const parent = checker.getTypeAtLocation(base.expression).getConstructSignatures()[0]?.getReturnType()
      .symbol?.valueDeclaration;
    if (!parent || !ts.isClassDeclaration(parent)) return false;
    // Overriding a method may add checks against a base contract.
    for (const member of parent.members) {
      if (!hasContractTag(member)) continue;
      if (!member.name || !ts.isIdentifier(member.name)) return false;
      if (checked.some((c) => c.name?.getText() === member.name!.getText())) checked.push(member);
    }
    cls = parent;
  }
  const closed = (e: ts.Expression, result: boolean): boolean => {
    if (ts.isParenthesizedExpression(e)) return closed(e.expression, result);
    if (ts.isBinaryExpression(e)) return closed(e.left, result) && closed(e.right, result);
    return (
      (result && ts.isIdentifier(e) && e.text === 'result') ||
      ts.isNumericLiteral(e) ||
      ts.isStringLiteral(e) ||
      e.kind === ts.SyntaxKind.TrueKeyword ||
      e.kind === ts.SyntaxKind.FalseKeyword
    );
  };
  return checked.every((m) => {
    if (
      !(ts.isMethodDeclaration(m) || ts.isGetAccessor(m)) ||
      !ts.isIdentifier(m.name) ||
      m.asteriskToken ||
      m.parameters.length ||
      m.modifiers?.length ||
      m.body?.statements.length !== 1
    )
      return false;
    const line = m.body.statements.at(0);
    if (!line || !ts.isReturnStatement(line) || !line.expression || !closed(line.expression, false)) return false;
    const tags = ts.getJSDocTags(m).filter((t) => t.tagName.text === 'ensures');
    if (
      !tags.length ||
      tags.length !== m.getFullText().match(/@(?:requires|ensures|snapshot|reads|writes|preserves)\b/g)?.length
    )
      return false;
    return tags.every((tag) => {
      const { source, diagnostics } = clauseSyntax(bodyClause(tag), tag);
      const statement = source.statements.at(0);
      return (
        !diagnostics.length &&
        source.statements.length === 1 &&
        !!statement &&
        ts.isExpressionStatement(statement) &&
        closed(statement.expression, true)
      );
    });
  });
}

function blockedClass(node: ts.ClassDeclaration, problem: Diagnostic) {
  const affected = node.members.filter(hasContractTag).map((member) => {
    const kind = ts.isGetAccessor(member) ? 'get.' : ts.isSetAccessor(member) ? 'set.' : '';
    const shared =
      ts.isMethodDeclaration(member) &&
      !isStaticMember(member) &&
      node.members.some(
        (m) => ts.isMethodDeclaration(m) && isStaticMember(m) && m.name.getText() === member.name.getText(),
      );
    const name = node.name!.text + (shared ? '.prototype.' : '.') + kind + (member.name?.getText() ?? 'constructor');
    return { ...location(member), name };
  });
  // The same constructor diagnostic can block several unrelated declarations.
  return [{ node, problem: { ...problem, affected } }];
}

function independentCall(user: ts.ClassDeclaration, base: ts.ClassDeclaration, at: ts.Node, checker: ts.TypeChecker) {
  if (
    !ts.isPropertyAccessExpression(at) ||
    at.expression.kind !== ts.SyntaxKind.ThisKeyword ||
    !ts.isCallExpression(at.parent) ||
    at.parent.expression !== at ||
    !ts.isExpressionStatement(at.parent.parent) ||
    base.heritageClauses ||
    base.members.some((m) => !ts.isMethodDeclaration(m)) ||
    !derives(user, base, checker)
  )
    return false;
  const block = at.parent.parent.parent;
  if (!ts.isBlock(block)) return false;
  const method = block.parent;
  if (
    !ts.isMethodDeclaration(method) ||
    method.parent !== user ||
    hasContractTag(method) ||
    ts.getModifiers(method)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)
  )
    return false;
  // A checked body can return the receiver or use its own data. A helper call on
  // the receiver, an alias, or a getter could lead back to the discarded call.
  const depends = (node: ts.Node): boolean => {
    if (node.kind === ts.SyntaxKind.SuperKeyword) return true;
    if (node.kind !== ts.SyntaxKind.ThisKeyword) return !!ts.forEachChild(node, depends);
    const owner = node.parent;
    if (ts.isReturnStatement(owner)) return false;
    if (!ts.isPropertyAccessExpression(owner) || owner.expression !== node) return true;
    if (ts.isCallExpression(owner.parent) && owner.parent.expression === owner) return true;
    const declarations = checker.getSymbolAtLocation(owner.name)?.declarations;
    return (
      !declarations?.some(
        (d) => ts.isPropertyDeclaration(d) || ts.findAncestor(d, ts.isConstructorDeclaration)?.parent === user,
      ) ||
      declarations.some(
        (d) =>
          ts.findAncestor(d, ts.isClassLike) !== user ||
          !(ts.isPropertyDeclaration(d) || ts.isBinaryExpression(d) || ts.isPropertyAccessExpression(d)),
      )
    );
  };
  const checked = user.members.filter(hasContractTag);
  return (
    checked.length > 0 &&
    checked.every((m) => (ts.isMethodDeclaration(m) || ts.isAccessor(m)) && !!m.body && !depends(m))
  );
}

/** The scripts behind imports such as `./c.js?x`, which are not in the program. They can change what the files rely on. */
function missingScripts(program: ts.Program, known: readonly string[]) {
  const found = new Set<string>();
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile || !/['"`][^'"`\n]+[?#%]/.test(file.text)) continue;
    visitAll(file, (node) => {
      const [called] =
        ts.isCallExpression(node) && /^(import|require)$/.test(node.expression.getText()) ? node.arguments : [];
      const name = moduleSpecifier(node) ?? called;
      if (!name) return;
      // In `./c.js?v=${v}`, the path is complete before the first value.
      const { text } = ts.isTemplateExpression(name) ? name.head : ts.isStringLiteralLike(name) ? name : { text: '' };
      if (ts.isTemplateExpression(name) && !/[?#]/.test(text)) return;
      for (const path of urlScripts(text, file.fileName, program.getCompilerOptions()))
        if (!known.includes(path)) found.add(path);
    });
  }
  return [...found];
}

// TypeScript resolves each module name only once in a file. Keep the value import on the script,
// and put its type-only specifiers in a separate import of the actual declaration file.
function separateTypes(
  source: ts.SourceFile,
  options: ts.CompilerOptions,
  host: ts.CompilerHost,
  declarations: ReadonlySet<string>,
) {
  if ((source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length) return;
  let chars: string[] | undefined;
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const clause = node.importClause;
    const bindings = clause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings) || !bindings.elements.some((e) => e.isTypeOnly)) continue;
    if ((!clause.name && bindings.elements.every((e) => e.isTypeOnly)) || /\/[*/]/.test(bindings.getText())) continue;
    const name = node.moduleSpecifier.text;
    if (!/\.[cm]?js$/.test(name)) continue;
    const mode = ts.getModeForUsageLocation(source, node.moduleSpecifier, options);
    const resolved = ts.resolveModuleName(name, source.fileName, options, host, undefined, undefined, mode);
    const found = resolved.resolvedModule;
    if (!found || !declarations.has(resolve(found.resolvedFileName)) || !describedScript(found, source.fileName, name))
      continue;
    const target = name.replace(/\.([cm]?)js$/, '.d.$1ts');
    const exact = ts.resolveModuleName(target, source.fileName, options, host, undefined, undefined, mode);
    if (exact.resolvedModule?.resolvedFileName !== found.resolvedFileName) continue;
    const items = bindings.elements.filter((e) => e.isTypeOnly);
    const types = items.map((e) => (e.propertyName ? e.propertyName.getText() + ' as ' : '') + e.name.getText());
    chars ??= source.text.split('');
    for (const [i, item] of bindings.elements.entries()) {
      if (!item.isTypeOnly) continue;
      const end = bindings.elements.at(i + 1)?.getStart() ?? bindings.end - 1;
      for (let j = item.getStart(); j < end; j++) if (!/[\n\r\u2028\u2029]/.test(chars[j]!)) chars[j] = ' ';
    }
    chars.push('\nimport type { ' + types.join(', ') + ' } from ' + JSON.stringify(target) + ';');
  }
  return chars?.join('');
}

// Create the program from rewritten sources. TypeScript asks the host for files
// while it creates the program, so the maps are complete only on return.
function rewriteProgram(
  inputs: {
    files: string[];
    others: string[];
    ambient: string[];
    proposed?: string;
    native: ReadonlyMap<string, Parsed>;
    loadProof: (path: string) => void;
    stripped: Map<string, string>;
  },
  options: ts.CompilerOptions,
  packs: Packs,
  config: Settings,
  { classes, proposal, trackFields, keepOriginals }: LoadRequest,
) {
  const { native } = inputs;
  const declarations = new Set(config.projected ? [] : inputs.ambient);
  const { bundled, projectPacks, definitions } = packs;
  const { projected, classesOnly, float64 } = config;
  // Types described by a pack or by TypeScript's own library, which a projection
  // must not confuse with a type of the same name in the checked file.
  let packNames: Set<string> | undefined;
  let packFiles: Map<string, ts.SourceFile> | undefined;
  const readPacks = () =>
    (packFiles ??= new Map(
      definitions.map((path) => {
        const source = () => ts.createSourceFile(path, ts.sys.readFile(path) ?? '', ts.ScriptTarget.ES2022, true);
        return [path, bundled.includes(path) ? librarySources('pack ' + path, source)! : source()];
      }),
    ));
  const packTypes = () =>
    (packNames ??= new Set(
      [...readPacks().values(), ...(projected ? librarySourceFiles(options, readLibrary) : [])].flatMap((pack) =>
        pack.statements.flatMap((s) =>
          'name' in s && ts.isIdentifier(s.name as ts.Node) ? [(s.name as ts.Identifier).text] : [],
        ),
      ),
    ));
  const host = ts.createCompilerHost(options, true);
  resolveImports(host, options, native);
  // Files that exist only in memory.
  const virtual = (path: string) => {
    const file = resolve(path);
    const projection = classes?.generated.get(file);
    return native.has(file) || !!(projection && !projection.typed);
  };
  host.fileExists = (path) => virtual(path) || ts.sys.fileExists(resolve(path));
  const parse = host.getSourceFile.bind(host);
  const libraryFolder = resolve(host.getDefaultLibLocation!());
  const parsedFiles = new Map<string, ts.SourceFile | undefined>();
  const read: typeof parse = (givenPath, ...format) => {
    let path = givenPath;
    path = resolve(path);
    if (!parsedFiles.has(path)) {
      const [parsing] = format;
      const { languageVersion, impliedNodeFormat } =
        typeof parsing === 'object' ? parsing : { languageVersion: parsing, impliedNodeFormat: undefined };
      const projection = classes?.generated.get(path);
      if (projection?.typed) return projection.source;
      const generated = inputs.stripped.get(path) ?? projection?.text;
      const source = () =>
        generated === undefined
          ? parse(path, ...format)
          : ts.createSourceFile(path, generated, parsing, true, ts.ScriptKind.JS);
      parsedFiles.set(
        path,
        dirname(path) === libraryFolder || bundled.includes(path)
          ? librarySources([languageVersion, impliedNodeFormat, path].join('\n'), source)
          : definitions.includes(path)
            ? source()
            : hideExamples(source(), parsing),
      );
    }
    return parsedFiles.get(path);
  };
  const sourceHost = { ...host, getSourceFile: read };
  // A skipped importer can subclass a checked class or supply an object in place of an instance.
  // Keep it in the original program for the audits without projecting it as a proof root.
  const auditInputs =
    projected && !classes && inputs.others.length ? [...new Set([...inputs.files, ...inputs.others])] : undefined;
  let auditProgram: ts.Program | undefined;
  const asWritten = () => (auditProgram ??= sourceProgram(auditInputs ?? inputs.files, options, sourceHost));
  let sources: ts.SourceFile[] | undefined;
  const auditFiles = () =>
    (sources ??= asWritten()
      .getSourceFiles()
      .filter((file) => !file.isDeclarationFile));
  const uses = new Map<ts.ClassDeclaration, ReturnType<typeof usedClasses>['members']>();
  const membersOf = (node: ts.ClassDeclaration) => {
    const known = uses.get(node);
    if (known) return known;
    const members = usedClasses(node, asWritten().getTypeChecker(), auditFiles()).members;
    uses.set(node, members);
    return members;
  };
  // An ordinary run has looked for these two before it checks its classes.
  let walked: ReturnType<typeof earlyReads> | undefined;
  const readsEarly = (path: string) => {
    const written = asWritten();
    const checker = written.getTypeChecker();
    const { early } = (walked ??= earlyReads(auditFiles(), checker));
    return written.getSourceFile(path)!.statements.flatMap((node) => {
      if (!ts.isClassDeclaration(node) || !node.name || !hasContractTag(node) || !early.size) return [];
      if (early.has(node)) return blockedClass(node, early.get(node)!);
      let closed: boolean | undefined;
      const used = membersOf(node).find(({ cls, at }) => {
        if (!early.has(cls)) return false;
        if (
          !cls.heritageClauses &&
          cls.members.every(ts.isMethodDeclaration) &&
          (closed ??= closedMethods(node, checker))
        )
          return false;
        // A method-only root has no initialization of its own. An early read on a sibling
        // cannot supply this receiver to a discarded call outside the checked methods.
        return !independentCall(node, cls, at, checker);
      });
      if (used) return blockedClass(node, early.get(used.cls)!);
      // A constructor can call a function such as `make = a => new B(a).y` in another file.
      // The isolated method checker has no body for it, so look before making the projection.
      const seen = new Set<ts.Node>();
      const behind = (at: ts.Node): Diagnostic | undefined => {
        if (seen.has(at)) return;
        seen.add(at);
        if (ts.isNewExpression(at)) {
          const cls = checker.getTypeAtLocation(at).symbol?.valueDeclaration;
          if (cls && ts.isClassLike(cls) && early.has(cls)) return early.get(cls);
        }
        if (ts.isCallExpression(at)) {
          const d = checker.getResolvedSignature(at)?.declaration;
          if (d && ts.isFunctionLike(d) && 'body' in d && d.body && !platformFile(d.getSourceFile())) {
            const result = behind(d.body);
            if (result) return result;
          }
        }
        return ts.forEachChild(at, behind);
      };
      const problem = node.members
        .map((m) => (ts.isConstructorDeclaration(m) || ts.isPropertyDeclaration(m) ? behind(m) : undefined))
        .find(Boolean);
      return problem ? blockedClass(node, problem) : [];
    });
  };
  // The class of a sibling file that only a comment names is not in the program of the inputs.
  const siblings = new Map<string, UnsetField>();
  const unsetField: UnsetField = (file, ...field) => {
    const written = asWritten();
    if (written.getSourceFile(file))
      return (walked ??= earlyReads(auditFiles(), written.getTypeChecker())).unset(file, ...field);
    if (!siblings.has(file)) {
      const program = sourceProgram([file], options, sourceHost);
      siblings.set(file, earlyReads(program.getSourceFiles(), program.getTypeChecker()).unset);
    }
    return siblings.get(file)!(file, ...field);
  };
  let replacements: ReturnType<typeof classStandIns> | undefined;
  const literalInstance = (path: string, { statements }: ts.SourceFile): Diagnostic | undefined => {
    if (classes || !statements.some((node) => ts.isClassDeclaration(node) && hasContractTag(node))) return;
    const written = asWritten();
    const source = written.getSourceFile(path)!;
    const checker = written.getTypeChecker();
    const standIns = (replacements ??= auditFiles().flatMap((file) => classStandIns(file, checker, true)));
    if (!standIns.length) return;
    // In other modules, match the actual class rather than an unrelated getter with the same name.
    const elsewhere = new Set(auditFiles());
    elsewhere.delete(source);
    for (const node of source.statements) {
      if (!ts.isClassDeclaration(node) || !hasContractTag(node)) continue;
      const found = standInForClass(standIns, membersOf(node), checker, elsewhere);
      if (found) return { ...location(found.node), message: found.message };
    }
  };
  // TypeScript's own library, read before the packs because they add to it.
  const libraryFiles = new Map<string, ts.SourceFile | undefined>();
  let declared: ReturnType<typeof libraryMembers> | undefined;
  const readLibrary = (name: string) => {
    const path = resolve(libraryFolder, name);
    if (!libraryFiles.has(path)) libraryFiles.set(path, read(path, ts.ScriptTarget.ES2022));
    return libraryFiles.get(path);
  };
  let libs: Libraries | undefined;
  const ordinary = classes?.ordinary;
  const methodSources = new MethodSources(
    options,
    host,
    (path) => (dirname(path) === libraryFolder ? readLibrary(basename(path)) : read(path, ts.ScriptTarget.ES2022)),
    // The diagnostics come from the load of the whole program.
    () => (libs ??= loadContracts(readPacks(), packs).libs),
    {
      classes: classes && { ...classes, ...classScope(classes) },
      unsetField: classes?.unsetField ?? unsetField,
      inputs: classes?.running ?? inputs.files,
      frames: config.useFrames ? config : undefined,
      auditInputs,
      stripped: inputs.stripped,
      // MethodSymbols only uses positions where the texts agree. For a typed class it can
      // query the ordinary checker directly and fall back to lexical lookup after a rewrite.
      written:
        ordinary && inputs.files.every((path) => classes.generated.get(path)?.typed) ? () => ordinary : asWritten,
    },
  );
  // Functions that contracts call by name. Native clauses read only `implies` that way.
  const calls = new Set(native.size ? ['implies'] : []);
  const originals = new Map<string, string>();
  const usage = trackFields && projected ? new Map<string, MethodFields>() : undefined;
  const packSources = new Map<string, ts.SourceFile>();
  // Files with classes, before the contracts of functions are inserted.
  const classFiles = new Map<string, ts.SourceFile>();
  const annotations = new Map<string, Parsed>();
  const annotationErrors = new Map<string, Rejection>();
  /** Those of them with a position in the original source, which can be another file. */
  const placed = new Set<Diagnostic>();
  // Hidden type errors, by their position in the original file.
  const suppressions = new Map<string, Diagnostic[]>();
  const spelling = new Map<string, ReturnType<typeof tagWarnings>>();
  const rejectedSources = new Map<string, ts.SourceFile>();
  /** The projected files, with the number of functions that others wanted then. */
  const projections = new Map<string, number>();
  // A class projection can consist entirely of already lowered methods. Prepare it
  // before asking TypeScript for a program. If text remains, bind it with the
  // compiler's actual file options and keep the method lowering from this pass.
  const prepared = new Map<string, Parsed>();
  const rewrite = (preparing: boolean, ...[givenPath, version, ...args]: Parameters<typeof host.getSourceFile>) => {
    let path = givenPath;
    // Keep the ES2022 syntax baseline but allow newer syntax such as ES2024 Unicode sets.
    const target = typeof version === 'number' ? version : version.languageVersion;
    const format = {
      ...(typeof version === 'number' ? {} : version),
      languageVersion: Math.max(ts.ScriptTarget.ES2022, target),
    };
    // TypeScript normalizes Windows paths to forward slashes. The roots and
    // virtual-source maps use node:path, so use one spelling at this boundary.
    path = resolve(path);
    if (libraryFiles.has(path)) return libraryFiles.get(path);
    if (projected && path === globalsLib) return isolatedGlobals();
    let parsed = native.get(path) ?? prepared.get(path);
    prepared.delete(path);
    let proof: ReturnType<typeof checkedImport>;
    const kind = inputs.stripped.has(path) ? ts.ScriptKind.JS : undefined;
    if (!parsed) {
      // Use the proposed text in both passes, including the original class
      // declarations used to map method diagnostics back to the source.
      const input =
        proposal !== undefined && path === inputs.proposed
          ? hideExamples(ts.createSourceFile(path, proposal, format, true), format)
          : read(path, format, ...args);
      const split =
        input && declarations.size && typescriptFile.test(path) && separateTypes(input, options, host, declarations);
      const typed = split ? ts.createSourceFile(path, split, format, true) : input;
      const beside = !projected && javascriptFile.test(path) && path.replace(/\.([cm]?)jsx?$/, '.d.$1ts');
      const declaration = beside && declarations.has(beside) ? readDeclarations(beside).source : undefined;
      const moved =
        typed && !typed.isDeclarationFile && implementationFile(path)
          ? exportClauses(typed, path, declaration)
          : undefined;
      const loaded = moved ? ts.createSourceFile(path, moved.text, format, true, kind) : typed;
      if (loaded && definitions.includes(path)) {
        if (projectPacks.has(path)) return annotateDeclarations(packForChecker(loaded), format);
        packSources.set(path, loaded);
        const libraries = options.lib ?? [ts.getDefaultLibFileName(options)];
        return checkerPacks([loaded.impliedNodeFormat, path, ...libraries].join('\n'), () => {
          const pack = packForChecker(loaded, (declared ??= libraryMembers(options, readLibrary)));
          return pack.statements.some(ambientModule) ? annotateDeclarations(pack, format) : pack;
        });
      }
      if (loaded && !classes && !loaded.isDeclarationFile && implementationFile(path) && inputs.files.includes(path))
        spelling.set(path, moved ? tagWarnings(loaded).map(moved.back) : tagWarnings(loaded));
      // Read the same clauses for shadowing checks and for proof generation.
      const normalized = loaded && !loaded.isDeclarationFile && implementationFile(path) && contractSpelling(loaded);
      const original = normalized ? ts.createSourceFile(path, normalized, format, true, kind) : loaded;
      if (
        !projected &&
        original &&
        implementationFile(path) &&
        (original.statements.some(ts.isClassDeclaration) ||
          (typescriptFile.test(path) &&
            original.statements.some((s) => ts.isFunctionDeclaration(s) && hasContractTag(s))))
      )
        classFiles.set(path, original);
      if (original?.isDeclarationFile && !platformFile(original)) return annotateDeclarations(original, format);
      if (!original || original.isDeclarationFile || !implementationFile(path)) return original;
      const typedClass = classes?.generated.get(path)?.typed;
      if (projected && !javascriptSource(original) && !typedClass) return original;
      if (keepOriginals && projected) originals.set(path, original.text);
      for (const { name } of contractCalls(original, projected)) calls.add(name);
      const fields: MethodFields | undefined = usage && new Map();
      // A projection has no other code of the file, so read the comments here.
      const untrusted = projected && !classesOnly ? untrustedNames(original) : undefined;
      projections.set(path, methodSources.wanted.get(path)?.size ?? 0);
      if (config.mixed === true)
        for (const node of untrusted ? original.statements.filter(ts.isClassDeclaration) : [])
          if (node.name && hasContractTag(node)) untrusted!.set(node.name.text, { node, problem: mixedClass(node) });
      if (untrusted && original.statements.some((node) => ts.isClassDeclaration(node) && hasContractTag(node)))
        for (const early of readsEarly(path)) untrusted.set(early.node.name!.text, early);
      if (!projected && inputs.files.includes(path)) proof = checkedImport(original, inputs.loadProof);
      let annotated = annotate(path, proof?.text ?? original.text, {
        source: typedClass ? original : undefined,
        project: projected,
        float64,
        usage: fields,
        packTypes: packTypes(),
        untrusted: classes?.distrusted.get(path) ?? (untrusted && new Set(untrusted.keys())),
        methodSources,
        classesOnly,
      });
      if (moved && annotated) annotated = remapAnnotation(annotated, moved.back);
      const found = projected && annotated && !('message' in annotated) ? literalInstance(path, original) : undefined;
      if (found) {
        // The importer may itself be projected. Its location is already in the original source.
        placed.add(found);
        const problems = (annotated as Parsed).problems;
        annotated = problems?.length ? { ...problems[0]!, others: [...problems.slice(1), found] } : found;
      }
      if (untrusted?.size) {
        const checked = [...untrusted.values()].filter(({ node }) => hasContractTag(node));
        const problems = uncheckedFile(original) < 0 ? checked.map((u) => u.problem) : [fileSuppression(original)];
        const [first] = problems;
        if (first && (!annotated || 'message' in annotated)) {
          annotated = first;
          placed.add(first);
          problems.shift();
        }
        suppressions.set(path, problems);
      }
      if (fields && (fields.size || fields.permissions || fields.dependencies)) usage?.set(path, fields);
      if (!annotated) return javascriptSource(original) ? withNumericTypes(original, format) : original;
      if ('message' in annotated) {
        annotationErrors.set(path, annotated);
        if (projected) {
          rejectedSources.set(path, original);
          return ts.createSourceFile(path, '', format, true);
        }
        return javascriptSource(original) ? withNumericTypes(original, format) : original;
      }
      for (const name of annotated.dependencyCalls ?? []) calls.add(name);
      annotations.set(path, annotated);
      parsed = annotated;
    }
    if (preparing) {
      prepared.set(path, parsed);
      return;
    }
    // A comment copied into a projection must not hide an error there.
    const text = projected ? parsed.text.replace(/@ts-(?=ignore|nocheck|expect-error)/g, '@ts_') : parsed.text;
    const ast = ts.createSourceFile(path, text, format, true, parsed.flow ? ts.ScriptKind.TS : kind);
    const source = !parsed.flow && javascriptSource(ast) ? withNumericTypes(ast, format) : ast;
    parsed.bind(source);
    proof?.mark(source);
    return source;
  };
  host.getSourceFile = (...args) => rewrite(false, ...args);
  // An isolated projection has only ES declarations. Give it just the logging methods, and the objects of a page and
  // the functions for timers that it names, without introducing the rest of the DOM globals. The program reads this file last, so all names are known.
  const globalsLib = resolve(libraryFolder, 'lib.verifyscript.globals.d.ts');
  const hasPage = definitions.some((path) => bundled.includes(path) && basename(path) === 'window.d.ts');
  const isolatedGlobals = () => {
    const methods = ['log', 'info', 'warn', 'error', 'debug'].map((method) => method + '(...args: unknown[]): void;');
    const page = [...methodSources.page].flatMap((name) =>
      name === '__DEV__'
        ? 'declare const __DEV__: boolean;'
        : timerFunctions.includes(name)
          ? `declare function ${name}(id?: number): void;`
          : hasPage
            ? `declare var ${name}: Window['${name}'];`
            : [],
    );
    const text = ['declare var console: { ' + methods.join(' ') + ' };', ...page].join('\n');
    return ts.createSourceFile(globalsLib, text, ts.ScriptTarget.ES2022, true);
  };
  const load = (others: string[], known?: ts.Program, stale?: ReadonlySet<string>) =>
    ts.createProgram(
      // checkTypes reports a missing file.
      [...inputs.files, ...definitions, ...(projected ? [globalsLib] : [...others, ...inputs.ambient])].filter(
        (path) => path === globalsLib || host.fileExists(path),
      ),
      options,
      known
        ? {
            ...host,
            getSourceFile: (path, ...format) =>
              (stale?.has(resolve(path)) || resolve(path) === globalsLib ? undefined : known.getSourceFile(path)) ??
              host.getSourceFile(path, ...format),
          }
        : host,
    );
  let { others } = inputs;
  const methodsOnly =
    ordinary &&
    classesOnly &&
    !inputs.ambient.length &&
    inputs.files.length > 0 &&
    inputs.files.every((file) => classes.generated.has(file)) &&
    inputs.files.every((file) => {
      rewrite(true, file, ts.ScriptTarget.ES2022);
      const parsed = prepared.get(file);
      return parsed && !parsed.text && !!parsed.methods?.length && !parsed.invalidContracts?.length;
    }) &&
    !methodSources.wanted.size &&
    !classes.globals.some(({ text }) => limitName.test(text) || calls.has(text));
  // Keep a distinct source identity for grouping and naming methods, even when
  // an ordinary function in the same file has already been checked.
  const methodFiles = methodsOnly
    ? new Map(inputs.files.map((file) => [file, host.getSourceFile(file, ts.ScriptTarget.ES2022)!]))
    : undefined;
  let program = methodsOnly ? ordinary : load(others);
  const missing = () => (projected ? [] : missingScripts(program, [...inputs.files, ...others]));
  // The files that this adds can have such imports too.
  for (let added = missing(); added.length; added = missing()) {
    others = [...others, ...added];
    program = load(others, program);
  }
  // A projection can call a function of a file that was projected before, without that function. The wanted functions
  // only grow and a file is refused once, so this ends.
  const outdated = () => {
    const stale = new Set<string>();
    for (const [path, names] of methodSources.wanted) {
      if (!projections.has(path)) continue;
      if (projections.get(path) !== names.size) stale.add(path);
      else if (annotationErrors.has(path)) for (const importer of methodSources.refuse(path)) stale.add(importer);
    }
    return stale;
  };
  for (let stale = projected ? outdated() : undefined; stale?.size; stale = outdated()) {
    for (const path of stale) for (const map of [annotationErrors, rejectedSources, suppressions]) map.delete(path);
    program = load(others, program, stale);
  }
  return {
    program,
    others,
    host,
    /** Reads every file as it was written. */
    sourceHost,
    virtual,
    calls,
    originals,
    usage,
    packSources: methodsOnly ? readPacks() : packSources,
    methodFiles,
    classFiles,
    annotations,
    annotationErrors,
    placed,
    suppressions,
    rejectedSources,
    tagWarnings: [...spelling.values()].flat(),
    unmodeled: methodSources.unmodeled,
    used: methodSources.used,
  };
}

// Find problems in the types that every check relies on, and the statements that no proof may rely on.
function inspectProgram(
  program: ts.Program,
  options: ts.CompilerOptions,
  files: string[],
  ambient: string[],
  { bundled, projectPacks }: Packs,
  taken: ts.Identifier[],
  projected: boolean,
  indexed: ts.TypeChecker | undefined,
  own: () => ts.TypeChecker,
  acceptErrors: LoadRequest['acceptErrors'],
) {
  const overloads = new Set<ts.Declaration>();
  const problems = [...redeclarations(program, bundled, projectPacks.size > 0, overloads), ...taken].map(
    (node): Diagnostic => {
      const file = node.getSourceFile();
      const { line, character } = file.getLineAndCharacterOfPosition(node.getStart());
      const message = ts.isIdentifier(node)
        ? (limitName.test(node.text) ? confusedLimit : ownCall)(node.text)
        : noReplacement;
      return { file: file.fileName, line: line + 1, column: character + 1, message };
    },
  );
  if (!problems.length)
    for (const error of [
      ...program.getOptionsDiagnostics(),
      ...program.getGlobalDiagnostics(),
      ...ambient
        .flatMap((path) => program.getSourceFile(path) ?? [])
        .flatMap((source) => program.getSyntacticDiagnostics(source)),
    ])
      problems.push({
        ...diagnostic(error),
        ...(!error.file && options.configFilePath && { file: options.configFilePath as string }),
      });
  const connected = problems.length ? undefined : acceptErrors?.(program, files, own);
  const walked = projected ? undefined : earlyReads(program.getSourceFiles(), program.getTypeChecker());
  if (walked) registerMissing(program.getTypeChecker(), walked);
  const { untrusted, errorsBehind } = untrustedStatements(
    program,
    [...files, ...ambient],
    walked ? overloads : new Set(),
    walked?.early ?? new Map(),
    schemaDeclarationException,
    indexed,
    own,
    connected,
  );
  const fields = new Set(walked?.early.values());
  // An augmentation changes the types of other files, so every proof may depend on it. A field without a value does not
  // make a type wrong: it only matters where a name leads to its class.
  // A named module can add a property whose users lead to the augmented interface.
  const addedProperties = (type: ts.Node) =>
    ts.isInterfaceDeclaration(type) &&
    !type.heritageClauses &&
    !type.typeParameters &&
    type.members.every(
      (member) =>
        ts.isPropertySignature(member) &&
        ts.isIdentifier(member.name) &&
        program.getTypeChecker().getSymbolAtLocation(member.name)?.declarations?.length === 1,
    );
  const stops: ts.Node[] = [];
  for (const [node, distrust] of untrusted)
    if (
      ts.isModuleDeclaration(node) &&
      (ts.isStringLiteral(node.name) || node.flags & ts.NodeFlags.GlobalAugmentation) &&
      !node.getSourceFile().isDeclarationFile &&
      // Code that needs a variable or an alias names it. Only an interface can change a type without a name.
      (!distrust.last ||
        innerTypes(node).some(
          (type) =>
            ts.isInterfaceDeclaration(type) &&
            untrusted.has(type) &&
            !(ts.isStringLiteral(node.name) && addedProperties(type)),
        ))
    ) {
      const problem = distrust(node.name.getText(), node);
      if (fields.has(problem)) continue;
      problems.push(problem);
      stops.push(node);
    }
  // An error behind the whole check counts for every statement.
  const everywhere = stops.flatMap(errorsBehind);
  return {
    problems,
    untrusted,
    errorsBehind: (statement: ts.Node) => [...new Set([...everywhere, ...errorsBehind(statement)])],
    unsetField: walked?.unset,
  };
}

// Read the models of the packs.
function loadContracts(
  packSources: ReadonlyMap<string, ts.SourceFile>,
  { trusted, bundled, projectPacks, definitions }: Packs,
): { libs: Libraries; declarations: ts.SourceFile[]; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const declarations = definitions.flatMap((path) => packSources.get(path) ?? []);
  const names = declarations.map((source) => resolve(source.fileName));
  const libs = names.every((name) => bundled.includes(name))
    ? new Map(packModels(names.join('\n'), () => loadLibraries(declarations)))
    : loadLibraries(declarations);
  for (const [path, pack] of projectPacks) {
    const reject = (line: number, message: string) => diagnostics.push({ file: path, line, column: 1, message });
    if (!trusted(path)) {
      reject(1, 'Unapproved contract pack');
      continue;
    }
    try {
      for (const [name, lib] of loadLibraries([pack], libs)) libs.set(name, lib);
      declarations.push(pack);
    } catch (e) {
      if (!(e instanceof PackError)) throw e;
      reject(e.line, e.reason);
    }
  }
  return { libs, declarations, diagnostics };
}

// Find declaration files with contracts that the program reached but no input names.
function unlistedContracts(program: ts.Program, { bundled, projectDeclarations }: Packs) {
  const diagnostics: Diagnostic[] = [];
  // A file that only a reference comment or `types` names is not part of the project.
  const external = (source: ts.SourceFile) =>
    program.isSourceFileFromExternalLibrary(source) || /[\\/]node_modules[\\/]/.test(source.fileName);
  for (const source of program.getSourceFiles()) {
    const path = resolve(source.fileName);
    if (!source.isDeclarationFile || platformFile(source) || external(source)) continue;
    if (path === globalTypes || bundled.includes(path) || projectDeclarations.has(path)) continue;
    const { contracts, diagnostics: unread } = readDeclarations(path);
    diagnostics.push(...unread);
    if (contracts)
      diagnostics.push({
        file: path,
        line: 1,
        column: 1,
        message: 'This file has contracts but is not part of the check. Name it, or include it in tsconfig.json',
      });
  }
  return diagnostics;
}

/**
 * Rewrite the contracts of the inputs as typed calls and create one program from them.
 * The result is `rejected` when the types that every check relies on are wrong, so nothing can be checked.
 */
export function loadProgram(paths: string[], config: Settings, request: LoadRequest) {
  const { classes } = request;
  const inputs = [...new Set(paths.map((path) => resolve(path)))];
  const roots = inputs.filter((path) => !declarationFile.test(path));
  const ambient = inputs.filter((path) => declarationFile.test(path));
  const otherFiles = (config.otherFiles ?? [])
    .map((path) => resolve(path))
    // No .vts file can change what another file declares.
    .filter((path) => implementationFile(path) && !inputs.includes(path));
  const diagnostics: Diagnostic[] = [];
  const { files, native, load: loadProof } = nativeSources(roots, diagnostics);
  // A projection holds only checked functions, so project types must not stand
  // in for the imports and local types that it leaves out.
  const { exactOptionalPropertyTypes } = config.compilerOptions ?? {};
  const options = checkerOptions(config.projected ? { exactOptionalPropertyTypes } : config.compilerOptions);
  const stripped = new Map<string, string>();
  if (config.projected && !classes) {
    for (const file of files) {
      if (!erasableFile.test(file)) continue;
      const text = ts.sys.readFile(file);
      if (text === undefined) continue;
      const result = isolatedTypeScript(file, text);
      if (typeof result === 'string') stripped.set(file, result);
      else diagnostics.push(result);
    }
    if (diagnostics.length) return { rejected: diagnostics, tagWarnings: [] };
  }
  const packs = selectPacks(ambient, config, files);
  diagnostics.push(...packs.diagnostics);
  const { program, others, calls, packSources, annotations, ...rewritten } = rewriteProgram(
    { files, others: otherFiles, ambient, proposed: roots[0], native, loadProof, stripped },
    options,
    packs,
    config,
    request,
  );
  for (const file of classes ? [] : others)
    if (!rewritten.sourceHost.getSourceFile(file, ts.ScriptTarget.ES2022))
      diagnostics.push({
        file,
        line: 1,
        column: 1,
        message: 'Cannot read this file, so nothing shows what it changes',
      });
  // Bind declarations before reading JSDoc contract tags.
  const checker = program.getTypeChecker();
  if (!rewritten.methodFiles) {
    configureSchemas(checker, config.schemaPlugins);
    registerClasses(program);
  }
  const globals = [...(classes?.globals ?? []), ...packs.globals];
  if (!config.projected)
    globals.push(
      ...program
        .getSourceFiles()
        .filter((file) => !platformFile(file))
        .flatMap(globalValues),
    );
  const taken = globals.filter(({ text }) => limitName.test(text) || calls.has(text));
  const { noUncheckedIndexedAccess, strictNullChecks, strict } = config.compilerOptions ?? {};
  // The same files with an option of the project that the checks do not use.
  const programWith = (option: ts.CompilerOptions) =>
    ts.createProgram(
      program.getRootFileNames(),
      { ...options, ...option },
      { ...rewritten.host, getSourceFile: (path) => program.getSourceFile(path) },
    );
  // The types that the project gives to a read by index. See `untrustedStatements`.
  const indexed =
    !config.projected && noUncheckedIndexedAccess
      ? programWith({ noUncheckedIndexedAccess }).getTypeChecker()
      : undefined;
  // No proof covers null and undefined in place of another value if the project turns `strictNullChecks` off.
  let loose: ts.Program | undefined;
  const withoutNullChecks =
    (strictNullChecks ?? strict) === false ? () => (loose ??= programWith({ strictNullChecks: false })) : undefined;
  // No projected statements or declarations remain to inspect. The ordinary
  // pass already checked the project. Keep its checker and registrations intact.
  const { problems, untrusted, errorsBehind, unsetField }: ReturnType<typeof inspectProgram> = rewritten.methodFiles
    ? { problems: [], untrusted: new Map(), errorsBehind: () => [], unsetField: undefined }
    : inspectProgram(
        program,
        options,
        files,
        ambient,
        packs,
        taken,
        config.projected,
        indexed,
        () => withoutNullChecks?.().getTypeChecker() ?? checker,
        request.acceptErrors,
      );
  if (problems.length)
    return { rejected: [...diagnostics, ...problems], program, errorsBehind, tagWarnings: rewritten.tagWarnings };
  const contracts = loadContracts(packSources, packs);
  diagnostics.push(...contracts.diagnostics);
  /** The rewritten form of a file, which maps positions back to the original. */
  const parsedSource = (file: string): Parsed | undefined => {
    const written = sourceOfMethod(file);
    if (written === undefined) return native.get(resolve(file)) ?? annotations.get(resolve(file));
    const parsed = annotations.get(resolve(written));
    const labeled = parsed?.labeled ?? ((d) => d);
    return { text: '', bind() {}, ...parsed, original: (d) => labeled({ ...d, file: written }) };
  };
  if (!classes && !config.projected) {
    let found: WrongStore | undefined;
    registerWrong(checker, (cls, key, isStatic, explicitResult) => {
      const own = program.getSourceFiles().filter((file) => !file.isDeclarationFile && !platformFile(file));
      const original = (loc: Location) => parsedSource(loc.file)?.original({ ...loc, message: '' }) ?? loc;
      found ??= wrongStores(
        program,
        own,
        (path) => path,
        original,
        new Map(),
        [],
        (...field) => unsetField?.(...field),
        withoutNullChecks,
      );
      return found(cls, key, isStatic, undefined, explicitResult);
    });
  }
  if (!classes) diagnostics.push(...unlistedContracts(program, packs));
  return {
    ...rewritten,
    program,
    checker,
    options,
    files,
    others,
    native,
    generatedClasses: classes?.generated,
    approved: packs.approved,
    /** Bundled packs that this run may not use. */
    unapproved: packs.bundled.filter((path) => !packs.trusted(path)),
    /** Declaration files that the program read, without those of the platform. */
    declarationFiles: program
      .getSourceFiles()
      .filter(
        (source) =>
          source.isDeclarationFile && !platformFile(source) && !packs.bundled.includes(resolve(source.fileName)),
      )
      .map((source) => source.fileName),
    globals,
    untrusted,
    errorsBehind,
    unsetField,
    withoutNullChecks,
    libs: contracts.libs,
    /** The sources of the packs that proofs may use. */
    contracts: contracts.declarations,
    parsedSource,
    diagnostics,
  };
}
