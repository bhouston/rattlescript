import { relative } from 'node:path';
import ts from 'typescript';
import { isPattern } from './module-writes.js';
import { typescriptFile } from './extensions.js';
import type { Diagnostic } from './ir.js';
import { platformFile } from './library.js';
import { hasContractTag, trustedBody, unreadCode } from './contract-expression.js';
import { location } from './unsupported.js';

// A comment such as `@ts-ignore` hides a type error, so a declared type can be
// wrong. So can an overload that a project adds to a built-in method. A proof relies on types, so nothing that depends on such code can be
// checked. Dependencies are followed between top-level statements, by symbol.

/** Why a top-level statement cannot be relied on. `name` is the declaration to report, and `at` its place. */
export type Distrust = ((name: string, at: ts.Node) => Diagnostic) & {
  /** Any other problem of the function is reported instead, because it says more. */
  last?: true;
};
export type Untrusted = ReadonlyMap<ts.Node, Distrust>;

/** The top-level statement that contains a node. */
export function topLevel(givenNode: ts.Node): ts.Node {
  let node = givenNode;
  while (node.parent && !ts.isSourceFile(node.parent)) node = node.parent;
  return node;
}

// An interface or a type alias in a namespace or in `declare global`. The rest of that block has no say in its meaning.
const innerType = (node: ts.Node): node is ts.InterfaceDeclaration | ts.TypeAliasDeclaration =>
  (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) && ts.isModuleBlock(node.parent);

export const innerTypes = (node: ts.Node): ts.Node[] => {
  if (ts.isModuleDeclaration(node)) return node.body ? innerTypes(node.body) : [];
  if (!ts.isModuleBlock(node)) return innerType(node) ? [node] : [];
  return node.statements.flatMap(innerTypes);
};

/** The position of `@ts-nocheck`, which switches off every check of a file, or -1. */
export const uncheckedFile = (source: ts.SourceFile) => source.text.search(/@ts-nocheck/i);

/**
 * The type errors of a file that a run accepts because it checks only some functions. Each one counts like an error that
 * a comment on the line before it hides: no proof may depend on that code.
 */
export const acceptedErrors = new WeakMap<ts.SourceFile, readonly AcceptedError[]>();
export interface AcceptedError {
  start: number;
  problem: Diagnostic;
  /** See {@link staysInMember}. Only for an error that the project itself does not have. */
  inMember: boolean;
}

function suppression(source: ts.SourceFile, pos: number, where = ''): Diagnostic {
  const { line, character } = source.getLineAndCharacterOfPosition(pos);
  const message = 'TypeScript diagnostic suppressions are unsupported' + where;
  return { file: source.fileName, line: line + 1, column: character + 1, message };
}
/** The problem to report for a whole file with `@ts-nocheck`. */
export const fileSuppression = (source: ts.SourceFile) => suppression(source, uncheckedFile(source));

const advice = '. Fix the error and remove this comment';
const accepted = (source: ts.SourceFile, pos: number) =>
  acceptedErrors.get(source)?.find(({ start }) => start === pos)?.problem;
const within =
  (source: ts.SourceFile, pos: number): Distrust =>
  (name) =>
    accepted(source, pos) ?? suppression(source, pos, ` in ${name}${advice}`);
const usedBy =
  (source: ts.SourceFile, pos: number): Distrust =>
  (name) => {
    const problem = accepted(source, pos);
    if (problem) return { ...problem, message: `${name} uses code with a type error. ${problem.message}` };
    return suppression(source, pos, ` in code that ${name} uses${advice}`);
  };

// TypeScript's own list of the comments that hide an error on the next line of code.
const directives = (source: ts.SourceFile) =>
  (source as ts.SourceFile & { commentDirectives?: { range: ts.TextRange }[] }).commentDirectives ?? [];

/** Whether a file contains a comment that hides a type error. */
export const suppresses = (source: ts.SourceFile) =>
  directives(source).length > 0 || uncheckedFile(source) >= 0 || acceptedErrors.has(source);

// The lines on which TypeScript hides errors, with the position of the comment.
function commentedLines(source: ts.SourceFile): Map<number, number> {
  const lines = new Map<number, number>();
  const starts = source.getLineStarts();
  for (const { range } of directives(source)) {
    let line = source.getLineAndCharacterOfPosition(range.end).line;
    do lines.set(++line, range.pos);
    while (line < starts.length && /^\s*(?:\/\/.*)?$/.test(source.text.slice(starts[line], starts[line + 1]).trim()));
  }
  return lines;
}

// The same, with the lines that have an accepted error.
function suppressedLines(source: ts.SourceFile): Map<number, number> {
  const lines = commentedLines(source);
  for (const { start } of acceptedErrors.get(source) ?? []) {
    const { line } = source.getLineAndCharacterOfPosition(start);
    if (!lines.has(line)) lines.set(line, start);
  }
  return lines;
}

