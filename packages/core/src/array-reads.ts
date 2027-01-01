import ts from 'typescript';
import { basename } from 'node:path';
import { anything, arrayKinds, arrayType, scalarUnion } from './declared-sorts.js';
import { builtIn } from './extensions.js';
import { unwrapped } from './field-types.js';
import type { Fn } from '@verifyscript/ir';
import { platformGlobal } from './library.js';
import { valueSymbol, type CheckedFunction } from './module-scope.js';
import { parameterType } from './signature-types.js';
import { fail } from './unsupported.js';

export const unsupportedMethod = (method: string) =>
  `Unsupported array method ${method}. Expected every, some, find, findIndex, findLast, findLastIndex, includes, indexOf, lastIndexOf, map, flatMap, filter, slice, join or reduce`;

/** The element type of a parameter written without `readonly`, such as number[]. */
function plainElement(param: ts.ParameterDeclaration, checker: ts.TypeChecker) {
  const array = arrayType(parameterType(param, checker), checker);
  return array && !array.readonly ? array.element : undefined;
}

// Lowering models all but the last two and explains how to replace those. It models at only for objects.
const reads = new Set([
  'every',
  'some',
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
  'map',
  'flatMap',
  'filter',
  'reduce',
  'includes',
  'indexOf',
  'lastIndexOf',
  'slice',
  'join',
  'at',
  'toSorted',
  'entries',
  'reduceRight',
]);
/** The methods that change an array in place. */
export const arrayWrites = new Set([
  'copyWithin',
  'fill',
  'pop',
  'push',
  'reverse',
  'shift',
  'sort',
  'splice',
  'unshift',
]);

// Whether an assignment, ++, -- or delete changes this expression.
export function written(node: ts.Expression): boolean {
  const { parent } = node;
  return (
    ts.isDeleteExpression(parent) ||
    ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
      (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken)) ||
    (ts.isBinaryExpression(parent) &&
      parent.left === node &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment)
  );
}

/** A list whose elements have no single supported shape still has a length.
 * Check the contracts and body before omitting every element field. */
export function lengthInput(param: ts.ParameterDeclaration, checker: ts.TypeChecker): false | 'array' | 'string|Array' {
  if (!ts.isIdentifier(param.name) || param.dotDotDotToken || param.initializer || checker.isOptionalParameter(param))
    return false;
  const type = checker.getTypeAtLocation(param);
  const parts = type.isUnion() ? type.types : [type];
  const arrays = parts.filter((part) => !(part.flags & ts.TypeFlags.String));
  if (!arrays.length || !arrays.every((part) => checker.isArrayType(part))) return false;
  const text = arrays.length !== parts.length;
  const opaque = arrays.some((part) => {
    const element = checker.getIndexTypeOfType(part, ts.IndexKind.Number);
    if (!element) return false;
    if (text && (element.isUnion() ? element.types : [element]).some((t) => checker.isArrayType(t))) return true;
    if (scalarUnion(element) || element.getCallSignatures().length) return true;
    if (!(element.flags & ts.TypeFlags.Object) || checker.isArrayType(element)) return false;
    const props = element.getProperties();
    const opaqueKey = props.some((p) => {
      const field = checker.getTypeOfSymbol(p);
      return field.isUnion() && field.types.some((part) => part.flags & ts.TypeFlags.ESSymbolLike);
    });
    return (
      type.isUnion() || opaqueKey || (props.length > 0 && props.every((p) => anything(checker.getTypeOfSymbol(p))))
    );
  });
  if (!opaque) return false;
  const symbol = checker.getSymbolAtLocation(param.name);
  if (!symbol) return false;
  let seen = false;
  const other = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node) && node !== param.name && valueSymbol(node, checker) === symbol) {
      const access = node.parent;
      seen = true;
      return (
        !ts.isPropertyAccessExpression(access) ||
        access.expression !== node ||
        access.name.text !== 'length' ||
        written(access)
      );
    }
    return !!ts.forEachChild(node, other);
  };
  if (other(param.parent) || !seen) return false;
  return text ? 'string|Array' : 'array';
}

/** Whether a node is a call of the built-in Array.isArray. */
export function isArrayTest(node: ts.Node, checker: ts.TypeChecker): node is ts.CallExpression {
  if (!ts.isCallExpression(node) || node.questionDotToken) return false;
  let target = node.expression;
  if (ts.isIdentifier(target)) {
    const d = checker.getSymbolAtLocation(target)?.valueDeclaration;
    if (
      !d ||
      !ts.isVariableDeclaration(d) ||
      !(d.parent.flags & ts.NodeFlags.Const) ||
      !ts.isSourceFile(d.parent.parent.parent) ||
      !d.initializer ||
      !ts.isPropertyAccessExpression(d.initializer)
    )
      return false;
    target = d.initializer;
  }
  return (
    ts.isPropertyAccessExpression(target) &&
    target.name.text === 'isArray' &&
    platformGlobal(target.expression, checker) &&
    target.expression.text === 'Array' &&
    !target.questionDotToken
  );
}

