import ts from 'typescript';
import { changed } from './field-types.js';
import { unwrap, wrapper } from './module-writes.js';
import { bindingOf, namesOf } from './scopes.js';
import { commentType } from './syntax.js';

/** What a value of the type `void` can be: TypeScript accepts `() => 5` as a function of the type `() => void`. */
export const anything = 'any';

const holdsVoid = (type: ts.Type) =>
  (type.isUnion() ? type.types : [type]).some(({ flags }) => flags & ts.TypeFlags.Void);

/** The variable, parameter or member that an expression reads, also one of another module. */
export function readSymbol(value: ts.Expression, checker: ts.TypeChecker) {
  const at = ts.isIdentifier(value) ? value : ts.isPropertyAccessExpression(value) ? value.name : undefined;
  const found =
    at && ts.isShorthandPropertyAssignment(at.parent) && at.parent.name === at
      ? checker.getShorthandAssignmentValueSymbol(at.parent)
      : at && checker.getSymbolAtLocation(at);
  return found && found.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;
}

/** Whether the place of a value takes any value, so that code has to test what it reads from there. */
export const takesAnything = (type: ts.Type | undefined) =>
  !!type && !!(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));

const primitive =
  ts.TypeFlags.String | ts.TypeFlags.Number | ts.TypeFlags.Boolean | ts.TypeFlags.BigInt | ts.TypeFlags.ESSymbol;

/** Whether a branch after `typeof x === 'string'` or the like reads `x`, for a variable that nothing changes. */
export function tested(value: ts.Expression, checker: ts.TypeChecker) {
  const name = ts.isIdentifier(value) && bindingOf(value);
  // The test says nothing about the value of a type such as `'on' | 'off'`, or about the members of an object.
  if (!name || !(checker.getTypeAtLocation(value).flags & primitive)) return false;
  const uses = namesOf(name.getSourceFile()).get(name.text) ?? [];
  if (uses.some((use) => changed(use) && bindingOf(use) === name)) return false;
  const tests = (node: ts.Expression): boolean => {
    const test = unwrap(node);
    if (!ts.isBinaryExpression(test)) return false;
    const { left, right, operatorToken } = test;
    if (operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return tests(left) || tests(right);
    return (
      operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
      ts.isTypeOfExpression(left) &&
      ts.isIdentifier(left.expression) &&
      bindingOf(left.expression) === name &&
      ts.isStringLiteral(right)
    );
  };
  return !!ts.findAncestor(value, (node) => {
    const { parent } = node;
    if (!parent) return false;
    if (ts.isIfStatement(parent)) return parent.thenStatement === node && tests(parent.expression);
    return ts.isConditionalExpression(parent) && parent.whenTrue === node && tests(parent.condition);
  });
}

/** The type that a default in a pattern replaces, as in `const { s = 'a' } = { s: f() }`. */
function replacedType(d: ts.Declaration, checker: ts.TypeChecker) {
  if (!ts.isBindingElement(d) || !d.initializer || !ts.isVariableDeclaration(d.parent.parent)) return;
  const from = d.parent.parent.initializer;
  const type = from && checker.getTypeAtLocation(from);
  if (!type) return;
  if (ts.isArrayBindingPattern(d.parent))
    return checker.getPropertyOfType(type, String(d.parent.elements.indexOf(d))) ?? type.getNumberIndexType();
  const key = d.propertyName ?? d.name;
  return ts.isIdentifier(key) ? checker.getPropertyOfType(type, key.text) : undefined;
}

/** Whether a pattern without a type gets the value, as in `const [s] = [f()]`. TypeScript says that it takes `any`. */
const inPattern = (value: ts.Expression) => {
  const d = ts.findAncestor(value, ts.isVariableDeclaration);
  return !!d && !d.type && !ts.isIdentifier(d.name);
};

/**
 * Whether a value can be anything, because its type is `void` or a union with it. A check such as `x ?? 'a'` or `if (x)`
 * takes `void` out of the type, and leaves the value. `known` has the declarations that get such a value elsewhere.
 */
export function givesVoid(
  value: ts.Expression,
  awaited: boolean,
  known: ReadonlySet<ts.Node>,
  checker: ts.TypeChecker,
): boolean {
  const free = () => tested(value, checker) || (!inPattern(value) && takesAnything(checker.getContextualType(value)));
  const symbol = readSymbol(value, checker);
  const d = symbol?.valueDeclaration;
  let holder: ts.Expression = value;
  while (known.size) {
    const at = readSymbol(holder, checker);
    // A pattern such as `{ s }` reads its parameter.
    if (
      at?.declarations?.some((one) =>
        known.has(ts.isBindingElement(one) ? ts.walkUpBindingElementsAndPatterns(one) : one),
      )
    )
      return !free();
    if (!wrapper(holder) && !ts.isPropertyAccessExpression(holder) && !ts.isElementAccessExpression(holder)) break;
    holder = holder.expression;
  }
  // The search follows the value of `const x = f()` to the call.
  const constant = d && ts.isVariableDeclaration(d) && !!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const);
  if (constant && d.initializer && !d.type && !commentType(d)) return false;
  const replaced = d && replacedType(d, checker);
  const own = replaced && 'declarations' in replaced ? checker.getTypeOfSymbol(replaced) : replaced;
  const type =
    (own as ts.Type | undefined) ?? (symbol ? checker.getTypeOfSymbol(symbol) : checker.getTypeAtLocation(value));
  return holdsVoid((awaited && checker.getAwaitedType(type)) || type) && !free();
}

/** Whether a call runs this function itself, so that its body shows what it returns. A method can have another body in a derived class. */
export function runsItself(call: ts.Expression, fn: ts.Node, checker: ts.TypeChecker) {
  if (!ts.isCallExpression(call)) return false;
  const d = ts.isIdentifier(call.expression) && readSymbol(call.expression, checker)?.valueDeclaration;
  if (!d) return false;
  if (!ts.isVariableDeclaration(d)) return d === fn;
  return d.initializer === fn && !d.type && !commentType(d) && !!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const);
}

/** Whether code uses the result of a call with the type `void`, other than to return or to ignore it as such. */
export function usesVoid(file: ts.SourceFile, checker: ts.TypeChecker): boolean {
  const visit = (node: ts.Node): boolean => {
    if (ts.forEachChild(node, visit)) return true;
    if (!ts.isCallExpression(node)) return false;
    const type = checker.getTypeAtLocation(node);
    if (!holdsVoid(checker.getAwaitedType(type) ?? type)) return false;
    let top: ts.Expression = node;
    for (;;) {
      const { parent } = top;
      const passes =
        wrapper(parent) ||
        ts.isAwaitExpression(parent) ||
        (ts.isConditionalExpression(parent) && parent.condition !== top) ||
        (ts.isBinaryExpression(parent) && ['&&', '||', '??', ','].includes(parent.operatorToken.getText()));
      if (!passes) break;
      top = parent as ts.Expression;
    }
    const { parent } = top;
    if (ts.isExpressionStatement(parent) || ts.isVoidExpression(parent) || ts.isForStatement(parent)) return false;
    // The calls of a function that returns it as `void` are such calls too.
    if (ts.isReturnStatement(parent) || ts.isArrowFunction(parent)) {
      const given = checker.getTypeAtLocation(top);
      return !holdsVoid(checker.getAwaitedType(given) ?? given);
    }
    return !takesAnything(checker.getContextualType(top));
  };
  return visit(file);
}