/** The top-level statements that can contain a hidden error, with the position of the comment. */
function suppressedStatements(source: ts.SourceFile): Map<ts.Node, number> {
  const found = new Map<ts.Node, number>();
  const unchecked = uncheckedFile(source);
  const lines = suppressedLines(source);
  if (!lines.size && unchecked < 0) return found;
  const line = (pos: number) => source.getLineAndCharacterOfPosition(pos).line;
  for (const node of [...source.statements, source.endOfFileToken]) {
    if (unchecked >= 0) found.set(node, unchecked);
    // No proof relies on the body of a trusted function. Its contract is on the first line.
    const body = trustedBody(node);
    const unread = (at: number) => !!body && line(body.getStart(source)) < at && at < line(body.end);
    for (const [at, pos] of lines)
      if (!found.has(node) && line(node.getStart(source, true)) <= at && at <= line(node.end) && !unread(at))
        found.set(node, pos);
  }
  return found;
}

// The body or value of a declaration if TypeScript takes the type from the declaration alone. With `voids`, also a body
// that gives no value.
function typedCode(d: ts.Node, checker: ts.TypeChecker, voids: boolean): ts.Node | undefined {
  if (ts.isFunctionLike(d) && 'body' in d) {
    if (d.type || ts.isSetAccessorDeclaration(d) || ts.isConstructorDeclaration(d)) return d.body;
    const result = voids && checker.getSignatureFromDeclaration(d)?.getReturnType();
    return result && result.flags & ts.TypeFlags.Void ? d.body : undefined;
  }
  if (!ts.isPropertyDeclaration(d) && !ts.isVariableDeclaration(d)) return;
  if (!d.type) return d.initializer && typedCode(d.initializer, checker, voids);
  // With `const x: A | B = value`, `typeof x` can be the member that the value has.
  const fixed =
    ts.isPropertyDeclaration(d) || (ts.isIdentifier(d.name) && !checker.getTypeAtLocation(d.name).isUnion());
  return fixed ? d.initializer : undefined;
}

/**
 * The code of a statement that cannot change the types that it declares: each body and value with a declared type.
 * TypeScript infers types from other code, and in JavaScript from every body.
 */
function privateCode(node: ts.Node, checker: ts.TypeChecker, voids = false): ts.Node[] {
  if (!typescriptFile.test(node.getSourceFile().fileName)) return [];
  if (ts.isVariableStatement(node))
    return node.declarationList.declarations.flatMap((d) => typedCode(d, checker, voids) ?? []);
  if (!ts.isClassDeclaration(node)) return [typedCode(node, checker, voids) ?? []].flat();
  // TypeScript finds the type of such a field in the constructor.
  const inferred = node.members.some((m) => ts.isPropertyDeclaration(m) && !m.type && !m.initializer);
  return node.members.flatMap((m) =>
    inferred && ts.isConstructorDeclaration(m) ? [] : (typedCode(m, checker, voids) ?? []),
  );
}

/** Whether a line has a part of a statement. */
function touches(node: ts.Node, line: number) {
  const source = node.getSourceFile();
  const starts = [...source.getLineStarts(), source.end];
  return starts[line]! < node.end && starts[line + 1]! > node.getStart(source, true);
}

/** Whether a statement itself can contain a hidden error. */
export const hidesError = (node: ts.Node) =>
  uncheckedFile(node.getSourceFile()) >= 0 ||
  [...suppressedLines(node.getSourceFile()).keys()].some((line) => touches(node, line));

/** Whether a hidden error in a statement can make its type wrong, and not only what its code does. */
function hidesType(node: ts.Node, checker: ts.TypeChecker) {
  const source = node.getSourceFile();
  if (uncheckedFile(source) >= 0) return true;
  const code = privateCode(node, checker);
  const starts = [...source.getLineStarts(), source.end];
  const errors = acceptedErrors.get(source) ?? [];
  // `wrongFields` follows an error that stays in a member, so only its own place matters.
  const wide = errors.flatMap((e) => (e.inMember ? [] : source.getLineAndCharacterOfPosition(e.start).line));
  // For any other error the whole line must be inside the code, because the comment hides every error of the line.
  return (
    [...commentedLines(source).keys(), ...wide].some(
      (line) =>
        touches(node, line) && !code.some((c) => c.getStart(source) < starts[line]! && starts[line + 1]! < c.end),
    ) ||
    errors.some(
      ({ start, inMember }) =>
        inMember &&
        node.getStart(source, true) <= start &&
        start < node.end &&
        !privateCode(node, checker, true).some((c) => c.getStart(source) <= start && start < c.end),
    )
  );
}

// A use of a value that can be null or undefined. `x.y` and `x()` throw then, but `x + 1` is NaN, which is no `int`.
const nullUses = [2531, 2532, 2533, 2721, 2722, 2723, 18047, 18048, 18049];

/** Whether the value that `x.y = value` stores would fit if it were not null or undefined. */
export function givesNil(target: ts.Node, checker: ts.TypeChecker) {
  const { parent } = target;
  if (!ts.isBinaryExpression(parent) || parent.left !== target || isPattern(parent)) return false;
  const type = checker.getTypeAtLocation(parent.right);
  const field = checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(target));
  const nil = ts.TypeFlags.Null | ts.TypeFlags.Undefined;
  return (type.isUnion() ? type.types : [type]).every((t) => t.flags & nil || checker.isTypeAssignableTo(t, field));
}

