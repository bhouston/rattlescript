import ts from 'typescript';
import { scalarSort, type Policy } from './declared-sorts.js';
import { builtIn } from './extensions.js';
import { isGeneric, isNullable, type FunctionType } from './ir.js';
import { numericAnnotationName } from './jsdoc-numeric.js';
import type { Scope } from './loop-inference.js';
import type { Lowering, Mode, Use } from './lowering.js';
import { overloaded } from './module-scope.js';
import type { Typed } from './scalar.js';
import { resultType } from './signature-types.js';
import { fail, location } from './unsupported.js';

// An async function is checked like any other: its contract describes the value that its promise is fulfilled with, and
// a rejection is a throw. Other code runs while it waits, so it may hold nothing that other code can change. Every
// parameter and local is a number, a bigint, a boolean, a string, null or undefined, and a parameter can also be a
// promise of one of the first four. Such a promise is the only one that the function can name.

/** Whether a function is declared with `async`. */
export const isAsync = (node: ts.Node): boolean =>
  ts.isFunctionLike(node) && !!(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Async);

/** The type that a promise of the standard library is fulfilled with. A thenable or a class of the project is none. */
function fulfilled(type: ts.Type, checker: ts.TypeChecker): ts.Type | undefined {
  const symbol = type.getSymbol();
  if (symbol?.name !== 'Promise' || !symbol.declarations?.length || !symbol.declarations.every(builtIn)) return;
  return checker.getTypeArguments(type as ts.TypeReference)[0];
}

/** `T` in the annotation `Promise<T>`. */
const promised = (node: ts.TypeNode) =>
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
const immutable = (type: ts.Type): boolean => (type.isUnion() ? type.types.every(immutable) : !!(type.flags & values));

/** The annotation of the value that a function returns. An async function declares `Promise<T>` and returns a `T`. */
export function resultAnnotation(node: ts.SignatureDeclaration, checker: ts.TypeChecker): ts.TypeNode | undefined {
  const written = resultType(node, checker);
  if (!written || !isAsync(node)) return written;
  return promised(written) ?? fail(written, 'Write the result type of an async function as Promise<T>');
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
  const written = param.type ?? ts.getJSDocType(param);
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

/** Reject what an async function cannot hold while it waits, and the forms that wait without `await`. */
export function checkAsync(node: ts.SignatureDeclaration, checker: ts.TypeChecker) {
  if (ts.getEffectiveTypeParameterDeclarations(node).length)
    fail(node, 'Type parameters are unsupported in an async function, because a value of such a type can be a promise');
  if (overloaded(node)) fail(node, 'Overloads are unsupported on an async function. Write one signature');
  const signature = checker.getSignatureFromDeclaration(node);
  const result = signature && checker.getAwaitedType(checker.getReturnTypeOfSignature(signature));
  if (!result || !(result.flags & ts.TypeFlags.Void || immutable(result)))
    fail(
      node.type ?? node,
      'An async function can only return a number, a bigint, a boolean, a string, null, undefined or nothing',
    );
  const visit = (n: ts.Node): void => {
    if (ts.isForOfStatement(n) && n.awaitModifier)
      fail(n, 'for await is unsupported. Write a loop that reads each value with await');
    if (n !== node && isAsync(n))
      fail(n, 'An async function inside a checked function is unsupported. Declare it at the top level');
    const declares = ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n);
    // The caught value is unknown, and the only use of it is to throw it again.
    if (declares && !ts.isCatchClause(n.parent)) {
      const type = checker.getTypeAtLocation(n);
      const promise = fulfilled(type, checker);
      if (promise && n.parent !== node)
        fail(
          n,
          `Only a parameter can hold a promise. Read the value with await, as in const ${n.name.getText()} = await ...`,
        );
      if (!immutable(type) && !promise)
        fail(
          n,
          `Other code can change an object or an array while an async function waits, so ${n.name.getText()} is unsupported here. Its parameters and locals can be numbers, bigints, booleans and strings, which can be null or undefined, and a parameter can be a promise of one`,
        );
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
}

/**
 * A call of an async function gives a promise, and its guarantees describe the value. Only `await` reads the value, or
 * `return` in an async function, which gives it to the caller in the same way.
 */
export function refuseUnawaited({ declaration }: Lowering, node: ts.CallExpression) {
  const parent = skipParentheses(node);
  const read = ts.isAwaitExpression(parent) || returnsPromise(declaration, node);
  if (!read || ts.findAncestor(parent, ts.isFunctionLike) !== declaration)
    fail(
      node,
      `${node.expression.getText()} is an async function, so this call gives a promise. Read its value with await ${node.getText()}`,
    );
}

/**
 * Lower `await e`, and a returned promise, which the caller gets like `return await e`. Nothing that the function can
 * hold changes while it waits, so the value of a promise is all that is new. Undefined for any other expression.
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
  const value = operand ?? node;
  const param = ts.isIdentifier(value) ? checker.getSymbolAtLocation(value)?.valueDeclaration : undefined;
  const name = param && ts.isParameter(param) && param.parent === declaration ? param.name.getText() : undefined;
  const promise = name !== undefined && fn.functions?.[name]?.promise ? fn.functions[name] : undefined;
  if (!operand && !promise) return;
  const inner = ts.findAncestor(node.parent, ts.isFunctionLike) !== declaration;
  if (inner || mode.inContract || mode.inAssertion || mode.quantified || mode.inCallback)
    fail(
      node,
      'A promise can be read only in a statement of the async function itself, not in a contract, a loop test or a callback',
    );
  if (promise) {
    if (!operand && !returnsPromise(declaration, node))
      fail(node, `${name} is a promise. Read its value with await ${name}`);
    return {
      sort: promise.sort,
      expr: { kind: 'apply', loc: location(node), name: name!, sort: promise.sort, args: [], fresh: true },
    };
  }
  const called = ts.isCallExpression(value) && !value.questionDotToken && lowering.signatureOf(value.expression);
  if (!(called && isAsync(called.declaration)) && !immutable(checker.getTypeAtLocation(value)))
    fail(
      node,
      `Unsupported await of ${value.getText()}. Await a parameter of the type Promise<T>, a call of a checked async function, or a value that is not an object`,
    );
  return lowering.expression(value, scope, mode, use);
}

/**
 * Whether `return e` in an async function gives its caller the promise `e`. In a `try` statement, JavaScript leaves the
 * block before the promise settles, so no `catch` sees a rejection, and only `return await e` is like the model.
 */
function returnsPromise(declaration: ts.Node, node: ts.Expression): boolean {
  const parent = skipParentheses(node);
  if (!ts.isReturnStatement(parent) || !isAsync(declaration)) return false;
  if (ts.findAncestor(parent, (n) => (ts.isFunctionLike(n) ? 'quit' : ts.isTryStatement(n))))
    fail(
      node,
      `return ${node.getText()} in a try statement does not wait for the promise, so a catch does not see its rejection. Write return await ${node.getText()}`,
    );
  return true;
}

/** The node around an expression and its parentheses. */
function skipParentheses(node: ts.Node): ts.Node {
  let outer = node;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  return outer.parent;
}
