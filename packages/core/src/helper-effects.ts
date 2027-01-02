import ts from 'typescript';

export type Scalar = 'number' | 'string' | 'bigint' | 'boolean';
export function literal(node: ts.Expression): Scalar | undefined {
  if (ts.isNumericLiteral(node)) return 'number';
  if (ts.isStringLiteralLike(node)) return 'string';
  if (ts.isBigIntLiteral(node)) return 'bigint';
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return 'boolean';
  if (ts.isParenthesizedExpression(node)) return literal(node.expression);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
    const sort = literal(node.operand);
    if (sort === 'number' || sort === 'bigint') return sort;
  }
}

/**
 * Direct effects relative to parameter zero. Each call forwards that same object and only scalars.
 * A summary rules out escapes, accesses to global data and calls outside this graph. An unknown
 * effect has no summary. Reads require own scalar data fields and writes require own data fields.
 */
export interface HelperEffects {
  arity: number;
  reads: ReadonlySet<string>;
  writes: readonly ts.Identifier[];
  calls: ReadonlyMap<ts.CallExpression, { name: ts.Identifier; target: HelperEffects }>;
  result: 'scalar' | 'void';
}

/** Build the graph in declaration order, so a cycle or forward call cannot justify itself. */
export function helperEffects(
  arrow: ts.ArrowFunction,
  earlier: ReadonlyMap<string, HelperEffects>,
): HelperEffects | undefined {
  if (arrow.modifiers?.length || !arrow.parameters.length) return;
  const parameters = new Set<string>();
  for (const param of arrow.parameters) {
    if (
      param.initializer ||
      param.dotDotDotToken ||
      param.questionToken ||
      param.modifiers?.length ||
      !ts.isIdentifier(param.name) ||
      parameters.has(param.name.text)
    )
      return;
    parameters.add(param.name.text);
  }
  const [object] = parameters;
  parameters.delete(object);
  const aliases = new Set([object]);
  const reads = new Set<string>();
  const writes: ts.Identifier[] = [];
  const calls = new Map<ts.CallExpression, { name: ts.Identifier; target: HelperEffects }>();
  const alias = (expr: ts.Expression) => ts.isIdentifier(expr) && aliases.has(expr.text);
  const key = (expr: ts.Expression) =>
    ts.isPropertyAccessExpression(expr) &&
    !expr.questionDotToken &&
    alias(expr.expression) &&
    ts.isIdentifier(expr.name)
      ? expr.name
      : undefined;
  function call(node: ts.CallExpression) {
    const name = node.expression;
    if (!ts.isIdentifier(name) || node.questionDotToken || parameters.has(name.text) || aliases.has(name.text)) return;
    const target = earlier.get(name.text);
    if (!target || target.arity !== node.arguments.length || !alias(node.arguments[0])) return;
    for (const arg of node.arguments.slice(1)) if (!scalar(arg)) return;
    calls.set(node, { name, target });
    return target.result;
  }
  function scalar(expr: ts.Expression): boolean {
    if (ts.isCallExpression(expr)) return call(expr) === 'scalar';
    const read = key(expr);
    if (read) {
      reads.add(read.text);
      return true;
    }
    return !!literal(expr) || (ts.isIdentifier(expr) && parameters.has(expr.text));
  }

  let result: HelperEffects['result'] = 'void';
  if (ts.isBlock(arrow.body)) {
    const { statements } = arrow.body;
    for (const statement of statements) {
      if (ts.isVariableStatement(statement) && !statement.modifiers?.length) {
        const list = statement.declarationList;
        if ((list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) return;
        for (const { name, initializer } of list.declarations) {
          if (
            !initializer ||
            !alias(initializer) ||
            !ts.isIdentifier(name) ||
            parameters.has(name.text) ||
            aliases.has(name.text) ||
            earlier.has(name.text)
          )
            return;
          aliases.add(name.text);
        }
      } else if (ts.isReturnStatement(statement)) {
        if (statement !== statements.at(-1) || !statement.expression || !scalar(statement.expression)) return;
        result = 'scalar';
      } else if (ts.isExpressionStatement(statement)) {
        const expr = statement.expression;
        if (ts.isCallExpression(expr)) {
          if (!call(expr)) return;
        } else {
          if (!ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
          const field = key(expr.left);
          if (!field || !scalar(expr.right)) return;
          writes.push(field);
        }
      } else return;
    }
  } else {
    if (!scalar(arrow.body)) return;
    result = 'scalar';
  }
  return { arity: arrow.parameters.length, reads, writes, calls, result };
}