/**
 * Whether an error about null gives no other code a wrong value, except through a field of a class, which `wrongStores`
 * follows. It does not follow a field of an interface, of a plain object or of a generic class.
 */
export function staysInMember({ code, file, start, length }: ts.Diagnostic, checker: ts.TypeChecker): boolean {
  const use = nullUses.includes(code);
  if (!file || (!use && code !== 2322)) return false;
  const contained = (node: ts.Node): boolean => {
    if (start! < node.getStart(file) || node.end <= start!) return false;
    if (use) {
      const { parent } = node;
      const throws =
        node.getStart(file) === start &&
        node.end === start + length! &&
        (ts.isPropertyAccessExpression(parent) ||
          ts.isElementAccessExpression(parent) ||
          ts.isCallExpression(parent)) &&
        parent.expression === node;
      if (throws) return true;
    } else if (ts.isPropertyAccessExpression(node) && node.getStart(file) === start && assigned(node)) {
      const field = checker.getSymbolAtLocation(node.name)?.valueDeclaration;
      return !!field && ts.isPropertyDeclaration(field) && !field.parent.typeParameters && givesNil(node, checker);
    }
    return !!ts.forEachChild(node, contained);
  };
  return contained(file);
}

/**
 * Whether the only errors of a class are in the code of its members and stay there. The check of the class finds the
 * member with the error, so the other members can be checked.
 */
const onlyInMembers = (node: ts.Node, checker: ts.TypeChecker) =>
  ts.isClassDeclaration(node) &&
  ![...commentedLines(node.getSourceFile()).keys()].some((line) => touches(node, line)) &&
  !acceptedErrors
    .get(node.getSourceFile())
    ?.some(({ start, inMember }) => !inMember && node.pos <= start && start < node.end) &&
  !hidesType(node, checker);

/** The functions and classes that an isolated check of this file must leave out, by name. */
export function untrustedNames(source: ts.SourceFile): Map<string, { node: ts.Node; problem: Diagnostic }> {
  const found = new Map<string, { node: ts.Node; problem: Diagnostic }>();
  const direct = suppressedStatements(source);
  if (!direct.size) return found;
  const named = source.statements.flatMap((node): { node: ts.Node; name: string }[] =>
    ts.isVariableStatement(node)
      ? node.declarationList.declarations.map((d) => ({ node, name: d.name.getText(source) }))
      : (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name
        ? [{ node, name: node.name.text }]
        : [],
  );
  const origin = new Map<string, number>();
  const add = (node: ts.Node, name: string, pos: number, distrust: Distrust) => {
    if (found.has(name)) return;
    found.set(name, { node, problem: distrust(name, node) });
    origin.set(name, pos);
  };
  for (const { node, name } of named) {
    const pos = direct.get(node);
    if (pos !== undefined) add(node, name, pos, within(source, pos));
  }
  // An isolated check reads declarations by name, so any mention can be a use.
  for (const [used, pos] of origin)
    for (const { node, name } of named)
      if (
        source.text
          .slice(node.pos, trustedBody(node)?.getStart(source) ?? node.end)
          .match(/[\w$]+/g)
          ?.includes(used)
      )
        add(node, name, pos, usedBy(source, pos));
  return found;
}

/** Whether code gives a name a new value, directly or through a pattern. */
export function assigned(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.kind;
    return parent.left === node && op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment;
  }
  if (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) return parent.initializer === node;
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
    return parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken;
  return (
    (ts.isParenthesizedExpression(parent) ||
      ts.isAssertionExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isObjectLiteralElement(parent) ||
      ts.isSpreadElement(parent)) &&
    assigned(parent)
  );
}

/** Whether loading a declaration cannot throw, even if the types of other declarations are wrong. */
export function literalDeclaration(d: ts.VariableDeclaration): boolean {
  let value = d.initializer;
  if (value && ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.MinusToken) value = value.operand;
  return (
    !value ||
    ts.isArrowFunction(value) ||
    ts.isLiteralExpression(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword
  );
}

export function visitAll(node: ts.Node, visit: (node: ts.Node) => void, unread: readonly ts.Node[] = []) {
  if (unread.includes(node)) return;
  // No code depends on a link or on `@see`, and TypeScript reports an error if it resolves `{@link Type.member}`.
  if (ts.isJSDocLinkLike(node) || ts.isJSDocSeeTag(node)) return;
  visit(node);
  // JSDoc types are not children of the node that they describe.
  for (const doc of (node as ts.Node & { jsDoc?: ts.Node[] }).jsDoc ?? []) visitAll(doc, visit, unread);
  ts.forEachChild(node, (child) => visitAll(child, visit, unread));
}

/**
 * `N` in the type `N.T` or `N.M.T`. The name `T` leads to all that the type means, except in a file of the platform,
 * which nothing follows.
 */
function qualifiesType(node: ts.Node, checker: ts.TypeChecker): boolean {
  const { parent } = node;
  if (!ts.isQualifiedName(parent) && !ts.isPropertyAccessExpression(parent)) return false;
  const name = ts.isQualifiedName(parent) ? parent.right : parent.name;
  return (
    (name !== node &&
      !!checker
        .getSymbolAtLocation(name)
        ?.declarations?.every((d) => innerType(d) && !platformFile(d.getSourceFile()))) ||
    qualifiesType(parent, checker)
  );
}

// `m` in `m.f`, where `f` has a symbol of its own.
function namesMember({ parent }: ts.Node) {
  return (
    ts.isPropertyAccessExpression(parent) ||
    ts.isQualifiedName(parent) ||
    (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent) && !!parent.parent.qualifier)
  );
}

