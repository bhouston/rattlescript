import { validIntegerBounds } from './verified-es.js';
import {
  type Sort,
  type Range,
  type ReadMethod,
  integerDomain,
  numericSort,
  type ExternalMethod,
} from '@verifyscript/ir';
import { withinDomain, validReadWidth, validEncodingWidth } from './verified-ranges.js';
import { knownNumericType, packType } from './jsdoc-numeric.js';
import { matchesEncodingRange } from './verified-arithmetic.js';
import { rangePair } from './numeric-limits.js';
import { builtIn, declarationFile, implementationFile } from './extensions.js';
import { externalMethod, unionTypes } from './external.js';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export interface Library {
  /** The pack that declares the type. */
  file: string;
  elements?: Range;
  intrinsics?: Set<string>;
  fields: Map<string, LibraryField>;
  /** Fields that hold another library object, with the name of its interface. */
  objects: Map<string, { type: string; nullable?: true }>;
  methods: Map<string, ReadMethod>;
  external: Map<string, ExternalMethod>;
  /** Fields with a value that code or the platform can change, declared by `get` and `set`. No proof keeps one. */
  accessors: Map<string, Accessors>;
  /** The name of a class of a package that no contract describes. Only the types of its methods are known. */
  unknown?: string;
}
interface LibraryField {
  sort: Exclude<Sort, 'bigint'>;
  range?: Range;
  refinement?: string;
  nullable?: true;
  /** Code can set the field, and the contract of its setter says what a read gives then. */
  state?: true;
}
interface Accessors {
  get?: ExternalMethod;
  set?: ExternalMethod;
  /** The library objects that code can also store, such as a `CanvasGradient` in `fillStyle`. */
  objects?: string[];
}
export type Libraries = Map<string, Library>;

const contractPath = (name: string) =>
  declarationFile.test(name)
    ? resolve(name)
    : fileURLToPath(new URL('../contracts/' + name + '/index.d.ts', import.meta.url));

/**
 * List a pack's files, following `/// <reference path="..." />` as TypeScript does.
 * The compiler reports a missing file.
 */
export function contractFiles(name: string) {
  const files = new Set([contractPath(name)]);
  // Files added during the loop are visited too.
  for (const file of files)
    for (const { fileName } of ts.preProcessFile(ts.sys.readFile(file) ?? '', false).referencedFiles)
      if (declarationFile.test(fileName)) files.add(resolve(dirname(file), fileName));
  return [...files];
}

/** The approved contracts: files of the packs, names of the packages and files with `@trusted`. Approving a pack approves the files it references. */
export function approvals(names: string[]) {
  return new Set(
    names.flatMap((name) => {
      if (['es', 'dom', 'node'].includes(name) || declarationFile.test(name)) return contractFiles(name);
      // A file of the project with `@trusted`. A package can have such a name too, as in big.js.
      if (implementationFile(name)) return [name, resolve(name)];
      // An ambient module can have a longer name than a package, such as node:crypto or acme/math.
      if (!/^(?:@[^\s/]+\/)?[^\s./@\\][^\s\\]*$/.test(name))
        throw new Error('Expected es, dom, node, a package name or the path of a .d.ts or source file');
      return [name];
    }),
  );
}

/** Whether a file declares the platform: the default library or @types/node. */
export const platformFile = (source: ts.SourceFile) =>
  builtIn(source) || /[\\/]node_modules[\\/]@types[\\/]node[\\/]/.test(source.fileName);

const packs = resolve(dirname(contractPath('es')), '..') + sep;
/** Whether a file is one of the packs of this package. */
export const packFile = (source: Pick<ts.SourceFile, 'fileName'>) => resolve(source.fileName).startsWith(packs);

/** The bundled pack that a file belongs to, such as `dom`. */
export const packOf = (fileName: string) =>
  packFile({ fileName }) ? resolve(fileName).slice(packs.length).split(sep)[0] : undefined;