/** Whether the ECMAScript part of TypeScript's library declares a symbol. An environment can lack parts of the DOM. */
const ofLanguage = (symbol: ts.Symbol | undefined) =>
  !!symbol?.declarations?.some((d) => builtIn(d) && basename(d.getSourceFile().fileName).startsWith('lib.es'));

const primitives =
  ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.BooleanLike;

/**
 * Whether a variable has its first value wherever code reads it. The declaration of a local has to stand before the read
 * in the same block. A function declaration can run before the code above it, and so can another case of a `switch`.
 */
function hasRun(declaration: ts.VariableDeclaration, read: ts.Node): boolean {
  if (!declaration.initializer) return false;
  const statement = declaration.parent.parent;
  const block = ts.isVariableStatement(statement) ? statement.parent : statement;
  if (ts.isSourceFile(block)) return true;
  if (ts.isCaseOrDefaultClause(block) || read.pos < declaration.end) return false;
  return ts.findAncestor(read, (node) => node === block || ts.isFunctionDeclaration(node)) === block;
}

// Use the declared type of a parameter, not a narrowing that an alias can invalidate.
export function arrayIterator(node: ts.Expression, checker: ts.TypeChecker): ts.Identifier | undefined {
  if (!ts.isElementAccessExpression(node) || ts.isOptionalChain(node) || !ts.isIdentifier(node.expression)) return;
  const key = node.argumentExpression;
  if (
    !ts.isPropertyAccessExpression(key) ||
    ts.isOptionalChain(key) ||
    key.name.text !== 'iterator' ||
    !platformGlobal(key.expression, checker) ||
    key.expression.text !== 'Symbol'
  )
    return;
  const owner = checker.getSymbolAtLocation(node.expression);
  const d = owner?.valueDeclaration;
  if (!d || !ts.isParameter(d) || d.questionToken || !checker.isArrayType(checker.getTypeOfSymbolAtLocation(owner, d)))
    return;
  return node.expression;
}

/** Whether an expression names a method that a built-in value always has, such as `xs.indexOf` or `Array.isArray`. */
function builtInMethod(node: ts.Expression, checker: ts.TypeChecker): boolean {
  if (arrayIterator(node, checker)) return true;
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken || !ts.isIdentifier(node.expression)) return false;
  const owner = checker.getSymbolAtLocation(node.expression);
  const declaration = owner?.valueDeclaration;
  if (!declaration) return false;
  const global = platformGlobal(node.expression, checker) && ofLanguage(owner);
  // A variable without a first value can be undefined, whatever its type says.
  const set = ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && hasRun(declaration, node);
  if (!global && !set && !ts.isParameter(declaration)) return false;
  // The declared type, because a call can end what a test showed about a variable.
  const type = checker.getTypeOfSymbolAtLocation(owner, declaration);
  return (type.isUnion() ? type.types : [type]).every((part) => {
    if (!global && !(part.flags & primitives) && !checker.isArrayLikeType(part)) return false;
    const method = checker.getPropertyOfType(checker.getApparentType(part), node.name.text);
    return (
      ofLanguage(method) &&
      !(method!.flags & ts.SymbolFlags.Optional) &&
      !!checker.getTypeOfSymbolAtLocation(method!, node).getCallSignatures().length
    );
  });
}

/** The constant result of a test whether a built-in method exists, or undefined for another expression. */
export function methodTest(node: ts.Expression, checker: ts.TypeChecker): boolean | undefined {
  if (truthTested(node) && builtInMethod(node, checker)) return true;
  if (!ts.isBinaryExpression(node) || !ts.isTypeOfExpression(node.left) || !ts.isStringLiteral(node.right)) return;
  const { left, operatorToken, right } = node;
  const equal = /^([!=])==?$/.exec(operatorToken.getText())?.[1];
  if (!equal || !builtInMethod(left.expression, checker)) return;
  return (equal === '=') === (right.text === 'function');
}

/** Whether an expression is what a function returns, perhaps as an arm of a conditional. */
function isReturned(node: ts.Expression, root: ts.Node): boolean {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent) || (ts.isConditionalExpression(parent) && parent.condition !== node))
    return isReturned(parent, root);
  return ts.isReturnStatement(parent) ? ts.findAncestor(parent, ts.isFunctionLike) === root : parent === root;
}

/** Whether an expression names a parameter of a function with the type `T[]`. */
export function namesInput(node: ts.Expression, declaration: ts.Node, checker: ts.TypeChecker): boolean {
  const name = unwrapped(node);
  const parameter = ts.isIdentifier(name) && checker.getSymbolAtLocation(name)?.valueDeclaration;
  return (
    !!parameter && ts.isParameter(parameter) && parameter.parent === declaration && !!plainElement(parameter, checker)
  );
}

/** Whether a function can return one of its own parameters with the type `T[]`, by its name. */
export function returnsInput(declaration: CheckedFunction, checker: ts.TypeChecker): boolean {
  const visit = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && isReturned(node, declaration) && namesInput(node, declaration, checker)) ||
    !!ts.forEachChild(node, visit);
  return !!declaration.body && visit(declaration.body);
}

