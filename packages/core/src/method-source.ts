import { typedClassTree } from './syntax.js';
import { memberPlace, type Overrider } from './patches.js';
import { MethodSymbols } from './method-symbols.js';
import { basename, resolve } from 'node:path';
import ts from 'typescript';
import { declarationFile, describedScript, javascriptFile, mapped, methodFile } from './extensions.js';
import { methodContracts } from './jsdoc.js';
import { withNumericTypes } from './jsdoc-numeric.js';
import type { Options } from './verify.js';
import type { ClassInputs, ClassScope } from './load-program.js';
import { libraryTypes, type Libraries } from './library.js';
import { hiddenMisfits, lostMember, unsetNames } from './undone-checks.js';
import { locate } from './unsupported.js';
import type { UnsetField } from './early-reads.js';
import type { OtherMap, SeenAs, WrongStore } from './wrong-stores.js';

const core = '@verifyscript/core';

/** A file with the contract of each method in its body, and a checker that knows only this file. */
interface MethodSource {
  source: ts.SourceFile;
  /**
   * It resolves the names of the file, of the standard library and of `@verifyscript/core`. Every other
   * import has the type `any`, and nobody reports the type errors, so no proof may rely on a type.
   */
  checker: ts.TypeChecker;
  /**
   * What does not fit where the code stores it, in the order of the file. Unlike `checker`, this knows the types of
   * what the file imports.
   */
  misfits: () => readonly Misfit[];
  /** Whether the type named in module scope has only object members and excludes primitives. */
  objectType: (name: string) => boolean;
}

/** A type error that says that a value does not fit, at a place in the file without the contracts. */
export interface Misfit {
  /** Members of a fresh record unaffected by a missing value. */
  unaffected?: string[];
  start: number;
  end: number;
  message: string;
  /** Code can invalidate the test that narrowed this value. */
  invalidated?: boolean;
  /** The value of an assignment fits if it is not null, or if it is one of the literals of the type. */
  provable: boolean;
  /** The value of an assignment is a parameter with several types, such as an optional one, and one of them fits. */
  parameter?: boolean;
  /** It is about an argument of a call, which matters only to a store of the parameter. */
  argument?: boolean;
  /** The value is an object that can be missing, so code that reads a member of it throws. */
  missing?: boolean;
}

// Errors about an unknown name or module do not count, because the program does not have every file.
const misfitCodes = new Set([2322, 2345, 2356, 2362, 2363, 2365, 2405, 2447, 2559, 2739, 2740, 2741, 2769, 2790, 2820]);

/** How the value of an assignment to the node at a place can fit although its type does not. */
function mayFit(
  source: ts.SourceFile,
  start: number,
  end: number,
  checker: ts.TypeChecker,
): Pick<Misfit, 'provable' | 'parameter'> {
  const visit = (node: ts.Node): ts.BinaryExpression | undefined => {
    if (node.pos > start || node.end < end) return;
    if (
      !ts.isBinaryExpression(node) ||
      node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      node.left.getStart() !== start ||
      node.left.end !== end
    )
      return ts.forEachChild(node, visit);
    return node;
  };
  const store = visit(source);
  if (!store) return { provable: false };
  const type = checker.getTypeAtLocation(store.right);
  const types = type.isUnion() ? type.types : [type];
  const target = checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(store.left));
  const fits = (member: ts.Type) => checker.isTypeAssignableTo(member, target);
  const rest = types.filter(({ flags }) => !(flags & ts.TypeFlags.Null));
  const given = ts.isIdentifier(store.right) && checker.getSymbolAtLocation(store.right)?.valueDeclaration;
  return {
    // The solver can prove that the value is not null.
    provable: rest.length > 0 && rest.every(fits),
    parameter: !!given && ts.isParameter(given) && types.some(fits),
  };
}