const viewNames = [
  'Float64Array',
  'Float32Array',
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
] as const;
export type ViewName = (typeof viewNames)[number] | 'DataView';
export const viewNamed = (name?: string) => viewNames.find((view) => view === name);
/** The kind of typed array that a type is. The project can declare a type with such a name. */
export function viewOf(type: ts.Type): ViewName | undefined {
  const symbol = type.getSymbol();
  const known = symbol?.declarations?.every((d) => platformFile(d.getSourceFile()) || packFile(d.getSourceFile()));
  return known ? (symbol?.name === 'DataView' ? 'DataView' : viewNamed(symbol?.name)) : undefined;
}

/** The library types that an expression, a declaration or a type uses, for one that has no model. */
export function libraryTypes(node: ts.Node, checker: ts.TypeChecker): string[] {
  const names: string[] = [];
  for (let at: ts.Node | undefined = node; at;) {
    const type = checker.getTypeAtLocation(at);
    // The object of a method call decides whether there is a contract, not its result.
    for (const { symbol } of ts.isCallExpression(at) ? [] : type.isUnion() ? type.types : [type])
      if (symbol?.declarations?.some((d) => platformFile(d.getSourceFile()))) names.push(symbol.name);
    at =
      ts.isExpressionStatement(at) ||
      ts.isCallExpression(at) ||
      ts.isPropertyAccessExpression(at) ||
      ts.isElementAccessExpression(at)
        ? at.expression
        : undefined;
  }
  return names;
}

const contractTag =
  /@(?:(?:requires|ensures|reads\s+\d+|encoding\s+(?:le|be|view)|intrinsic|float64)\b|(?:range|elements)\s+([^@*\r\n]+))/g;

// Whether a comment of a statement states a contract.
function tagged(text: string, onInterface: boolean) {
  return [...text.matchAll(/\/\*\*[^]*?\*\//g)].some(([comment]) =>
    [...comment.matchAll(contractTag)].some(
      // Prose after another tool's @range tag is not a contract.
      ([tag, bounds]) => /^@(?:requires|ensures)/.test(tag) || (onInterface && (!bounds || !!rangePair(bounds.trim()))),
    ),
  );
}

/** `declare module 'acme' { ... }`, which describes a package from any script file. */
export const ambientModule = (node: ts.Node): node is ts.ModuleDeclaration & { body: ts.ModuleBlock } =>
  ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name) && !!node.body && ts.isModuleBlock(node.body);

/**
 * The module of a pack with the contracts for a module of @types/node, which declares it as `fs` or as `node:fs`. The
 * name is another one, so that a pack never changes the types of a program.
 */
export const platformModule = (name: string) => 'verifyscript:' + name.replace(/^node:/, '');

/**
 * A block with contracts that neither `ambientContracts` nor an import can read: `declare global`, a module
 * augmentation, or anything but a function in an ambient module.
 */
export function unreadContracts(source: ts.SourceFile): ts.Node | undefined {
  const augments = ts.isExternalModule(source);
  return source.statements.find((node) => {
    if (!ambientModule(node) && !(ts.isModuleDeclaration(node) && node.name.getText(source) === 'global')) return false;
    let text = node.getFullText(source);
    if (!augments && ambientModule(node))
      for (const fn of node.body.statements.filter(ts.isFunctionDeclaration).toReversed())
        text = text.slice(0, fn.pos - node.pos) + text.slice(fn.end - node.pos);
    return tagged(text, true);
  });
}

/**
 * The contracts of an ordinary ambient `.d.ts` file, or undefined when it has none. Other declarations
 * are blanked, so positions stay valid. A kept statement must follow the rules for packs.
 * The functions of an ambient module are read where they are imported.
 */
