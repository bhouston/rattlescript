import { jsdocFields } from './records.js';
import ts from 'typescript';
import { marker, trustedBody } from './contract-expression.js';
import { scalarSort, type Policy } from './declared-sorts.js';
import { isEntryCall } from './entry-value.js';
import { builtIn } from './extensions.js';
import {
  predicate,
  blocks,
  children,
  collectionParts,
  elementSort,
  expressions,
  isArray,
  isCollection,
  isGeneric,
  isNullable,
  sortParts,
  statements,
  type Expr,
  type FunctionType,
  type Location,
  type Param,
  type Stmt,
} from '@verifyscript/ir';
import { boundNames, knownNumericType, numericAnnotationName } from './jsdoc-numeric.js';
import type { Scope } from './loop-inference.js';
import type { Lowering, Mode, Signature, Use } from './lowering.js';
import { implementation, overloaded, valueSymbol } from './module-scope.js';
import { unreadInstance } from './read-keys.js';
import type { Typed } from './scalar.js';
import { parameterType, resultType, returnType } from './signature-types.js';
import { socketResult } from './lower-socket.js';
import { platformGlobal } from './library.js';
import { fail, literalResult, location } from './unsupported.js';
import { localDeclaration } from './var-scope.js';
import { isParse, parsesDate, unnamedParse } from './schemas.js';
import { commentReturnType } from './syntax.js';

// An async function is checked like any other: its contract describes the value that its promise is fulfilled with, and
// a rejection is a throw. Other code runs while it waits and can change every object that a caller gave it. So an `await`
// is a statement, and after it the fields and elements of these parameters have any values of their types. Such an
// object has no second name in a local that is in use at an `await`. An array, a Map or a Set that the function makes
// has no name outside it, so nothing changes it. A parameter can also be a promise of a number, a bigint, a boolean or a
// string. A constant can also hold the promise of a call that the same block awaits once, see `localAwait`.

/** Whether a function is declared with `async`. */
export const isAsync = (node: ts.Node): boolean =>
  ts.isFunctionLike(node) && !!(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Async);

/** Whether a function is declared with `function*` or `async function*`. */
export const isGenerator = (node: ts.Node): boolean => ts.isFunctionDeclaration(node) && !!node.asteriskToken;

/** `T` in the annotation `AsyncGenerator<T>`. */
export const yielded = (node: ts.TypeNode) =>
  ts.isTypeReferenceNode(node) &&
  ts.isIdentifier(node.typeName) &&
  ['Generator', 'AsyncGenerator', 'AsyncIterableIterator', 'AsyncIterable'].includes(node.typeName.text)
    ? node.typeArguments?.[0]
    : undefined;

/** The type that a promise of the standard library is fulfilled with. A thenable or a class of the project is none. */
export function fulfilled(type: ts.Type, checker: ts.TypeChecker): ts.Type | undefined {
  const symbol = type.getSymbol();
  if (symbol?.name !== 'Promise' || !symbol.declarations?.length || !symbol.declarations.every(builtIn)) return;
  return checker.getTypeArguments(type as ts.TypeReference)[0];
}

/** `T` in the annotation `Promise<T>`. */
export const promised = (node: ts.TypeNode) =>
  ts.isTypeReferenceNode(node) &&
  ts.isIdentifier(node.typeName) &&
  node.typeName.text === 'Promise' &&
  node.typeArguments?.length === 1
    ? node.typeArguments[0]
    : undefined;

const values =
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.StringLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Void;

/** Whether no value of the type is an object. Nothing can change such a value, and none is a promise or a thenable. */
export const immutable = (type: ts.Type): boolean =>
  type.isUnion() ? type.types.every(immutable) : !!(type.flags & values);

/**
 * The annotation of the value that a function returns. An async function declares `Promise<T>` and returns a `T`. For an
 * generator, it is the one of the values that it yields.
 */
export function resultAnnotation(node: ts.SignatureDeclaration, checker: ts.TypeChecker): ts.TypeNode | undefined {
  const written = resultType(node, checker);
  if (isGenerator(node))
    return (written && yielded(written)) ?? fail(written ?? node, 'Write the result type as AsyncGenerator<T>');
  if (!written || !givesPromise(node)) return written;
  return promised(written) ?? fail(written, 'Write the result type of an async function as Promise<T>');
}

const inPackage = (node: ts.Node) => node.getSourceFile().isDeclarationFile;

function forwardingCall(node: ts.Node) {
  if (!ts.isFunctionDeclaration(node) || !node.body || !node.type || !promised(node.type) || isAsync(node)) return;
  const last = node.body.statements.at(-1);
  if (
    last &&
    ts.isReturnStatement(last) &&
    last.expression &&
    ts.isCallExpression(last.expression) &&
    ts.isIdentifier(last.expression.expression)
  )
    return last.expression;
}

/**
 * Whether a call of the function gives a promise, whose value the contract describes. No check reads the body of a
 * function with `@trusted` or of a package, so there the declared type says it.
 */
export function givesPromise(node: ts.SignatureDeclaration): boolean {
  if (isAsync(node)) return !isGenerator(node);
  const written = node.type ?? commentReturnType(node);
  return !!written && !!promised(written) && (inPackage(node) || !!trustedBody(node) || !!forwardingCall(node));
}

/**
 * The type of the value that a parameter of the type `Promise<T>` gives. Each `await` of it gives a value of its own,
 * because an object of a subclass can have a `then` that answers differently each time. Undefined for any other parameter.
 */
export function promiseType(
  param: ts.ParameterDeclaration,
  checker: ts.TypeChecker,
  policy: Policy,
): FunctionType | undefined {
  if (!isAsync(param.parent) || !fulfilled(checker.getTypeAtLocation(param), checker)) return;
  const written = parameterType(param, checker);
  const inner = written && promised(written);
  if (!inner || !ts.isIdentifier(param.name) || param.initializer || param.questionToken)
    return fail(
      param,
      'Write a parameter that is a promise with its type and without a default, as in p: Promise<number>',
    );
  const name = numericAnnotationName(inner, checker);
  if (name && name !== 'int' && name !== 'float64')
    fail(inner, `The type ${name} is unsupported in the type of a promise. Use number or int`);
  const sort = scalarSort(checker.getTypeFromTypeNode(inner), param, inner, checker, policy);
  if (sort === 'unknown' || sort === 'object' || sort === 'float32' || isNullable(sort) || isGeneric(sort))
    return fail(
      inner,
      `A promise of a value of the type ${sort} is unsupported. Use number, bigint, boolean or string`,
    );
  return { params: [], sort, promise: true };
}