/** The value that a place has or gets, if it is an object literal or the target of a store. */
function valueAt(source: ts.SourceFile, start: number, end: number): ts.Expression | undefined {
  const at = (node: ts.Node) => node.getStart() === start && node.end === end;
  const visit = (node: ts.Node): ts.Expression | undefined => {
    if (node.pos > start || node.end < end) return;
    if (ts.isObjectLiteralExpression(node) && at(node)) return node;
    if (ts.isParameter(node) && at(node) && ts.isConstructorDeclaration(node.parent)) return node.initializer;
    // TypeScript reports a missing field at the target.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && at(node.left))
      return node.right;
    if ((ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) && at(node.name)) return node.initializer;
    return ts.forEachChild(node, visit);
  };
  return visit(source);
}

/**
 * Whether an object literal only leaves out fields which can be undefined. The JavaScript
 * form of an interface cannot say that a field is optional. Another object can have such a field with any value, which
 * its type does not show, so its error stays.
 */
function leavesOutUndefined(literal: ts.Expression | undefined, checker: ts.TypeChecker): boolean {
  if (!literal || !ts.isObjectLiteralExpression(literal)) return false;
  const wanted = checker.getContextualType(literal);
  const type = wanted && checker.getNonNullableType(wanted);
  if (!type || type.isUnion() || literal.properties.some((p) => !p.name || ts.isComputedPropertyName(p.name)))
    return false;
  const given = checker.getTypeAtLocation(literal);
  return checker.getPropertiesOfType(type).every((field) => {
    const declared = checker.getTypeOfSymbolAtLocation(field, literal);
    const own = given.getProperty(field.name);
    return own
      ? checker.isTypeAssignableTo(checker.getTypeOfSymbolAtLocation(own, literal), declared)
      : declared.isUnion() && declared.types.some(({ flags }) => flags & ts.TypeFlags.Undefined);
  });
}

/** What does not fit where the code of a file stores it: its type errors that say so, and each {@link hiddenMisfits}. */
export function misfitsOf(
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  diagnostics: readonly ts.Diagnostic[],
  /** Why `new` can leave a field without a value. */
  unset: UnsetField,
  /** What {@link unsetNames} finds in the files of the program. */
  passed: ReturnType<typeof unsetNames>,
  /** The line of an offset, as the user wrote it. */
  lineOf: (offset: number) => number,
): Misfit[] {
  const errors = diagnostics.flatMap(({ code, start, length, messageText }) => {
    if (!misfitCodes.has(code) || start === undefined) return [];
    const end = start + length!;
    const value = valueAt(source, start, end);
    if (leavesOutUndefined(value, checker)) return [];
    const message =
      (value && lostMember(value, [], checker)) ??
      (typeof messageText === 'string' ? messageText : messageText.messageText);
    return { start, end, message, ...mayFit(source, start, end, checker) };
  });
  const hidden = hiddenMisfits(source, { checker, unset, passed }).map(
    ({ store, by, message, nullable, argument, missing, unaffected }): Misfit => {
      const change = by && `, and the code that line ${lineOf(by.getStart())} runs can change it after a check. `;
      return {
        start: store.getStart(),
        end: store.end,
        message: message + (change ? change + 'Copy it to a constant and check that' : ''),
        provable: nullable,
        ...(by && { invalidated: true }),
        ...(argument && { argument }),
        ...(missing && { missing }),
        ...(unaffected && { unaffected }),
      };
    },
  );
  return [...errors, ...hidden];
}

// TypeScript reads `Array<number, string>` as an array of numbers, and does not check a store in a `@readonly` field.
const forTypeScript = (text: string) =>
  text.replace(/\/\*\*[^]*?\*\//g, (comment) =>
    comment
      .replace(/\bArray<[^<>{}]*,[^<>{}]*>/g, (type) => '*'.padEnd(type.length))
      .replace(/@readonly\b/g, '@readOnly'),
  );

const parseScript = (path: string, text: string) =>
  withNumericTypes(ts.createSourceFile(path, forTypeScript(text), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS));

/** The files of the classes, read before the program of the run exists. */
export class MethodSources {
  readonly symbols: MethodSymbols;
  private readonly files = new WeakMap<ts.SourceFile, MethodSource>();
  /** Library types that the rejected methods use. */
  readonly unmodeled = new Set<string>();
  /** The global objects of a page that the projections name. */
  readonly page = new Set<string>();
  /** Paths of the files that the checked methods depend on. */
  readonly used = new Set<string>();
  private readonly copies = new WeakMap<ts.SourceFile, MethodSource>();
  private readonly shared = new Map<string, ts.SourceFile | undefined>();

