import { relative } from 'node:path';
import ts from 'typescript';
import { typescriptFile } from './extensions.js';
import type { Diagnostic } from '@verifyscript/ir';
import { platformFile } from './library.js';
import { hasContractTag, isClause, trustedBody, unreadCode } from './contract-expression.js';
import { modifies } from './field-types.js';
import { isNewObject, literalKey, memberKey, namedWrites, reflected, unwrap } from './module-writes.js';
import { location, Unsupported } from './unsupported.js';

// A comment such as `@ts-ignore` hides a type error, so a declared type can be
// wrong. So can an overload that a project adds to a built-in method. A proof relies on types, so nothing that depends on such code can be
// checked. Dependencies are followed between top-level statements, by symbol.

/** Why a top-level statement cannot be relied on. `name` is the declaration to report, and `at` its place. */
export type Distrust = ((name: string, at: ts.Node) => Diagnostic) & {
  /** Any other problem of the function is reported instead, because it says more. */
  last?: true;
};
export type Untrusted = ReadonlyMap<ts.Node, Distrust>;

/** Lists the accepted type errors of a run that a statement depends on. */
export type ErrorsBehind = (statement: ts.Node) => Diagnostic[];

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
export const acceptedErrors = new WeakMap<
  ts.SourceFile,
  readonly { start: number; code: number; problem: Diagnostic }[]
>();
/** The type errors of the other files that can give a value a wrong type. They stop only the classes that it reaches. */
export const visibleErrors = new WeakMap<
  ts.SourceFile,
  { errors: ts.Diagnostic[]; problem: (error: ts.Diagnostic) => Diagnostic }
>();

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
const typeErrorIn =
  (problem: Diagnostic) =>
  (name: string): Diagnostic => ({ ...problem, message: `${name} uses code with a type error. ${problem.message}` });
const usedBy =
  (source: ts.SourceFile, pos: number): Distrust =>
  (name) => {
    const problem = accepted(source, pos);
    if (problem) return typeErrorIn(problem)(name);
    return suppression(source, pos, ` in code that ${name} uses${advice}`);
  };

const errorsIn = (node: ts.Node) =>
  (acceptedErrors.get(node.getSourceFile()) ?? []).flatMap(({ start, problem }) =>
    node.getStart(undefined, true) <= start && start < node.end ? [problem] : [],
  );

// TypeScript's own list of the comments that hide an error on the next line of code.
const directives = (source: ts.SourceFile) =>
  (source as ts.SourceFile & { commentDirectives?: { range: ts.TextRange }[] }).commentDirectives ?? [];

/** Whether a file contains a comment that hides a type error. */
export const suppresses = (source: ts.SourceFile) =>
  directives(source).length > 0 || uncheckedFile(source) >= 0 || acceptedErrors.has(source);

// A read through null or undefined throws, or gives a scalar of the declared type. An implicit `any` is an `any` as if the
// code had written it, and a field without a value is one with a `!`. No other error is known to leave every value with
// its declared type.
const keepsTypes = (code: number) =>
  [2531, 2532, 2533, 2564, 18047, 18048, 18049].includes(code) || (code >= 7000 && code < 8000);

/** The errors that can give a value another type than its declared one, also those that a comment hides. */
export function wrongTypes(source: ts.SourceFile, checker: ts.TypeChecker): ts.Diagnostic[] {
  const file = source as ts.SourceFile & { checkJsDirective?: unknown };
  const { checkJsDirective } = file;
  // With `@ts-nocheck` in it, TypeScript does not look for errors.
  file.checkJsDirective = undefined;
  try {
    const all = checker as ts.TypeChecker & { getDiagnostics(source: ts.SourceFile): ts.Diagnostic[] };
    // An error about a type that the library lacks, as for `using`, has no position.
    return all.getDiagnostics(source).filter(({ start, code }) => start !== undefined && !keepsTypes(code));
  } finally {
    file.checkJsDirective = checkJsDirective;
  }
}

/**
 * The name of the field if an error is about a store such as `object.field = value;`. The search for wrong stores refuses
 * each proof that reads the field.
 */
function wrongField(statement: ts.Node, { start, length }: ts.Diagnostic, checker: ts.TypeChecker): string | undefined {
  let found: string | undefined;
  // `o[0]` and `Object.values(o)` read an element without the text of its key.
  const hasField = (object: ts.Expression, key: string) => {
    const type = checker.getApparentType(checker.getTypeAtLocation(object));
    return (type.isUnion() ? type.types : [type]).every(
      (t) => !checker.isArrayType(t) && !checker.isTupleType(t) && !!checker.getPropertyOfType(t, key),
    );
  };
  visitAll(statement, (node) => {
    if (!ts.isExpressionStatement(node) || !ts.isBinaryExpression(node.expression)) return;
    const { left } = node.expression;
    if (!modifies(node.expression) || left.getStart() !== start || left.end !== start + length!) return;
    const field = unwrap(left);
    const key = ts.isPropertyAccessExpression(field)
      ? field.name
      : ts.isElementAccessExpression(field) &&
        ts.isStringLiteralLike(field.argumentExpression) &&
        field.argumentExpression;
    if (key && (ts.isPrivateIdentifier(key) || hasField((field as ts.AccessExpression).expression, key.text)))
      found = key.text;
  });
  return found;
}

/** Whether a call runs a function of `Object`, such as `Object.values`, also under another name. */
function callsObject(node: ts.CallExpression, checker: ts.TypeChecker): boolean {
  const owner = checker.getResolvedSignature(node)?.declaration?.parent;
  return !!owner && ts.isInterfaceDeclaration(owner) && owner.name.text === 'ObjectConstructor';
}

/** Whether code can read a field of this name. */
function readsField(code: ts.Node, key: string, checker: ts.TypeChecker): boolean {
  const has = (object: ts.Expression) => {
    const type = checker.getTypeAtLocation(object);
    return (
      !!(type.flags & (ts.TypeFlags.NonPrimitive | ts.TypeFlags.Unknown)) || !!checker.getPropertyOfType(type, key)
    );
  };
  let found = false;
  visitAll(code, (node) => {
    if (ts.isElementAccessExpression(node))
      found ||= !ts.isStringLiteralLike(node.argumentExpression) && has(node.expression);
    else if (ts.isCallExpression(node)) found ||= node.arguments.some(has) && callsObject(node, checker);
    if (!(ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteralLike(node))) return;
    if (node.text !== key) return;
    const { parent } = node;
    const member =
      !ts.isIdentifier(node) ||
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      ts.isShorthandPropertyAssignment(parent);
    const declared = member ? undefined : symbolAt(node, checker)?.valueDeclaration;
    // A variable or a parameter of the same name, unless a pattern reads the field into it.
    if (
      declared &&
      (ts.isVariableDeclaration(declared) ||
        (ts.isParameter(declared) && !ts.isParameterPropertyDeclaration(declared, declared.parent)))
    )
      return;
    const store = ts.isBinaryExpression(parent.parent) && parent.parent.left === parent;
    found ||=
      !(store && parent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) &&
      !ts.isPropertyDeclaration(parent) &&
      !ts.isPropertySignature(parent);
  });
  return found;
}