/** Whether only the truth of an expression matters. */
function truthTested(node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent)) return truthTested(parent);
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken;
  if (ts.isConditionalExpression(parent) || ts.isForStatement(parent)) return parent.condition === node;
  if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) return true;
  if (!ts.isBinaryExpression(parent)) return false;
  const operator = parent.operatorToken.kind;
  // A method is true, so it is never the value of `xs.at && y`.
  if (operator === ts.SyntaxKind.AmpersandAmpersandToken && parent.left === node) return true;
  return (
    (operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken) &&
    truthTested(parent)
  );
}

/** Whether an expression is only compared or tested, as in `xs == null` and `xs && xs.length`. Nothing keeps the value. */
function tested(node: ts.Expression): boolean {
  if (truthTested(node)) return true;
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent)) return tested(parent);
  if (!ts.isBinaryExpression(parent)) return false;
  const operator = parent.operatorToken.getText();
  return /^[!=]==?$/.test(operator) || ((operator === '&&' || operator === '||') && tested(parent));
}

// A parameter typed number[] is modeled exactly like readonly number[], as one
// unchanging sequence. TypeScript does not enforce that for a mutable type, so
// accept only uses listed here. Lowering still checks each of them, including
// that a callee is a checked function. Its own array parameters are either
// readonly or limited to the same uses. A function can return such a parameter,
// because its callers do not take the result for a new array and cannot write to
// it. See `sharesInput`.
export function checkArrayReads(
  declaration: CheckedFunction | ts.MethodDeclaration | ts.AccessorDeclaration | ts.ConstructorDeclaration,
  checker: ts.TypeChecker,
  functions: ReadonlyMap<ts.Node, string>,
  { params, arrayResult, sharesInput, missing, promise, heap }: Fn,
) {
  for (const param of declaration.parameters) {
    const element = plainElement(param, checker);
    const name = param.name.getText();
    // A method can write to an array that it takes as an object.
    if (!element || params.some((p) => p.name === name && p.sort === 'object')) continue;
    const symbol = checker.getSymbolAtLocation(param.name);
    const changed = (node: ts.Node): never =>
      fail(
        node,
        `Array parameter ${name} is changed here, but a checked function can only read it. Build a new array with map or push instead`,
      );
    const visit = (node: ts.Node) => {
      if (ts.isTypeNode(node)) return;
      ts.forEachChild(node, visit);
      if (!ts.isIdentifier(node)) return;
      const use = node.parent;
      const target = ts.isShorthandPropertyAssignment(use)
        ? checker.getShorthandAssignmentValueSymbol(use)
        : checker.getSymbolAtLocation(node);
      if (target !== symbol) return;
      if ((ts.isPropertyAccessExpression(use) || ts.isElementAccessExpression(use)) && use.expression === node) {
        if (written(use)) changed(use);
        if (methodTest(use, checker) || (ts.isTypeOfExpression(use.parent) && builtInMethod(use, checker))) return;
        if (ts.isElementAccessExpression(use) || use.name.text === 'length') return;
        if (ts.isCallExpression(use.parent) && use.parent.expression === use) {
          const method = use.name.text;
          if (reads.has(method)) return;
          if (arrayWrites.has(method)) changed(use.parent);
          fail(use.parent, unsupportedMethod(method));
        }
      }
      if (written(node)) changed(node);
      if (ts.isForOfStatement(use) && use.expression === node) return;
      if (ts.isTemplateSpan(use)) return;
      if ((arrayResult || sharesInput) && !missing && !promise && !heap && isReturned(node, declaration)) return;
      if (tested(node) || isArrayTest(use, checker)) return;
      if (
        ts.isSpreadElement(use) &&
        (ts.isArrayLiteralExpression(use.parent) ||
          (param.dotDotDotToken && ts.isCallExpression(use.parent) && ts.isIdentifier(use.parent.expression)))
      )
        return;
      if (
        ts.isCallExpression(use) &&
        (ts.isIdentifier(use.expression) || functions.has(use.expression)) &&
        use.expression !== node
      )
        return;
      // Lowering accepts it only as a field that the called function cannot read.
      if ((ts.isPropertyAssignment(use) && use.initializer === node) || ts.isShorthandPropertyAssignment(use)) {
        let argument: ts.Node = use.parent;
        while (ts.isPropertyAssignment(argument.parent)) argument = argument.parent.parent;
        if (ts.isCallExpression(argument.parent) && argument.parent.expression !== argument) return;
      }
      // `Array` alone in a comment has elements of type any.
      const text = element.getText().replace(/^Array$/, 'any');
      const own = arrayKinds(element, checker)
        ? 'each array in its type as readonly'
        : `it as readonly ${ts.isUnionTypeNode(element) ? `(${text})` : text}[]`;
      fail(
        node,
        `Array parameter ${name} can only be read here, or passed directly to a checked function. To return it or give it another name, copy it, as in [...${name}], or declare ${own}`,
      );
    };
    visit(declaration.body!);
  }
}