/** Only the standard AsyncIterable<T> protocol supplies a stream. No generator implementation is assumed. */
function asyncElement(param: ts.ParameterDeclaration, checker: ts.TypeChecker) {
  const type = parameterType(param, checker);
  const symbol = checker.getTypeAtLocation(param).getSymbol();
  if (
    symbol?.name === 'AsyncIterable' &&
    symbol.declarations?.length &&
    symbol.declarations.every(builtIn) &&
    type &&
    ts.isTypeReferenceNode(type) &&
    ts.isIdentifier(type.typeName) &&
    checker.getSymbolAtLocation(type.typeName) === symbol &&
    type.typeArguments?.length === 1
  )
    return type.typeArguments[0];
}

export function asyncIterableType(
  param: ts.ParameterDeclaration,
  checker: ts.TypeChecker,
  policy: Policy,
): FunctionType | undefined {
  if (!isAsync(param.parent)) return;
  const element = asyncElement(param, checker);
  if (!element) return;
  if (!ts.isIdentifier(param.name) || param.initializer || param.questionToken || param.dotDotDotToken)
    fail(param, 'Write a required parameter such as events: AsyncIterable<bigint>');
  if (!scalarKeywords.includes(element.kind))
    fail(element, 'An async iterator must yield number, bigint, boolean or string');
  const sort = scalarSort(checker.getTypeFromTypeNode(element), param, element, checker, policy);
  return { params: [], sort, asyncIterable: true };
}

const collections = ['Array', 'ReadonlyArray', 'Map', 'ReadonlyMap', 'Set', 'ReadonlySet'];

/**
 * Whether a value of the type is an object whose fields or elements say all that a check reads of it. An instance of a
 * class or of a built-in object such as Date has a state that they do not show.
 */
function isPlain(type: ts.Type): boolean {
  if (type.isUnion()) return type.types.every((part) => immutable(part) || isPlain(part));
  if (type.isIntersection()) return type.types.every(isPlain);
  const { symbol } = type as { symbol?: ts.Symbol };
  if (!(type.flags & ts.TypeFlags.Object) || type.getCallSignatures().length) return false;
  // The library declares Readonly<T> and the like as type literals.
  if (!symbol || symbol.flags & ts.SymbolFlags.TypeLiteral) return true;
  return (
    !(symbol.flags & ts.SymbolFlags.Class) && (!symbol.declarations?.some(builtIn) || collections.includes(symbol.name))
  );
}

/** An async function with scalar inputs and one additional parameter whose state is never assumed. */
export function opaqueAsyncInput(param: ts.ParameterDeclaration, checker: ts.TypeChecker) {
  const fn = param.parent;
  if (
    !ts.isFunctionDeclaration(fn) ||
    !fn.body ||
    !isAsync(fn) ||
    isGenerator(fn) ||
    !ts.isIdentifier(param.name) ||
    param.initializer ||
    param.questionToken ||
    param.dotDotDotToken ||
    fn.parameters.some((p) => p !== param && !immutable(checker.getTypeAtLocation(p)))
  )
    return;
  const platform = (type: ts.Type, name: string) => {
    const symbol = type.getSymbol();
    return symbol?.name === name && symbol.declarations?.some(builtIn);
  };
  const input = checker.getTypeAtLocation(param);
  const signal = platform(input, 'AbortSignal');
  const union =
    input.isUnion() &&
    input.types.some((t) => platform(t, 'Uint8Array')) &&
    input.types.every((t) => t.flags & ts.TypeFlags.String || platform(t, 'Uint8Array'));
  const type = param.type;
  const callback =
    type &&
    ts.isFunctionTypeNode(type) &&
    type.parameters.length === 1 &&
    type.parameters[0]?.type?.kind === ts.SyntaxKind.StringKeyword &&
    fulfilled(checker.getTypeFromTypeNode(type.type), checker)?.flags === ts.TypeFlags.Void;
  if (!signal && !union && !callback) return;
  // The statement is the entire observation. A signal has no stable value and a callback can reject or throw.
  const uses = new Map<ts.Statement, ts.Expression | undefined>();
  const accepts = (id: ts.Node): boolean => {
    if (!ts.isIdentifier(id) || valueSymbol(id, checker)?.valueDeclaration !== param)
      return !ts.forEachChild(id, (part) => !accepts(part));
    const read = id.parent;
    if (
      signal &&
      ts.isPropertyAccessExpression(read) &&
      read.expression === id &&
      !read.questionDotToken &&
      read.name.text === 'aborted' &&
      ts.isIfStatement(read.parent) &&
      read.parent.expression === read
    ) {
      uses.set(read.parent, undefined);
      return true;
    }
    if (
      callback &&
      ts.isCallExpression(read) &&
      !ts.isOptionalChain(read) &&
      read.expression === id &&
      read.arguments.length === 1 &&
      !ts.isSpreadElement(read.arguments[0]!) &&
      ts.isAwaitExpression(read.parent) &&
      ts.isExpressionStatement(read.parent.parent)
    ) {
      uses.set(read.parent.parent, read.arguments[0]);
      return true;
    }
    return false;
  };
  if (accepts(fn.body) && (uses.size || union)) return uses;
}

/** Each observation may throw. A normal signal read makes an independent choice of branch. */
export function opaqueAsyncStatement(
  lowering: Lowering,
  node: ts.Statement,
  scope: Scope,
  mode: Mode,
): Stmt[] | undefined {
  const uses = lowering.signatures.get(lowering.fn.name)?.opaqueAsync;
  if (!uses?.has(node)) return;
  const loc = location(node);
  const fresh = (): Expr => ({ kind: 'apply', name: '#asyncInput', args: [], fresh: true, sort: 'boolean', loc });
  const failure: Stmt = { kind: 'if', test: fresh(), yes: [{ kind: 'throw', values: [], loc }], else: [], loc };
  if (ts.isIfStatement(node))
    return [
      failure,
      {
        kind: 'if',
        test: fresh(),
        yes: lowering.statement(node.thenStatement, new Map(scope)),
        else: node.elseStatement ? lowering.statement(node.elseStatement, new Map(scope)) : [],
        loc,
      },
    ];
  const expr = lowering.expected(uses.get(node)!, scope, mode, 'string');
  return [{ kind: 'const', name: lowering.freshCallbackBinding(), expr, loc }, failure];
}

/** The parameters of an async function that stand for an object of the caller, which other code can change. */
const shared = (node: ts.SignatureDeclaration, checker: ts.TypeChecker) =>
  node.parameters.filter((p) => {
    const type = checker.getTypeAtLocation(p);
    return (
      ts.isIdentifier(p.name) &&
      !immutable(type) &&
      !fulfilled(type, checker) &&
      !asyncElement(p, checker) &&
      !unreadInstance(p, checker)
    );
  });