export function ambientContracts(source: ts.SourceFile): ts.SourceFile | undefined {
  if (!source.isDeclarationFile || ts.isExternalModule(source)) return;
  const { text } = source;
  const numeric = (node: ts.Node): boolean =>
    (ts.isTypeReferenceNode(node) && !!packType(node)) || !!ts.forEachChild(node, numeric);
  const kept = source.statements.filter((node) => {
    const onInterface = ts.isInterfaceDeclaration(node);
    return !ambientModule(node) && (tagged(node.getFullText(source), onInterface) || (onInterface && numeric(node)));
  });
  if (!kept.length) return;
  // Blank each gap once. Replacing one statement at a time copies the whole file for each declaration.
  const parts: string[] = [];
  let end = 0;
  const blank = (until: number) => text.slice(end, until).replace(/[^\r\n]/g, ' ');
  for (const node of kept) {
    parts.push(blank(node.pos), text.slice(node.pos, node.end));
    end = node.end;
  }
  parts.push(blank(source.statements.end), text.slice(source.statements.end));
  return ts.createSourceFile(source.fileName, parts.join(''), ts.ScriptTarget.ES2022, true);
}

/** An invalid contract declaration. */
export class PackError extends Error {
  constructor(
    readonly file: string,
    readonly line: number,
    readonly reason: string,
  ) {
    super(file + ':' + line + ' ' + reason);
  }
}

/** The files of TypeScript's own library that `options` select. `read` supplies a file by its name. */
export function* libraryFiles(options: ts.CompilerOptions, read: (name: string) => ts.SourceFile | undefined) {
  const names = new Set(options.lib ?? [ts.getDefaultLibFileName(options)]);
  // Files added during the loop are visited too.
  for (const file of names) {
    const source = read(file);
    for (const { fileName } of source?.libReferenceDirectives ?? []) names.add(`lib.${fileName.toLowerCase()}.d.ts`);
    if (source) yield source;
  }
}

/**
 * Which interfaces and members TypeScript already knows from its own library. This includes inherited members
 * and every index signature.
 */
export function libraryMembers(options: ts.CompilerOptions, read: (name: string) => ts.SourceFile | undefined) {
  const interfaces = new Map<string, { members: Set<string>; bases: string[] }>();
  for (const source of libraryFiles(options, read)) {
    for (const node of source.statements) {
      if (!ts.isInterfaceDeclaration(node)) continue;
      const entry = interfaces.get(node.name.text) ?? { members: new Set(), bases: [] };
      interfaces.set(node.name.text, entry);
      for (const member of node.members)
        // The `@requires` clauses of a pack exclude an undefined result, as in `Float64Array.at`.
        if (!ts.isMethodSignature(member) || !/\bundefined$/.test(member.type?.getText(source) ?? ''))
          entry.members.add(memberName(member));
      for (const base of node.heritageClauses?.flatMap((clause) => clause.types) ?? [])
        entry.bases.push(base.expression.getText(source));
    }
  }
  return function declares(name: string, member?: ts.TypeElement): boolean {
    if (!member) return interfaces.has(name);
    if (ts.isIndexSignatureDeclaration(member)) return true;
    const entry = interfaces.get(name);
    return !!entry && (entry.members.has(memberName(member)) || entry.bases.some((base) => declares(base, member)));
  };
}

const memberName = (member: ts.TypeElement) => (member.name && ts.isIdentifier(member.name) ? member.name.text : '');

/**
 * The part of a pack that TypeScript reads. A member that its own library declares is left out, so that a pack
 * never changes the types of a program. Numeric types become plain numbers, without global type aliases.
 * Keep the original tree for contract validation and evidence.
 */
export function packForChecker(source: ts.SourceFile, declared?: ReturnType<typeof libraryMembers>) {
  let text = '',
    start = 0;
  function visit(node: ts.Node) {
    if (ts.isTypeReferenceNode(node) && packType(node)) {
      text += source.text.slice(start, node.getStart(source)) + 'number';
      start = node.end;
    } else if (
      (ts.isTypeElement(node) && declared?.((node.parent as ts.InterfaceDeclaration).name.text, node)) ||
      // Even an empty interface can conflict with a native package's class declaration.
      (ts.isInterfaceDeclaration(node) &&
        declared?.(node.name.text) &&
        node.members.every((member) => declared(node.name.text, member)))
    ) {
      text += source.text.slice(start, node.pos);
      start = node.end;
    } else if (!ambientModule(node)) ts.forEachChild(node, visit);
  }
  visit(source);
  return start
    ? ts.createSourceFile(source.fileName, text + source.text.slice(start), ts.ScriptTarget.ES2022, true)
    : source;
}