/** Every class and interface that a class or interface derives from, also through an alias, a call or another class. */
export function baseClasses(node: ts.ClassLikeDeclaration | ts.InterfaceDeclaration, checker: ts.TypeChecker) {
  const found = new Set<ts.Declaration>();
  const addType = (type: ts.Type): void => {
    if (type.isUnionOrIntersection()) type.types.forEach(addType);
    for (const d of type.getSymbol()?.declarations ?? [])
      if ((ts.isClassLike(d) || ts.isInterfaceDeclaration(d)) && d !== node && !found.has(d)) {
        found.add(d);
        addBases(d);
      }
  };
  // An expression such as `mixin(A)` can hide its type in an error, so look at each part of it.
  const addParts = (part: ts.Node): void => {
    const type = checker.getTypeAtLocation(part);
    addType(type);
    for (const signature of type.getConstructSignatures()) addType(signature.getReturnType());
    ts.forEachChild(part, addParts);
  };
  const addBases = (d: ts.ClassLikeDeclaration | ts.InterfaceDeclaration) => {
    for (const { types } of d.heritageClauses ?? [])
      for (const base of types) {
        addType(checker.getTypeAtLocation(base));
        addParts(base.expression);
      }
  };
  addBases(node);
  return found;
}

/**
 * Whether the code around `x`, `x.y` or `x[0]` gives it a narrower type than its declaration, as after
 * `assertNumber(x.y)` or `if (!isNumber(x)) throw e`. `x` is declared in another statement.
 */
function narrowed(x: ts.Node, user: ts.Node, checker: ts.TypeChecker): boolean {
  const symbol = ts.isIdentifier(x) ? symbolAt(x, checker) : undefined;
  const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  // Do not ask for the type of other names. For the name of an HTML element, TypeScript would report an error.
  if (
    !target?.declarations ||
    !(target.flags & (ts.SymbolFlags.Variable | ts.SymbolFlags.ValueModule | ts.SymbolFlags.Class))
  )
    return false;
  // Only a use of the variable has a narrower type, not a type, a member or the name of a declaration.
  if (
    ts.isPartOfTypeNode(x) ||
    ('name' in x.parent && x.parent.name === x && !ts.isShorthandPropertyAssignment(x.parent))
  )
    return false;
  if (ts.isQualifiedName(x.parent) && !inTypeQuery(x)) return false;
  if (target.declarations.every((d) => topLevel(d) === user)) return false;
  const differs = (declared: ts.Type | undefined, at: ts.Node) => {
    const type = checker.getTypeAtLocation(at);
    if (!declared || declared.flags & ts.TypeFlags.Any) return !(type.flags & ts.TypeFlags.Any);
    return !checker.isTypeAssignableTo(declared, type);
  };
  const member = (type: ts.Type, name: string | undefined) => {
    const object = checker.getApparentType(checker.getNonNullableType(type));
    const property = name === undefined ? undefined : object.getProperty(name);
    return property ? checker.getTypeOfSymbol(property) : (object.getNumberIndexType() ?? object.getStringIndexType());
  };
  const inPattern = (pattern: ts.BindingName): boolean =>
    !ts.isIdentifier(pattern) &&
    pattern.elements.some((e, i) => {
      if (ts.isOmittedExpression(e) || e.dotDotDotToken) return false;
      const key = e.propertyName ?? e.name;
      const name = ts.isArrayBindingPattern(pattern) ? String(i) : 'text' in key ? key.text : undefined;
      return differs(member(checker.getTypeAtLocation(pattern), name), e.name) || inPattern(e.name);
    });
  // The initializer of a constant can give it a narrower type too. That does not depend on another statement.
  const { valueDeclaration: d } = target;
  const value = d && ts.isVariableDeclaration(d) && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const && d.initializer;
  const from = value && checker.getTypeAtLocation(value);
  const own =
    from && !(from.flags & ts.TypeFlags.Any) && checker.isTypeAssignableTo(from, checker.getTypeAtLocation(x));
  if (!own && target.flags & ts.SymbolFlags.Variable && differs(checker.getTypeOfSymbol(target), x)) return true;
  for (let place = x; ; place = place.parent) {
    const { parent } = place;
    if (ts.isVariableDeclaration(parent)) return parent.initializer === place && inPattern(parent.name);
    if (ts.isPropertyAccessExpression(parent) || (ts.isQualifiedName(parent) && parent.left === place)) {
      const name = ts.isQualifiedName(parent) ? parent.right : parent.name;
      if (differs(member(checker.getTypeAtLocation(place), name.text), parent)) return true;
    } else if (ts.isElementAccessExpression(parent) && parent.expression === place) {
      const key = checker.getTypeAtLocation(parent.argumentExpression);
      const object = checker.getTypeAtLocation(place);
      const names = (key.isUnion() ? key.types : [key]).map((k) =>
        k.isStringLiteral() || k.isNumberLiteral() ? String(k.value) : undefined,
      );
      if (names.some((name) => differs(member(object, name), parent))) return true;
    } else if (!ts.isParenthesizedExpression(parent) && !ts.isNonNullExpression(parent)) return false;
  }
}