/** The lines on which TypeScript hides errors, with the position of the comment, and those with an accepted error. */
function suppressedLines(source: ts.SourceFile): Map<number, number> {
  const lines = new Map<number, number>();
  const starts = source.getLineStarts();
  for (const { range } of directives(source)) {
    let line = source.getLineAndCharacterOfPosition(range.end).line;
    do lines.set(++line, range.pos);
    while (line < starts.length && /^\s*(?:\/\/.*)?$/.test(source.text.slice(starts[line], starts[line + 1]).trim()));
  }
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

// The body or value of a declaration if TypeScript takes the type from the declaration alone.
function typedCode(d: ts.Node, checker: ts.TypeChecker): ts.Node | undefined {
  if (ts.isFunctionLike(d) && 'body' in d)
    return d.type || ts.isSetAccessorDeclaration(d) || ts.isConstructorDeclaration(d) ? d.body : undefined;
  if (!ts.isPropertyDeclaration(d) && !ts.isVariableDeclaration(d)) return;
  if (!d.type) return d.initializer && typedCode(d.initializer, checker);
  // With `const x: A | B = value`, `typeof x` can be the member that the value has.
  const fixed =
    ts.isPropertyDeclaration(d) || (ts.isIdentifier(d.name) && !checker.getTypeAtLocation(d.name).isUnion());
  return fixed ? d.initializer : undefined;
}

/**
 * The code of a statement that cannot change the types that it declares: each body and value with a declared type.
 * TypeScript infers types from other code, and in JavaScript from every body.
 */
function privateCode(node: ts.Node, checker: ts.TypeChecker): ts.Node[] {
  if (!typescriptFile.test(node.getSourceFile().fileName)) return [];
  if (ts.isVariableStatement(node))
    return node.declarationList.declarations.flatMap((d) => typedCode(d, checker) ?? []);
  if (!ts.isClassDeclaration(node)) return [typedCode(node, checker) ?? []].flat();
  // TypeScript finds the type of such a field in the constructor.
  const inferred = node.members.some((m) => ts.isPropertyDeclaration(m) && !m.type && !m.initializer);
  return node.members.flatMap((m) => (inferred && ts.isConstructorDeclaration(m) ? [] : (typedCode(m, checker) ?? [])));
}

/** Whether a hidden error in a statement can make its type wrong, and not only what its code does. */
function hidesType(node: ts.Node, checker: ts.TypeChecker) {
  const source = node.getSourceFile();
  if (uncheckedFile(source) >= 0) return true;
  const code = privateCode(node, checker);
  const starts = [...source.getLineStarts(), source.end];
  // The whole line must be inside the code, because the comment hides every error of the line.
  return [...suppressedLines(source).keys()].some(
    (line) =>
      starts[line]! < node.end &&
      starts[line + 1]! > node.getStart(source, true) &&
      !code.some((c) => c.getStart(source) < starts[line]! && starts[line + 1]! < c.end),
  );
}

/** Every name in code or in a comment, as TypeScript reads it: with letters of any language and without escapes. */
const wordsIn = (text: string): string[] =>
  text
    .replace(/\\u(?:\{([\da-f]{1,6})\}|([\da-f]{4}))/gi, (escape, long?: string, short?: string) => {
      const code = parseInt((long ?? short)!, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : escape;
    })
    .match(/#?[$\u200c\u200d\p{ID_Continue}]+/gu) ?? [];

/** The functions and classes that an isolated check of this file must leave out, by name. */
export function untrustedNames(source: ts.SourceFile): Map<string, { node: ts.Node; problem: Diagnostic }> {
  const found = new Map<string, { node: ts.Node; problem: Diagnostic }>();
  const direct = suppressedStatements(source);
  if (!direct.size) return found;
  const named = source.statements.flatMap((node): { node: ts.Node; name: string }[] =>
    ts.isVariableStatement(node)
      ? node.declarationList.declarations.map((d) => ({
          node,
          name: ts.isIdentifier(d.name) ? d.name.text : d.name.getText(source),
        }))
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
      if (wordsIn(source.text.slice(node.pos, trustedBody(node)?.getStart(source) ?? node.end)).includes(used))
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
  // The key in `({ key: target } = object)`.
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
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
export function literalDeclaration({ initializer }: ts.VariableDeclaration): boolean {
  return !initializer || ts.isArrowFunction(initializer) || literalValue(initializer);
}

export function literalValue(expression: ts.Expression): boolean {
  const negative = ts.isPrefixUnaryExpression(expression) && expression.operator === ts.SyntaxKind.MinusToken;
  const value = negative ? expression.operand : expression;
  return (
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

// A reference to the global object as a whole can select any property. For a named member or
// a literal index that TypeScript resolved, the member's own symbol tells us which declaration to follow.
function usesGlobalObject(node: ts.Identifier, symbol: ts.Symbol | undefined, checker: ts.TypeChecker) {
  if (namesMember(node)) return false;
  if (
    symbol?.name !== 'globalThis' &&
    !(
      ['window', 'self', 'global'].includes(node.text) &&
      symbol?.declarations?.some((d) => d.getSourceFile().isDeclarationFile)
    )
  )
    return false;
  let object: ts.Node = node;
  while (ts.isTypeQueryNode(object.parent) || ts.isParenthesizedTypeNode(object.parent)) object = object.parent;
  const access = object.parent;
  const index =
    ts.isIndexedAccessTypeNode(access) && ts.isLiteralTypeNode(access.indexType)
      ? access.indexType.literal
      : ts.isElementAccessExpression(access)
        ? access.argumentExpression
        : undefined;
  return !index || !ts.isStringLiteralLike(index) || !checker.getSymbolAtLocation(index);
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

export const noReplacement = 'Declarations cannot replace a member of the standard library or @verifyscript/core';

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

function canonicalInferredType(type: string) {
  const file = ts.createSourceFile('type.ts', 'type T = ' + type, ts.ScriptTarget.Latest);
  const ranges: [number, number, string][] = [];
  visitAll(file, (node) => {
    if (ts.isUnionTypeNode(node) && node.types.every(ts.isLiteralTypeNode))
      ranges.push([
        node.getStart(file),
        node.end,
        node.types
          .map((t) => t.getText(file))
          .toSorted()
          .join(' | '),
      ]);
  });
  return ranges.toReversed().reduce((s, [start, end, union]) => s.slice(0, start) + union + s.slice(end), file.text);
}

// Independent checkers can intern literals in different orders. Normalize only
// literal unions, preserving all other syntax, including a possible undefined.
export function sameInferredType(a: string, b: string | undefined): boolean {
  if (a === b) return true;
  if (!b || a.length !== b.length || !a.includes('|') || !b.includes('|')) return false;
  return canonicalInferredType(a) === canonicalInferredType(b);
}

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

// An empty constructor with only numeric parameter properties cannot read
// another field or pass the receiver on. A default must be a literal too.
export function numericConstructor(member: ts.ConstructorDeclaration) {
  return (
    !!member.body &&
    !member.body.statements.length &&
    !hasContractTag(member) &&
    member.parameters.length > 0 &&
    member.parameters.every(
      (p) =>
        ts.isParameterPropertyDeclaration(p, member) &&
        ts.isIdentifier(p.name) &&
        !(p.name.text in Object.prototype) &&
        !ts.getDecorators(p)?.length &&
        !p.questionToken &&
        (!p.initializer || ts.isNumericLiteral(p.initializer)) &&
        (p.type ? p.type.kind === ts.SyntaxKind.NumberKeyword : !!p.initializer),
    )
  );
}

// Neither the body nor the postconditions may reach the other fields of
// the class. Check the syntax of both independently. The proof still has
// to show that each actual field is the one its contract names.
function numericRead(member: ts.ClassElement, fields: ReadonlySet<string>): boolean {
  if (
    (!ts.isGetAccessorDeclaration(member) && !ts.isMethodDeclaration(member)) ||
    !member.body ||
    member.body.statements.length !== 1 ||
    hasContractTag(member.body)
  )
    return false;
  const stmt = member.body.statements[0]!;
  if (!ts.isReturnStatement(stmt) || !stmt.expression) return false;
  const read = (expr: ts.Expression) =>
    ts.isPropertyAccessExpression(expr) &&
    !expr.questionDotToken &&
    expr.expression.kind === ts.SyntaxKind.ThisKeyword &&
    fields.has(expr.name.text);
  const tags = ts.getJSDocTags(member);
  if (ts.isGetAccessorDeclaration(member)) {
    const clause = tags[0]?.comment;
    return (
      member.type?.kind === ts.SyntaxKind.NumberKeyword &&
      read(stmt.expression) &&
      tags.length === 1 &&
      tags[0]!.tagName.text === 'ensures' &&
      typeof clause === 'string' &&
      [...fields].some((name) => clause.trim() === 'result === this.' + name)
    );
  }
  if (
    member.parameters.length ||
    ts.getDecorators(member)?.length ||
    !ts.isIdentifier(member.name) ||
    member.modifiers?.some((m) => m.kind !== ts.SyntaxKind.PublicKeyword) ||
    member.typeParameters ||
    member.asteriskToken ||
    member.questionToken ||
    !member.type ||
    !ts.isTypeLiteralNode(member.type) ||
    !ts.isObjectLiteralExpression(stmt.expression)
  )
    return false;
  const keys = new Set<string>();
  for (const field of member.type.members) {
    if (
      !ts.isPropertySignature(field) ||
      !ts.isIdentifier(field.name) ||
      field.questionToken ||
      field.type?.kind !== ts.SyntaxKind.NumberKeyword ||
      field.name.text in Object.prototype
    )
      return false;
    keys.add(field.name.text);
  }
  const returned = new Set<string>();
  for (const field of stmt.expression.properties) {
    if (
      !ts.isPropertyAssignment(field) ||
      !ts.isIdentifier(field.name) ||
      !keys.has(field.name.text) ||
      (!ts.isNumericLiteral(field.initializer) && !read(field.initializer))
    )
      return false;
    returned.add(field.name.text);
  }
  if (returned.size !== keys.size) return false;
  return (
    tags.length > 0 &&
    tags.every(
      (tag) =>
        tag.tagName.text === 'ensures' &&
        typeof tag.comment === 'string' &&
        tag.comment.split('&&').every((part) => {
          const match = /^result\.([A-Za-z_]\w*)\s*===\s*(?:this\.([A-Za-z_]\w*)|[0-9]+)$/.exec(part.trim());
          return !!match && keys.has(match[1]!) && (!match[2] || fields.has(match[2]));
        }),
    )
  );
}

export function numericGetters(cls: ts.ClassDeclaration): boolean {
  const ctor = cls.members.find(ts.isConstructorDeclaration);
  if (
    !ctor ||
    !numericConstructor(ctor) ||
    cls.heritageClauses ||
    cls.typeParameters ||
    ts.getDecorators(cls)?.length ||
    ts.getJSDocTags(cls).length
  )
    return false;
  const fields = new Set(ctor.parameters.map((p) => p.name.getText()));
  const checked = cls.members.filter(hasContractTag);
  return !!checked.length && checked.every((member) => numericRead(member, fields));
}

// A standalone method can depend on the types of the fields it reads, without
// needing the type of every uninitialized field. Keep the whole dependency
// when the receiver escapes, a key is computed or another class participates.
function unusedFieldTypes(cls: ts.ClassDeclaration): Set<ts.Node> {
  const unused = new Set<ts.Node>();
  if (cls.heritageClauses || cls.typeParameters || ts.getDecorators(cls)?.length) return unused;
  const fields = new Map<string, ts.TypeNode>();
  for (const member of cls.members) {
    if (ts.isConstructorDeclaration(member) && numericConstructor(member)) continue;
    if (
      !(ts.isPropertyDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isMethodDeclaration(member)) ||
      !ts.isIdentifier(member.name) ||
      ts.getDecorators(member)?.length
    )
      return unused;
    if (ts.isPropertyDeclaration(member) && !member.initializer && member.type && !hasContractTag(member))
      fields.set(member.name.text, member.type);
  }
  if (!fields.size) return unused;
  visitAll(cls, (node) => {
    if (
      (node.kind === ts.SyntaxKind.ThisKeyword && !ts.isPropertyAccessExpression(node.parent)) ||
      ts.isElementAccessExpression(node)
    )
      fields.clear();
    if (ts.isIdentifier(node) && !(ts.isPropertyDeclaration(node.parent) && node.parent.name === node))
      fields.delete(node.text);
    // The contract is still text here. A spelling with escapes may name any field.
    if (ts.isJSDoc(node)) {
      const text = node.getText();
      if (text.includes('\\') || text.includes('[') || /\bthis\b(?!\s*\.)/.test(text)) fields.clear();
      for (const name of fields.keys()) if (text.includes(name)) fields.delete(name);
    }
  });
  for (const type of fields.values()) visitAll(type, (node) => unused.add(node));
  return unused;
}

// Reads of parameters and locals cannot invoke an accessor.
function localValue(node: ts.Expression, locals: Set<string>): boolean {
  if (ts.isParenthesizedExpression(node)) return localValue(node.expression, locals);
  if (ts.isConditionalExpression(node))
    return (
      localValue(node.condition, locals) && localValue(node.whenTrue, locals) && localValue(node.whenFalse, locals)
    );
  return (
    (ts.isIdentifier(node) && locals.has(node.text)) ||
    ts.isLiteralExpression(node) ||
    [ts.SyntaxKind.NullKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(node.kind)
  );
}

// A direct getter by identity or a reset to a literal needs no assumptions about the incoming
// values of fields. The class checker still has to prove the contract and validate field access.
function independentStores(cls: ts.ClassDeclaration, errors: readonly { start: number; code: number }[]): boolean {
  if (ts.getJSDocTags(cls).some((tag) => tag.tagName.text === 'invariant')) return false;
  const own = (value: ts.Expression) =>
    ts.isPropertyAccessExpression(value) &&
    value.expression.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isIdentifier(value.name)
      ? value.name.text
      : undefined;
  const affected = new Set<string>();
  for (const { start, code } of errors) {
    const member = cls.members.find((m) => m.getStart() <= start && start < m.end);
    if (
      code !== 2322 ||
      !member ||
      hasContractTag(member) ||
      !(ts.isConstructorDeclaration(member) || ts.isMethodDeclaration(member))
    )
      return false;
    const statement = member.body?.statements.find((s) => s.getStart() <= start && start < s.end);
    const store = statement && ts.isExpressionStatement(statement) && statement.expression;
    if (
      !store ||
      !ts.isBinaryExpression(store) ||
      store.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      start !== store.left.getStart() ||
      !(ts.isIdentifier(store.right) || store.right.kind === ts.SyntaxKind.NullKeyword)
    )
      return false;
    const key = own(store.left);
    if (!key) return false;
    affected.add(key);
  }
  const checked = cls.members.filter(hasContractTag);
  return (
    !!checked.length &&
    checked.every((member) => {
      if (
        !(ts.isGetAccessorDeclaration(member) || ts.isMethodDeclaration(member)) ||
        member.parameters.length ||
        member.body?.statements.length !== 1 ||
        hasContractTag(member.body) ||
        ts.getDecorators(member)?.length ||
        ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static
      )
        return false;
      const tags = ts.getJSDocTags(member).filter((tag) => tag.tagName.text === 'ensures');
      if (
        tags.length !== 1 ||
        typeof tags[0]!.comment !== 'string' ||
        ts.getJSDocTags(member).some((tag) => tag.tagName.text === 'requires')
      )
        return false;
      const claim = tags[0]!.comment.trim().replace(/^[\w$]+:\s*/, '');
      const statement = member.body.statements[0]!;
      const read = ts.isReturnStatement(statement) && statement.expression;
      const write = ts.isExpressionStatement(statement) && statement.expression;
      const assignment =
        write &&
        ts.isBinaryExpression(write) &&
        write.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isNumericLiteral(write.right) &&
        write;
      const key = read ? own(read) : assignment && own(assignment.left);
      if (
        !key ||
        affected.has(key) ||
        !cls.members.some(
          (m) =>
            ts.isPropertyDeclaration(m) &&
            ts.isIdentifier(m.name) &&
            m.name.text === key &&
            !ts.getDecorators(m)?.length &&
            !(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) &&
            !!m.type &&
            ['number', 'float64'].includes(m.type.getText()),
        )
      )
        return false;
      return read
        ? claim === 'Object.is(result, this.' + key + ')'
        : !!assignment && claim === 'this.' + key + ' === ' + assignment.right.getText();
    })
  );
}

// In a standalone class an unread field without an initializer or a method
// returning a wrong local value cannot affect another method. Keep the error on
// the public type for callers, including callers reached through other files.
function independentMembers(cls: ts.ClassDeclaration): boolean {
  const source = cls.getSourceFile();
  if (
    !typescriptFile.test(source.fileName) ||
    cls.heritageClauses ||
    cls.typeParameters ||
    ts.getDecorators(cls)?.length ||
    directives(source).length ||
    uncheckedFile(source) >= 0
  )
    return false;
  const errors = acceptedErrors.get(source)?.filter(({ start }) => cls.getStart() <= start && start < cls.end);
  if (!errors?.length) return false;
  if (independentStores(cls, errors)) return true;
  const excluded = new Set<ts.ClassElement>();
  const names = new Set<string>();
  for (const { start, code } of errors) {
    const member = cls.members.find((m) => m.getStart() <= start && start < m.end);
    if (!member || !member.name || !ts.isIdentifier(member.name) || hasContractTag(member)) return false;
    if (ts.isPropertyDeclaration(member)) {
      if (member.initializer || code !== 2564) return false;
    } else if (ts.isMethodDeclaration(member)) {
      // No signature errors, writes, or calls. A local of the wrong type
      // and a return of the wrong type are both confined to this body.
      const body = member.body;
      if (!member.type || !body || start < body.getStart() || code !== 2322) return false;
      const locals = new Set(member.parameters.flatMap((p) => (ts.isIdentifier(p.name) ? [p.name.text] : [])));
      for (const statement of body.statements) {
        if (ts.isReturnStatement(statement)) {
          if (statement.expression && !localValue(statement.expression, locals)) return false;
          continue;
        }
        if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) return false;
        for (const d of statement.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !d.initializer || !localValue(d.initializer, locals)) return false;
          locals.add(d.name.text);
        }
      }
    } else return false;
    names.add(member.name.text);
    excluded.add(member);
  }
  let independent = true;
  visitAll(cls, (node) => {
    if (node.kind === ts.SyntaxKind.ThisKeyword && !ts.isPropertyAccessExpression(node.parent)) independent = false;
    if (ts.isElementAccessExpression(node) || ts.isComputedPropertyName(node) || ts.isDecorator(node))
      independent = false;
    if (ts.isIdentifier(node) && names.has(node.text) && !excluded.has(node.parent as ts.ClassElement))
      independent = false;
    if (ts.isJSDoc(node)) {
      const text = node.getText();
      if (
        text.includes('\\') ||
        text.includes('[') ||
        /\bthis\b(?!\s*\.)/.test(text) ||
        [...names].some((name) => text.includes(name))
      )
        independent = false;
    }
  });
  return independent;
}

/**
 * For each member of a class with contracts, a key of its own, and which key makes which other one wrong. `cls` stands
 * for the proofs, `value` for what other code gets from an object, and a string for a member of that name. Code that
 * nothing can trust in one member makes a proof wrong only if a checked member depends on it: on what that member
 * stores, or on the member itself. Undefined if the class as a whole depends on each of its members.
 */
function memberDependencies(cls: ts.ClassDeclaration, value: object) {
  if (
    !typescriptFile.test(cls.getSourceFile().fileName) ||
    cls.heritageClauses ||
    cls.typeParameters ||
    ts.getDecorators(cls)?.length ||
    ts.getJSDocTags(cls).length
  )
    return;
  type Key = object | string;
  const edges: [from: Key, to: Key][] = [];
  // For each name of a member, whether it is a field that reading cannot change.
  const scalars = new Map<string, boolean>();
  const methods = new Set<string>();
  for (const member of cls.members) {
    if (ts.isConstructorDeclaration(member)) continue;
    if (!member.name || !(ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name))) return;
    if (!ts.isPropertyDeclaration(member)) methods.add(member.name.text);
    const { type, initializer } = member as ts.PropertyDeclaration;
    const scalar =
      ts.isPropertyDeclaration(member) &&
      (type
        ? [ts.SyntaxKind.NumberKeyword, ts.SyntaxKind.StringKeyword, ts.SyntaxKind.BooleanKeyword].includes(type.kind)
        : !!initializer && !ts.isArrowFunction(initializer) && literalValue(initializer));
    scalars.set(member.name.text, scalar && scalars.get(member.name.text) !== false);
  }
  const constructor = cls.members.find(ts.isConstructorDeclaration);
  for (const member of cls.members) {
    const name = (member.name as ts.MemberName | undefined)?.text;
    if (name !== undefined) edges.push([member, name]);
    // Code can replace a method, and a store can run a setter.
    if (name !== undefined && methods.has(name)) edges.push([name, member]);
    edges.push([member, value]);
    if (hasContractTag(member)) edges.push([member, cls]);
    if (constructor && ts.isPropertyDeclaration(member)) edges.push([member, constructor]);
    // Code that can reach a member without its name depends on every member, and every proof on it.
    let any = false;
    const mention = (text: string) => {
      if (scalars.has(text)) edges.push([member, text], [text, member]);
    };
    visitAll(member, (node) => {
      const { parent } = node;
      if (ts.isJSDoc(node)) {
        const text = node.getText();
        any ||= /[\\[]|\bthis\b(?!\s*\.)/.test(text);
        for (const word of wordsIn(text)) mention(word);
      } else if (node.kind === ts.SyntaxKind.ThisKeyword) any ||= !ts.isPropertyAccessExpression(parent);
      else if (ts.isElementAccessExpression(node)) any ||= !ts.isStringLiteralLike(node.argumentExpression);
      else if (ts.isComputedPropertyName(node) || ts.isDecorator(node) || ts.isSpreadAssignment(node)) any = true;
      else if (ts.isStringLiteralLike(node)) mention(node.text);
      if (!ts.isIdentifier(node) && !ts.isPrivateIdentifier(node)) return;
      if ([cls.name?.text, 'Object', 'Reflect'].includes(node.text) && !ts.isPartOfTypeNode(node)) any = true;
      if (node === member.name) return;
      const own =
        ts.isPropertyAccessExpression(parent) &&
        parent.name === node &&
        parent.expression.kind === ts.SyntaxKind.ThisKeyword;
      const { parent: use } = parent;
      const store =
        own &&
        ts.isBinaryExpression(use) &&
        use.left === parent &&
        use.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isExpressionStatement(use.parent);
      if (store && scalars.has(node.text) && !methods.has(node.text)) edges.push([member, node.text]);
      else if (own && scalars.get(node.text) && !assigned(parent) && !ts.isDeleteExpression(use))
        edges.push([node.text, member]);
      else mention(node.text);
    });
    if (any) edges.push([member, cls], [value, member]);
  }
  return edges;
}

const scalarType = (type: ts.Type): boolean =>
  type.isUnion()
    ? type.types.every(scalarType)
    : !!(
        type.flags &
        (ts.TypeFlags.StringLike |
          ts.TypeFlags.NumberLike |
          ts.TypeFlags.BooleanLike |
          ts.TypeFlags.BigIntLike |
          ts.TypeFlags.ESSymbolLike |
          ts.TypeFlags.Null |
          ts.TypeFlags.Undefined |
          ts.TypeFlags.Void)
      );

// Platform functions that keep and change nothing that they are given.
const reads = ['console', 'Math', 'Number', 'String', 'Boolean'];

/** Whether a call gives no value for a parameter that needs one. The function then gets undefined. */
const lacksArgument = (call: ts.CallExpression | ts.NewExpression, checker: ts.TypeChecker) =>
  !!checker
    .getResolvedSignature(call)
    ?.declaration?.parameters?.some(
      (p) => ts.isParameter(p) && !p.dotDotDotToken && p.name.getText() !== 'this' && !checker.isOptionalParameter(p),
    );

/**
 * Whether code with a wrong value can put it in an object that other code has: it stores outside its own variables, or
 * gives a value to a call. A store in a scalar field of `this` that the class itself declares does not count: all code
 * that reads the field names the class, and `memberDependencies` follows the names of the fields. With `copies` it does,
 * because then the wrong value comes from a field that a proof can read without an error of its own.
 */
function changesObjects(node: ts.Node, checker: ts.TypeChecker, member: boolean, copies = false): boolean {
  let found = false;
  const outside = (name: ts.Node) =>
    !symbolAt(name, checker)?.declarations?.every((d) => ts.findAncestor(d, (parent) => parent === node));
  const cls = member ? node.parent : node;
  const ownScalar = (target: ts.Node) =>
    !copies &&
    ts.isPropertyAccessExpression(target) &&
    target.expression.kind === ts.SyntaxKind.ThisKeyword &&
    scalarType(checker.getTypeAtLocation(target.name)) &&
    !!symbolAt(target.name, checker)?.declarations?.every((d) => d.parent === cls);
  if (member && ts.isPropertyDeclaration(node) && node.initializer)
    if (copies || !scalarType(checker.getTypeAtLocation(node.name))) return true;
  visitAll(
    node,
    (n) => {
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
        const callee = ts.isPropertyAccessExpression(n.expression) ? n.expression.expression : n.expression;
        const harmless =
          ts.isIdentifier(callee) &&
          reads.includes(callee.text) &&
          symbolAt(callee, checker)?.declarations?.every((d) => platformFile(d.getSourceFile()));
        found ||= (!!n.arguments?.length || lacksArgument(n, checker)) && !harmless && !ts.findAncestor(n, isClause);
      } else if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n))
        found ||= assigned(n) && !ownScalar(n);
      else if (ts.isIdentifier(n)) found ||= assigned(n) && outside(n);
      else
        found ||=
          ts.isDeleteExpression(n) || ts.isTaggedTemplateExpression(n) || ts.isJsxAttributes(n) || ts.isDecorator(n);
    },
    unreadCode(node),
  );
  return found;
}

/** Whether code calls a member of an object. */
function callsMethod(node: ts.Node): boolean {
  let found = false;
  visitAll(node, (n) => {
    if (ts.isCallExpression(n))
      found ||= !n.arguments.length && !ts.isIdentifier(n.expression) && !ts.findAncestor(n, isClause);
  });
  return found;
}

/** Tests whether an expression can hold an object of a class. */
function objectsOf(cls: ts.Node, checker: ts.TypeChecker) {
  const partsOf = (object: ts.Node) => {
    const type = checker.getTypeAtLocation(object);
    return type.isUnionOrIntersection() ? type.types : [type];
  };
  const derives = (d: ts.Node) =>
    ts.isClassLike(d) && (d === cls || baseClasses(d, checker).has(cls as ts.Declaration));
  /** Whether the type says so. */
  const isObject = (object: ts.Node) => partsOf(object).some((type) => !!type.symbol?.declarations?.some(derives));
  /**
   * Whether the type allows it. A cast can give an object any type of the project without a class, so only the type of
   * another class or of the platform excludes it. A store in an object of type `any` is assumed to fit, as everywhere.
   */
  const mayBe = (object: ts.Node) =>
    !(ts.isExpression(object) && isNewObject(object)) &&
    partsOf(object).some(
      (type) =>
        !(type.flags & ts.TypeFlags.Any) &&
        !scalarType(type) &&
        !type.symbol?.declarations?.every((d) => ts.isClassLike(d) && !derives(d)) &&
        !type.symbol?.declarations?.some((d) => ts.isInterfaceDeclaration(d) && platformFile(d.getSourceFile())),
    );
  return { isObject, mayBe };
}

/**
 * The classes with a checked method that code can run with another object as `this`: it reads the method without a call,
 * uses an object of the class as a prototype, or casts one to `any` or `unknown` or gives it to a variable of such a type.
 */
function lentClasses(
  classes: readonly ts.ClassDeclaration[],
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[],
): Set<ts.Node> {
  const lent = new Set<ts.Node>();
  // Another object can have a field of the same name, such as a number.
  const mayRun = (type: ts.Type): boolean =>
    type.isUnionOrIntersection()
      ? type.types.some(mayRun)
      : type.getCallSignatures().length > 0 ||
        !!(
          type.flags &
          (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.NonPrimitive | ts.TypeFlags.Instantiable)
        );
  const all = classes.map((cls) => ({
    cls,
    methods: new Set(
      cls.members.flatMap((m) => (ts.isMethodDeclaration(m) && hasContractTag(m) ? m.name.getText() : [])),
    ),
    ...objectsOf(cls, checker),
  }));
  const find = (test: (cls: (typeof all)[number]) => boolean) => {
    for (const item of all) if (!lent.has(item.cls) && test(item)) lent.add(item.cls);
  };
  for (const file of all.length ? files : [])
    visitAll(file, (node) => {
      if (ts.isAssertionExpression(node)) {
        if (checker.getTypeAtLocation(node).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
          find(({ isObject }) => isObject(node.expression));
      } else if (ts.isVariableDeclaration(node)) {
        const { type, initializer: value } = node;
        if (type && value && checker.getTypeFromTypeNode(type).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
          find(({ isObject }) => isObject(value));
      } else if (ts.isCallExpression(node)) {
        if (callsObject(node, checker)) find(({ isObject }) => node.arguments.some(isObject));
      } else if (ts.isElementAccessExpression(node)) {
        if (!ts.isStringLiteralLike(node.argumentExpression)) find(({ isObject }) => isObject(node.expression));
      } else if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) {
        const { parent } = node;
        const access = ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent);
        let object: ts.Node | undefined;
        if (access && parent.expression !== node) {
          if (!(ts.isCallExpression(parent.parent) && parent.parent.expression === parent)) object = parent.expression;
        } else if (ts.isBindingElement(parent) && (parent.propertyName ?? parent.name) === node) object = parent.parent;
        // As in `({ method } = object)`.
        const given = ts.isObjectLiteralElement(parent) && parent.name === node && assigned(parent);
        if ((object && mayRun(checker.getTypeAtLocation(access ? parent : node))) || given)
          find(({ methods, mayBe }) => methods.has(node.text) && (!object || mayBe(object)));
      }
    });
  return lent;
}

/**
 * Whether no value from other code can get into what the checked members of a class use: scalar parameters, and fields
 * that are private and start as a literal or as a new Map or Set whose keys and values can have any type. The class gives
 * such a field only literals, counts it or adds text to it, and nothing else writes to a member of that name.
 */
function keepsFields(
  cls: ts.ClassDeclaration,
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[],
  /** What all other code gives to the members of any object. */
  gifts: Iterable<Gifts>,
): boolean {
  if (
    !typescriptFile.test(cls.getSourceFile().fileName) ||
    cls.heritageClauses?.some((c) => c.token === ts.SyntaxKind.ExtendsKeyword) ||
    ts.getDecorators(cls)?.length ||
    ts.getJSDocTags(cls).length
  )
    return false;
  const platform = (node: ts.Node) =>
    !!symbolAt(node, checker)?.declarations?.every((d) => platformFile(d.getSourceFile()));
  const generic = (type: ts.Type) => !!(type.flags & ts.TypeFlags.TypeParameter) && !type.getConstraint();
  const kept = new Set<string>();
  // A sum with one of these is a text.
  const texts = new Set<string>();
  const named = (node: ts.Node) => ts.isIdentifier(node) || ts.isPrivateIdentifier(node);
  for (const member of cls.members) {
    if (!ts.isPropertyDeclaration(member) || !member.initializer || !named(member.name)) continue;
    const { initializer: value } = member;
    const flags = ts.getCombinedModifierFlags(member);
    const hidden = flags & ts.ModifierFlags.Private || ts.isPrivateIdentifier(member.name);
    if (!hidden || flags & ts.ModifierFlags.Static || ts.getDecorators(member)?.length) continue;
    const collection =
      ts.isNewExpression(value) &&
      !value.arguments?.length &&
      ['Map', 'Set'].includes(value.expression.getText()) &&
      platform(value.expression) &&
      checker.getTypeArguments(checker.getTypeAtLocation(value) as ts.TypeReference).every(generic);
    if (collection || literalValue(value)) kept.add(member.name.text);
    if (ts.isStringLiteralLike(value)) texts.add(member.name.text);
  }
  visitAll(cls, (node) => {
    if (!(named(node) || ts.isStringLiteralLike(node)) || !kept.has(node.text)) return;
    const { parent } = node;
    if (ts.isPropertyDeclaration(parent) && parent.name === node) return;
    const { parent: store } = parent;
    const fixed =
      (ts.isBinaryExpression(store) &&
        ((store.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken && texts.has(node.text)) ||
          ((literalValue(store.right) || ts.isTemplateExpression(store.right)) &&
            [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.PlusEqualsToken].includes(store.operatorToken.kind)))) ||
      ts.isPrefixUnaryExpression(store) ||
      ts.isPostfixUnaryExpression(store);
    if (!ts.isPropertyAccessExpression(parent) || parent.name !== node || (assigned(parent) && !fixed))
      kept.delete(node.text);
  });
  const { isObject, mayBe } = objectsOf(cls, checker);
  // A record is an object of the class only after a cast, and `lentClasses` finds those.
  const holds = (object: ts.Expression) => {
    const type = checker.getTypeAtLocation(object);
    // An object of a type parameter can be of any class that the constraint allows.
    const allowed = checker.getBaseConstraintOfType(type) ?? type;
    return isObject(object) || checker.isTypeAssignableTo(checker.getTypeAtLocation(cls), allowed);
  };
  for (const file of files) {
    let writes: ReturnType<typeof namedWrites>;
    try {
      writes = namedWrites(file);
    } catch (e) {
      // It changes a built-in object, which stops the check later.
      if (e instanceof Unsupported) return false;
      throw e;
    }
    const { foreign, redefined, unnamed } = writes;
    if (unnamed.some((object) => mayBe(object) && holds(object))) return false;
    for (const name of kept)
      for (const object of [...(foreign.get(name) ?? []), ...(redefined.get(name) ?? [])])
        if (!ts.findAncestor(object, (node) => node === cls) && mayBe(object)) kept.delete(name);
  }
  for (const { names, anyName } of gifts) {
    if (anyName) return false;
    for (const name of names) kept.delete(name);
  }
  return cls.members.filter(hasContractTag).every((member) => {
    let own = ts.isMethodDeclaration(member) || ts.isAccessor(member);
    visitAll(member, (node) => {
      // TypeScript reads the name of a tag such as `<p>` as a variable if something asks for its type.
      own &&= !ts.isJsxOpeningLikeElement(node) && !ts.isJsxOpeningFragment(node);
      if (!own) return;
      if (ts.isJSDoc(node))
        own &&= [...node.getText().matchAll(/([\w$]+)\s*(?:\.\s*(#?[\w$]+)|\[)/g)].every(([, object, name = '']) =>
          object === 'this' ? kept.has(name) : ['Object', 'Math', 'Number'].includes(object!),
        );
      else if (node.kind === ts.SyntaxKind.ThisKeyword)
        own &&= ts.isPropertyAccessExpression(node.parent) && kept.has(node.parent.name.text);
      else if (
        ts.isIdentifier(node) &&
        node !== member.name &&
        !(node.flags & ts.NodeFlags.JSDoc) &&
        !ts.isPartOfTypeNode(node) &&
        !kept.has(node.text)
      ) {
        const given = checker.getTypeAtLocation(node);
        own &&= scalarType(given) || generic(given) || platform(node);
      }
    });
    return own;
  });
}

/**
 * What code gives a value that can be wrong: the names of members, a member with a calculated name, and the elements of
 * collections, by their declared types.
 */
type Gifts = { names: Set<string>; anyName: boolean; elements: Set<ts.Type> };

/** The declared types of what an array, a dictionary, a Map or another collection of the platform holds. */
function heldTypes(given: ts.Type, checker: ts.TypeChecker): ts.Type[] {
  const type = checker.getBaseConstraintOfType(given) ?? given;
  if (type.isUnionOrIntersection()) return type.types.flatMap((part) => heldTypes(part, checker));
  if (!(type.flags & ts.TypeFlags.Object)) return [];
  const index = type.getStringIndexType();
  if (index) return [index];
  const collection =
    checker.isTupleType(type) || !!type.symbol?.declarations?.some((d) => platformFile(d.getSourceFile()));
  return collection && (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
    ? [...checker.getTypeArguments(type as ts.TypeReference)]
    : [];
}
const adding = new Set(['push', 'unshift', 'splice', 'fill', 'set', 'add']);

/** Whether an expression makes a new object, with nothing in it that other code has. */
function isFresh(given: ts.Expression, checker: ts.TypeChecker): boolean {
  const node = unwrap(given);
  const fresh = (value: ts.Expression) => scalarType(checker.getTypeAtLocation(value)) || isFresh(value, checker);
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(fresh);
  if (ts.isObjectLiteralExpression(node))
    return node.properties.every((p) => ts.isPropertyAssignment(p) && fresh(p.initializer));
  if (!ts.isCallExpression(node) || node.arguments.length !== 1) return false;
  const call = node.expression.getText();
  return call === 'JSON.parse' || (call === 'Object.create' && node.arguments[0]!.kind === ts.SyntaxKind.NullKeyword);
}

/** The types that a cast, a type guard or a value of the type `any` can give to an object of another type. */
function disguises(files: readonly ts.SourceFile[], checker: ts.TypeChecker): Set<ts.Type> {
  const found = new Set<ts.Type>();
  const written = (type: ts.TypeNode | undefined) => {
    if (type)
      visitAll(type, (node) => {
        if (ts.isTypeNode(node)) found.add(checker.getTypeFromTypeNode(node));
      });
  };
  const hides = ({ flags }: ts.Type) => !!(flags & (ts.TypeFlags.Any | ts.TypeFlags.Never));
  for (const file of files)
    visitAll(file, (node) => {
      if (ts.isTypePredicateNode(node)) written(node.type);
      else if (ts.isAssertionExpression(node)) {
        const from = checker.getTypeAtLocation(unwrap(node));
        const fits = !hides(from) && checker.isTypeAssignableTo(from, checker.getTypeAtLocation(node));
        if (!fits && !isFresh(node, checker)) written(node.type);
      }
      if (!ts.isExpression(node) || ts.isPartOfTypeNode(node) || !hides(checker.getTypeAtLocation(node))) return;
      const wanted = checker.getContextualType(node);
      if (wanted && !isFresh(node, checker)) found.add(checker.getNonNullableType(wanted));
    });
  return found;
}

/**
 * The members that code gives a value from elsewhere. The object can be one of any class with such a member, except where
 * its type is another class or a dictionary that no object of another type gets. With `everywhere` the names of those count
 * too, because a method of a class can run with any object as `this`.
 */
function giftsOf(code: ts.Node, checker: ts.TypeChecker, disguised: ReadonlySet<ts.Type>, everywhere: boolean): Gifts {
  const gifts: Gifts = { names: new Set(), anyName: false, elements: new Set() };
  const isOwn = (given: ts.Expression | undefined): boolean => {
    if (!given) return false;
    if (ts.isParenthesizedExpression(given)) return isOwn(given.expression);
    const wanted = checker.getContextualType(given);
    if (wanted && !checker.isTypeAssignableTo(checker.getTypeAtLocation(given), wanted)) return false;
    if (ts.isConditionalExpression(given)) return isOwn(given.whenTrue) && isOwn(given.whenFalse);
    if (ts.isArrayLiteralExpression(given)) return given.elements.every(isOwn);
    if (ts.isBinaryExpression(given)) {
      const operator = given.operatorToken.getText();
      const sides = [given.left, given.right];
      if (operator === '+') return sides.every(isOwn) || sides.some((side) => ts.isStringLiteralLike(side));
      return !['&&', '||', '??', ',', '='].includes(operator);
    }
    return (
      literalValue(given) ||
      ts.isPrefixUnaryExpression(given) ||
      ts.isTemplateExpression(given) ||
      ts.isNewExpression(given) ||
      ts.isFunctionLike(given) ||
      ts.isObjectLiteralExpression(given)
    );
  };
  /** Whether a variable of the code itself holds a new collection. What the code then does with it counts instead. */
  const isLocal = (object: ts.Expression) => {
    const d = ts.isIdentifier(object) && symbolAt(object, checker)?.valueDeclaration;
    const value = d && ts.isVariableDeclaration(d) && ts.findAncestor(d, (n) => n === code) && d.initializer;
    return !!value && d !== code.parent && (ts.isNewExpression(value) || isFresh(value, checker));
  };
  const hold = (object: ts.Expression) => {
    if (!isLocal(object))
      for (const type of heldTypes(checker.getTypeAtLocation(object), checker)) gifts.elements.add(type);
  };
  const give = (object: ts.Expression, key: string | undefined) => {
    if (everywhere && key !== undefined) {
      gifts.names.add(key);
      return;
    }
    if (object.kind === ts.SyntaxKind.ThisKeyword && key !== undefined) return;
    hold(object);
    const given = checker.getTypeAtLocation(object);
    const type = checker.getBaseConstraintOfType(given) ?? given;
    for (const part of type.isUnionOrIntersection() ? type.types : [type]) {
      if (scalarType(part)) continue;
      const opaque = !!(part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.NonPrimitive));
      const declared = part.symbol?.declarations ?? [];
      const dictionary = part.getStringIndexType();
      const isClass = declared.some(ts.isClassLike);
      if (!opaque && !dictionary && declared.some((d) => platformFile(d.getSourceFile()))) continue;
      const fits = (other: ts.Type) =>
        !(other.flags & ts.TypeFlags.Any) && (other.symbol === part.symbol || checker.isTypeAssignableTo(other, part));
      if ((isClass || (dictionary && key === undefined)) && ![...disguised].some(fits)) continue;
      if (key !== undefined) gifts.names.add(key);
      else if (opaque || dictionary || given.flags & ts.TypeFlags.TypeParameter) gifts.anyName ||= !isNewObject(object);
      else for (const { name } of part.getProperties()) gifts.names.add(name);
    }
  };
  visitAll(
    code,
    (node) => {
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        if (!assigned(node)) return;
        let target: ts.Node = node;
        while (ts.isExpression(target.parent) && unwrap(target.parent) === node) target = target.parent;
        const { parent } = target;
        const counts = ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent);
        const value = ts.isBinaryExpression(parent) && parent.left === target ? parent.right : undefined;
        if (counts || isOwn(value) || ts.isDeleteExpression(parent)) return;
        const key = ts.isPropertyAccessExpression(node) ? node.name.text : literalKey(node.argumentExpression);
        give(node.expression, key);
      } else if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
        if (assigned(node) || (ts.isPropertyAssignment(node) && isOwn(node.initializer))) return;
        const key = memberKey(node.name);
        if (key === undefined) gifts.anyName = true;
        else gifts.names.add(key);
      } else if (
        everywhere &&
        (ts.isPropertyDeclaration(node) || ts.isParameterPropertyDeclaration(node, node.parent))
      ) {
        if (node.initializer && isOwn(node.initializer)) return;
        if (ts.isPropertyDeclaration(node) ? node.initializer : true) gifts.names.add(node.name.getText());
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isPropertyAccessExpression(callee) && adding.has(callee.name.text) && !node.arguments.every(isOwn))
          hold(callee.expression);
        const name = reflected(node);
        const [object, key, ...rest] = node.arguments;
        if (!object || !key || !name) return;
        if (name === 'set' || name === 'defineProperty') give(object, literalKey(key));
        else if (name === 'assign')
          for (const from of [key, ...rest])
            if (!ts.isObjectLiteralExpression(from) && !isNewObject(object)) {
              const type = checker.getTypeAtLocation(from);
              if (type.getStringIndexType() || !type.getProperties().length) give(object, undefined);
              else for (const property of type.getProperties()) give(object, property.name);
            }
      }
    },
    unreadCode(code),
  );
  return gifts;
}

/** Whether a statement makes an object or a variable that all code of the program shares. */
function sharesObject(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (ts.isVariableStatement(node)) return node.declarationList.declarations.some((d) => sharesObject(d, checker));
  if (ts.isVariableDeclaration(node)) {
    const type = checker.getTypeAtLocation(node.name);
    const fixed = !!(ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const);
    return !fixed || !(scalarType(type) || (node.initializer && ts.isArrowFunction(node.initializer)));
  }
  if (ts.isClassDeclaration(node))
    return node.members.some(
      (m) => ts.isPropertyDeclaration(m) && !!(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static),
    );
  return ts.isExpressionStatement(node);
}

/** The given files with every file that they import, directly or not, also only for a type. */
function withImports(program: ts.Program, paths: readonly string[]): Set<ts.SourceFile> {
  const checker = program.getTypeChecker();
  const all = new Set(paths.flatMap((path) => program.getSourceFile(path) ?? []));
  for (const file of all)
    for (const name of (file as ts.SourceFile & { imports?: readonly ts.StringLiteralLike[] }).imports ?? []) {
      const target = checker.getSymbolAtLocation(name)?.declarations?.find(ts.isSourceFile);
      if (target) all.add(target);
    }
  return all;
}

/**
 * Every top-level statement that no proof may rely on, because it can contain a hidden type error, uses one
 * of the overloads that the project adds to built-in methods, is one of the given classes with a problem, or uses such a
 * statement through any name.
 * With `noUncheckedIndexedAccess` in the project, `indexed` has the types of the project. A contract could not read
 * `xs[0].x` with them, so the proofs use the types without the option, except where an inferred type differs.
 * The result has the statements of `inputs` and of all that these files import or name, and every module augmentation.
 */
export function untrustedStatements(
  program: ts.Program,
  inputs: readonly string[],
  overloads: ReadonlySet<ts.Declaration>,
  classes: ReadonlyMap<ts.Node, Diagnostic>,
  schemaDeclarationException: (checker: ts.TypeChecker, source: ts.SourceFile, error: ts.Diagnostic) => boolean,
  indexed?: ts.TypeChecker,
  /** The checker with the null checks of the project. */
  own: () => ts.TypeChecker = () => program.getTypeChecker(),
): { untrusted: Untrusted; errorsBehind: ErrorsBehind } {
  const checker = program.getTypeChecker();
  // What can be wrong: the statement itself, the types that it declares, or anything that its names lead to.
  // An error in a body with a declared result makes the function or class wrong, but not the types.
  // `value` is the code of a class that its own proofs do not depend on.
  type Part = ts.Node | { types: ts.Node } | { reach: ts.Node } | { value: ts.Node } | { member: ts.Node | string };
  const parts = new Map<ts.Node, { types: Part; reach: Part; value: Part }>();
  const partsOf = (node: ts.Node) => {
    const known = parts.get(node) ?? { types: { types: node }, reach: { reach: node }, value: { value: node } };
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
  const causes = new Map<Part, Set<Diagnostic>>();
  const add = (node: ts.Node, distrust: Distrust, indirect: Distrust, inTypes = true, errors: Diagnostic[] = []) => {
    for (const statement of [node, ...innerTypes(node)]) {
      const { types, reach } = partsOf(statement);
      for (const part of inTypes ? [statement, types, reach] : [statement, reach]) {
        mark(part, distrust, indirect);
        if (errors.length) causes.set(part, new Set([...(causes.get(part) ?? []), ...errors]));
      }
    }
  };
  const files = program
    .getSourceFiles()
    .filter(
      (file) => !platformFile(file) && !(file.isDeclarationFile && program.isSourceFileFromExternalLibrary(file)),
    );
  const symbolOf = (node: ts.Node) => symbolAt(node, checker);
  // Each part that a value of a wrong type reaches, with the part that has the error.
  const wrongValues = new Map<Part, Part>();
  // The statements that give a field of this name a value of a wrong type.
  const fields = new Map<string, Set<ts.Node>>();
  // The classes that a visible error stops. Any other problem says more.
  const reached = new Map<ts.Node, Distrust>();
  // The statements with a visible error, and the name of the field if the error is a store in one.
  const visible: { node: ts.Statement; key: string | undefined; problem: Diagnostic }[] = [];
  let ownChecker: ts.TypeChecker | undefined;
  for (const source of files) {
    for (const [node, pos] of suppressedStatements(source)) {
      if (ts.isClassDeclaration(node) && hasContractTag(node) && independentMembers(node)) {
        const { types, reach } = partsOf(node);
        for (const part of [types, reach]) {
          mark(part, within(source, pos), usedBy(source, pos));
          causes.set(part, new Set(errorsIn(node)));
        }
      } else add(node, within(source, pos), usedBy(source, pos), hidesType(node, checker), errorsIn(node));
    }
    const wrong = new Set<ts.Node>();
    const placed = (error: ts.Diagnostic) => {
      const { start = 0 } = error;
      const node = source.statements.find((s) => s.getStart(source, true) <= start && start < s.end);
      const body = node && trustedBody(node);
      if (!node || (body && body.getStart(source) < start && start < body.end)) return [];
      return [{ node, key: wrongField(node, error, checker) }];
    };
    for (const { node, key } of (suppresses(source) ? wrongTypes(source, (ownChecker ??= own())) : []).flatMap(placed))
      if (key === undefined) wrong.add(node);
      else fields.set(key, (fields.get(key) ?? new Set()).add(node));
    const lines = suppressedLines(source);
    const { errors = [], problem } = visibleErrors.get(source) ?? {};
    for (const error of errors)
      if (!lines.has(source.getLineAndCharacterOfPosition(error.start!).line))
        for (const place of placed(error)) visible.push({ ...place, problem: problem!(error) });
    const start = (statement: ts.Node) => {
      for (const node of [statement, ...innerTypes(statement)])
        for (const part of [node, partsOf(node).types, partsOf(node).reach])
          if (found.has(part)) wrongValues.set(part, part);
    };
    for (const node of wrong) start(node);
    // TypeScript allows no assignment to a function and no conflicting field in a derived class, but a
    // hidden line may contain one. Then the function or the base class is not what its declaration says.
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
          const inTypes = hidesType(node, checker);
          for (const d of baseClasses(node, checker))
            if (files.includes(d.getSourceFile())) {
              add(topLevel(d), usedBy(source, pos), usedBy(source, pos), inTypes, errorsIn(node));
              if (wrong.has(topLevel(node))) start(topLevel(d));
            }
        }
        if (!ts.isIdentifier(node) || !assigned(node)) return;
        const pos = hidden(node);
        if (pos < 0) return;
        const symbol = symbolOf(node);
        const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        for (const d of target?.declarations ?? [])
          if (ts.isFunctionDeclaration(d)) {
            add(topLevel(d), usedBy(source, pos), usedBy(source, pos), true, errorsIn(topLevel(node)));
            if (wrong.has(topLevel(node))) start(topLevel(d));
          }
      });
  }
  for (const statement of indexed ? files.flatMap((file) => [...file.statements]) : []) {
    const types = givenTypes(statement, checker);
    const wrong = givenTypes(statement, indexed!).flatMap(([node, type], k) =>
      sameInferredType(type, types[k]?.[1]) ? [] : [node],
    );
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
  const edge = (from: Part, to: Part) => users.set(from, (users.get(from) ?? new Set()).add(to));
  // The statements that each statement or member of a class names.
  const named = new Map<Part, Set<ts.Node>>();
  // The code that names a class only as a type. It can pass on an object of the class with a wrong value in a field.
  const holders = new Map<Part, Set<Part>>();
  const unknown = new Map<ts.Node, Distrust>();
  const propertyConflicts = new Map<ts.Node, Distrust>();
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
      const problems = error.code === 2717 || error.code === 2687 ? propertyConflicts : unknown;
      for (const s of statements) if (!problems.has(s)) problems.set(s, unknownType(reason));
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
      if (external && schemaDeclarationException(checker, source, error)) continue;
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
  // An augmentation changes the types of other files without a name, and a value of a wrong type can get into an object
  // of a class through any file.
  const anyWrong = !!(wrongValues.size || fields.size || visible.length);
  const near = anyWrong ? new Set(files) : withImports(program, inputs);
  const queue = files.flatMap((source) => [
    ...source.statements
      .filter((s) => (near.has(source) ? !ts.isExportDeclaration(s) : ts.isModuleDeclaration(s)))
      .flatMap((s) => [s, ...innerTypes(s)]),
    ...(near.has(source) ? [source.endOfFileToken] : []),
  ]);
  // A new global variable has its own users. Keep merged names in the augmentation, since they can
  // change the type of existing code. A direct error in the block still invalidates the augmentation.
  const globals = new Set<ts.Node>();
  const separate = new Map<ts.Node, ts.VariableDeclaration[]>();
  for (const block of queue) {
    if (
      !ts.isModuleDeclaration(block) ||
      !(block.flags & ts.NodeFlags.GlobalAugmentation) ||
      block.getSourceFile().isDeclarationFile ||
      !block.body ||
      !ts.isModuleBlock(block.body)
    )
      continue;
    const variables = block.body.statements.flatMap((s) =>
      ts.isVariableStatement(s)
        ? s.declarationList.declarations.filter(
            (d) => ts.isIdentifier(d.name) && !d.initializer && symbolOf(d.name)?.declarations?.length === 1,
          )
        : [],
    );
    separate.set(block, variables);
    for (const d of variables) globals.add(d);
  }
  queue.push(...globals);
  // A package, an export of other names and a file apart from the inputs are followed only where a name leads to them.
  const queued = new Set<ts.Node>(queue);
  // The members of the classes whose members are followed one by one.
  const memberParts = new Map<ts.Node, Part>();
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
    const unused = follows ? unusedFieldTypes(user) : undefined;
    const members = new Map<object | string, Part>([
      [user, user],
      [own.value, own.value],
    ]);
    const memberPart = (key: object | string) => {
      const part = members.get(key) ?? { member: key as ts.Node | string };
      members.set(key, part);
      if (typeof key !== 'string' && 'kind' in key && key !== user) memberParts.set(key as ts.Node, part);
      return part;
    };
    const dependencies = follows ? memberDependencies(user, own.value) : undefined;
    for (const [from, to] of dependencies ?? []) edge(memberPart(from), memberPart(to));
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
          const { types, reach, value } = partsOf(statement);
          const member = dependencies && ts.findAncestor(node, (n) => n.parent === user && ts.isClassElement(n));
          const owner = member ? memberPart(member) : user;
          for (const part of [user, owner]) named.set(part, (named.get(part) ?? new Set()).add(statement));
          edge(reach, own.reach);
          // Keep the public type and reach edges even for a field irrelevant to this getter.
          if (!exports && !unused?.has(node)) {
            edge(onlyType ? types : statement, owner);
            if (follows) edge(reach, owner);
            if (!onlyType && ts.isClassDeclaration(statement)) for (const part of [types, value]) edge(part, owner);
          }
          if (onlyType && ts.isClassDeclaration(statement))
            for (const part of [statement, value]) holders.set(part, (holders.get(part) ?? new Set()).add(owner));
          if (!inTypes) return;
          edge(types, own.types);
          if (!onlyType) for (const part of [statement, value]) edge(part, own.types);
        };
        // The type comes from a statement of this file that can have an error, or call code that has one.
        if (narrowed(node, user, checker))
          for (const statement of user.getSourceFile().statements) if (runs(statement)) use(statement, false);
        const symbol = symbolOf(node);
        if (globals.size && ts.isIdentifier(node) && usesGlobalObject(node, symbol, checker))
          for (const declaration of globals) use(declaration);
        const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : undefined;
        // A module that is not found gives no error where its names are used through another file.
        if (target && (checker as ts.TypeChecker & { isUnknownSymbol(s: ts.Symbol): boolean }).isUnknownSymbol(target))
          unknown.set(
            user,
            unknownType(() => `${node.text} cannot be found`),
          );
        for (const d of [symbol, target, patternProperty(node, checker)].flatMap((s) => s?.declarations ?? [])) {
          if (ts.isModuleDeclaration(d) && qualifiesType(node, checker)) continue;
          if (globals.has(d)) use(d);
          else if (!ts.isSourceFile(d)) use(ts.findAncestor(d, innerType) ?? topLevel(d));
          else if (!namesMember(node)) for (const s of d.statements) use(s, typeName || ts.isExportDeclaration(s));
        }
      },
      [...unreadCode(user), ...(separate.get(user) ?? [])],
    );
  }
  // Code that runs with a wrong value can put it in every object that it can reach through names: in the objects of each
  // class, and in an object that both the code and a class get from the same variable. A class assumes the types of its
  // fields, so then no proof of the class holds. A function assumes nothing about a variable that other code can change.
  const reachable = (from: Part) => {
    const all = new Set(named.get(from));
    for (const node of all) for (const next of named.get(node) ?? []) all.add(next);
    return all;
  };
  const classesWithProofs = (anyWrong ? queue : []).filter(
    (s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && hasContractTag(s),
  );
  const lent = lentClasses(classesWithProofs, checker, files);
  const disguised = disguises(classesWithProofs.length ? files : [], checker);
  // An object of a class also fits another class with the same public members.
  for (const cls of classesWithProofs) disguised.add(checker.getTypeAtLocation(cls));
  const statements = classesWithProofs.length ? files.flatMap((file) => [...file.statements]) : [];
  const given = new Map(statements.map((s) => [s as ts.Node, giftsOf(s, checker, disguised, true)]));
  const others = (cls: ts.Node) => [...given].flatMap(([node, gifts]) => (node === cls ? [] : [gifts]));
  const open = classesWithProofs.filter((s) => lent.has(s) || !keepsFields(s, checker, files, others(s)));
  const known = new Map<ts.Node, Gifts>();
  const giftsIn = (code: ts.Node) => {
    const gifts = known.get(code) ?? giftsOf(code, checker, disguised, false);
    known.set(code, gifts);
    return gifts;
  };
  /** Whether a class has a field of this name that its code or its contracts read. */
  const readsMember = (cls: ts.ClassDeclaration, name: string) =>
    !!checker.getPropertyOfType(checker.getTypeAtLocation(cls), name) &&
    cls.members.some(
      (m) =>
        readsField(m, name, checker) ||
        ts.getJSDocCommentsAndTags(m).some((doc) =>
          doc
            .getText()
            .split(/[^\w$]+/)
            .includes(name),
        ),
    );
  const sameType = (a: ts.Type, b: ts.Type) => checker.isTypeAssignableTo(a, b) || checker.isTypeAssignableTo(b, a);
  /** The declared types of what the collections hold that code names. */
  const heldIn = new Map<ts.Node, Set<ts.Type>>();
  const namesElement = (code: ts.Node, element: ts.Type) => {
    const known = heldIn.get(code) ?? new Set<ts.Type>();
    if (!heldIn.has(code)) {
      heldIn.set(code, known);
      visitAll(code, (node) => {
        if (
          !ts.isPartOfTypeNode(node) &&
          (ts.isIdentifier(node) || ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node))
        )
          for (const type of heldTypes(checker.getTypeAtLocation(node), checker)) known.add(type);
      });
    }
    return [...known].some((type) => sameType(type, element));
  };
  /** Whether a class has a field with a collection of such elements that its code or its contracts read. */
  const readsElement = (cls: ts.ClassDeclaration, element: ts.Type) =>
    checker
      .getPropertiesOfType(checker.getTypeAtLocation(cls))
      .some(
        (field) =>
          heldTypes(checker.getTypeOfSymbol(field), checker).some((type) => sameType(type, element)) &&
          readsMember(cls, field.name),
      );
  const shared = new Map<ts.Node, Set<ts.Node>>();
  const sharedBy = (cls: ts.Node) => {
    const known =
      shared.get(cls) ?? new Set([cls, ...reachable(cls)].filter((statement) => sharesObject(statement, checker)));
    shared.set(cls, known);
    return known;
  };
  /** Follows the wrong values, and those that a store gives a field of this name, into the classes that they reach. */
  const walk = (
    wrongValues: Map<Part, Part>,
    storesOf: Iterable<[key: string, origin: Part]>,
    stop: (cls: ts.ClassDeclaration, origin: Part) => void,
  ) => {
    const checked = new Set(open);
    // The stores of a wrong type, and the code that such a value reaches only because it reads the field, or a member that
    // reads it. The objects that this code names still have their other fields.
    const stores = new Set<Part>();
    const readers = new Set<Part>();
    const followed = new Set<string | ts.Type>();
    /** Follows the code that reads a member of this name, or a collection of such elements. */
    const follow = (key: string | ts.Type, origin: Part) => {
      if (followed.has(key)) return;
      followed.add(key);
      for (const statement of files.flatMap((file) => [...file.statements]))
        for (const node of [statement, ...innerTypes(statement)])
          for (const code of ts.isClassDeclaration(node) ? node.members : [node]) {
            if (typeof key === 'string' ? !readsField(code, key, checker) : !namesElement(code, key)) continue;
            const part = memberParts.get(code) ?? node;
            const { name } = code as ts.ClassElement;
            // Any code can use a member with a calculated name.
            if (
              code !== node &&
              part === node &&
              !(name && ts.isComputedPropertyName(name)) &&
              !changesObjects(code, checker, true, true)
            )
              follow(name?.text ?? key, origin);
            else if (!wrongValues.has(part)) {
              wrongValues.set(part, origin);
              readers.add(part);
            }
          }
    };
    const reject = (cls: ts.ClassDeclaration, origin: Part) => {
      const { reach, value } = partsOf(cls);
      stop(cls, origin);
      for (const to of [cls, reach, value]) if (!wrongValues.has(to)) wrongValues.set(to, origin);
      checked.delete(cls);
    };
    /** The code gives members a wrong value. Any object can have such a member, so all code that reads one can get it. */
    const spreadGifts = ({ names, anyName, elements }: Gifts, origin: Part) => {
      if (!names.size && !anyName && !elements.size) return;
      // Unlike the code that has the error, the code that reads a member can copy the value without a further name.
      const from = stores.has(origin) || !('kind' in origin) ? origin : partsOf(origin).reach;
      stores.add(from);
      for (const cls of checked)
        if (
          anyName ||
          [...names].some((name) => readsMember(cls, name)) ||
          [...elements].some((element) => readsElement(cls, element))
        )
          reject(cls, from);
      for (const key of [...names, ...elements]) follow(key, from);
    };
    for (const [key, origin] of checked.size ? storesOf : []) {
      stores.add(origin);
      follow(key, origin);
    }
    for (const [part, origin] of wrongValues) {
      if (!checked.size) break;
      // `reach` only says that a type leads to the error, not that the code runs with a wrong value.
      if ('reach' in part) continue;
      const node =
        'kind' in part ? part : 'member' in part && typeof part.member !== 'string' ? part.member : undefined;
      const copies =
        stores.has(origin) &&
        (node !== part || !ts.isClassDeclaration(node) || !node.members.some((m) => memberParts.has(m)));
      const changes = !!node && changesObjects(node, checker, node !== part, copies);
      // Without such a change, a call such as `own.method()` can still run a method with an object of the code itself.
      if (changes || (node && lent.size && callsMethod(node))) {
        const all = reachable(part);
        if (ts.isClassDeclaration(node)) all.add(node);
        else if (node !== part) all.add(node.parent);
        for (const cls of checked.keys())
          if (
            changes
              ? all.has(cls) || [...sharedBy(cls)].some((statement) => all.has(statement))
              : lent.has(cls) && all.has(cls)
          ) {
            reject(cls, origin);
          }
      }
      for (const code of node ? [node, ...(changes ? reachable(part) : [])] : []) spreadGifts(giftsIn(code), origin);
      // An object that all code shares can now hold the value, for all code that names it.
      for (const statement of changes ? (named.get(part) ?? []) : [])
        if (!wrongValues.has(statement) && sharesObject(statement, checker)) wrongValues.set(statement, origin);
      const reads = readers.has(part) && !changes && !(node && ts.isClassDeclaration(node));
      const name = reads && node && node !== part ? (node as ts.ClassElement).name : undefined;
      if (name && !ts.isComputedPropertyName(name)) follow(name.text, origin);
      else {
        // Any code can use a member with a calculated name.
        if (name && !wrongValues.has(node!.parent)) {
          wrongValues.set(node!.parent, origin);
          readers.add(node!.parent);
        }
        for (const user of [...(users.get(part) ?? []), ...(holders.get(part) ?? [])]) {
          if (wrongValues.has(user) && (reads || !readers.delete(user))) continue;
          wrongValues.delete(user);
          wrongValues.set(user, origin);
          if (reads) readers.add(user);
        }
      }
    }
  };
  walk(
    wrongValues,
    // Only the types of a class can be marked, if its own proofs do not depend on the store.
    [...fields].map(([key, [node]]) => [key, found.has(node!) ? node! : partsOf(node!).types]),
    (cls, origin) => {
      const { reach, value } = partsOf(cls);
      for (const to of [cls, reach, value]) edge(origin, to);
    },
  );
  // The check reports a visible error for its own file, so the classes there count only the errors of other files. A walk
  // finds one error for each class, so each such file has its own.
  const withErrors = new Set(visible.map(({ node }) => node.getSourceFile()));
  const fileOf = (cls: ts.Node) => [cls.getSourceFile()].find((file) => withErrors.has(file));
  for (const file of new Set(visible.length ? open.map(fileOf) : [])) {
    const others = visible.filter(({ node }) => node.getSourceFile() !== file);
    const storesOf: [string, Part][] = [];
    const origins = new Map<Part, Diagnostic>();
    const values = new Map<Part, Part>();
    for (const { node, key, problem } of others) {
      if (key !== undefined) {
        // The statement can have another error, whose value reaches more than the readers of the field.
        const store = { types: node };
        storesOf.push([key, store]);
        origins.set(store, problem);
        continue;
      }
      for (const statement of [node, ...innerTypes(node)])
        for (const part of [statement, partsOf(statement).types, partsOf(statement).reach]) {
          if (!origins.has(part)) origins.set(part, problem);
          values.set(part, part);
        }
    }
    walk(values, storesOf, (cls, origin) => {
      if (fileOf(cls) === file) reached.set(cls, typeErrorIn(origins.get(origin)!));
    });
  }
  const spread = (except?: Set<Part>) => {
    for (const { part, indirect } of pending)
      for (const user of users.get(part) ?? []) if (!except?.has(user)) mark(user, indirect, indirect);
  };
  spread();
  function declarations(problems: Map<ts.Node, Distrust>, except?: Set<Part>) {
    for (const [node, distrust] of problems) {
      const { types, reach } = partsOf(node);
      for (const part of ts.isExportDeclaration(node) ? [types, reach] : [node, types, reach])
        mark(part, distrust, distrust);
    }
    spread(except);
  }
  declarations(unknown);
  // The problem of a class comes second, because a hidden error can also be in the types of other files.
  for (const [cls, problem] of classes) {
    const distrust = () => problem;
    add(topLevel(cls), distrust, distrust);
  }
  declarations(reached);
  // Only the direct proof is independent. Keep the conflict on the
  // class's public type and reach edges for every other user. Propagate
  // these last so a conflict cannot mask an unrelated error on the path.
  if (propertyConflicts.size)
    declarations(propertyConflicts, new Set(queue.filter((s) => ts.isClassDeclaration(s) && numericGetters(s))));
  let uses: Map<Part, Part[]> | undefined;
  const errorsBehind = (statement: ts.Node) => {
    if (!uses) {
      uses = new Map();
      for (const [part, all] of users)
        for (const user of all) {
          const known = uses.get(user);
          if (known) known.push(part);
          else uses.set(user, [part]);
        }
    }
    const errors = new Set<Diagnostic>();
    const seen = new Set<Part>([statement]);
    for (const part of seen) {
      for (const error of causes.get(part) ?? []) errors.add(error);
      for (const used of uses.get(part) ?? []) seen.add(used);
    }
    return [...errors];
  };
  const untrusted = new Map(
    [...found].flatMap(([part, distrust]) => ('kind' in part ? [[part, distrust] as const] : [])),
  );
  return { untrusted, errorsBehind };
}
