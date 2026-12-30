import ts from 'typescript';
import { isLabel } from './constant-tables.js';
import { unwrap, wrapper } from './module-writes.js';
import { bindingOf, namesOf } from './scopes.js';

const partsOf = (type: ts.Type) => (type.isUnion() ? type.types : [type]);

const kinds: Record<string, ts.TypeFlags> = {
  number: ts.TypeFlags.NumberLike,
  string: ts.TypeFlags.StringLike,
  boolean: ts.TypeFlags.BooleanLike,
  bigint: ts.TypeFlags.BigIntLike,
};

/** The array and the kind in `typeof xs[0] !== 'number'`. */
function firstElementTest(test: ts.Expression) {
  if (!ts.isBinaryExpression(test) || test.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken) return;
  const { left, right } = test;
  const first = ts.isTypeOfExpression(left) && left.expression;
  if (!first || !isFirst(first) || !ts.isIdentifier(first.expression) || !ts.isStringLiteral(right)) return;
  const kind = kinds[right.text];
  return kind && { array: first.expression, kind };
}

/** `xs[0]` */
const isFirst = (node: ts.Expression): node is ts.ElementAccessExpression =>
  ts.isElementAccessExpression(node) &&
  ts.isNumericLiteral(node.argumentExpression) &&
  node.argumentExpression.text === '0';

/** The array `xs` in `Array.isArray(xs[0]) ? xs[0] : xs`, which is never one that starts with an array. */
function unpacked(value: ts.Expression): ts.Identifier | undefined {
  if (!ts.isConditionalExpression(value) || !ts.isCallExpression(value.condition)) return;
  const { condition, whenTrue, whenFalse } = value;
  const [tested] = condition.arguments;
  const callee = condition.expression;
  return callee.getText() === 'Array.isArray' &&
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    !bindingOf(callee.expression) &&
    tested &&
    isFirst(tested) &&
    isFirst(whenTrue) &&
    ts.isIdentifier(whenFalse) &&
    [tested, whenTrue].every(({ expression }) => expression.getText() === whenFalse.text)
    ? whenFalse
    : undefined;
}

/**
 * Whether the code before a store shows that a cast such as `flat as number[]` is right, although TypeScript does not
 * narrow an array by a test of its first element. Only this form counts, directly before the statement of the store:
 *
 *     let flat = xs; // or Array.isArray(xs[0]) ? xs[0] : xs, with a parameter xs
 *     if (typeof flat[0] !== 'number') {
 *       const p: number[] = [];
 *       for (…) p.push((flat[i] as Point).x);
 *       flat = p;
 *     }
 *
 * Each type of `flat` has to be an array of only numbers or of no numbers, and each value in `p` has to be a number.
 */
