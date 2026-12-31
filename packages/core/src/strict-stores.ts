import type { Fn } from '@verifyscript/ir';
import { basename } from 'node:path';
import ts from 'typescript';
import { literal, localStores, type Scalar } from './store-identity.js';
import { location } from './unsupported.js';

// A field name is shared by all possible aliases, including objects seen through a structural type. Do not use
// TypeScript to exclude an alias here: it might be precisely the type that an unchecked operation has broken.
function index(files: readonly ts.SourceFile[], identity: boolean) {
  const local = new Set<ts.Node>();
  type Problem = { node: ts.Node; reason: string };
  const uncertain = new Map<string | undefined, Map<string, Problem>>();
  const values = new Map<string, Map<Scalar, ts.Node>>();
  // Keep one witness per reason. An unknown key can affect every field.
  const refuse = (node: ts.Node, reason: string, key?: string) => {
    const problems = uncertain.get(key) ?? new Map<string, Problem>();
    if (!problems.has(reason)) problems.set(reason, { node, reason });
    uncertain.set(key, problems);
  };
  const store = (key: ts.PropertyName, value?: ts.Expression) => {
    if (local.has(key)) return;
    if (!ts.isIdentifier(key) && !ts.isStringLiteral(key) && !ts.isPrivateIdentifier(key))
      return refuse(key, 'computed field');
    const sort = value && literal(value);
    if (!sort) return refuse(key, value ? 'nonliteral store' : 'field without a literal initializer', key.text);
    const writes = values.get(key.text) ?? new Map<Scalar, ts.Node>();
    if (!writes.has(sort)) writes.set(sort, key);
    values.set(key.text, writes);
  };
  const assignment = (target: ts.Expression, value?: ts.Expression) => {
    if (ts.isIdentifier(target)) return;
    if (ts.isPropertyAccessExpression(target)) return store(target.name, value);
    refuse(target, 'computed or indirect write');
  };
  // Check the actual expressions of the source, including unchecked bodies. Only these forms may run without
  // passing an object to unknown code. A new expression kind has to be classified before a proof can use it.
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    if (identity && ts.isBlock(node) && ts.isFunctionLike(node.parent))
      for (const key of localStores(node)) local.add(key);
    if (ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) store(node.name, node.initializer);
    else if (
      ts.isShorthandPropertyAssignment(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    )
      store(node.name);
    else if (
      ts.isParameter(node) &&
      ts.isConstructorDeclaration(node.parent) &&
      ts.isParameterPropertyDeclaration(node, node.parent)
    )
      refuse(node, 'parameter property', ts.isIdentifier(node.name) ? node.name.text : undefined);
    else if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      if (!ts.isVariableDeclarationList(node.initializer)) assignment(node.initializer);
    } else if (ts.isDecorator(node) || ts.isSpreadAssignment(node)) refuse(node, 'decorator or spread');
    else if (ts.isExpression(node)) {
      if (ts.isBinaryExpression(node)) {
        const op = node.operatorToken.kind;
        if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment)
          assignment(node.left, op === ts.SyntaxKind.EqualsToken ? node.right : undefined);
      } else if (ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) {
        if (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
          assignment(node.operand);
      } else if (ts.isDeleteExpression(node)) assignment(node.expression);
      else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        // A direct call on scalar constants cannot give the callee a reference to an existing object.
        if (!local.has(node) && (!ts.isIdentifier(node.expression) || node.arguments?.some((arg) => !literal(arg))))
          refuse(node, 'call with an untracked receiver or argument');
      } else if (
        !ts.isIdentifier(node) &&
        !ts.isPrivateIdentifier(node) &&
        !ts.isLiteralExpression(node) &&
        !ts.isPropertyAccessExpression(node) &&
        !ts.isElementAccessExpression(node) &&
        !ts.isParenthesizedExpression(node) &&
        !ts.isTypeOfExpression(node) &&
        !ts.isVoidExpression(node) &&
        !ts.isConditionalExpression(node) &&
        !ts.isObjectLiteralExpression(node) &&
        !ts.isArrayLiteralExpression(node) &&
        !ts.isArrowFunction(node) &&
        !ts.isFunctionExpression(node) &&
        !ts.isClassExpression(node) &&
        !ts.isTemplateExpression(node) &&
        !ts.isSatisfiesExpression(node) &&
        node.kind !== ts.SyntaxKind.ThisKeyword &&
        node.kind !== ts.SyntaxKind.TrueKeyword &&
        node.kind !== ts.SyntaxKind.FalseKeyword &&
        node.kind !== ts.SyntaxKind.NullKeyword
      )
        refuse(node, 'untracked expression');
    }
    ts.forEachChild(node, visit);
  };
  for (const file of files) visit(file);
  return (key: string, sort: string, reasons?: Set<string>): Problem | undefined => {
    let first: Problem | undefined;
    const include = (problem: Problem) => {
      first ??= problem;
      reasons?.add(problem.reason);
    };
    for (const problem of uncertain.get(key)?.values() ?? []) include(problem);
    for (const [type, node] of values.get(key) ?? []) {
      if (type !== sort && !(type === 'number' && (sort === 'float64' || sort === 'float32')))
        include({ node, reason: 'conflicting literal types' });
    }
    for (const problem of uncertain.get(undefined)?.values() ?? []) include(problem);
    return first;
  };
}

/** An extra proof condition evaluated before solving, shared by the ordinary and method passes. */
export function strictStores(files: () => readonly ts.SourceFile[], identity = true) {
  let check: ReturnType<typeof index> | undefined;
  return (fn: Fn, reasons?: Set<string>) => {
    let first: string | undefined;
    const fields = [...(fn.heap ?? [])];
    for (const record of fn.records ?? []) {
      if (Array.isArray(record.sort))
        for (const field of record.sort) {
          if (Array.isArray(field.sort)) {
            reasons?.add('nested record');
            first ??= 'Strict stores: nested record. Cannot track ' + field.name;
            continue;
          }
          fields.push({ name: field.name, sort: field.sort });
        }
    }
    for (const { name, sort } of fields) {
      if (sort === 'object' || name.startsWith('#')) {
        reasons?.add('indirect field');
        first ??= 'Strict stores: indirect field. Cannot track ' + name;
        continue;
      }
      if (first && !reasons) break;
      const problem = (check ??= index(files(), identity))(name, sort, reasons);
      if (!problem || first) continue;
      const { file, line, column } = location(problem.node);
      first =
        'Strict stores: ' +
        problem.reason +
        '. Cannot rely on ' +
        name +
        ' because of ' +
        basename(file) +
        ':' +
        line +
        ':' +
        column +
        ' (' +
        ts.SyntaxKind[problem.node.kind] +
        ')';
    }
    return first;
  };
}
