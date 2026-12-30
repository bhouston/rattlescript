import { jsdocNumericName } from './jsdoc-numeric.js';
import ts from 'typescript';
import { commentType } from './syntax.js';

function checkField(expr: ts.Expression) {
  if (
    !ts.isPropertyAccessExpression(expr) ||
    expr.questionDotToken ||
    expr.expression.kind !== ts.SyntaxKind.ThisKeyword ||
    !ts.isIdentifier(expr.name)
  )
    throw new Error('Expected a direct field of this');
}

// A switch reading or assigning a single field per case. Its default must
// throw, and callers must prove the selector matches a non-default case.
export function componentSwitch(method: ts.MethodDeclaration) {
  const body = method.body!.statements;
  const first = body[0];
  if (!first || !ts.isSwitchStatement(first)) return;
  const read = body.length === 1;
  const end = body[1];
  if (
    !read &&
    (body.length !== 2 || !end || !ts.isReturnStatement(end) || end.expression?.kind !== ts.SyntaxKind.ThisKeyword)
  )
    throw new Error('Expected return this after a writing switch');
  function checkParameter(expr: ts.Expression) {
    if (
      !ts.isIdentifier(expr) ||
      !method.parameters.some(
        (p) =>
          p.name.getText() === expr.text &&
          (commentType(p)?.kind === ts.SyntaxKind.NumberKeyword || !!jsdocNumericName(commentType(p))),
      )
    )
      throw new Error('Expected a numeric parameter');
  }
  checkParameter(first.expression);
  const clauses = first.caseBlock.clauses;
  const fallback = clauses.at(-1);
  if (
    clauses.length < 2 ||
    !fallback ||
    !ts.isDefaultClause(fallback) ||
    fallback.statements.length !== 1 ||
    !ts.isThrowStatement(fallback.statements[0]!)
  )
    throw new Error('Expected a throwing default clause');
  const seen = new Set<number>();
  for (const clause of clauses.slice(0, -1)) {
    if (!ts.isCaseClause(clause) || !ts.isNumericLiteral(clause.expression))
      throw new Error('Expected numeric switch labels');
    const label = Number(clause.expression.text);
    if (!Number.isSafeInteger(label) || seen.has(label)) throw new Error('Expected unique safe integer labels');
    seen.add(label);
    const [statement, stop] = clause.statements;
    if (!statement) throw new Error('Switch fallthrough is unsupported');
    if (read && !stop && ts.isReturnStatement(statement) && statement.expression) {
      checkField(statement.expression);
      continue;
    }
    if (
      read ||
      !ts.isExpressionStatement(statement) ||
      !ts.isBinaryExpression(statement.expression) ||
      statement.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      clause.statements.length !== 2 ||
      !stop ||
      !ts.isBreakStatement(stop) ||
      stop.label
    )
      throw new Error('Expected one field assignment and a break');
    checkField(statement.expression.left);
    checkParameter(statement.expression.right);
  }
  return true;
}