  /**
   * The JavaScript forms of TypeScript files, which exist only in memory. An ordinary run has this map, also if it is
   * empty, and TypeScript has found every type there. An isolated run has none, and a type that nothing declares can be
   * a class in a file of that name.
   */
  readonly generated?: ClassInputs['generated'];
  /** Why a field of a class can hold a value of another type, from the {@link wrongStores} of an ordinary run. */
  readonly wrongStore?: WrongStore;
  /** The other classes whose type the code gives to an object of a class, both by their `classPlace`. */
  readonly seenAs?: SeenAs;
  /** Why a field of a class can have no value in a new object. */
  readonly unsetField?: UnsetField;
  /** The paths of the files of the run, which can lead to more files by their imports. */
  readonly inputs: readonly string[];
  /** What can stand for a built-in collection, from the {@link otherMaps} of an ordinary run. */
  readonly otherMap?: OtherMap;
  /** Why a file that no import connects can replace a method or an accessor of a class. */
  readonly replaced?: (cls: ts.ClassDeclaration, key: string) => string | undefined;
  /** The subclasses in other files that override a method, if an ordinary run has found that each can be checked. */
  readonly overridden?: (cls: ts.ClassDeclaration, key: string) => readonly Overrider[];
  /** Whether one class may derive from another one, if an ordinary run knows what the names in the files mean. */
  readonly mayDerive?: ClassScope['mayDerive'];
  readonly indirectStores?: ClassScope['indirectStores'];
  /** Whether a write in another file can change an object of a class, if an ordinary run knows the types there. */
  readonly mayWrite?: ClassScope['mayWrite'];
  readonly linked?: ClassInputs['linked'];
  readonly statics?: ClassScope['statics'];
  readonly browserObject?: ClassInputs['browserObject'];
  /** The members of built-ins that other code may replace, if an ordinary run has read that code. */
  readonly replacedNames?: (file: string) => ReadonlyMap<string, boolean> | undefined;
  /** Present only when selecting calls for the checked field summary experiment. */
  readonly frames?: Pick<Options, 'onCheckedFrame'>;
  /** Include skipped files in isolated source audits without making them proof roots. */
  readonly stripped: ReadonlyMap<string, string>;
  readonly auditInputs: readonly string[];

  constructor(
    readonly options: ts.CompilerOptions,
    /** Resolves `@verifyscript/core`. */
    private readonly host: ts.CompilerHost,
    /** Reads a file as it was written. */
    private readonly declarations: (path: string) => ts.SourceFile | undefined,
    readonly libs: () => Libraries,
    {
      classes,
      unsetField,
      inputs = [],
      frames,
      auditInputs = inputs,
      written,
      stripped = new Map<string, string>(),
    }: {
      classes?: (ClassInputs & ClassScope) | Pick<ClassInputs, 'generated'>;
      unsetField?: UnsetField;
      inputs?: readonly string[];
      frames?: Pick<Options, 'onCheckedFrame'>;
      auditInputs?: readonly string[];
      stripped?: ReadonlyMap<string, string>;
      written?: () => ts.Program;
    } = {},
  ) {
    this.inputs = inputs;
    this.stripped = stripped;
    this.auditInputs = auditInputs;
    this.frames = frames;
    this.unsetField = unsetField;
    this.generated = classes?.generated;
    if (classes && 'wrongStore' in classes) {
      this.wrongStore = classes.wrongStore;
      this.seenAs = classes.seenAs;
      this.otherMap = classes.otherMap;
      const originalPath = (file: string) => classes.generated.get(resolve(file))?.source.fileName ?? file;
      const place = (cls: ts.ClassDeclaration, key: string) =>
        memberPlace(originalPath(cls.getSourceFile().fileName), cls, key);
      this.replaced = (cls, key) => classes.replaced.get(place(cls, key));
      this.overridden = (cls, key) => classes.overridden.get(place(cls, key)) ?? [];
      this.mayDerive = classes.mayDerive;
      this.indirectStores = classes.indirectStores;
      this.mayWrite = classes.mayWrite;
      this.linked = classes.linked;
      this.statics = classes.statics;
      this.browserObject = classes.browserObject;
      this.replacedNames = (file) => classes.replacedNames.get(resolve(originalPath(file)));
    }
    this.symbols = new MethodSymbols(written);
  }

