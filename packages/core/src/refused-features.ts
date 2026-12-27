import ts from 'typescript';
import { builtIn } from './extensions.js';
import { valueSymbol } from './module-scope.js';
import { runsText } from './module-writes.js';
import { enumUnsupported, fail, holesUnsupported, namespaceUnsupported, replacesNames } from './unsupported.js';

const argumentsUnsupported = 'arguments is unsupported in checked code. Give each value a named parameter';
const arrayUnsupported =
  'The Array constructor is unsupported, because Array(3) makes an array with holes. List the elements, as in [1, 2], or push them to an empty array';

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
export function refuseFeatures(node: ts.Node, checker: ts.TypeChecker): void {
  if (ts.isEnumDeclaration(node)) fail(node, enumUnsupported(node.name.text));
  if (ts.isAsExpression(node) && !ts.isConstTypeReference(node.type))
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
    if (text === 'arguments' && symbol && !symbol.declarations) fail(node, argumentsUnsupported);
    if (text === 'Array' && ts.isCallOrNewExpression(parent) && parent.expression === node && builtIn(declaration))
      fail(parent, arrayUnsupported);
    // This is for the methods of a TypeScript class. `checkNames` finds what a function uses.
    if (declaration && ts.isModuleDeclaration(declaration) && declaration.getSourceFile() === node.getSourceFile()) {
      if (isEnumValue(declaration)) fail(node, enumUnsupported(text));
      if (!ts.findAncestor(node, ts.isTypeNode)) fail(node, namespaceUnsupported(text));
    }
  }
  ts.forEachChild(node, (child) => refuseFeatures(child, checker));
}
