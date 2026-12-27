import ts from 'typescript';
import { platformFile } from './library.js';
import { marker, type Lowering, type Signature } from './lowering.js';

const same = [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken];
const loose = [ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken];
const chooses = [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken];
const constants = [ts.SyntaxKind.NullKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword];
const tests = ['Object.is', 'Array.isArray'];

/**
 * The function that a name means and all that it reaches, if no arguments can make them change anything. Undefined if
 * that is not clear. Code that is not checked can call the function, so its types say nothing about the arguments, and
 * code that they rule out can run. So this reads the source, and accepts only forms that run no code of a value.
 */
// ponytail: no operators that convert and no reads of properties. Accept them for values that are primitive if needed.
export function harmless(lowering: Lowering, given: ts.Expression): string[] | undefined {
  const { checker } = lowering;
  const reached = new Set<string>();
  const named = (id: ts.Node) => {
    const target = lowering.signatureOf(id);
    return !!target && (reached.has(target.fn.name) || runs(target));
  };
  function runs({ fn, declaration, methods, uncallable, trusted }: Signature): boolean {
    if (methods || uncallable || fn.spec || fn.lemma) return false;
    reached.add(fn.name);
    // The contract states that it changes nothing.
    if (trusted) return true;
    if (!ts.isFunctionDeclaration(declaration) && !ts.isArrowFunction(declaration)) return false;
    const { asteriskToken, body, modifiers, parameters } = declaration;
    if (asteriskToken || !body || modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return false;
    const value = (node: ts.Expression): boolean => {
      if (ts.isLiteralExpression(node) || constants.includes(node.kind)) return true;
      if (ts.isIdentifier(node)) {
        if (lowering.signatureOf(node)) return named(node);
        const symbol = checker.getSymbolAtLocation(node);
        if (symbol && checker.isUndefinedSymbol(symbol)) return true;
        const from = symbol?.valueDeclaration;
        const holds = !!from && (ts.isParameter(from) || ts.isVariableDeclaration(from));
        return holds && ts.findAncestor(from, ts.isFunctionLike) === declaration;
      }
      if (
        ts.isParenthesizedExpression(node) ||
        ts.isAssertionExpression(node) ||
        ts.isSatisfiesExpression(node) ||
        ts.isNonNullExpression(node) ||
        ts.isTypeOfExpression(node) ||
        ts.isVoidExpression(node)
      )
        return value(node.expression);
      if (ts.isPrefixUnaryExpression(node))
        return node.operator === ts.SyntaxKind.ExclamationToken && value(node.operand);
      if (ts.isConditionalExpression(node))
        return value(node.condition) && value(node.whenTrue) && value(node.whenFalse);
      if (ts.isBinaryExpression(node)) {
        const { kind } = node.operatorToken;
        const sides = [node.left, node.right];
        // `typeof x == 'object'` compares two strings.
        const loosely =
          sides.some((side) => side.kind === ts.SyntaxKind.NullKeyword) ||
          sides.every((side) => ts.isTypeOfExpression(side) || ts.isStringLiteralLike(side));
        const plain = same.includes(kind) || chooses.includes(kind) || (loose.includes(kind) && loosely);
        return plain && value(node.left) && value(node.right);
      }
      if (!ts.isCallExpression(node) || node.questionDotToken) return false;
      const { expression } = node;
      const test =
        ts.isPropertyAccessExpression(expression) &&
        tests.includes(expression.getText()) &&
        checker.getSymbolAtLocation(expression.expression)?.declarations?.every((d) => platformFile(d.getSourceFile()));
      return (test || (ts.isIdentifier(expression) && named(expression))) && node.arguments.every(value);
    };
    const statement = (node: ts.Statement): boolean => {
      if (ts.isBlock(node)) return node.statements.every(statement);
      if (ts.isEmptyStatement(node)) return true;
      if (ts.isReturnStatement(node)) return !node.expression || value(node.expression);
      if (ts.isExpressionStatement(node)) {
        // A clause of the contract does not run.
        const clause = ts.isCallExpression(node.expression) && marker(checker, node.expression);
        return !!clause || value(node.expression);
      }
      if (ts.isIfStatement(node))
        return (
          value(node.expression) &&
          statement(node.thenStatement) &&
          (!node.elseStatement || statement(node.elseStatement))
        );
      return ts.isVariableStatement(node) && node.declarationList.declarations.every(binds);
    };
    const binds = ({ name, initializer }: ts.VariableDeclaration | ts.ParameterDeclaration) =>
      ts.isIdentifier(name) && (!initializer || value(initializer));
    return parameters.every((p) => !p.dotDotDotToken && binds(p)) && (ts.isBlock(body) ? statement(body) : value(body));
  }
  return named(given) ? [...reached] : undefined;
}