  /** The files that the method checker has parsed, for every method. */
  readonly parsed = new Map<string, ts.SourceFile>();

  /** The line in the file that the user wrote, also for the JavaScript form of a TypeScript file. */
  line(file: ts.SourceFile, position: number) {
    const form = this.generated?.get(resolve(file.fileName));
    const [source, at] = form ? [form.source, form.origin(position)] : [file, position];
    return source.getLineAndCharacterOfPosition(at).line + 1;
  }

  /** Record the library types that rejected code uses. */
  reject(node: ts.Node) {
    const file = node.getSourceFile();
    const own = this.copies.get(file);
    if (own) for (const type of libraryTypes(node, own.checker)) this.unmodeled.add(type);
  }

  private load(path: string) {
    const { shared } = this;
    if (!shared.has(path)) {
      const file = this.declarations(path);
      shared.set(
        path,
        file && (javascriptFile.test(path) || this.stripped.has(resolve(path))) ? parseScript(path, file.text) : file,
      );
    }
    return shared.get(path);
  }

  // This lookup only decides whether to keep a named import in the projection.
  // The projected program must resolve the binding and verify its proof.
  lemmaExports(file: ts.SourceFile, specifier: string) {
    const names = new Set<string>();
    if (!/^\.{1,2}\//.test(specifier)) return names;
    const { resolvedModule: found } = ts.resolveModuleName(specifier, file.fileName, this.options, this.host);
    const path = describedScript(found, file.fileName, specifier) ?? found?.resolvedFileName;
    if (!path || !javascriptFile.test(path)) return names;
    for (const fn of this.load(path)?.statements ?? []) {
      if (
        ts.isFunctionDeclaration(fn) &&
        fn.name &&
        fn.body &&
        fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
        ts.getJSDocTags(fn).some((t) => t.tagName.text === 'lemma')
      )
        names.add(fn.name.text);
    }
    if (names.size) this.lemmaFiles.add(resolve(path));
    return names;
  }

  /** The functions of each file that the projections of other files call. */
  readonly wanted = new Map<string, Set<string>>();
  private readonly importers = new Map<string, Set<string>>();
  /** Files whose projection failed as a whole. */
  private readonly refused = new Set<string>();

  /** Ask the projection of a file for a function that another projection calls. */
  want(file: string, name: string, importer: string) {
    const path = resolve(file);
    this.wanted.set(path, (this.wanted.get(path) ?? new Set()).add(name));
    this.importers.set(path, (this.importers.get(path) ?? new Set()).add(resolve(importer)));
  }

  /** Leave the file out of other projections, since its problem would stop them too. Returns these files. */
  refuse(file: string): Iterable<string> {
    this.refused.add(file);
    this.wanted.delete(file);
    return this.importers.get(file) ?? [];
  }

  /** Whether a projection can import another file: the import can have no other meaning. */
  canImport(file: string, importer: string) {
    const path = resolve(file);
    if (
      path === resolve(importer) ||
      this.refused.has(path) ||
      (!javascriptFile.test(path) && !this.stripped.has(path)) ||
      mapped(path)
    )
      return false;
    const name = './' + basename(path);
    const found = ts.resolveModuleName(name, path, this.options, this.host).resolvedModule?.resolvedFileName;
    // The projection of a script is read even if a declaration file is beside it.
    return !!found && (resolve(found) === path || declarationFile.test(found));
  }

  /** Whether a file is read only for the functions that others want. */
  onlyWanted(file: string) {
    return !this.inputs.includes(resolve(file)) && !this.lemmaFiles.has(resolve(file));
  }
  private readonly lemmaFiles = new Set<string>();

  read(file: ts.SourceFile): MethodSource {
    const known = this.files.get(file);
    if (known) return known;
    const { host, options } = this;
    const { text: contracts, origin } = methodContracts(file);
    const annotations = this.generated?.get(resolve(file.fileName))?.typed;
    const source = annotations
      ? typedClassTree(
          ts.createSourceFile(file.fileName, contracts, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS),
          annotations,
          origin,
        )
      : parseScript(file.fileName, contracts);
    // A comment such as `@ts-ignore` must not hide an error from `misfits`.
    Object.assign(source, { commentDirectives: undefined, checkJsDirective: undefined });
    const { parseDiagnostics } = source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
    if (parseDiagnostics.length) throw new Error('Cannot read the methods of ' + file.fileName);
    locate(source, (offset) => {
      const { line, character } = file.getLineAndCharacterOfPosition(Math.min(file.end, origin(offset)));
      return { file: methodFile(file.fileName), line: line + 1, column: character + 1 };
    });
    const own = resolve(file.fileName);
    const programOf = (linked: boolean) =>
      // TypeScript would otherwise add a synthetic jsx-runtime import even to a plain .ts file.
      ts.createProgram(
        [file.fileName],
        annotations && file.fileName.endsWith('.ts') ? { ...options, jsx: ts.JsxEmit.Preserve } : options,
        {
          ...host,
          getSourceFile: (givenPath) => {
            const path = resolve(givenPath);
            return path === own ? source : this.load(path);
          },
          resolveModuleNameLiterals: (literals, ...from) =>
            literals.map((literal) =>
              linked || literal.text === core
                ? host.resolveModuleNameLiterals!([literal], ...from)[0]!
                : { resolvedModule: undefined },
            ),
          resolveTypeReferenceDirectiveReferences: (references) =>
            references.map(() => ({ resolvedTypeReferenceDirective: undefined })),
        },
      );
    const program = programOf(false);
    const checker = program.getTypeChecker();
    // Each file has its own program. Avoid keeping the entire dependency graph alive for every file.
    let imported: WeakRef<ts.Program> | undefined;
    const linkedProgram = () => {
      const { imports: modules } = source as ts.SourceFile & { imports: readonly ts.StringLiteralLike[] };
      if (!modules.some(({ text }) => text !== core)) return program;
      const resolved = imported?.deref() ?? programOf(true);
      imported = new WeakRef(resolved);
      return resolved;
    };
    const objectType = (name: string) => {
      const types = linkedProgram().getTypeChecker();
      const symbol = types.resolveName(name, source, ts.SymbolFlags.Type, false);
      if (!symbol) return false;
      const type = types.getDeclaredTypeOfSymbol(
        symbol.flags & ts.SymbolFlags.Alias ? types.getAliasedSymbol(symbol) : symbol,
      );
      // Object identity assumes reflexivity and truthiness. Structural types such as
      // { toString(): string } or { length: number } can admit NaN or the empty string.
      const primitives = [
        types.getNumberType(),
        types.getStringType(),
        types.getBooleanType(),
        types.getBigIntType(),
        types.getESSymbolType(),
      ];
      return (type.isUnion() ? type.types : [type]).every(
        (member) =>
          !!(member.flags & ts.TypeFlags.Object) &&
          // Ordinary arrays need their own element and alias checks, including through a nullable alias.
          !types.isArrayType(member) &&
          !types.isTupleType(member) &&
          !primitives.some((t) => types.isTypeAssignableTo(t, member)),
      );
    };
    const findMisfits = () => {
      const linked = linkedProgram();
      const types = linked.getTypeChecker();
      const line = (offset: number) => this.line(file, origin(offset));
      const unset: UnsetField = (...field) => this.unsetField?.(...field);
      const passed = unsetNames([source], types, unset);
      return misfitsOf(source, types, linked.getSemanticDiagnostics(source), unset, passed, line).map((misfit) => ({
        ...misfit,
        start: origin(misfit.start),
        end: origin(misfit.end),
      }));
    };
    let misfits: Misfit[] | undefined;
    const found = { source, checker, objectType, misfits: () => (misfits ??= findMisfits()) };
    this.files.set(file, found);
    this.copies.set(source, found);
    return found;
  }
}