function numericParameter(p: ts.ParameterDeclaration, offset = false) {
  return (
    ts.isIdentifier(p.name) &&
    p.name.text !== 'this' &&
    (p.type?.kind === ts.SyntaxKind.NumberKeyword ||
      (offset && ['int', 'NonNegativeInteger'].includes(packType(p.type) ?? ''))) &&
    !p.questionToken &&
    !p.dotDotDotToken &&
    !p.initializer
  );
}

function validIntrinsic(receiver: string, key: string, member: ts.MethodSignature | ts.PropertySignature) {
  if (ts.isPropertySignature(member))
    return (
      receiver === 'NumberConstructor' &&
      ['MAX_SAFE_INTEGER', 'MIN_SAFE_INTEGER', 'MAX_VALUE', 'MIN_VALUE'].includes(key) &&
      member.type?.kind === ts.SyntaxKind.NumberKeyword &&
      member.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)
    );
  if (member.typeParameters) return false;
  const args = member.parameters;
  if (receiver === 'NumberConstructor')
    return (
      ['isFinite', 'isInteger', 'isSafeInteger', 'isNaN'].includes(key) &&
      member.type?.kind === ts.SyntaxKind.BooleanKeyword &&
      args.length === 1 &&
      numericParameter(args[0])
    );
  if (member.type?.kind !== ts.SyntaxKind.NumberKeyword) return false;
  if (key === 'min' || key === 'max') {
    const rest = args[0];
    return (
      (args.length === 1 &&
        rest.dotDotDotToken &&
        rest.type &&
        ts.isArrayTypeNode(rest.type) &&
        rest.type.elementType.kind === ts.SyntaxKind.NumberKeyword) ||
      (args.length === 2 && args.every((arg) => numericParameter(arg)))
    );
  }
  return (
    ['abs', 'fround', 'floor', 'ceil', 'round', 'sign', 'trunc', 'imul', 'clz32'].includes(key) &&
    args.length === (key === 'imul' ? 2 : 1) &&
    args.every((arg) => numericParameter(arg))
  );
}

// Field types that take no tags.
const plainSorts = new Map<ts.SyntaxKind | undefined, 'boolean' | 'string'>([
  [ts.SyntaxKind.BooleanKeyword, 'boolean'],
  [ts.SyntaxKind.StringKeyword, 'string'],
]);

