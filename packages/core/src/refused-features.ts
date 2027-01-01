import { checkArrayBinding } from './var-scope.js';
import ts from 'typescript';
import { builtIn } from './extensions.js';
import { valueSymbol } from './module-scope.js';
import { runsText } from './module-writes.js';
import {
  argumentsUnsupported,
  enumUnsupported,
  fail,
  holesUnsupported,
  namespaceUnsupported,
  replacesNames,
} from './unsupported.js';

const arrayUnsupported =
  'The Array constructor is unsupported, because Array(3) makes an array with holes. List the elements, as in [1, 2], or push them to an empty array';

export function denseFill(node: ts.Expression, checker: ts.TypeChecker) {
  if (
    !ts.isCallExpression(node) ||
    ts.isOptionalChain(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.name.text !== 'fill' ||
    node.arguments.length !== 1 ||
    ts.isSpreadElement(node.arguments[0]!) ||
    !builtIn(checker.getResolvedSignature(node)?.declaration)
  )
    return;
  const array = node.expression.expression;
  if (
    !ts.isCallOrNewExpression(array) ||
    !ts.isIdentifier(array.expression) ||
    array.expression.text !== 'Array' ||
    !builtIn(checker.getSymbolAtLocation(array.expression)?.valueDeclaration) ||
    array.arguments?.length !== 1 ||
    ts.isSpreadElement(array.arguments[0]!)
  )
    return;
  return { length: array.arguments[0]!, value: node.arguments[0]! };
}

/** A preallocated local must be filled before the array itself can be observed. */
export function fillLoop(node: ts.Expression, checker: ts.TypeChecker) {
  if (
    !ts.isCallOrNewExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    node.expression.text !== 'Array' ||
    !builtIn(checker.getSymbolAtLocation(node.expression)?.valueDeclaration) ||
    node.arguments?.length !== 1 ||
    ts.isSpreadElement(node.arguments[0]!)
  )
    return;
  const d = node.parent;
  if (
    !ts.isVariableDeclaration(d) ||
    !ts.isIdentifier(d.name) ||
    !ts.isVariableDeclarationList(d.parent) ||
    d.parent.declarations.length !== 1
  )
    return;
  const line = d.parent.parent;
  if (!ts.isVariableStatement(line) || !ts.isBlock(line.parent)) return;
  const lines = line.parent.statements;
  const next = lines[lines.indexOf(line) + 1];
  if (!next || !ts.isForStatement(next)) return;
  checkArrayBinding(d);
  return { loop: next, capacity: node.arguments[0]! };
}

/** Whether an array literal is a pattern, as in `[, b] = xs`. */
const isPattern = (node: ts.ArrayLiteralExpression) =>
  ts.isBinaryExpression(node.parent) &&
  node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
  node.parent.left === node;

/** What the text of ts-classes.ts declares for an enum: a value beside the type of that name. */
export const enumValue = (name: string) => `namespace ${name} { enum $ {} }\n`;
export const isEnumValue = ({ body }: ts.ModuleDeclaration) => {
  const [first] = body && ts.isModuleBlock(body) ? body.statements : [];
  return !!first && ts.isEnumDeclaration(first) && first.name.text === '$';
};

/**
 * Reject the features that checked code cannot use on purpose, with a message that names them. The page "Unsupported
 * features" of the documentation gives the reasons.
 */
export function refuseFeatures(node: ts.Node, checker: ts.TypeChecker, forwarded = false): void {
  if (ts.isEnumDeclaration(node)) fail(node, enumUnsupported(node.name.text));
  if (ts.isAssertionExpression(node) && !ts.isConstTypeReference(node.type))
    if (checker.getTypeFromTypeNode(node.type).flags & ts.TypeFlags.EnumLike)
      fail(node.type, enumUnsupported(node.type.getText()));
  if (ts.isWithStatement(node)) fail(node, replacesNames(node));
  if (ts.isOmittedExpression(node) && ts.isArrayLiteralExpression(node.parent) && !isPattern(node.parent))
    fail(node, holesUnsupported);
  if (ts.isIdentifier(node)) {
    if (runsText(node)) fail(node, replacesNames(node));
    const { parent, text } = node;
    const symbol = valueSymbol(node, checker);
    const declaration = symbol?.valueDeclaration;
    // The object that JavaScript makes has no declaration, unlike a parameter or a field of this name.
    if (text === 'arguments' && symbol && !symbol.declarations && !forwarded) fail(node, argumentsUnsupported);
    if (
      text === 'Array' &&
      ts.isCallOrNewExpression(parent) &&
      parent.expression === node &&
      builtIn(declaration) &&
      !fillLoop(parent, checker) &&
      !(
        ts.isPropertyAccessExpression(parent.parent) &&
        parent.parent.expression === parent &&
        ts.isCallExpression(parent.parent.parent) &&
        denseFill(parent.parent.parent, checker)
      )
    )
      fail(parent, arrayUnsupported);
    // This is for the methods of a TypeScript class. `checkNames` finds what a function uses.
    if (declaration && ts.isModuleDeclaration(declaration) && declaration.getSourceFile() === node.getSourceFile()) {
      if (isEnumValue(declaration)) fail(node, enumUnsupported(text));
      if (!ts.findAncestor(node, ts.isTypeNode)) fail(node, namespaceUnsupported(text));
    }
  }
  ts.forEachChild(node, (child) => refuseFeatures(child, checker, forwarded));
}
