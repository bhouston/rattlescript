import ts from 'typescript';

// This is an explicit obligation on the caller, never an inference from an
// empty prototype method. A replacement callback must return normally and
// preserve all modeled fields except the explicitly authorized numeric slot.
export function notificationTag(tag: ts.JSDocTag) {
  if (tag.tagName.text !== 'requires' || typeof tag.comment !== 'string') return;
  const text = tag.comment.trim();
  const name = /^preservesState\([ \t]*this\.([A-Za-z_]\w*)[ \t]*\);?$/.exec(text)?.[1];
  const grant = /^writesOnly\(\s*this\.([A-Za-z_]\w*)\s*,\s*this\.([A-Za-z_]\w*)\s*\);?$/.exec(text);
  if (!name && !grant) return;
  const raw = tag.getSourceFile().text.slice(tag.tagName.end, tag.end);
  if (!/^[ \t]+/.test(raw) || !raw.trimStart().startsWith(text))
    throw new Error('Expected a single-line notification contract');
  return { name: name ?? grant![1], field: grant?.[2] };
}

function effect(method: ts.Node) {
  const names = ts.getJSDocTags(method).map(notificationTag).filter(Boolean);
  if (names.length > 1) throw new Error('Expected just one notification contract');
  return names[0];
}

export function notification(method: ts.MethodDeclaration, callers: Set<ts.Node>, receiver: string) {
  const spec = effect(method);
  if (!spec) return;
  const { name, field } = spec;
  if (
    receiver !== 'this' ||
    [...callers].some((caller) => effect(caller)?.name !== name || effect(caller)?.field !== field)
  )
    throw new Error('Caller must require the same notification permissions on the same receiver');
  if (!ts.isClassDeclaration(method.parent)) throw new Error('Expected a class notification');
  const members = method.parent.members.filter((member) => member.name?.getText() === name);
  const fn = members[0];
  if (
    members.length !== 1 ||
    !fn ||
    !ts.isMethodDeclaration(fn) ||
    fn.modifiers?.length ||
    fn.asteriskToken ||
    fn.parameters.length ||
    !fn.body ||
    ts.getJSDocTags(fn).some((tag) => tag.tagName.text === 'requires') ||
    (!field && fn.body.statements.length)
  )
    throw new Error('Expected an empty no-argument notification placeholder');
  if (field) {
    if (
      method.parent.members.some(
        (m) =>
          m.name &&
          (ts.isComputedPropertyName(m.name) ||
            ((ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) &&
              m.name.text === field &&
              !ts.isPropertyDeclaration(m))),
      )
    )
      throw new Error('Expected an ordinary numeric callback field');
    // A concrete replacement may capture this through immutable locals.
    // Restrict the body to unconditional numeric stores, never calls.
    const refs = new Set(['this']);
    for (const stmt of fn.body.statements) {
      if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const) {
        for (const decl of stmt.declarationList.declarations) {
          if (
            !ts.isIdentifier(decl.name) ||
            !decl.initializer ||
            !refs.has(decl.initializer.getText()) ||
            refs.has(decl.name.text)
          )
            throw new Error('Expected a captured receiver');
          refs.add(decl.name.text);
        }
        continue;
      }
      if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression))
        throw new Error('Unsupported notification or reentrancy');
      const { left, operatorToken, right } = stmt.expression;
      if (
        operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isPropertyAccessExpression(left) ||
        left.questionDotToken ||
        !refs.has(left.expression.getText()) ||
        left.name.text !== field ||
        !ts.isNumericLiteral(right) ||
        !Number.isSafeInteger(Number(right.text))
      )
        throw new Error('Undeclared callback effect');
    }
  }
  return spec;
}

/** `statements` is the block of the statement. */
export function isNotification(statements: readonly ts.Statement[], stmt: ts.ExpressionStatement, name: string) {
  const call = stmt.expression;
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return false;
  const fn = call.expression;
  if (fn.expression.kind !== ts.SyntaxKind.ThisKeyword || fn.name.text !== name) return false;
  const last = statements.at(-1);
  if (
    fn.questionDotToken ||
    call.questionDotToken ||
    call.arguments.length ||
    stmt !== statements.at(-2) ||
    !last ||
    !ts.isReturnStatement(last) ||
    last.expression?.kind !== ts.SyntaxKind.ThisKeyword
  )
    throw new Error('Expected a no-argument notification immediately before return this');
  return true;
}
