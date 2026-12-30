import ts from 'typescript';
import { isGlobal, isVoidZero } from './scopes.js';

// Features that docs/unsupported.md leaves out on purpose. `replacesNames` and its neighbors have the others.
export const oldClassUnsupported = 'Methods that are added to a prototype are unsupported. Declare a class';
export const thisUnsupported =
  'this is unsupported outside a class. Declare a class, or take the object as a parameter';
export const assignmentUnsupported =
  'Unsupported binary operator =. An assignment is a value only for a scalar let or parameter, where the statement always runs it after nothing but names and constants. Otherwise write it in a statement of its own';
export const commaUnsupported = 'The comma operator is unsupported. Write a statement for each expression';
const prototypes = 'because the members of an object depend on its prototype. Declare a class';
const protoUnsupported = `__proto__ is unsupported, ${prototypes}`;

/** Whether a statement adds something to a prototype, as in `F.prototype.next = function () {}`. */
export const addsToPrototype = (node: ts.Node) =>
  ts.isExpressionStatement(node) &&
  ts.isBinaryExpression(node.expression) &&
  node.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
  /\.prototype(?:[.[]|$)/.test(node.expression.left.getText());

export const assignedFunctionUnsupported =
  'A function that is assigned to a field is not checked, because another assignment can replace it. Write a static method in the class, as in static f(x) { ... }, or a function declaration';

/** Whether a statement assigns a function to a field, as in `Counter.twice = function () {}`, but not to an export or a built-in object. */
export const assignsFunction = (node: ts.Node) =>
  ts.isExpressionStatement(node) &&
  ts.isBinaryExpression(node.expression) &&
  node.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
  ts.isPropertyAccessExpression(node.expression.left) &&
  !/^(?:module|exports)\b/.test(node.expression.left.getText()) &&
  !(ts.isIdentifier(node.expression.left.expression) && isGlobal(node.expression.left.expression)) &&
  (ts.isFunctionExpression(node.expression.right) || ts.isArrowFunction(node.expression.right));

/** Whether `this` is the object of a class or an object literal. An arrow function has that of the code around it. */
function ownThis(node: ts.Node) {
  let owner = node.parent;
  while (
    !ts.isSourceFile(owner) &&
    (ts.isArrowFunction(owner) || !(ts.isFunctionLike(owner) || ts.isClassElement(owner)))
  )
    owner = owner.parent;
  if (ts.isSourceFile(owner)) return false;
  return ts.isClassElement(owner) || ts.isObjectLiteralElement(owner) || ts.isObjectLiteralElement(owner.parent);
}

const named = (name: ts.PropertyName | undefined, text: string) =>
  !!name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && name.text === text;

/** The message for code that the checker cannot check, if that is because of one of these features. */
export function unsupportedStyle(given: ts.Node, checker: ts.TypeChecker): string | undefined {
  let node = given;
  while (ts.isExpressionStatement(node) || ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.kind === ts.SyntaxKind.CommaToken) return commaUnsupported;
    if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken) node = node.left;
  }
  if (ts.isVoidExpression(node) && !isVoidZero(node))
    return 'void is supported only before a number, as in void 0. Write a statement for the expression, and undefined for its value';
  if (ts.isDeleteExpression(node)) return 'delete is unsupported. Make a new object without the field, or use a Map';
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && isGlobal(node.expression)) {
    const { text } = node.expression;
    if (text === 'Proxy') return 'Proxy is unsupported, because every use of the object can run other code';
    if (['Number', 'String', 'Boolean'].includes(text))
      return `new ${text} is unsupported, because it makes an object. Use the plain value, or ${text}(x) to convert one`;
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const { expression: receiver, name } = node.expression;
    if (['call', 'apply', 'bind'].includes(name.text)) {
      const owner = checker.getSymbolAtLocation(name)?.declarations?.[0]?.parent;
      if (owner && ts.isInterfaceDeclaration(owner) && /^(Callable|Newable)?Function$/.test(owner.name.text))
        return `${name.text} is unsupported on a function. ${name.text === 'bind' ? 'Write an arrow function' : 'Call the function directly, as in f(x)'}`;
    }
    if (ts.isIdentifier(receiver) && isGlobal(receiver)) {
      if (receiver.text === 'Reflect') return 'Reflect is unsupported. Read, write or call the member by its name';
      if (receiver.text === 'Object' && ['create', 'getPrototypeOf', 'setPrototypeOf'].includes(name.text))
        return `Object.${name.text} is unsupported, ${prototypes}`;
    }
  }
  if (ts.isObjectLiteralExpression(node) && node.properties.some((p) => named(p.name, '__proto__')))
    return protoUnsupported;
  if (
    ts.isArrayLiteralExpression(node) &&
    node.elements.some(
      (e) => ts.isSpreadElement(e) && /^(Readonly)?Set$/.test(checker.getTypeAtLocation(e.expression).symbol?.name),
    )
  )
    return 'Only a Set parameter of a function can be spread, as in [...set], and a local Set in a statement, as in const values = [...set]';
  if (node.kind === ts.SyntaxKind.ThisKeyword && !ownThis(node)) return thisUnsupported;
  if (ts.isPropertyAccessExpression(node) && node.name.text === '__proto__') return protoUnsupported;
  if (ts.isCallExpression(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
    return unsupportedStyle(node.expression, checker);
}
