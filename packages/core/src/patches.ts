import { basename, resolve } from 'node:path';
import ts from 'typescript';
import { hasContractTag } from './contract-expression.js';
import { memberKey, moduleWrites, wrapper } from './module-writes.js';
import { constantTable, resolveSymbol, type Constants } from './module-scope.js';
import { location, Unsupported } from './unsupported.js';
import { assigned } from './untrusted.js';

// Code that no check reads can replace a built-in object or method, or a method of a checked class. `moduleWrites` finds
// what it changes. This finds the checked code that depends on it.

/**
 * The first use of a built-in object or method, of the iterator of an array or of a default, all of which other code can
 * replace.
 * The value of a constant can depend on one too. Operators, the length of an array or string and its elements are fixed.
 */
export function builtinUse(
  node: ts.Node,
  checker: ts.TypeChecker,
  constants: Constants,
  /** The names that are written, if only those can be replaced. `limits.max = 5` cannot change `Math.max`. */
  names?: ReadonlySet<string>,
): ts.Node | undefined {
  if (ts.isTypeNode(node)) return;
  // A read of a missing field reaches Object.prototype, and code that only reads a table calls built-in methods.
  if (!names && constantTable(node, checker, constants)) return node;
  if (ts.isIdentifier(node) && !['undefined', 'NaN', 'Infinity'].includes(node.text)) {
    const declarations = checker.getSymbolAtLocation(node)?.declarations;
    if (declarations?.some((d) => d.getSourceFile().isDeclarationFile))
      return declarations.every(ownLength) || (names && (!names.has(node.text) || isStatic(node))) ? undefined : node;
    const value = resolveSymbol(node, checker)?.valueDeclaration;
    if (value && value !== node.parent && ts.isVariableDeclaration(value) && constants.has(value) && value.initializer)
      return builtinUse(value.initializer, checker, constants, names) && node;
  }
  if (!names) {
    if (ts.isSpreadElement(node) || ts.isForOfStatement(node) || ts.isArrayBindingPattern(node)) return node;
    const field = inheritedField(node, checker);
    if (field) return field;
  }
  return ts.forEachChild(node, (child) => builtinUse(child, checker, constants, names));
}

const isStatic = ({ parent }: ts.Node) =>
  ts.isPropertyAccessExpression(parent) && ['Math', 'Number', 'Object'].includes(parent.expression.getText());

// The length of a typed array comes from an accessor of its prototype.
const ownLength = (d: ts.Declaration) =>
  ts.isPropertySignature(d) &&
  d.name.getText() === 'length' &&
  ts.isInterfaceDeclaration(d.parent) &&
  ['Array', 'ReadonlyArray', 'String'].includes(d.parent.name.text);

/** The name of a field that can be absent. An object without the field has the one of Object.prototype. */
function inheritedField(node: ts.Node, checker: ts.TypeChecker) {
  const optional = (symbol: ts.Symbol | undefined) => !!symbol && !!(symbol.flags & ts.SymbolFlags.Optional);
  if (ts.isBindingElement(node)) {
    const name = node.propertyName ?? node.name;
    if (node.initializer) return name;
    const key = ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name) ? undefined : memberKey(name);
    return key && optional(checker.getTypeAtLocation(node.parent).getProperty(key)) ? name : undefined;
  }
  if (!ts.isPropertyAccessExpression(node)) return;
  return optional(checker.getSymbolAtLocation(node.name)) ? node.name : undefined;
}

/** Fails at a syntax error, because the rest of such a file can be anything. */
export function readable(file: ts.SourceFile) {
  const [error] = (file as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics;
  if (!error) return;
  const at = file.statements.find(({ end }) => end >= error.start!) ?? file.endOfFileToken;
  throw new Unsupported(at, `TS${error.code} ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}`);
}

export function mayReplace({ node, message }: Unsupported) {
  const { file, line } = location(node);
  return `may be replaced by code that is not checked, at ${basename(file)}:${line}. ${message}`;
}

/**
 * Calls `found` for each name that code gives a value. TypeScript allows `(f as any) = g` for a function. In a script
 * a function in a block gives its value to the one of the file with the same name. A module is not told apart, since a
 * file with contracts can have an import that this package adds.
 */
export function assignments(node: ts.Node, found: (name: ts.Identifier) => void): void {
  if (ts.isIdentifier(node) && assigned(node)) found(node);
  if (
    ts.isFunctionDeclaration(node) &&
    node.name &&
    !ts.isSourceFile(node.parent) &&
    !ts.findAncestor(node.parent, ts.isFunctionLike)
  )
    found(node.name);
  ts.forEachChild(node, (child) => assignments(child, found));
}

/** A member of a class that a checked class uses, with the place in the checked class to report. */
export interface MemberUse {
  cls: ts.ClassDeclaration;
  key: string;
  /** A field. Only an accessor of a derived class changes how it is read. */
  data: boolean;
  /** Whether it is only used of the object that the method is called on. */
  self: boolean;
  /** Whether it is used through `super`, which no derived class can change. */
  above?: boolean;
  at: ts.Node;
}

/**
 * The other classes whose methods and accessors a checked class uses, also through another class, each with a place in
 * the checked class to report, and the members that it uses. A contract can only read a getter or a field. Comments have
 * no symbols, so that goes by name.
 */
export function usedClasses(user: ts.ClassDeclaration, checker: ts.TypeChecker, files: Iterable<ts.SourceFile>) {
  const found = new Map<ts.ClassDeclaration, ts.Node>();
  const members: MemberUse[] = [];
  const add = (d: ts.Declaration, key: string, self: boolean, at: ts.Node, above = false) => {
    const data = !ts.isMethodDeclaration(d) && !ts.isAccessor(d);
    // In JavaScript an assignment in the constructor declares a field.
    const cls = data ? ts.findAncestor(d, ts.isClassDeclaration) : d.parent;
    if (!cls || !ts.isClassDeclaration(cls) || cls.getSourceFile().isDeclarationFile) return;
    members.push({ cls, key, data, self, above, at });
    if (data || cls === user || found.has(cls)) return;
    found.set(cls, at);
    search(cls, at);
  };
  function search(cls: ts.ClassDeclaration, at?: ts.Node) {
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node)) {
        const above = node.expression.kind === ts.SyntaxKind.SuperKeyword;
        const self = above || node.expression.kind === ts.SyntaxKind.ThisKeyword;
        for (const d of checker.getSymbolAtLocation(node.name)?.declarations ?? [])
          add(d, node.name.text, self, at ?? node, above);
      }
      ts.forEachChild(node, visit);
    };
    visit(cls);
    const comments = cls.getFullText().match(/\/\*\*[\s\S]*?\*\//g) ?? [];
    const read = new Map<string, boolean>();
    for (const [, self, key] of comments.join('\n').matchAll(/(\bthis\s*)?\.\s*([\w$]+)/g))
      read.set(key!, !!self && read.get(key!) !== false);
    for (const [key, self] of read) members.push({ cls, key, data: true, self, at: at ?? cls });
    for (const file of read.size ? files : [])
      for (const other of file.statements)
        for (const member of ts.isClassDeclaration(other) ? other.members : [])
          if (ts.isGetAccessor(member) && read.has(member.name.getText()))
            add(member, member.name.getText(), read.get(member.name.getText())!, at ?? cls);
  }
  search(user);
  return { found, members };
}