const suspension = (node: ts.Node) =>
  ts.isAwaitExpression(node) || ts.isYieldExpression(node) || (ts.isForOfStatement(node) && !!node.awaitModifier);

/** The first `await` from `start` on that the function itself has in this code, or other node with the test `is`. */
const waits = (node: ts.Node, start = 0, is: (node: ts.Node) => boolean = suspension): ts.Node | undefined =>
  is(node) && node.pos >= start
    ? node
    : ts.isFunctionLike(node)
      ? undefined
      : ts.forEachChild(node, (child) => waits(child, start, is));

/**
 * Whether an async method has run to its end when the call returns, with the value that its promise gives. It has no
 * `await` then, and it returns no promise.
 */
export function runsAtOnce(node: ts.SignatureDeclaration, checker: ts.TypeChecker): boolean {
  const body = (node as ts.FunctionLikeDeclaration).body;
  if (!body || isGenerator(node) || waits(body)) return false;
  // A call can give a promise. The checker does not know the type of each one in the JavaScript form of a class.
  const settled = (value: ts.Expression): boolean => {
    const e = unwrap(value);
    if (ts.isConditionalExpression(e)) return settled(e.whenTrue) && settled(e.whenFalse);
    if (ts.isBinaryExpression(e)) return settled(e.left) && settled(e.right);
    if (ts.isCallExpression(e) || ts.isNewExpression(e) || ts.isTaggedTemplateExpression(e)) return false;
    return !fulfilled(checker.getTypeAtLocation(e), checker);
  };
  const waited = (n: ts.Node): boolean => ts.isReturnStatement(n) && !!n.expression && !settled(n.expression);
  return !waits(body, 0, waited);
}

/** An `await`, or a `Promise.all` that the function returns, whose calls can change an object while others start. */
const startsOrWaits = (node: ts.Node) =>
  suspension(node) ||
  (ts.isPropertyAccessExpression(node) && node.name.text === 'all' && node.expression.getText() === 'Promise');

/** The operators that cannot throw for values of one scalar type. A bigint division by zero throws. */
const total = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
]);

/**
 * Whether an expression reads only literals and scalar locals and constants that have their value already, and cannot
 * throw. A function that has started cannot change what it reads, and it changes nothing itself.
 */
function isStill(node: ts.Expression, checker: ts.TypeChecker): boolean {
  const e = unwrap(node);
  const still = (part: ts.Expression) => isStill(part, checker);
  if (ts.isIdentifier(e)) {
    const d = valueSymbol(e, checker)?.valueDeclaration;
    const root = d && (ts.isBindingElement(d) ? ts.walkUpBindingElementsAndPatterns(d) : d);
    return (
      !!root &&
      root.end <= e.pos &&
      (ts.isParameter(root) ||
        (ts.isVariableDeclaration(root) &&
          (isConst(root.parent) || !!ts.findAncestor(root, (n) => ts.isFunctionLike(n))))) &&
      immutable(checker.getTypeAtLocation(e))
    );
  }
  if (ts.isPrefixUnaryExpression(e))
    return [ts.SyntaxKind.MinusToken, ts.SyntaxKind.ExclamationToken].includes(e.operator) && still(e.operand);
  if (ts.isBinaryExpression(e)) return total.has(e.operatorToken.kind) && still(e.left) && still(e.right);
  if (ts.isConditionalExpression(e)) return [e.condition, e.whenTrue, e.whenFalse].every(still);
  return (
    ts.isLiteralExpression(e) ||
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(e.kind)
  );
}

const isConst = (list: ts.Node) => (list.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;

/**
 * The call that a constant starts and the one `await` of it in the same block. Lowering the call at the `await` gives
 * it the same arguments and the same preconditions, and nothing between them can tell the difference: either the
 * `await` is the next statement, or the arguments and the constants between them only read scalars that nothing writes
 * there. Check the whole block, including uses in closures or shorthand properties.
 */
export function localAwait(d: ts.VariableDeclaration, checker: ts.TypeChecker) {
  const list = d.parent;
  const call = d.initializer;
  if (
    !ts.isIdentifier(d.name) ||
    !call ||
    !ts.isCallExpression(call) ||
    !ts.isIdentifier(call.expression) ||
    call.questionDotToken ||
    !ts.isVariableDeclarationList(list) ||
    !(list.flags & ts.NodeFlags.Const) ||
    list.declarations.length !== 1 ||
    !ts.isVariableStatement(list.parent) ||
    !ts.isBlock(list.parent.parent)
  )
    return;
  const block = list.parent.parent;
  const start = block.statements.indexOf(list.parent) + 1;
  const between = (s: ts.Statement) =>
    ts.isVariableStatement(s) &&
    isConst(s.declarationList) &&
    s.declarationList.declarations.every(
      ({ name, initializer }) => ts.isIdentifier(name) && !!initializer && isStill(initializer, checker),
    );
  const next = block.statements.slice(start).find((s) => !between(s));
  if (!next) return;
  if (next !== block.statements[start] && !call.arguments.every((arg) => isStill(arg, checker))) return;
  const value =
    ts.isReturnStatement(next) || ts.isExpressionStatement(next)
      ? next.expression
      : ts.isVariableStatement(next) && next.declarationList.declarations.length === 1
        ? next.declarationList.declarations[0]!.initializer
        : undefined;
  if (!value || !ts.isAwaitExpression(value) || !ts.isIdentifier(value.expression)) return;
  const symbol = checker.getSymbolAtLocation(d.name);
  if (!symbol || checker.getSymbolAtLocation(value.expression) !== symbol) return;
  const otherUse = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) &&
      node !== d.name &&
      node !== value.expression &&
      (checker.getSymbolAtLocation(node) === symbol ||
        (ts.isShorthandPropertyAssignment(node.parent) &&
          checker.getShorthandAssignmentValueSymbol(node.parent) === symbol))) ||
    !!ts.forEachChild(node, otherUse);
  if (!otherUse(block)) return { call, value };
}