// The symbol of a name. A shorthand property is the variable that it reads.
const symbolAt = (node: ts.Node, checker: ts.TypeChecker) =>
  ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : checker.getSymbolAtLocation(node);

// Code that TypeScript follows from top to bottom to narrow the type of a variable.
const runs = (node: ts.Statement) =>
  !ts.isFunctionDeclaration(node) &&
  !ts.isInterfaceDeclaration(node) &&
  !ts.isTypeAliasDeclaration(node) &&
  !ts.isImportDeclaration(node) &&
  !ts.isExportDeclaration(node);

/** Whether a name only gives its type, as `x` and `y` in the types `typeof x.y` and `typeof import('./a.js').x.y`. */
export function inTypeQuery({ parent }: ts.Node): boolean {
  return (
    ts.isTypeQueryNode(parent) || ts.isImportTypeNode(parent) || (ts.isQualifiedName(parent) && inTypeQuery(parent))
  );
}

/** The property that a name in an object pattern reads, as in `const { width } = view`. */
function patternProperty(node: ts.Identifier | ts.StringLiteralLike, checker: ts.TypeChecker) {
  const { parent } = node;
  const read = ts.isBindingElement(parent)
    ? ts.isObjectBindingPattern(parent.parent) && parent.initializer !== node
    : ts.isObjectLiteralElement(parent) && parent.name === node && assigned(parent.parent);
  return read ? checker.getTypeAtLocation(parent.parent).getProperty(node.text) : undefined;
}

export const noReplacement = 'Declarations cannot replace a member of the standard library or @rattlescript/core';

/**
 * Whether a name refers to a built-in method in a way that one of the added overloads can affect.
 * A direct call that TypeScript resolves to a built-in declaration is not affected.
 */
function usesOverload(
  node: ts.Identifier | ts.StringLiteralLike,
  symbol: ts.Symbol | undefined,
  checker: ts.TypeChecker,
  overloads: ReadonlySet<ts.Declaration>,
): boolean {
  const added = (s: ts.Symbol | undefined) => !!s?.declarations?.some((d) => overloads.has(d));
  const { parent } = node;
  if (overloads.has(parent as ts.Declaration)) return false;
  // `const { filter } = xs`
  if (ts.isBindingElement(parent) && ts.isObjectBindingPattern(parent.parent) && parent.initializer !== node)
    return added(checker.getTypeAtLocation(parent.parent).getProperty(node.text));
  if (ts.isObjectLiteralElement(parent) && parent.name === node && assigned(parent.parent)) return true;
  // An array is assignable to a type with such a member, which then has the added overload.
  if (ts.isTypeElement(parent) && parent.name === node)
    return !!symbol && checker.getTypeOfSymbol(symbol).getCallSignatures().length > 0;
  // `number[]['filter']` and `Pick<number[], 'filter'>`
  if (ts.isLiteralTypeNode(parent))
    return ts.isIndexedAccessTypeNode(parent.parent) || ts.isTypeReferenceNode(parent.parent);
  if (!added(symbol)) return false;
  const access = parent;
  const call = access.parent;
  if (!ts.isPropertyAccessExpression(access) || !ts.isCallExpression(call) || call.expression !== access) return true;
  const signature = checker.getResolvedSignature(call) as ts.Signature & { compositeSignatures?: unknown };
  if (!signature?.declaration || signature.compositeSignatures || !platformFile(signature.declaration.getSourceFile()))
    return true;
  // While TypeScript tries an overload, it can give a callback parameter a type that it then keeps.
  const callbacks = (arg: ts.Node, expected?: ts.Type): boolean => {
    if (!ts.isArrowFunction(arg) && !ts.isFunctionExpression(arg))
      return !!ts.forEachChild(arg, (child) => callbacks(child));
    const [wanted] = expected?.getCallSignatures() ?? [];
    return arg.parameters.some((p, i) => {
      const parameter = wanted?.parameters[i];
      return (
        !p.type && !(parameter && checker.getTypeAtLocation(p) === checker.getTypeOfSymbolAtLocation(parameter, call))
      );
    });
  };
  return call.arguments.some((arg, i) => {
    const parameter = signature.parameters[i];
    return callbacks(arg, parameter && checker.getTypeOfSymbolAtLocation(parameter, call));
  });
}

const zodFile = /[\\/]node_modules[\\/]zod[\\/]/;