export function testedCast(value: ts.Expression, checker: ts.TypeChecker): boolean {
  const name = ts.isAsExpression(value) && value.expression;
  if (!name || !ts.isIdentifier(name)) return false;
  let store: ts.Node = value;
  while (!ts.isStatement(store)) store = store.parent;
  const block = store.parent;
  if (!ts.isExpressionStatement(store) || !ts.isBlock(block)) return false;
  const test = block.statements[block.statements.indexOf(store) - 1];
  if (!test || !ts.isIfStatement(test) || test.elseStatement || !ts.isBlock(test.thenStatement)) return false;
  const { array, kind } = firstElementTest(test.expression) ?? {};
  const variable = bindingOf(name);
  if (!array || !variable || bindingOf(array) !== variable) return false;
  const declaration = variable.parent;
  if (!ts.isVariableDeclaration(declaration) || declaration.type || !declaration.initializer) return false;
  if (declaration.parent.parent.parent !== block) return false;

  const usesOf = (binding: ts.Identifier) =>
    (namesOf(binding.getSourceFile()).get(binding.text) ?? []).filter(
      (use) => use !== binding && !isLabel(use) && bindingOf(use) === binding,
    );
  // Nothing else can change the variable or the array in it before the store.
  const last = test.thenStatement.statements.at(-1);
  const change = last && ts.isExpressionStatement(last) && last.expression;
  if (
    !change ||
    !ts.isBinaryExpression(change) ||
    change.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isIdentifier(change.right)
  )
    return false;
  const reads = (use: ts.Identifier) => {
    const { parent } = use;
    if (use === change.left || use === name) return true;
    if (ts.isPropertyAccessExpression(parent)) return parent.name.text === 'length' && isRead(parent);
    return ts.isElementAccessExpression(parent) && parent.expression === use && isRead(parent);
  };
  if (bindingOf(change.left as ts.Identifier) !== variable || !usesOf(variable).every(reads)) return false;

  const start = unpacked(declaration.initializer);
  const given = start ?? declaration.initializer;
  const parameter = ts.isIdentifier(given) && bindingOf(given)?.parent;
  if (!parameter || !ts.isParameter(parameter) || !usesOf(parameter.name as ts.Identifier).every(within(declaration)))
    return false;

  // The types of the elements in each array that the variable can hold.
  const elements = partsOf(checker.getTypeAtLocation(name)).map((type) =>
    checker.isArrayType(type) ? partsOf(checker.getTypeArguments(type as ts.TypeReference)[0]!) : undefined,
  );
  const known = Object.values(kinds).reduce((all, flags) => all | flags, ts.TypeFlags.Object);
  const left: ts.Type[] = [];
  for (const parts of elements) {
    if (!parts?.every((part) => part.flags & known)) return false;
    if (parts.every((part) => part.flags & kind!)) continue;
    if (parts.some((part) => part.flags & kind!)) return false;
    // An object type such as `{}` also takes a number.
    if (parts.some((part) => part.flags & ts.TypeFlags.Object && takes(part, kind!, checker))) return false;
    if (!start || !parts.every((part) => checker.isArrayType(part))) left.push(...parts);
  }
  const chosen = partsOf(checker.getTypeAtLocation(value));
  if (
    !chosen.every(
      (type) =>
        checker.isArrayType(type) &&
        partsOf(checker.getTypeArguments(type as ts.TypeReference)[0]!).every((part) => part.flags & kind!),
    )
  )
    return false;

  // The new array has only values that the types show to be right.
  const list = bindingOf(change.right);
  const made = list?.parent;
  if (
    !list ||
    !made ||
    !ts.isVariableDeclaration(made) ||
    made.parent.parent.parent !== test.thenStatement ||
    !made.initializer ||
    !ts.isArrayLiteralExpression(made.initializer) ||
    made.initializer.elements.length
  )
    return false;
  const isShown = (node: ts.Node): boolean => {
    if (ts.isExpression(node) && checker.getTypeAtLocation(node).flags & ts.TypeFlags.Any) return false;
    if (!wrapper(node) || ts.isParenthesizedExpression(node)) return !ts.forEachChild(node, (child) => !isShown(child));
    const from = unwrap(node);
    const type = checker.getTypeAtLocation(node);
    return (
      ts.isElementAccessExpression(from) &&
      ts.isIdentifier(from.expression) &&
      bindingOf(from.expression) === variable &&
      left.every((part) => checker.isTypeAssignableTo(part, type))
    );
  };
  return usesOf(list).every((use) => {
    if (use === change.right) return true;
    const call = use.parent.parent;
    return (
      ts.isPropertyAccessExpression(use.parent) &&
      use.parent.name.text === 'push' &&
      ts.isCallExpression(call) &&
      call.expression === use.parent &&
      ts.isExpressionStatement(call.parent) &&
      call.arguments.every(
        (item) =>
          !ts.isSpreadElement(item) &&
          isShown(item) &&
          partsOf(checker.getTypeAtLocation(item)).every((part) => part.flags & kind!),
      )
    );
  });
}

const within = (outer: ts.Node) => (node: ts.Node) => node.pos >= outer.pos && node.end <= outer.end;

/** Whether code only reads a member, also below it, and hands no object on. */
function isRead(node: ts.Expression): boolean {
  const { parent } = node;
  if (wrapper(parent)) return isRead(parent);
  if (ts.isPropertyAccessExpression(parent)) return isRead(parent);
  if (ts.isCallExpression(parent)) return parent.expression !== node;
  if (ts.isBinaryExpression(parent)) {
    const { kind } = parent.operatorToken;
    return parent.left !== node || kind < ts.SyntaxKind.FirstAssignment || kind > ts.SyntaxKind.LastAssignment;
  }
  return ts.isTypeOfExpression(parent) || ts.isVariableDeclaration(parent);
}

/** Whether an object type accepts a value of a kind, as `{}` and `{ length: number }` do. */
function takes(type: ts.Type, kind: ts.TypeFlags, checker: ts.TypeChecker) {
  const value =
    kind === ts.TypeFlags.NumberLike
      ? checker.getNumberType()
      : kind === ts.TypeFlags.StringLike
        ? checker.getStringType()
        : kind === ts.TypeFlags.BigIntLike
          ? checker.getBigIntType()
          : checker.getBooleanType();
  return checker.isTypeAssignableTo(value, type);
}