/** Reject the result of an async function that other code could change. */
function checkResult(node: ts.SignatureDeclaration, checker: ts.TypeChecker, trusted: boolean, objects: boolean) {
  const declared = returnType(node, checker);
  const result = checker.getAwaitedType(declared);
  // Only the function that makes an array and the one that gets it know a new array. Other code can have a trusted one.
  const made = result && checker.isArrayType(result) && result.symbol.name === (trusted ? 'ReadonlyArray' : 'Array');
  const [value] = made ? checker.getTypeArguments(result as ts.TypeReference) : [result];
  if (trusted) {
    if (!fulfilled(declared, checker)) fail(node.type ?? node, 'Expected the Promise of the standard library');
    const written = resultAnnotation(node, checker);
    // `recordFields` reads the fields.
    const record = written && (ts.isUnionTypeNode(written) ? written.types : [written]).some(ts.isTypeLiteralNode);
    if (record && !node.type && commentReturnType(node)) fail(node, literalResult);
    if (!record && !(value && (value.flags & ts.TypeFlags.Void || immutable(value))))
      fail(
        node.type ?? node,
        'A promise of a trusted function can only give a number, a bigint, a boolean, a string, null, undefined, nothing, a readonly array of such values, or an object whose type is written in place, as in Promise<{ readonly status: number }>',
      );
    return;
  }
  if (made && objects) return;
  if (!value || !(value.flags & ts.TypeFlags.Void || immutable(value)))
    fail(
      node.type ?? node,
      'An async function can only return a number, a bigint, a boolean, a string, null, undefined, nothing, or a new array of such values, as in Promise<number[]>',
    );
}

const scalarKeywords = [
  ts.SyntaxKind.NumberKeyword,
  ts.SyntaxKind.BigIntKeyword,
  ts.SyntaxKind.BooleanKeyword,
  ts.SyntaxKind.StringKeyword,
];

/**
 * The consumer can run between yields. Require scalar parameters and fresh records for object yields.
 */
export function yieldedRecord(item: ts.TypeNode, checker: ts.TypeChecker) {
  if (ts.isTypeLiteralNode(item)) return item;
  const alias = checker.getTypeFromTypeNode(item).aliasSymbol?.declarations?.[0];
  return alias && ts.isTypeAliasDeclaration(alias) ? alias.type : undefined;
}

function checkGenerator(node: ts.SignatureDeclaration, checker: ts.TypeChecker, trusted: boolean) {
  if (trusted) fail(node, 'A generator cannot be trusted. Take an AsyncIterable<T> parameter instead');
  const symbol = returnType(node, checker).getSymbol();
  const item = resultAnnotation(node, checker)!;
  if (!symbol?.declarations?.length || !symbol.declarations.every(builtIn))
    fail(node, 'Expected the AsyncGenerator of the standard library');
  if (isAsync(node) === (symbol.name === 'Generator'))
    fail(item, 'Use Generator<T> for a synchronous generator and AsyncGenerator<T> for an async generator');
  if (!scalarKeywords.includes(item.kind) && !jsdocFields(yieldedRecord(item, checker), 'float64'))
    fail(item, 'A generator must yield number, bigint, boolean, string or a fresh record of these types');
  for (const param of node.parameters)
    if (!ts.isIdentifier(param.name) || !immutable(checker.getTypeAtLocation(param)))
      fail(param, 'A parameter of an async generator can only be a number, a bigint, a boolean or a string');
  if (!waits(node.getChildren().at(-1)!, 0, ts.isYieldExpression)) fail(node, 'This async generator never yields');
}