/** Errors that the contract of a function in a declaration file causes. It stands in a body, which is not allowed there. */
export const contractErrors = [1183, 2394, 2463, 2667, 18048];

// Two declarations that can contradict each other, of which TypeScript uses the first one, and an interface that is its
// own base.
const conflicts = [2300, 2323, 2403, 2451, 2528, 2687, 2717, 2310, 6200];

/** Whether all declarations of a module, such as `*.frag` in two files, give the default export the same type. */
function sameDefault(module: ts.Statement, start: number, checker: ts.TypeChecker): boolean {
  if (!ts.isModuleDeclaration(module)) return false;
  const all = (checker.getSymbolAtLocation(module.name)?.declarations ?? []).flatMap((d) =>
    ts.isModuleDeclaration(d) && d.body && ts.isModuleBlock(d.body)
      ? d.body.statements.filter(ts.isExportAssignment)
      : [],
  );
  const [first, ...others] = all.map((d) => checker.getTypeAtLocation(d.expression));
  return all.some((d) => d.pos <= start && start < d.end) && others.every((type) => type === first);
}

/** Why the types of a statement are not known: a declaration file has an error there, which nothing else reports. */
const unknownType = (reason: () => string): Distrust =>
  Object.assign(
    (name: string, at: ts.Node) => ({
      ...location(at),
      message: `The types that ${name} uses are not known: ${reason()}`,
    }),
    { last: true as const },
  );

/** Each type that a statement gives to other code, as text: of its names, of the members of a class and of `typeof x`. */
function givenTypes(statement: ts.Node, checker: ts.TypeChecker): [node: ts.Node, type: string][] {
  const found: [ts.Node, string][] = [];
  const add = (node: ts.Node, type: ts.Type) =>
    found.push([node, checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation)]);
  visitAll(statement, (node) => {
    if (ts.isTypeQueryNode(node)) add(node, checker.getTypeFromTypeNode(node));
    else if (ts.isExportAssignment(node)) add(node, checker.getTypeAtLocation(node.expression));
    else if (ts.isClassLike(node)) {
      const symbol = checker.getTypeAtLocation(node).getSymbol();
      if (!symbol) return;
      for (const type of [checker.getTypeAtLocation(node), checker.getTypeOfSymbol(symbol)])
        for (const property of checker.getPropertiesOfType(type))
          add(property.valueDeclaration ?? node, checker.getTypeOfSymbol(property));
    } else if (
      (ts.isVariableDeclaration(node) || ts.isBindingElement(node) || ts.isFunctionDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name) &&
      !ts.findAncestor(node.parent, ts.isFunctionLike)
    )
      add(node, checker.getTypeAtLocation(node.name));
  });
  return found;
}

/**
 * Every top-level statement that no proof may rely on, because it can contain a hidden type error, uses one
 * of the overloads that the project adds to built-in methods, is one of the given classes with a problem, or uses such a
 * statement through any name.
 * With `noUncheckedIndexedAccess` in the project, `indexed` has the types of the project. A contract could not read
 * `xs[0].x` with them, so the proofs use the types without the option, except where an inferred type differs.
 */