// A deliberately small, data-only vocabulary. Invalid definitions must never
// turn into assumptions by silently dropping unknown or misspelled tags.
export function loadLibraries(sources: ts.SourceFile[], loaded: Libraries = new Map()): Libraries {
  const libs: Libraries = new Map();
  // The types that a field can refer to, also before their declaration.
  const interfaces = new Set(loaded.keys());
  for (const source of sources)
    for (const node of source.statements) if (ts.isInterfaceDeclaration(node)) interfaces.add(node.name.text);
  for (const name of ['Math', 'NumberConstructor']) interfaces.delete(name);
  for (const source of sources) {
    function reject(node: ts.Node, reason: string): never {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      throw new PackError(source.fileName, line, reason);
    }
    // TypeScript can silently detach a JSDoc block, e.g. when a second
    // block intervenes. A lost precondition would make calls unsound.
    const unbound = new Set<number>();
    const scanner = ts.createScanner(ts.ScriptTarget.ES2022, false, ts.LanguageVariant.Standard, source.text);
    for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
      if (token !== ts.SyntaxKind.MultiLineCommentTrivia || !scanner.getTokenText().startsWith('/**')) continue;
      for (const match of scanner
        .getTokenText()
        .matchAll(/@(?:requires|ensures|float64|elements|range|reads|encoding|intrinsic)\b/g))
        unbound.add(scanner.getTokenStart() + match.index);
    }
    for (const node of source.statements) {
      // An import reads the functions of a module. See `platformModule`.
      if (ambientModule(node)) {
        for (const at of unbound) if (node.pos <= at && at < node.end) unbound.delete(at);
        continue;
      }
      if (
        !ts.isInterfaceDeclaration(node) ||
        node.typeParameters ||
        node.heritageClauses ||
        node.modifiers ||
        // A pack can name an object that has nothing to state, such as a gradient.
        (!node.members.length && !packFile(source))
      )
        reject(node, 'Expected an ambient interface with members');
      const name = node.name.text;
      if (knownNumericType(name)) reject(node, 'Reserved numeric type ' + name);
      if (libs.has(name) || loaded.has(name)) reject(node, 'Duplicate interface ' + name);
      const lib: Library = {
        file: source.fileName,
        fields: new Map(),
        objects: new Map(),
        methods: new Map(),
        external: new Map(),
        accessors: new Map(),
      };
      if (name === 'Math' || name === 'NumberConstructor') lib.intrinsics = new Set();
      const pending = new Map<string, ts.MethodSignature>();
      const accessors: ts.AccessorDeclaration[] = [];
      libs.set(name, lib);
      const tagsOnType = ts.getJSDocTags(node);
      if (tagsOnType.length) {
        const tag = tagsOnType[0];
        unbound.delete(tag.getStart(source));
        const bounds = typeof tag.comment === 'string' && rangePair(tag.comment);
        if (tagsOnType.length !== 1 || tag.tagName.text !== 'elements' || !bounds)
          reject(node, 'Expected @elements min max');
        const { min, max } = bounds;
        if (!validIntegerBounds(min, max)) reject(node, 'Invalid element range');
        lib.elements = { min, max };
      }
      let hasIndex = false;
      for (const member of node.members) {
        const tags = ts.getJSDocTags(member);
        for (const tag of tags) unbound.delete(tag.getStart(source));
        if (ts.isIndexSignatureDeclaration(member)) {
          const domain = integerDomain(packType(member.type));
          if (domain) {
            if (lib.elements && (lib.elements.min < domain.min || lib.elements.max > domain.max))
              reject(member, 'Element range exceeds declared type');
            lib.elements ??= domain;
          }
          if (
            !lib.elements ||
            hasIndex ||
            tags.length ||
            member.parameters.length !== 1 ||
            !numericParameter(member.parameters[0]) ||
            (!domain && member.type.kind !== ts.SyntaxKind.NumberKeyword) ||
            !member.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)
          )
            reject(member, 'Expected one readonly numeric index signature with @elements');
          hasIndex = true;
          continue;
        }
        const accessor = ts.isAccessor(member);
        if (
          (!ts.isPropertySignature(member) && !ts.isMethodSignature(member) && !accessor) ||
          !ts.isIdentifier(member.name) ||
          (!accessor && member.questionToken)
        )
          reject(member, 'Expected a required field or method');
        const key = member.name.text;
        if (
          // A field can have both `get` and `set`.
          accessors.some((a) => a.name.getText(source) === key && !(accessor && a.kind !== member.kind)) ||
          lib.fields.has(key) ||
          lib.objects.has(key) ||
          lib.methods.has(key) ||
          pending.has(key) ||
          lib.intrinsics?.has(key)
        )
          reject(member, 'Duplicate member ' + key);
        if (accessor) {
          if (lib.intrinsics || member.body) reject(member, 'Expected a field without get and set');
          accessors.push(member);
          continue;
        }
        if (
          ts.isMethodSignature(member) &&
          (tags.some((t) => t.tagName.text === 'requires' || t.tagName.text === 'ensures') ||
            (!tags.length &&
              !lib.intrinsics &&
              (packType(member.type) || member.parameters.some((p) => packType(p.type)))))
        ) {
          pending.set(key, member);
          continue;
        }
        if (lib.intrinsics) {
          if (
            tags.length !== 1 ||
            tags[0].tagName.text !== 'intrinsic' ||
            tags[0].comment ||
            !validIntrinsic(name, key, member)
          )
            reject(member, 'Invalid ' + name + ' intrinsic');
          lib.intrinsics.add(key);
          continue;
        }
        // A field can add `| null` to its type.
        const union = ts.isPropertySignature(member) && member.type && ts.isUnionTypeNode(member.type) && member.type;
        const nullable =
          union &&
          union.types.length === 2 &&
          ts.isLiteralTypeNode(union.types[1]!) &&
          union.types[1].literal.kind === ts.SyntaxKind.NullKeyword &&
          ({ nullable: true } as const);
        const type = nullable ? union.types[0]! : member.type;
        const alias = packType(type);
        const plain = ts.isPropertySignature(member) && plainSorts.get(type?.kind);
        const sort = plain || numericSort(alias);
        if (sort && sort !== 'number') {
          if (
            !ts.isPropertySignature(member) ||
            tags.length ||
            !member.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)
          )
            reject(member, `Expected readonly ${plain || 'floating'} field without range tags`);
          lib.fields.set(key, { sort, ...(alias && { refinement: alias }), ...nullable });
          continue;
        }
        const target =
          !alias && ts.isPropertySignature(member) && type && ts.isTypeReferenceNode(type) && type.getText(source);
        if (target && interfaces.has(target)) {
          if (tags.length || !member.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword))
            reject(member, 'Expected readonly object field without range tags');
          lib.objects.set(key, { type: target, ...nullable });
          continue;
        }
        if (!alias && type?.kind !== ts.SyntaxKind.NumberKeyword)
          reject(member, 'Expected a numeric, boolean, string or library object field, or a read method');
        const domain = integerDomain(alias);
        const rangeTag = tags.find((tag) => tag.tagName.text === 'range');
        const range = rangeTag?.comment;
        const pair = rangeTag ? typeof range === 'string' && rangePair(range) : domain;
        if (!pair) reject(member, 'Expected @range min max');
        const { min, max } = pair;
        if (!validIntegerBounds(min, max)) reject(member, 'Invalid safe integer range');
        if (domain && !withinDomain(min, max, domain.min, domain.max)) reject(member, 'Range exceeds declared type');
        const rangeCount = rangeTag ? 1 : 0;
        if (ts.isPropertySignature(member)) {
          if (tags.length !== rangeCount || !member.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword))
            reject(member, 'Expected readonly property with only @range');
          lib.fields.set(key, {
            sort: 'number',
            range: { min, max },
            ...(alias && { refinement: alias }),
            ...nullable,
          });
        } else {
          const reads = tags.find((tag) => tag.tagName.text === 'reads')?.comment;
          const width = Number(reads);
          const encodingTag = tags.find((tag) => tag.tagName.text === 'encoding');
          const [offset, endian] = member.parameters;
          if (
            tags.length !== rangeCount + (encodingTag ? 2 : 1) ||
            typeof reads !== 'string' ||
            !/^\d+$/.test(reads.trim()) ||
            !Number.isSafeInteger(width) ||
            !validReadWidth(width) ||
            member.typeParameters ||
            !offset ||
            !numericParameter(offset, true) ||
            member.parameters.length > 2 ||
            (endian &&
              (name !== 'DataView' ||
                !ts.isIdentifier(endian.name) ||
                !endian.questionToken ||
                endian.type?.kind !== ts.SyntaxKind.BooleanKeyword ||
                endian.initializer ||
                endian.dotDotDotToken))
          )
            reject(member, 'Expected @reads width and a single required numeric offset');
          const spec: ReadMethod = { width, min, max };
          if (encodingTag) {
            const encoding = encodingTag.comment;
            if (encoding !== 'le' && encoding !== 'be' && encoding !== 'view')
              reject(member, 'Expected @encoding le, be or view');
            if (!validEncodingWidth(width)) reject(member, 'Expected @encoding width 1, 2 or 4');
            const modulus = 256 ** width;
            if (!matchesEncodingRange(min, max, modulus / 2))
              reject(member, 'Integer range does not match @encoding width');
            if (
              (encoding === 'view') !== (name === 'DataView') ||
              Boolean(endian) !== (encoding === 'view' && width > 1)
            )
              reject(member, 'Incompatible @encoding and byte order parameter');
            if (lib.elements && (lib.elements.min !== 0 || lib.elements.max !== 255))
              reject(member, 'Encoded reads require unsigned byte elements');
            spec.encoding = encoding;
          }
          if (name === 'DataView') spec.lengthField = 'byteLength';
          if (endian) spec.littleEndian = true;
          lib.methods.set(key, spec);
        }
      }
      // Resolve this.field after all fields have been declared.
      for (const [key, member] of pending) lib.external.set(key, externalMethod(name + '.' + key, member, lib, reject));
      for (const member of accessors) {
        const key = (member.name as ts.Identifier).text;
        const get = ts.isGetAccessor(member);
        const own = accessors.find((a) => ts.isGetAccessor(a) && a.name.getText(source) === key);
        const spec = externalMethod(name + '.' + key, member, lib, reject, own?.type);
        if (spec.params.length !== (get ? 0 : 1) || spec.params[0]?.optional || (spec.sort === 'void') === get)
          reject(member, get ? 'Expected a type for the value that a read gives' : 'Expected one required parameter');
        const types = get ? [] : unionTypes(member.parameters[0]!.type).slice(1);
        const objects = types.map((type) => type.getText(source));
        for (const [i, type] of types.entries())
          if (!interfaces.has(objects[i]!)) reject(type, 'Expected a library object after the scalar type');
        lib.accessors.set(key, {
          ...lib.accessors.get(key),
          [get ? 'get' : 'set']: spec,
          ...(objects.length && { objects }),
        });
      }
      // The contract of a setter makes the field an input, which a write changes.
      for (const [key, { get, set }] of lib.accessors) {
        if (!get || !set?.ensures.length) continue;
        const member = accessors.find((a) => ts.isGetAccessor(a) && a.name.getText(source) === key)!;
        if (
          ts.getJSDocTags(member).length ||
          (get.sort !== 'string' && get.sort !== 'boolean' && get.sort !== 'float64')
        )
          reject(
            member,
            'With @ensures on set, get can only have the type float64, boolean, string or a floating alias',
          );
        const refinement = packType(member.type);
        lib.fields.set(key, { sort: get.sort, ...(refinement && { refinement }), state: true });
        lib.accessors.get(key)!.get = undefined;
      }
      if (lib.elements && (lib.fields.get('length')?.range?.min ?? -1) < 0)
        reject(node, 'Indexed reads require a nonnegative length field');
      if (lib.methods.size) {
        const field = name === 'DataView' ? 'byteLength' : 'length';
        const range = lib.fields.get(field)?.range;
        if (!range || range.min < 0) reject(node, 'Read methods require a nonnegative ' + field + ' field');
      }
    }
    for (const offset of unbound) {
      const line = source.getLineAndCharacterOfPosition(offset).line + 1;
      throw new PackError(source.fileName, line, 'Expected a contract tag on its declaration');
    }
    if (!source.statements.length && !source.referencedFiles.length) reject(source, 'Empty contract pack');
  }
  return libs;
}

/** The global objects that the DOM pack declares as fields of `Window`, and that are never null. */
export const pageObjects = ['document', 'history', 'location', 'navigator', 'performance', 'screen'];

/** The global functions that every platform has and that change nothing for the caller. */
export const timerFunctions = ['clearTimeout', 'clearInterval'];

/** A variable that the platform declares and no code of the project does. */
export function platformGlobal(node: ts.Node, checker: ts.TypeChecker): node is ts.Identifier {
  if (!ts.isIdentifier(node)) return false;
  const values = checker
    .getSymbolAtLocation(node)
    ?.declarations?.filter((d) => !ts.isInterfaceDeclaration(d) && !ts.isTypeAliasDeclaration(d));
  return !!values?.length && values.every((d) => platformFile(d.getSourceFile()));
}