/** Reject what an async function cannot hold while it waits, and the forms that wait without `await`. */
export function checkAsync(
  node: ts.SignatureDeclaration,
  checker: ts.TypeChecker,
  trusted: boolean,
  /** The function is lowered with objects of classes: a method, or a function that one calls. */
  method?: (param: ts.ParameterDeclaration) => boolean,
  /** The method makes an array of plain objects and gives it without a wait. */
  objects = false,
  freshRecord = false,
) {
  const atOnce = !!method && runsAtOnce(node, checker);
  const forwarded = !trusted && forwardingCall(node);
  if (forwarded && ts.isFunctionDeclaration(node)) {
    const target = valueSymbol(forwarded.expression, checker)?.valueDeclaration;
    const params = node.parameters.map((p) => p.name.getText());
    const contractOnly = node
      .body!.statements.slice(0, -1)
      .every(
        (s) =>
          ts.isExpressionStatement(s) &&
          ts.isCallExpression(s.expression) &&
          ['requires', 'ensures'].includes(marker(checker, s.expression) ?? ''),
      );
    if (
      !target ||
      !ts.isFunctionDeclaration(target) ||
      !isAsync(target) ||
      !target.body ||
      !contractOnly ||
      !node.parameters.every(
        (p) => ts.isIdentifier(p.name) && !p.initializer && immutable(checker.getTypeAtLocation(p)),
      ) ||
      !forwarded.arguments.every((a) => ts.isIdentifier(a) && params.includes(a.text))
    )
      fail(forwarded, 'Forward a call of a checked async function directly with primitive parameters');
  }
  if (ts.getEffectiveTypeParameterDeclarations(node).length)
    fail(node, 'Type parameters are unsupported in an async function, because a value of such a type can be a promise');
  if (overloaded(node)) {
    // The implementation contract describes fulfillment. Each call checks the overload's narrower result.
    const scalar = (fn: ts.FunctionDeclaration) => {
      const result = fulfilled(returnType(fn, checker), checker);
      return (
        !fn.typeParameters &&
        !!result &&
        immutable(result) &&
        fn.parameters.every((p) => immutable(checker.getTypeAtLocation(p)))
      );
    };
    if (
      !ts.isFunctionDeclaration(node) ||
      !ts.isSourceFile(node.parent) ||
      trusted ||
      !scalar(node) ||
      !node.parent.statements.some((s) => implementation(s) === node) ||
      node.parent.statements.some((s) => ts.isFunctionDeclaration(s) && implementation(s) === node && !scalar(s))
    )
      fail(node, 'Overloads are unsupported on an async function. Write one signature');
  }
  if (isGenerator(node)) checkGenerator(node, checker, trusted);
  else if (!freshRecord) checkResult(node, checker, trusted, objects);
  if (trusted) return;
  if (method) resultAnnotation(node, checker);
  for (const param of node.parameters)
    for (const id of boundNames(param.name)) {
      const type = checker.getTypeAtLocation(id);
      // A class parameter uses the same heap as this. A wait forgets its fields too.
      if (method?.(param)) continue;
      // Without a wait, no other code can change an object of the caller while the method runs.
      if (atOnce) continue;
      if (method && !immutable(type) && !fulfilled(type, checker))
        fail(
          param,
          `${id.text} is unsupported in an async method, and in an async function that a method calls. A parameter can be a number, a bigint, a boolean, a string, a promise of one or an instance of a class there`,
        );
      const unknown = !!(type.flags & ts.TypeFlags.Unknown);
      if (
        !immutable(type) &&
        !(
          id === param.name &&
          (unknown ||
            fulfilled(type, checker) ||
            asyncElement(param, checker) ||
            isPlain(type) ||
            unreadInstance(param, checker) ||
            (!trusted && !method && opaqueAsyncInput(param, checker)))
        )
      )
        fail(
          param,
          `Other code can run while an async function waits, so ${id.text} is unsupported here. A parameter can be a number, a bigint, a boolean, a string, an object with fields, an array, a Map or a Set, which can be null or undefined, or a promise of a number, a bigint, a boolean or a string`,
        );
    }
  const held = method ? ['the fields of any object'] : shared(node, checker).map((p) => p.name.getText());
  const visit = (n: ts.Node): void => {
    // `forAwait` checks which function a call runs.
    if (ts.isForOfStatement(n) && n.awaitModifier && !ts.isCallExpression(n.expression)) {
      const source = ts.isIdentifier(n.expression) && checker.getSymbolAtLocation(n.expression)?.valueDeclaration;
      if (!source || !ts.isParameter(source) || source.parent !== node || !asyncElement(source, checker))
        fail(
          n,
          'for await is unsupported here. Iterate over an AsyncIterable<T> parameter or a call of a checked async generator',
        );
    }
    if (n !== node && isAsync(n))
      fail(
        n,
        `An async function inside a checked function is unsupported. Declare it at the top level${ts.isCallExpression(n.parent) ? ', and pass a call of it, as in xs.map((x) => f(x))' : ''}`,
      );
    if (ts.isVariableDeclaration(n) && fulfilled(checker.getTypeAtLocation(n), checker) && !localAwait(n, checker))
      fail(
        n,
        `A local promise needs a direct async call in a const and one await in the same block. Only constants computed from numbers, bigints, booleans and strings can be between them, and then the arguments have to be such values too. Read the value with await, as in const ${n.name.getText()} = await ...`,
      );
    if (held.length && ts.isAwaitExpression(n) && !standsAlone(n))
      fail(
        n,
        `Other code can change ${held.join(' and ')} during this await, so it has to be a statement of its own, a value that a name gets, or the value after return. Give the value a name first, as in const value = ${n.getText()}`,
      );
    if (held.length && ts.isForOfStatement(n) && !n.awaitModifier && waits(n.statement)) {
      let from = n.expression;
      if (ts.isCallExpression(from) && ts.isPropertyAccessExpression(from.expression))
        from = from.expression.expression;
      const declared = ts.isIdentifier(from) && localDeclaration(from, checker);
      // `checkLocal` finds a local array that is not new.
      if (!declared || !ts.isVariableDeclaration(declared))
        fail(
          n.expression,
          `Other code can change ${from.getText()} while this loop waits. Make an array of its values before the loop, and use that one`,
        );
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
}

/** Whether the statement of an `await` evaluates everything else before it waits. */
function standsAlone(node: ts.AwaitExpression): boolean {
  if (waits(node.expression)) return false;
  const parent = skipParentheses(node);
  if (ts.isVariableDeclaration(parent))
    return (
      ts.isVariableStatement(parent.parent.parent) && parent.parent.parent.declarationList.declarations.length === 1
    );
  if (ts.isBinaryExpression(parent))
    return (
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      ts.isExpressionStatement(parent.parent)
    );
  return ts.isExpressionStatement(parent) || ts.isReturnStatement(parent) || ts.isArrowFunction(parent);
}

/**
 * Whether an expression is the result of a parse or a part of it. Each schema that a check reads makes new arrays and
 * objects with only scalars in them, so no other code has one, except for a Date.
 */
export function fromParse(node: ts.Expression, checker: ts.TypeChecker): boolean {
  const e = unwrap(node);
  if (ts.isPropertyAccessExpression(e)) return fromParse(e.expression, checker);
  const d = ts.isIdentifier(e) && localDeclaration(e, checker);
  if (d && ts.isVariableDeclaration(d) && ts.isIdentifier(d.name) && d.parent.flags & ts.NodeFlags.Const)
    return !!d.initializer && fromParse(d.initializer, checker);
  return isParse(e, checker) && !parsesDate(e, checker);
}

/**
 * Reject a local that an async function has while it waits, if the local stands for an object that other code can have
 * too. A new array, Map or Set has no other name.
 */
export function checkLocal(lowering: Lowering, d: ts.VariableDeclaration) {
  const { checker, declaration, mutable, newArrays, collections: made, methods } = lowering;
  if (!isAsync(declaration)) return;
  const scope = ts.findAncestor(
    d.parent,
    (n) => ts.isBlock(n) || ts.isCaseBlock(n) || ts.isIterationStatement(n, false) || ts.isFunctionLike(n),
  );
  if (!scope || !ts.forEachChild(scope, (child) => waits(child, d.end, startsOrWaits))) return;
  if (d.initializer && fromParse(d.initializer, checker)) return;
  // The generated snapshot call has no useful TypeScript type. Method lowering checks its operand.
  if (methods && d.initializer && ts.isCallExpression(d.initializer) && marker(checker, d.initializer) === 'snapshot')
    return;
  for (const id of boundNames(d.name)) {
    const type = checker.getTypeAtLocation(id);
    const path = lowering.recordParams.has(checker.getSymbolAtLocation(id)!);
    if (!path && immutable(type)) continue;
    const name = lowering.nameOf(id);
    // A reference to an object of a class. Each read of a field gets the value that it has then.
    if (methods?.known.has(name)) continue;
    const own = !path && (mutable.has(name) || newArrays.has(name) || made.has(name));
    if (!own || !checker.getTypeArguments(type as ts.TypeReference).every(immutable))
      fail(
        d,
        immutable(type)
          ? `Other code can change the object that ${id.text} is read from while the function waits. Declare each field on its own, as in const ${id.text} = value.${id.text}`
          : `Other code can run while an async function waits, so ${id.text} is unsupported here. A local that is in use at an await can be a number, a bigint, a boolean, a string, null, undefined, or an array, a Map or a Set of such values that this function makes. Read the fields that you need into constants, or declare ${id.text} after the last await`,
      );
  }
}

/** The inputs that hold the fields and elements of the objects that other code can change. */
function sharedInputs({ checker, declaration, fn }: Lowering): Param[] {
  if (!isAsync(declaration)) return [];
  const names = shared(declaration, checker).map((p) => p.name.getText());
  return fn.params.filter(({ name }) =>
    names.some((own) =>
      // An input with the name of an object says whether there is one, which stays the same.
      name === own
        ? !fn.records?.some((r) => r.name === own && r.nil)
        : name.startsWith(own + '.') || name.startsWith(own + '[]'),
    ),
  );
}

/**
 * Whether the type of an input is a numeric type such as int or uint8. TypeScript takes it for a number, so it lets other
 * code store any number. It does check the values that a type such as `0 | 1` lists.
 */
function isNarrow({ sort, refinement, cases }: Param): boolean {
  const types = [refinement, ...(cases ?? []).map((c) => c.refinement)].flatMap(
    (type) => type?.replace('[]', '') ?? [],
  );
  const sorts: (string | undefined)[] = isCollection(sort)
    ? Object.values(collectionParts(sort)).map((part) => sortParts(part).base)
    : [sortParts(isArray(sort) ? elementSort(sort) : sort).base];
  return types.some(knownNumericType) || sorts.includes('float32') || (!types.length && sorts.includes('number'));
}

/** After a wait, each object that other code can change has any values. Nothing for a function that has none. */
export function afterWait(lowering: Lowering, loc: Location): Stmt[] {
  if (lowering.methods) return [{ kind: 'wait', names: [], kept: [], facts: [], heap: true, loc }];
  const inputs = sharedInputs(lowering);
  if (!inputs.length) return [];
  const facts = lowering.requirements(inputs.filter((input) => !isNarrow(input)));
  const { checker, declaration } = lowering;
  const kept = shared(declaration, checker)
    .filter((p) => checker.getTypeAtLocation(p).flags & ts.TypeFlags.Unknown)
    .map((p) => p.name.getText());
  const names = inputs.map((p) => p.name).filter((name) => !kept.includes(name));
  return [{ kind: 'wait', names, kept, facts, loc }];
}

/** The same after a statement that has an `await` and no statement inside it. */
export const afterStatement = (lowering: Lowering, node: ts.Statement): Stmt[] =>
  isAsync(lowering.declaration) &&
  (ts.isVariableStatement(node) || ts.isExpressionStatement(node)) &&
  waits(node) &&
  // The method has lowered the wait before the write.
  !(lowering.methods && ts.isExpressionStatement(node) && waitsToStore(node.expression))
    ? afterWait(lowering, location(node))
    : [];

/** Whether an expression is `a.b = await e`, which writes the field after the wait. */
export const waitsToStore = (e: ts.Expression): e is ts.BinaryExpression =>
  ts.isBinaryExpression(e) && ts.isPropertyAccessExpression(e.left) && ts.isAwaitExpression(unwrap(e.right));

/** The same at the start of a `catch` or `finally`, where one of these blocks can stop at an `await`. */
export const afterBlocks = (lowering: Lowering, start: ts.Node, before: ts.Node[]): Stmt[] =>
  isAsync(lowering.declaration) && before.some((block) => waits(block)) ? afterWait(lowering, location(start)) : [];

/** Refuse to read a number after a wait where the check would rely on a type that TypeScript does not enforce. */
export function checkNarrow(lowering: Lowering) {
  const { declaration, fn } = lowering;
  const narrow = new Map(
    sharedInputs(lowering)
      .filter(isNarrow)
      .map((p) => [p.name, p]),
  );
  if (!narrow.size) return;
  const refuse = (e: Expr): void => {
    // The length of an array is an integer whatever other code does.
    const input = 'name' in e && e.kind !== 'length' && e.kind !== 'size' ? narrow.get(e.name) : undefined;
    if (input) {
      const { line, column } = e.loc;
      const find = (n: ts.Node): ts.Node | undefined => {
        const at = location(n);
        return n !== declaration && at.line === line && at.column === column ? n : ts.forEachChild(n, find);
      };
      const type = input.refinement ?? input.sort.replace('number', 'int');
      fail(
        find(declaration) ?? declaration,
        `${input.name} has the type ${type}, but TypeScript does not stop other code from storing another value there while the function waits. Read it into a constant before the first await`,
      );
    }
    children(e).forEach(refuse);
  };
  /** Whether a list of statements can reach its end after a wait. */
  const visit = (body: Stmt[], waited: boolean): boolean => {
    let after = waited;
    for (const s of body) {
      if (s.kind === 'wait') after = true;
      else {
        // An iteration can follow one that waits.
        if (s.kind === 'while') after ||= [...statements(s.body)].some((inner) => inner.kind === 'wait');
        if (after) expressions(s).forEach(refuse);
        const ends = blocks(s).map((inner) => visit(inner, after));
        after ||= ends.includes(true);
      }
    }
    return after && !['return', 'throw'].includes(body.at(-1)?.kind ?? '');
  };
  visit(fn.body, false);
}

/** A caller goes on after other code has run, so a postcondition can only say what an object was at the call. */
export function checkPostcondition(lowering: Lowering, node: ts.Node): void {
  const { checker, declaration } = lowering;
  // `old` has no declaration in a package. Its contract reads the arguments as they are at the call.
  if (!givesPromise(declaration) || inPackage(declaration) || isEntryCall(node, checker)) return;
  if (lowering.methods) {
    if (runsAtOnce(declaration, checker)) return;
    // Nothing declares `old` for a method.
    const isOld = (e: ts.Node) => ts.isCallExpression(e) && e.expression.getText() === 'old';
    if (isOld(node)) return;
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && waits(node.expression, 0, isOld))
      fail(node, 'Write old(...) around the whole path in the contract of an async method, as in old(this.a.b)');
    if (node.kind === ts.SyntaxKind.ThisKeyword)
      fail(
        node,
        'Other code can change the object before the caller of an async method goes on. Write old(...) around what the postcondition reads of this, which gives the values at the call, or state an @invariant of the class',
      );
  }
  if (ts.isIdentifier(node)) {
    const named = valueSymbol(node, checker)?.valueDeclaration;
    if (shared(declaration, checker).some((p) => p === named))
      fail(
        node,
        `Other code can change ${node.text} before the caller of an async function goes on. Write old(...) around what the postcondition reads of it, which gives the values at the call`,
      );
  }
  ts.forEachChild(node, (child) => checkPostcondition(lowering, child));
}

/**
 * A call of an async function gives a promise, and its guarantees describe the value. Only `await` reads the value, or
 * `return` in an async function, which gives it to the caller in the same way.
 */
export function refuseUnawaited({ declaration, started, localAwaits }: Lowering, node: ts.CallExpression) {
  if (started.has(node) || [...localAwaits.values()].includes(node)) return;
  const parent = skipParentheses(node);
  const read = ts.isAwaitExpression(parent) || returnsPromise(declaration, node);
  if (!read || ts.findAncestor(parent, ts.isFunctionLike) !== declaration)
    fail(node, `${node.expression.getText()} gives a promise. Read its value with await ${node.getText()}`);
}

/**
 * Lower `await e`, and a returned promise, which the caller gets like `return await e`. What changes while the function
 * waits is in the statement after this one, see `afterWait`. Undefined for any other expression.
 */
export function awaited(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
  use: Use,
): Typed | undefined {
  const { checker, declaration, fn } = lowering;
  let operand: ts.Expression | undefined = ts.isAwaitExpression(node) ? node.expression : undefined;
  while (operand && ts.isParenthesizedExpression(operand)) operand = operand.expression;
  const value = lowering.localAwaits.get(node) ?? operand ?? node;
  const param = ts.isIdentifier(value) ? checker.getSymbolAtLocation(value)?.valueDeclaration : undefined;
  const name = param && ts.isParameter(param) && param.parent === declaration ? param.name.getText() : undefined;
  const promise = name !== undefined && fn.functions?.[name]?.promise ? fn.functions[name] : undefined;
  if (promiseAll(lowering, node))
    fail(
      node,
      'Give the values of Promise.all names in a statement of their own, as in const [a, b] = await Promise.all([...])',
    );
  if (!operand && !promise) return;
  const inner = ts.findAncestor(node.parent, ts.isFunctionLike) !== declaration;
  if (inner || mode.inContract || mode.inAssertion || mode.quantified || mode.inCallback)
    fail(
      node,
      'A promise can be read only in a statement of the async function itself, not in a contract, a loop test or a callback',
    );
  if (operand && ts.isNewExpression(value)) {
    const socket = socketResult(lowering, value, scope, mode);
    if (socket) return socket;
  }
  if (promise) {
    if (!operand && !lowering.started.has(node) && !returnsPromise(declaration, node))
      fail(node, `${name} is a promise. Read its value with await ${name}`);
    return {
      sort: promise.sort,
      expr: { kind: 'apply', loc: location(node), name: name!, sort: promise.sort, args: [], fresh: true },
    };
  }
  if (isParse(node, checker)) {
    // The statement has given its value a name.
    if (lowering.parts.has(node)) return;
    fail(node, unnamedParse);
  }
  // Resolve preserves primitives. For an object it can instead invoke a user-defined then.
  if (
    ts.isCallExpression(value) &&
    !ts.isOptionalChain(value) &&
    !value.typeArguments &&
    ts.isPropertyAccessExpression(value.expression) &&
    value.expression.name.text === 'resolve' &&
    ts.isIdentifier(value.expression.expression) &&
    value.expression.expression.text === 'Promise' &&
    platformGlobal(value.expression.expression, checker) &&
    checker.getSymbolAtLocation(value.expression.name)?.declarations?.every(builtIn) &&
    value.arguments.length === 1
  ) {
    const arg = value.arguments[0]!;
    if (!ts.isSpreadElement(arg) && immutable(checker.getTypeAtLocation(arg))) {
      const result = lowering.expression(arg, scope, mode, use);
      if (['number', 'bigint', 'string', 'boolean', 'float64', 'float32'].includes(result.sort)) return result;
      fail(arg, 'Resolve a primitive number, bigint, string or boolean');
    }
  }
  if (lowering.methods && ts.isCallExpression(value)) {
    const result = lowering.expression(value, scope, mode, use);
    if (result.sort === 'object') fail(value, 'Unsupported await of an object');
    return result;
  }
  const called = ts.isCallExpression(value) && !value.questionDotToken && lowering.signatureOf(value.expression);
  if (!(called && givesPromise(called.declaration)) && !immutable(checker.getTypeAtLocation(value)))
    fail(
      node,
      `Unsupported await of ${value.getText()}. Await a parameter of the type Promise<T>, a call of an async function with a contract, or a value that is not an object`,
    );
  return lowering.expression(value, scope, mode, use);
}

/**
 * Whether `return e`, or `=> e`, in an async function gives its caller the promise `e`. In a `try` statement, JavaScript
 * leaves the block before the promise settles, so no `catch` sees a rejection, and only `return await e` is like the
 * model.
 */
function returnsPromise(declaration: ts.Node, node: ts.Expression): boolean {
  const parent = skipParentheses(node);
  if (
    !(ts.isReturnStatement(parent) || parent === declaration) ||
    (!isAsync(declaration) && forwardingCall(declaration) !== node)
  )
    return false;
  if (ts.findAncestor(parent, (n) => (ts.isFunctionLike(n) ? 'quit' : ts.isTryStatement(n))))
    fail(
      node,
      `return ${node.getText()} in a try statement does not wait for the promise, so a catch does not see its rejection. Write return await ${node.getText()}`,
    );
  return true;
}

export const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;

/** What `Promise.all` waits for in `await Promise.all(e)`, or where a function returns it. Undefined for the rest. */
export function promiseAll(lowering: Lowering, node: ts.Expression): ts.Expression | undefined {
  const outer = unwrap(node);
  const call = ts.isAwaitExpression(outer) ? unwrap(outer.expression) : outer;
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return;
  const { expression: owner, name } = call.expression;
  if (!ts.isIdentifier(owner) || owner.text !== 'Promise' || !platformGlobal(owner, lowering.checker)) return;
  if (['allSettled', 'race', 'any'].includes(name.text))
    fail(
      call,
      `Promise.${name.text} is unsupported, because its result depends on which promise settles first or on a rejection. Await each value, or use Promise.all`,
    );
  if (lowering.methods)
    fail(
      call,
      ts.isMethodDeclaration(lowering.declaration)
        ? 'Promise.all is unsupported in a method of a class. Await each call in a statement of its own'
        : 'A call that changes an object can run before the next argument of Promise.all. Await each call separately',
    );
  if (name.text !== 'all' || call.arguments.length !== 1 || ts.isOptionalChain(call) || call.typeArguments) return;
  if (outer === call && !returnsPromise(lowering.declaration, node))
    fail(
      call,
      'Promise.all gives a promise. Read its values with await, as in const [a, b] = await Promise.all([...])',
    );
  return unwrap(call.arguments[0]!);
}

/** The `xs.map((x) => f(x))` in an `await Promise.all(...)` that is the value of a constant or of the function. */
export function startedMap(lowering: Lowering, node: ts.Expression, all: ts.Expression, mode: Mode, returned: boolean) {
  const { declaration, started } = lowering;
  if (ts.isArrayLiteralExpression(all))
    fail(node, `Give each value of this Promise.all a name, as in const [a, b] = await ${all.parent.getText()}`);
  const arrow = ts.isCallExpression(all) ? all.arguments.at(0) : undefined;
  const map = ts.isCallExpression(all) && ts.isPropertyAccessExpression(all.expression) && all.expression.name;
  const body = arrow && ts.isArrowFunction(arrow) && !arrow.type && !ts.isBlock(arrow.body) && arrow.body;
  const callee = body && ts.isCallExpression(body) ? lowering.signatureOf(body.expression) : undefined;
  if (!map || map.text !== 'map' || !callee || !givesPromise(callee.declaration)) return refuseStarted(all);
  if (callee.fn.arrayResult)
    fail(
      body as ts.Expression,
      `${callee.fn.name} returns an array, and an array of arrays is unsupported. Await each call in a loop`,
    );
  if (mode.inContract || mode.inAssertion || ts.findAncestor(node.parent, ts.isFunctionLike) !== declaration)
    fail(node, 'Promise.all is supported only in a statement of the async function itself');
  const starts = reachesTrusted(lowering, callee);
  if (starts) refuseShared(lowering, all, starts);
  started.set(body as ts.Expression, { statement: !returned && ts.isExpressionStatement(skipParentheses(node)) });
  return all;
}

/**
 * The trusted function whose promise a call of an async function can wait for, through any calls. The call runs it
 * before it gives its own promise, and nothing says which objects such a function changes.
 */
export function reachesTrusted(
  lowering: Lowering,
  target: Signature,
  which: (signature: Signature) => boolean = () => true,
): string | undefined {
  const seen = new Set<Signature>();
  const from = (signature: Signature): string | undefined => {
    if (seen.has(signature) || !givesPromise(signature.declaration)) return;
    seen.add(signature);
    if (signature.fn.trusted) return which(signature) ? signature.fn.name : undefined;
    const visit = (node: ts.Node): string | undefined => {
      const callee = ts.isCallExpression(node) ? lowering.signatureOf(unwrap(node.expression)) : undefined;
      return (callee && from(callee)) ?? ts.forEachChild(node, visit);
    };
    return visit(signature.declaration);
  };
  return from(target);
}

/**
 * Refuse to read an object of the caller of this function after a trusted one has started in the same `Promise.all`,
 * because nothing says what that one changes before it waits.
 */
export function refuseShared({ checker, declaration }: Lowering, node: ts.Node, starts: string) {
  const objects = new Set<ts.Node | undefined>(shared(declaration, checker));
  const seen = new Set<ts.Node>();
  const visit = (at: ts.Node): void => {
    const named = ts.isIdentifier(at) ? valueSymbol(at, checker)?.valueDeclaration : undefined;
    if (objects.has(named))
      fail(
        at.pos >= node.pos && at.end <= node.end ? at : node,
        `${starts} is trusted, and it could change ${at.getText()} before Promise.all reads it here. Read what you need into constants first`,
      );
    // A function inside this one can read the object where it is called.
    const inner = named && ts.isVariableDeclaration(named) ? named.initializer && unwrap(named.initializer) : named;
    if (
      inner &&
      ts.isFunctionLike(inner) &&
      !seen.has(inner) &&
      ts.findAncestor(inner.parent, (n) => n === declaration)
    ) {
      seen.add(inner);
      visit(inner);
    }
    ts.forEachChild(at, visit);
  };
  visit(node);
}

/** Refuse what `Promise.all` cannot wait for here. */
export const refuseStarted = (node: ts.Node): never =>
  fail(
    node,
    `Unsupported value of Promise.all: ${node.getText()}. Write an array literal of calls of checked async functions, promise parameters and values that are not objects, or xs.map((x) => f(x)) with a checked async function`,
  );

/** The node around an expression and its parentheses. */
function skipParentheses(node: ts.Node): ts.Node {
  let outer = node;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  return outer.parent;
}

/** Only the promise object is observed. No fact about its eventual fulfillment is available. */
export function returnedPromise(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    ts.isOptionalChain(node) ||
    node.arguments.length !== 1 ||
    lowering.fn.sort !== 'unknown' ||
    lowering.proofContext(mode) ||
    isAsync(lowering.declaration)
  )
    return;
  const { expression: receiver, name } = node.expression;
  if (!ts.isIdentifier(receiver) || !['then', 'resolve'].includes(name.text)) return;
  const { checker } = lowering;
  if (
    !builtIn(checker.getSymbolAtLocation(name)?.valueDeclaration) ||
    !fulfilled(checker.getTypeAtLocation(node), checker)
  )
    return;
  const arg = node.arguments[0]!;
  const loc = location(node);
  let value: Expr;
  if (name.text === 'resolve') {
    if (!platformGlobal(receiver, checker) || receiver.text !== 'Promise') return;
    value = lowering.expected(arg, scope, mode, 'string');
  } else {
    const declaration = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
    if (
      !declaration ||
      !ts.isParameter(declaration) ||
      declaration.parent !== lowering.declaration ||
      !fulfilled(checker.getTypeAtLocation(receiver), checker) ||
      !ts.isArrowFunction(arg) ||
      arg.modifiers?.length ||
      arg.parameters.length !== 1
    )
      return;
    const param = arg.parameters[0]!;
    if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken) return;
    const id = param.name.text;
    function arithmetic(n: ts.Expression): boolean {
      return (
        ts.isNumericLiteral(n) ||
        (ts.isIdentifier(n) && n.text === id) ||
        (ts.isParenthesizedExpression(n) && arithmetic(n.expression)) ||
        (ts.isBinaryExpression(n) &&
          ['+', '-', '*', '/', '%'].includes(n.operatorToken.getText()) &&
          arithmetic(n.left) &&
          arithmetic(n.right))
      );
    }
    if (
      ts.isBlock(arg.body) ||
      !arithmetic(arg.body) ||
      !(checker.getTypeAtLocation(param).flags & ts.TypeFlags.Number)
    )
      return fail(arg, 'Expected a numeric promise callback using only its parameter and arithmetic');
    value = lowering.expected(receiver, scope, mode, 'unknown');
  }
  const method = 'Promise.' + name.text;
  const result: Expr = { kind: 'var', name: 'result', loc };
  return {
    sort: 'unknown',
    expr: {
      kind: 'binding',
      loc,
      name: lowering.freshCallbackBinding(),
      value,
      body: {
        kind: 'external',
        loc,
        receiver: '',
        args: [],
        spec: {
          name: method,
          sort: 'unknown',
          params: [],
          fields: new Set(),
          float64: true,
          requires: [],
          ensures: [predicate('NonCallableObject', result, 'unknown')!],
          throws: true,
          declaration: {
            name: method,
            ...loc,
            declaration: 'A standard promise operation returns an object. Its settlement is unknown.',
          },
        },
      },
    },
  };
}

export function promiseValue(type: ts.Type, checker: ts.TypeChecker) {
  const parts = type.isUnion() ? type.types : [type];
  return (
    parts.some((p) => fulfilled(p, checker)) &&
    parts.every(
      (p) =>
        p.flags &
          (ts.TypeFlags.String |
            ts.TypeFlags.Null |
            ts.TypeFlags.Undefined |
            ts.TypeFlags.Number |
            ts.TypeFlags.BooleanLike) || fulfilled(p, checker),
    )
  );
}