/** A class in another file that overrides a member. */
export interface Overrider {
  file: string;
  name: string;
  /** What to say about a use of the member, if the two contracts cannot be compared. */
  problem?: string;
}

/** A name for a member of a class in a file. */
export const memberPlace = (file: string, cls: ts.ClassDeclaration, key: string) =>
  [resolve(file), cls.name?.text, key].join('\0');

const baseOf = (cls: ts.ClassLikeDeclaration) =>
  cls.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];

/** Every class of a file with a base class, also one in a function or an expression. */
export function derivedClasses(file: ts.SourceFile) {
  const found: ts.ClassLikeDeclaration[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isClassLike(node) && baseOf(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Whether a class derives from another one. A base class that cannot be told, such as a parameter, may be any class. */
export function mayDerive(
  cls: ts.ClassLikeDeclaration,
  from: ts.ClassLikeDeclaration,
  checker: ts.TypeChecker,
): boolean {
  const base = baseOf(cls);
  if (!base) return false;
  // `extends (Counter as any)` says nothing about the class.
  let expression: ts.Expression = base.expression;
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  if (wrapper(expression)) return true;
  const type = checker.getTypeAtLocation(base);
  return (type.isIntersection() ? type.types : [type]).some(({ symbol }) => {
    const d = (symbol as ts.Symbol | undefined)?.valueDeclaration;
    if (!d) return true;
    // The classes of the language and of packages do not derive from those of the program.
    if (d.getSourceFile().isDeclarationFile) return false;
    return !ts.isClassLike(d) || d === from || mayDerive(d, from, checker);
  });
}

/** Like `mayDerive`, but by names instead of types: with `const X: typeof Z = B`, the type of a base class `X` is wrong. */
export function namedBase(
  cls: ts.ClassLikeDeclaration,
  from: ts.ClassLikeDeclaration,
  checker: ts.TypeChecker,
): boolean {
  const base = baseOf(cls);
  if (!base) return false;
  const d = resolveSymbol(base.expression, checker)?.valueDeclaration;
  if (!d || !ts.isClassDeclaration(d) || d === from) return true;
  // Another class can be assigned to the name.
  return (!!d.name && moduleWrites(d.getSourceFile()).bindings.has(d.name.text)) || namedBase(d, from, checker);
}

/** Whether a class and its base class both have a contract for a method or a getter, so that the two can be compared. */
export function comparable(cls: ts.ClassLikeDeclaration, { cls: base, key }: MemberUse) {
  const kind = (of: ts.ClassLikeDeclaration) => {
    const members = of.members.filter((m) => m.name && (memberKey(m.name) ?? key) === key);
    const [found, ...more] = members.filter((m) => !ts.isSetAccessorDeclaration(m));
    const read = found && (ts.isMethodDeclaration(found) || ts.isGetAccessorDeclaration(found));
    return !more.length && read && !!found.body && hasContractTag(found) ? found.kind : undefined;
  };
  const own = kind(cls);
  return !!cls.name && ts.isClassDeclaration(cls) && ts.isSourceFile(cls.parent) && !!own && own === kind(base);
}

/** Whether a derived class declares another member in place of one that a checked class uses. */
export const overrides = (cls: ts.ClassLikeDeclaration, { key, data, above }: MemberUse) =>
  !above &&
  cls.members.some(
    (m) =>
      m.name &&
      !(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) &&
      !(data && ts.isPropertyDeclaration(m)) &&
      (memberKey(m.name) ?? key) === key,
  );