export function untrustedStatements(
  program: ts.Program,
  overloads: ReadonlySet<ts.Declaration>,
  classes: ReadonlyMap<ts.Node, Diagnostic>,
  indexed?: ts.TypeChecker,
): Untrusted {
  const checker = program.getTypeChecker();
  // What can be wrong: the statement itself, the types that it declares, or anything that its names lead to.
  // An error in a body with a declared result makes the function or class wrong, but not the types.
  // An error in the members of a class makes only the code wrong that uses the class.
  type Part = ts.Node | { types: ts.Node } | { reach: ts.Node } | { members: ts.Node };
  const parts = new Map<ts.Node, { types: Part; reach: Part; members: Part }>();
  const partsOf = (node: ts.Node) => {
    const known = parts.get(node) ?? { types: { types: node }, reach: { reach: node }, members: { members: node } };
    parts.set(node, known);
    return known;
  };
  const found = new Map<Part, Distrust>();
  const pending: { part: Part; indirect: Distrust }[] = [];
  const mark = (part: Part, distrust: Distrust, indirect: Distrust) => {
    if (found.has(part)) return;
    found.set(part, distrust);
    pending.push({ part, indirect });
  };
  const add = (node: ts.Node, distrust: Distrust, indirect: Distrust, inTypes = true) => {
    for (const statement of [node, ...innerTypes(node)]) {
      const { types, reach } = partsOf(statement);
      for (const part of inTypes ? [statement, types, reach] : [statement, reach]) mark(part, distrust, indirect);
    }
  };
  const files = program
    .getSourceFiles()
    .filter(
      (file) => !platformFile(file) && !(file.isDeclarationFile && program.isSourceFileFromExternalLibrary(file)),
    );
  const symbolOf = (node: ts.Node) => symbolAt(node, checker);
  for (const source of files) {
    for (const [node, pos] of suppressedStatements(source))
      if (onlyInMembers(node, checker)) mark(partsOf(node).members, within(source, pos), usedBy(source, pos));
      else add(node, within(source, pos), usedBy(source, pos), hidesType(node, checker));
    // TypeScript allows no assignment to a function and no conflicting field in a derived class, but a
    // hidden line may contain one. Then the function or the base class is not what its declaration says.
    const lines = suppressedLines(source);
    const hidden = (node: ts.Node) => {
      const [from, to] = [node.getStart(), node.end].map((at) => source.getLineAndCharacterOfPosition(at).line);
      const line = [...lines.keys()].find((at) => from! <= at && at <= to!);
      return line === undefined ? uncheckedFile(source) : lines.get(line)!;
    };
    if (suppresses(source))
      visitAll(source, (node) => {
        if (ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) {
          const pos = node.heritageClauses ? hidden(node) : -1;
          if (pos < 0) return;
          const inMembers = onlyInMembers(node, checker);
          const inTypes = hidesType(node, checker);
          for (const d of baseClasses(node, checker))
            if (!files.includes(d.getSourceFile())) continue;
            else if (inMembers) mark(partsOf(topLevel(d)).members, usedBy(source, pos), usedBy(source, pos));
            else add(topLevel(d), usedBy(source, pos), usedBy(source, pos), inTypes);
        }
        if (!ts.isIdentifier(node) || !assigned(node)) return;
        const pos = hidden(node);
        if (pos < 0) return;
        const symbol = symbolOf(node);
        const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        for (const d of target?.declarations ?? [])
          if (ts.isFunctionDeclaration(d)) add(topLevel(d), usedBy(source, pos), usedBy(source, pos));
      });
  }
  for (const statement of indexed ? files.flatMap((file) => [...file.statements]) : []) {
    const types = givenTypes(statement, checker);
    const wrong = givenTypes(statement, indexed!).flatMap(([node, type], k) => (type === types[k]?.[1] ? [] : [node]));
    if (!wrong.length) continue;
    const distrust: Distrust = (name) => ({
      ...location(wrong[0]!),
      message: `${name} depends on a type that TypeScript infers here from a read by index, which can be undefined with noUncheckedIndexedAccess. Declare the type`,
    });
    // The code still does what it says. Only a proof that starts from the type is wrong.
    if (wrong.some(ts.isTypeQueryNode) || (ts.isClassDeclaration(statement) && hasContractTag(statement)))
      add(statement, distrust, distrust);
    const { types: declared, reach } = partsOf(statement);
    for (const part of [declared, reach]) mark(part, distrust, distrust);
  }
  const names = new Set([...overloads].map((d) => (d as ts.MethodSignature).name.getText()));
  for (const source of overloads.size ? files : [])
    for (const statement of [...source.statements, source.endOfFileToken])
      visitAll(
        statement,
        (node) => {
          if ((!ts.isIdentifier(node) && !ts.isStringLiteralLike(node)) || !names.has(node.text)) return;
          if (!usesOverload(node, symbolOf(node), checker, overloads)) return;
          const place = [...overloads].find((d) => (d as ts.MethodSignature).name.getText() === node.text)!;
          const why = `the overload of ${node.text} in ${relative(process.cwd(), place.getSourceFile().fileName)}. ${noReplacement}`;
          const report =
            (text: string): Distrust =>
            (name) => ({ ...location(node), message: name + text + why });
          add(statement, report(' depends on '), report(' uses code that depends on '));
        },
        unreadCode(statement),
      );
  const users = new Map<Part, Set<Part>>();
  const unknown = new Map<ts.Node, Distrust>();
  // The statements with an error, for each declaration file that something here leads to.
  const read = new Set<ts.SourceFile>();
  const readErrors = (source: ts.SourceFile) => {
    if (!source.isDeclarationFile || read.has(source)) return;
    read.add(source);
    const external = program.isSourceFileFromExternalLibrary(source);
    const distrust = (error: ts.Diagnostic, statements: Iterable<ts.Node>) => {
      const reason = () => {
        const { line } = source.getLineAndCharacterOfPosition(error.start!);
        const text = ts.flattenDiagnosticMessageText(error.messageText, ' ');
        return `${relative(process.cwd(), source.fileName)}:${line + 1} TS${error.code} ${text}`;
      };
      for (const s of statements) if (!unknown.has(s)) unknown.set(s, unknownType(reason));
    };
    // TypeScript can report a syntax error after the statement that it breaks.
    const [syntax] = program.getSyntacticDiagnostics(source);
    if (syntax)
      distrust(
        syntax,
        source.statements.flatMap((s) => [s, ...innerTypes(s)]),
      );
    for (const error of program.getSemanticDiagnostics(source)) {
      const { code, start = 0, relatedInformation = [] } = error;
      const around = (s: ts.Node) => s.getStart() <= start && start < s.end;
      const statement = source.statements.find(around);
      if (!statement || contractErrors.includes(code)) continue;
      // Only a contract stands in a body here. `libraryImports` reports its errors.
      const inBody = (node: ts.Node): boolean => around(node) && (ts.isBlock(node) || !!ts.forEachChild(node, inBody));
      if (inBody(statement)) continue;
      // Zod marks the variance of its schema types more strictly than TypeScript finds it. The annotation only decides
      // which schema is assignable to which. `agrees` in zod-schemas.ts compares the type of each value that is read.
      if (code === 2636 && external && zodFile.test(source.fileName)) continue;
      // No type is missing here. The declarations of packages and of the platform are trusted, also if they differ, as `@webgpu/types` and the
      // DOM library do. One of the project can be the wrong one.
      if (
        conflicts.includes(code) &&
        (external
          ? !relatedInformation.some(({ file }) => file && files.includes(file))
          : sameDefault(statement, start, checker))
      )
        continue;
      // One error stands for all conflicts of a file with many.
      distrust(error, code === 6200 ? source.statements : [innerTypes(statement).find(around) ?? statement]);
    }
  };
  const queue = files.flatMap((source) => [
    ...source.statements.filter((s) => !ts.isExportDeclaration(s)).flatMap((s) => [s, ...innerTypes(s)]),
    source.endOfFileToken,
  ]);
  // A package, and an export of other names, is followed only where a name leads to it.
  const queued = new Set<ts.Node>(queue);
  for (const user of queue) {
    readErrors(user.getSourceFile());
    // Each imported name leads to its own declaration.
    if (ts.isImportDeclaration(user)) continue;
    // Only code that uses the whole module depends on what it exports from others. The export itself does nothing wrong.
    const exports = ts.isExportDeclaration(user);
    const code = privateCode(user, checker);
    const own = partsOf(user);
    // The class checker follows types to the code of other classes, also from contracts, which are still comments here.
    const follows = ts.isClassDeclaration(user) && hasContractTag(user);
    visitAll(
      user,
      (node) => {
        if (!ts.isIdentifier(node) && !ts.isStringLiteralLike(node)) return;
        // TypeScript reports no error for an unused name of an `@import` tag, unless something asks for it.
        if (node.flags & ts.NodeFlags.JSDoc && ts.findAncestor(node, ts.isJSDocImportTag)) return;
        if (exports && user.exportClause && node === user.moduleSpecifier && !ts.isNamespaceExport(user.exportClause))
          return;
        const inTypes = !code.some((c) => c.pos <= node.pos && node.end <= c.end);
        // A value has its declared type by assumption, so naming the type does not run the code behind it.
        const typeName = ts.isPartOfTypeNode(node) || inTypeQuery(node);
        const use = (statement: ts.Node, onlyType = typeName) => {
          if (statement === user) return;
          if (!queued.has(statement) && !platformFile(statement.getSourceFile())) {
            queued.add(statement);
            queue.push(statement);
          }
          const { types, reach, members } = partsOf(statement);
          const edge = (from: Part, to: Part) => users.set(from, (users.get(from) ?? new Set()).add(to));
          edge(reach, own.reach);
          // The check of a class with contracts looks at each member that it uses.
          const runsCode = !onlyType && !follows;
          if (runsCode) edge(members, own.reach);
          if (!exports) edge(follows ? reach : onlyType ? types : statement, user);
          if (!exports && runsCode) edge(members, user);
          if (!inTypes) return;
          edge(types, own.types);
          if (onlyType) return;
          edge(statement, own.types);
          if (runsCode) edge(members, own.types);
        };
        // The type comes from a statement of this file that can have an error, or call code that has one.
        if (narrowed(node, user, checker))
          for (const statement of user.getSourceFile().statements) if (runs(statement)) use(statement, false);
        const symbol = symbolOf(node);
        const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : undefined;
        // A module that is not found gives no error where its names are used through another file.
        if (target && (checker as ts.TypeChecker & { isUnknownSymbol(s: ts.Symbol): boolean }).isUnknownSymbol(target))
          unknown.set(
            user,
            unknownType(() => `${node.text} cannot be found`),
          );
        for (const d of [symbol, target, patternProperty(node, checker)].flatMap((s) => s?.declarations ?? [])) {
          if (ts.isModuleDeclaration(d) && qualifiesType(node, checker)) continue;
          if (!ts.isSourceFile(d)) use(ts.findAncestor(d, innerType) ?? topLevel(d));
          else if (!namesMember(node)) for (const s of d.statements) use(s, typeName || ts.isExportDeclaration(s));
        }
      },
      unreadCode(user),
    );
  }
  const spread = () => {
    for (const { part, indirect } of pending) for (const user of users.get(part) ?? []) mark(user, indirect, indirect);
  };
  spread();
  for (const [node, distrust] of unknown) {
    const { types, reach } = partsOf(node);
    for (const part of ts.isExportDeclaration(node) ? [types, reach] : [node, types, reach])
      mark(part, distrust, distrust);
  }
  spread();
  // The problem of a class comes second, because a hidden error can also be in the types of other files.
  for (const [cls, problem] of classes) {
    const distrust = () => problem;
    add(topLevel(cls), distrust, distrust);
  }
  spread();
  return new Map([...found].flatMap(([part, distrust]) => ('kind' in part ? [[part, distrust] as const] : [])));
}
